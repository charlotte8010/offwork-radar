"""Sync standup & categorized todos directly to Miaoda Cloud Postgres and notify self IM."""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any

from analyzer import strip_emoji
from lark_client import BASE_DIR, run_lark

IMAGE_CACHE_FILE = BASE_DIR / ".image_cache.json"
IMG_CACHE_DIR = BASE_DIR / ".img_cache"


def _load_image_cache() -> dict[str, dict[str, str]]:
    if not IMAGE_CACHE_FILE.exists():
        return {}
    try:
        data = json.loads(IMAGE_CACHE_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {
                str(k): v
                for k, v in data.items()
                if isinstance(v, dict)
            }
    except Exception:
        pass
    return {}


def _save_image_cache(cache: dict[str, dict[str, str]]) -> None:
    try:
        IMAGE_CACHE_FILE.write_text(
            json.dumps(cache, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    except Exception:
        pass


def _find_cached_local_file(safe_key: str, preferred_name: str = "") -> str:
    if preferred_name and (IMG_CACHE_DIR / preferred_name).is_file():
        return preferred_name
    for p in IMG_CACHE_DIR.glob(f"{safe_key}*"):
        if p.is_file() and p.stat().st_size > 0:
            return p.name
    return ""


def sync_images_to_miaoda(
    state: dict[str, Any],
    cfg: dict[str, Any],
    warnings: list[str],
    dry_run: bool = False,
) -> None:
    """Download Feishu images for collected stubs and upload them to Miaoda storage."""
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id and not dry_run:
        return

    IMG_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache = _load_image_cache()
    cache_dirty = False

    all_items = [*state.get("standup", []), *state.get("todos", [])]
    for item in all_items:
        candidates: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        for src_list in (item.get("source_images") or [], item.get("pending_images") or []):
            for entry in src_list:
                if not isinstance(entry, dict):
                    continue
                k = str(entry.get("key", "") or "").strip()
                if not k or k in seen_keys:
                    continue
                seen_keys.add(k)
                candidates.append(dict(entry))

        if not candidates:
            item.pop("pending_images", None)
            item["source_images"] = []
            continue

        resolved_list: list[dict[str, Any]] = []
        for entry in candidates:
            key = str(entry.get("key", "") or "").strip()
            safe_key = re.sub(r"[^A-Za-z0-9_.-]+", "_", key)
            mid = str(entry.get("message_id", "") or "").strip()

            cached = cache.get(key, {})
            path = str(entry.get("path") or cached.get("path") or "").strip()
            dl_url = str(entry.get("downloadUrl") or entry.get("download_url") or cached.get("download_url") or "").strip()
            local_file = _find_cached_local_file(safe_key, str(cached.get("local_file", "") or ""))

            if not local_file and mid:
                dl_res = run_lark(
                    [
                        "im",
                        "+messages-resources-download",
                        "--message-id",
                        mid,
                        "--file-key",
                        key,
                        "--type",
                        "image",
                        "--output",
                        f"./.img_cache/{safe_key}",
                    ],
                    cwd=BASE_DIR,
                    timeout=60,
                )
                if dl_res.get("ok"):
                    saved_path = str(dl_res.get("data", {}).get("saved_path", "") or "")
                    if saved_path and Path(saved_path).is_file():
                        local_file = Path(saved_path).name
                    else:
                        local_file = _find_cached_local_file(safe_key)
                else:
                    warnings.append(
                        f"下载图片 [{key}] 失败: {dl_res.get('error', {}).get('message', 'unknown')}"
                    )

            if not dry_run and not path and local_file and app_id:
                up_res = run_lark(
                    [
                        "apps",
                        "+file-upload",
                        "--app-id",
                        app_id,
                        "--file",
                        f"./.img_cache/{local_file}",
                    ],
                    cwd=BASE_DIR,
                    timeout=60,
                )
                if up_res.get("ok"):
                    up_data = up_res.get("data", {}) or {}
                    path = str(up_data.get("path", "") or "").strip()
                    dl_url = str(up_data.get("download_url", "") or dl_url).strip()
                else:
                    warnings.append(
                        f"上传图片 [{key}] 失败: {up_res.get('error', {}).get('message', 'unknown')}"
                    )

            if local_file or path or dl_url:
                prev_c = cache.get(key, {})
                if (
                    prev_c.get("local_file") != local_file
                    or prev_c.get("path") != path
                    or prev_c.get("download_url") != dl_url
                ):
                    cache[key] = {
                        "local_file": local_file,
                        "path": path,
                        "download_url": dl_url,
                    }
                    cache_dirty = True

            if path or dl_url or dry_run:
                ref: dict[str, Any] = {
                    "key": key,
                    "path": path,
                    "label": strip_emoji(str(entry.get("label", "图片") or "图片")),
                    "sender": strip_emoji(str(entry.get("sender", "") or "")),
                    "time": str(entry.get("time", "") or ""),
                }
                msg_url = str(entry.get("messageUrl") or entry.get("message_url") or "").strip()
                if msg_url:
                    ref["messageUrl"] = msg_url
                if dl_url:
                    ref["downloadUrl"] = dl_url
                resolved_list.append(ref)

        item["source_images"] = resolved_list
        item.pop("pending_images", None)

    if cache_dirty:
        _save_image_cache(cache)


def _sql_str(val: Any) -> str:
    s = strip_emoji(str(val or ""))
    return "'" + s.replace("'", "''") + "'"


def _sql_bool(val: Any) -> str:
    return "true" if bool(val) else "false"


def _parse_json_list(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, list):
        return [x for x in raw if isinstance(x, dict)]
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return [x for x in parsed if isinstance(x, dict)]
        except Exception:
            pass
    return []


def fetch_cloud_items(cfg: dict[str, Any], warnings: list[str]) -> list[dict[str, Any]] | None:
    """Fetch existing items from Miaoda online database as source of truth for dedup."""
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        return None

    sql_query = (
        "SELECT item_key, section, title, category, sub_tag, priority, due_date, "
        "prepare, ask_who, is_self_promise, source_label, source_url, source_context, "
        "source_images, topic_id, done, on_hold, created_date "
        "FROM radar_item ORDER BY _updated_at DESC LIMIT 500;"
    )
    res = run_lark(
        ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--sql", sql_query, "--yes"],
        cwd=BASE_DIR,
        timeout=45,
    )
    if not res.get("ok"):
        warnings.append(f"拉取云端已有条目失败，降级使用本地状态去重: {res.get('error', {}).get('message', '')}")
        return None

    rows = res.get("data")
    if not isinstance(rows, list):
        warnings.append("云端已有条目返回格式异常，降级使用本地状态去重")
        return None

    items: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        item_key = str(row.get("item_key", "") or "").strip()
        if not item_key:
            continue
        section = "standup" if str(row.get("section", "")) == "standup" else "todo"
        title = strip_emoji(str(row.get("title", "") or ""))
        category = strip_emoji(str(row.get("category", "") or "")) or (
            "个人备忘" if section == "standup" else "日常协作"
        )
        entry: dict[str, Any] = {
            "id": item_key,
            "section": section,
            "title": title,
            "category": category,
            "sub_tag": strip_emoji(str(row.get("sub_tag", "") or "")) or ("早会" if section == "standup" else "常规"),
            "priority": str(row.get("priority", "") or "medium"),
            "due_date": strip_emoji(str(row.get("due_date", "") or "")) or "待定",
            "prepare": strip_emoji(str(row.get("prepare", "") or "")),
            "ask_who": strip_emoji(str(row.get("ask_who", "") or "")),
            "is_self_promise": bool(row.get("is_self_promise", False)),
            "source_label": strip_emoji(str(row.get("source_label", "") or "")),
            "source_url": str(row.get("source_url", "") or ""),
            "source_context": strip_emoji(str(row.get("source_context", "") or "")),
            "source_images": _parse_json_list(row.get("source_images")),
            "topic_id": str(row.get("topic_id", "") or "").strip(),
            "done": bool(row.get("done", False)),
            "on_hold": bool(row.get("on_hold", False)),
            "created_date": str(row.get("created_date", "") or ""),
        }
        if section == "standup":
            entry["kind"] = category
            entry["text"] = title
        items.append(entry)
    return items


def fetch_cloud_topics(cfg: dict[str, Any], warnings: list[str]) -> dict[str, Any] | None:
    """Fetch existing topics and recent logs from Miaoda online database."""
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        return None

    sql_topics = (
        "SELECT id, topic_key, name, category, status, summary, owners, lead_owner, last_activity_date "
        "FROM radar_topic ORDER BY _updated_at DESC LIMIT 200;"
    )
    res_t = run_lark(
        ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--sql", sql_topics, "--yes"],
        cwd=BASE_DIR,
        timeout=45,
    )
    if not res_t.get("ok"):
        warnings.append(f"拉取云端事项列表失败: {res_t.get('error', {}).get('message', '')}")
        return None

    sql_logs = (
        "SELECT id, log_key, topic_id, log_date, content, source_type "
        "FROM radar_topic_log ORDER BY log_date DESC, _created_at DESC LIMIT 300;"
    )
    res_l = run_lark(
        ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--sql", sql_logs, "--yes"],
        cwd=BASE_DIR,
        timeout=45,
    )
    if not res_l.get("ok"):
        warnings.append(f"拉取云端事项进度失败: {res_l.get('error', {}).get('message', '')}")

    sql_parents = "SELECT core_groups_json FROM radar_meta WHERE meta_key = 'topic_parents' LIMIT 1;"
    res_p = run_lark(
        ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--sql", sql_parents, "--yes"],
        cwd=BASE_DIR,
        timeout=30,
    )
    parent_map: dict[str, str] = {}
    if res_p.get("ok") and isinstance(res_p.get("data"), list) and res_p["data"]:
        row_p = res_p["data"][0]
        raw_p = row_p.get("core_groups_json") if isinstance(row_p, dict) else None
        try:
            parsed_p = json.loads(raw_p) if isinstance(raw_p, str) else raw_p
        except Exception:
            parsed_p = None
        if isinstance(parsed_p, dict):
            for k, v in parsed_p.items():
                ck = str(k or "").strip()
                cv = str(v or "").strip()
                if ck and cv and ck != cv:
                    parent_map[ck] = cv

    topics: list[dict[str, Any]] = []
    for row in res_t.get("data") or []:
        if not isinstance(row, dict):
            continue
        tkey = str(row.get("topic_key", "") or "").strip()
        tid = str(row.get("id", "") or "").strip()
        name = strip_emoji(str(row.get("name", "") or "")).strip()
        if not tkey or not name:
            continue
        topics.append(
            {
                "id": tid,
                "topic_key": tkey,
                "name": name,
                "category": strip_emoji(str(row.get("category", "") or "版本迭代")),
                "status": str(row.get("status", "") or "active"),
                "summary": strip_emoji(str(row.get("summary", "") or "")),
                "owners": strip_emoji(str(row.get("owners", "") or "")),
                "lead_owner": strip_emoji(str(row.get("lead_owner", "") or "")),
                "last_activity_date": str(row.get("last_activity_date", "") or ""),
            }
        )

    formal_by_id: dict[str, dict[str, Any]] = {
        str(tp["id"]): tp for tp in topics if tp.get("id") and tp.get("status") != "suggested"
    }
    for tp in topics:
        tid = str(tp.get("id", "") or "")
        pid = parent_map.get(tid, "")
        parent_tp = formal_by_id.get(pid) if pid and pid != tid else None
        grand_pid = parent_map.get(pid, "") if parent_tp else ""
        if parent_tp is not None and not (grand_pid and grand_pid in formal_by_id):
            tp["parent_id"] = pid
            tp["parent_name"] = parent_tp["name"]
            tp["path"] = f"{parent_tp['name']} / {tp['name']}"
        else:
            tp["parent_id"] = None
            tp["parent_name"] = ""
            tp["path"] = tp["name"]

    recent_logs: list[dict[str, Any]] = []
    for row in (res_l.get("data") if res_l.get("ok") else None) or []:
        if not isinstance(row, dict):
            continue
        recent_logs.append(
            {
                "id": str(row.get("id", "") or ""),
                "log_key": str(row.get("log_key", "") or ""),
                "topic_id": str(row.get("topic_id", "") or ""),
                "log_date": str(row.get("log_date", "") or ""),
                "content": strip_emoji(str(row.get("content", "") or "")),
                "source_type": str(row.get("source_type", "") or "feishu"),
            }
        )

    return {"topics": topics, "recent_logs": recent_logs}


def fetch_cloud_llm_config(cfg: dict[str, Any], warnings: list[str]) -> dict[str, Any] | None:
    """Fetch optional LLM config stored in cloud radar_meta (used only if local config/env lack API key)."""
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        return None

    sql_query = "SELECT core_groups_json FROM radar_meta WHERE meta_key = 'llm_config' LIMIT 1;"
    res = run_lark(
        ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--sql", sql_query, "--yes"],
        cwd=BASE_DIR,
        timeout=30,
    )
    if not res.get("ok"):
        return None

    rows = res.get("data")
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return None

    raw = rows[0].get("core_groups_json")
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return None
    if not isinstance(parsed, dict):
        return None

    result: dict[str, Any] = {}
    for field in ("provider", "api_base", "api_key", "model"):
        val = str(parsed.get(field) or "").strip()
        if val:
            result[field] = val
    if parsed.get("timeout_sec") is not None:
        try:
            result["timeout_sec"] = max(5, min(180, int(parsed["timeout_sec"])))
        except (TypeError, ValueError):
            pass
    return result or None


def _sql_topic_id_expr(record: dict[str, Any]) -> str:
    tid = str(record.get("topic_id", "") or "").strip()
    if tid and re.fullmatch(r"[0-9a-fA-F-]{32,36}", tid):
        return f"'{tid}'::uuid"
    tkey = str(record.get("topic_key", "") or "").strip()
    if tkey:
        return f"(SELECT id FROM radar_topic WHERE topic_key = {_sql_str(tkey)} LIMIT 1)"
    return "NULL"


def build_upsert_sql(
    state: dict[str, Any],
    upsert_standup: list[dict[str, Any]] | None = None,
    upsert_todos: list[dict[str, Any]] | None = None,
    upsert_topics: list[dict[str, Any]] | None = None,
    upsert_topic_logs: list[dict[str, Any]] | None = None,
) -> str:
    """Build idempotent PostgreSQL UPSERT script that never overwrites user-toggled `done` or `category`."""
    lines: list[str] = []

    core_groups_clean = [
        {"name": strip_emoji(g.get("name", "")), "reason": strip_emoji(g.get("reason", ""))}
        for g in state.get("core_groups", [])
    ]
    core_json = json.dumps(core_groups_clean, ensure_ascii=False)
    lines.append(
        "INSERT INTO radar_meta (meta_key, last_run_display, window_label, core_groups_json) "
        f"VALUES ('latest', {_sql_str(state.get('last_run_display', ''))}, "
        f"{_sql_str(state.get('window_label', ''))}, {_sql_str(core_json)}) "
        "ON CONFLICT (meta_key) DO UPDATE SET "
        "last_run_display = EXCLUDED.last_run_display, "
        "window_label = EXCLUDED.window_label, "
        "core_groups_json = EXCLUDED.core_groups_json, "
        "_updated_at = CURRENT_TIMESTAMP;"
    )

    if upsert_topics:
        topic_vals: list[str] = []
        for tp in upsert_topics:
            tkey = str(tp.get("topic_key", "") or "").strip()
            tname = strip_emoji(tp.get("name", "")).strip()
            if not tkey or not tname:
                continue
            tstatus = str(tp.get("status", "suggested") or "suggested")
            if tstatus not in ("active", "blocked", "on_hold", "done", "suggested"):
                tstatus = "suggested"
            topic_vals.append(
                "("
                f"{_sql_str(tkey)}, "
                f"{_sql_str(tname[:120])}, "
                f"{_sql_str(str(tp.get('category', '版本迭代') or '版本迭代')[:64])}, "
                f"{_sql_str(tstatus)}, "
                f"{_sql_str(tp.get('summary', ''))}, "
                f"{_sql_str(str(tp.get('owners', '') or '')[:200])}, "
                f"{_sql_str(str(tp.get('last_activity_date', '') or state.get('last_run_date', ''))[:16])}"
                ")"
            )
        if topic_vals:
            lines.append(
                "INSERT INTO radar_topic "
                "(topic_key, name, category, status, summary, owners, last_activity_date) "
                "VALUES\n"
                + ",\n".join(topic_vals)
                + "\nON CONFLICT (topic_key) DO UPDATE SET "
                "last_activity_date = CASE WHEN EXCLUDED.last_activity_date > radar_topic.last_activity_date "
                "THEN EXCLUDED.last_activity_date ELSE radar_topic.last_activity_date END, "
                "summary = CASE WHEN radar_topic.summary = '' AND EXCLUDED.summary <> '' "
                "THEN EXCLUDED.summary ELSE radar_topic.summary END, "
                "owners = CASE WHEN radar_topic.owners = '' AND EXCLUDED.owners <> '' "
                "THEN EXCLUDED.owners ELSE radar_topic.owners END, "
                "_updated_at = CURRENT_TIMESTAMP;"
            )

    if upsert_topic_logs:
        for lg in upsert_topic_logs:
            lkey = str(lg.get("log_key", "") or "").strip()
            tkey = str(lg.get("topic_key", "") or "").strip()
            ldate = str(lg.get("log_date", "") or state.get("last_run_date", "")).strip()
            lcontent = strip_emoji(lg.get("content", "")).strip()
            if not lkey or not tkey or not ldate or not lcontent:
                continue
            src_type = str(lg.get("source_type", "feishu") or "feishu")
            if src_type not in ("feishu", "manual", "todo_done"):
                src_type = "feishu"
            lines.append(
                "INSERT INTO radar_topic_log "
                "(log_key, topic_id, log_date, content, source_type, source_label, source_url, source_context, source_images) "
                "SELECT "
                f"{_sql_str(lkey)}, "
                "t.id, "
                f"{_sql_str(ldate[:16])}, "
                f"{_sql_str(lcontent)}, "
                f"{_sql_str(src_type)}, "
                f"{_sql_str(str(lg.get('source_label', '') or '')[:160])}, "
                f"{_sql_str(lg.get('source_url', ''))}, "
                f"{_sql_str(lg.get('source_context', ''))}, "
                f"{_sql_str(json.dumps(lg.get('source_images', []) or [], ensure_ascii=False))} "
                f"FROM radar_topic t WHERE t.topic_key = {_sql_str(tkey)} LIMIT 1 "
                "ON CONFLICT (log_key) DO NOTHING;"
            )

    target_standup = state.get("standup", []) if upsert_standup is None else upsert_standup
    target_todos = state.get("todos", []) if upsert_todos is None else upsert_todos

    records: list[dict[str, Any]] = []
    for item in target_standup:
        records.append(
            {
                "item_key": item.get("id", ""),
                "section": "standup",
                "title": item.get("text") or item.get("title", ""),
                "category": item.get("kind") or item.get("category", "个人备忘"),
                "sub_tag": "早会",
                "priority": "high",
                "due_date": "明日早会",
                "prepare": "",
                "ask_who": "",
                "is_self_promise": False,
                "source_label": item.get("source_label", ""),
                "source_url": item.get("source_url", ""),
                "source_context": item.get("source_context", ""),
                "source_images": json.dumps(item.get("source_images", []) or [], ensure_ascii=False),
                "done": bool(item.get("done", False)),
                "created_date": item.get("created_date") or state.get("last_run_date", ""),
            }
        )

    for td in target_todos:
        records.append(
            {
                "item_key": td.get("id", ""),
                "section": "todo",
                "title": td.get("title", ""),
                "category": td.get("category", "日常协作"),
                "sub_tag": td.get("sub_tag", "常规"),
                "priority": td.get("priority", "medium"),
                "due_date": td.get("due_date", "待定"),
                "prepare": td.get("prepare", ""),
                "ask_who": td.get("ask_who", ""),
                "is_self_promise": bool(td.get("is_self_promise", False)),
                "source_label": td.get("source_label", ""),
                "source_url": td.get("source_url", ""),
                "source_context": td.get("source_context", ""),
                "source_images": json.dumps(td.get("source_images", []) or [], ensure_ascii=False),
                "topic_id": td.get("topic_id", ""),
                "topic_key": td.get("topic_key", ""),
                "done": bool(td.get("done", False)),
                "created_date": td.get("created_date", state.get("last_run_date", "")),
            }
        )

    if records:
        values_sql: list[str] = []
        for r in records:
            if not r["item_key"] or not strip_emoji(r["title"]):
                continue
            values_sql.append(
                "("
                f"{_sql_str(r['item_key'])}, "
                f"{_sql_str(r['section'])}, "
                f"{_sql_str(r['title'])}, "
                f"{_sql_str(r['category'])}, "
                f"{_sql_str(r['sub_tag'])}, "
                f"{_sql_str(r['priority'])}, "
                f"{_sql_str(r['due_date'])}, "
                f"{_sql_str(r['prepare'])}, "
                f"{_sql_str(r['ask_who'])}, "
                f"{_sql_bool(r['is_self_promise'])}, "
                f"{_sql_str(r['source_label'])}, "
                f"{_sql_str(r['source_url'])}, "
                f"{_sql_str(r['source_context'])}, "
                f"{_sql_str(r['source_images'])}, "
                f"{_sql_topic_id_expr(r)}, "
                f"{_sql_bool(r['done'])}, "
                f"{_sql_str(r['created_date'])}"
                ")"
            )

        if values_sql:
            lines.append(
                "INSERT INTO radar_item "
                "(item_key, section, title, category, sub_tag, priority, due_date, prepare, ask_who, is_self_promise, source_label, source_url, source_context, source_images, topic_id, done, created_date) "
                "VALUES\n"
                + ",\n".join(values_sql)
                + "\nON CONFLICT (item_key) DO UPDATE SET "
                "section = EXCLUDED.section, "
                "title = EXCLUDED.title, "
                "sub_tag = EXCLUDED.sub_tag, "
                "priority = EXCLUDED.priority, "
                "due_date = EXCLUDED.due_date, "
                "prepare = EXCLUDED.prepare, "
                "ask_who = EXCLUDED.ask_who, "
                "is_self_promise = EXCLUDED.is_self_promise, "
                "source_label = EXCLUDED.source_label, "
                "source_url = EXCLUDED.source_url, "
                "source_context = CASE WHEN EXCLUDED.source_context <> '' THEN EXCLUDED.source_context ELSE radar_item.source_context END, "
                "source_images = CASE WHEN EXCLUDED.source_images <> '[]' THEN EXCLUDED.source_images ELSE radar_item.source_images END, "
                "topic_id = COALESCE(radar_item.topic_id, EXCLUDED.topic_id), "
                "_updated_at = CURRENT_TIMESTAMP;"
            )

    return "\n\n".join(lines) + "\n"


def sync_to_cloud_db(
    state: dict[str, Any],
    cfg: dict[str, Any],
    warnings: list[str],
    upsert_standup: list[dict[str, Any]] | None = None,
    upsert_todos: list[dict[str, Any]] | None = None,
    upsert_topics: list[dict[str, Any]] | None = None,
    upsert_topic_logs: list[dict[str, Any]] | None = None,
) -> bool:
    """Upsert standup, todos, and topic updates into Miaoda full_stack PostgreSQL database."""
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        warnings.append("未配置 full_stack app_id，跳过云端数据库同步")
        return False

    sql_text = build_upsert_sql(
        state,
        upsert_standup=upsert_standup,
        upsert_todos=upsert_todos,
        upsert_topics=upsert_topics,
        upsert_topic_logs=upsert_topic_logs,
    )
    sql_file = BASE_DIR / ".sync_upsert.sql"
    sql_file.write_text(sql_text, encoding="utf-8")

    res = run_lark(
        ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--file", f"./{sql_file.name}", "--yes"],
        cwd=BASE_DIR,
        timeout=60,
    )
    if not res.get("ok"):
        warnings.append(f"云端数据库同步失败: {res.get('error', {}).get('message', '')}")
        return False
    return True


def notify_self_im(state: dict[str, Any], cfg: dict[str, Any], warnings: list[str]) -> bool:
    """Send a concise zero-emoji summary message with the single web board URL."""
    outputs = cfg.get("outputs", {})
    if not outputs.get("notify_self_im", True):
        return False
    chat_id = cfg.get("user", {}).get("self_p2p_chat_id", "")
    if not chat_id:
        return False

    standup = [s for s in state.get("standup", []) if not s.get("done")]
    todos = [t for t in state.get("todos", []) if not t.get("done")]

    lines = [
        f"【下班归档】{state.get('last_run_display', '')} 已同步至云端看板",
        f"扫描核心群：{len(state.get('core_groups', []))} 个 | 早会：{len(standup)} 条 | 待办：{len(todos)} 项",
        "",
        "明日早会要点：",
    ]
    if standup:
        for idx, item in enumerate(standup[:6], 1):
            lines.append(f"{idx}. [{strip_emoji(item.get('kind', '个人备忘'))}] {strip_emoji(item.get('text', ''))}")
    else:
        lines.append("1. 暂无新增早会条目")

    counts: dict[str, int] = {}
    for td in todos:
        cat = strip_emoji(td.get("category", "日常协作"))
        counts[cat] = counts.get(cat, 0) + 1
    if counts:
        summary_str = " / ".join(f"{k}({v})" for k, v in counts.items())
        lines.append("")
        lines.append(f"待办分布：{summary_str}")

    app_url = outputs.get("feishu_app_url", "")
    if app_url:
        lines.append("")
        lines.append(f"早会与待办看板（手机电脑实时同步打钩）：{app_url}")

    msg_text = "\n".join(lines)
    res = run_lark(["im", "+messages-send", "--chat-id", chat_id, "--text", msg_text], cwd=BASE_DIR)
    if not res.get("ok"):
        warnings.append(f"发送飞书私聊通知失败: {res.get('error', {}).get('message', '')}")
        return False
    return True
