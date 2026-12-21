"""Topic-targeted Feishu + Todo AI scanner with fast re-roll cache."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
import hashlib
import json
import os
import re
import shutil
import subprocess
import urllib.request
from pathlib import Path
from typing import Any

from analyzer import (
    _clean_text_line,
    _load_ai_service_key,
    _sanitize_error,
    normalize_chat_completions_url,
    resolve_openai_compatible_config,
    strip_emoji,
)
from collector import TZ_CN, _fetch_chat_window, _normalize_msg, parse_dt
from lark_client import BASE_DIR, no_window_kwargs, run_lark
from sync_feishu import fetch_cloud_llm_config

CACHE_FILE = BASE_DIR / ".topic_scan_cache.json"
MAX_CACHE_ENTRIES = 5

_STOPWORDS = {
    "事项",
    "需求",
    "项目",
    "功能",
    "版本",
    "优化",
    "改进",
    "调整",
    "方案",
    "进展",
    "问题",
    "跟进",
    "推进",
    "相关",
    "以及",
    "或者",
    "如果",
    "只看",
    "重点",
    "关注",
    "排除",
    "最近",
    "近两周",
    "上周",
    "本周",
    "今天",
    "明天",
}

_VALID_STATUSES = ("active", "blocked", "on_hold")
_VALID_PRIORITIES = ("high", "medium", "low")


_GENERIC_CN_STRIP_RE = re.compile(
    r"(咨询师|倾听师|老师|用户|大师|后台|前台|前端|后端|客户端|服务端|产品|运营|教研|"
    r"竞品调研|竞品|调研|需求|事项|功能|版本|优化|修改|增加|新增|调整|升级|改版|"
    r"跟进|推进|排查|修复|处理|评估|确认|同步|方案|问题|相关|以及|或者)"
)


def extract_search_keywords(
    name: str,
    parent_name: str = "",
    scan_prompt: str = "",
) -> dict[str, list[str]]:
    """Extract focused Feishu search keywords strictly anchored on topic name (never broad parent words)."""
    clean_name = re.sub(r"^【[^】]{1,16}】\s*", "", strip_emoji(name).strip()).strip()
    clean_parent = strip_emoji(parent_name).strip()
    clean_prompt = strip_emoji(scan_prompt).strip()

    search_terms: list[str] = []
    match_terms: list[str] = []
    seen_s: set[str] = set()
    seen_m: set[str] = set()

    def _add_search(tok: str) -> None:
        t = tok.strip()
        low = t.lower()
        if len(t) < 2 or low in _STOPWORDS or low in seen_s:
            return
        seen_s.add(low)
        search_terms.append(t)

    def _add_match(tok: str) -> None:
        t = tok.strip()
        low = t.lower()
        if len(t) < 2 or low in _STOPWORDS or low in seen_m:
            return
        seen_m.add(low)
        match_terms.append(t)

    # 1. Exact topic name first
    if clean_name:
        _add_search(clean_name)
        _add_match(clean_name)

    # 2. Quoted phrases inside title or scan_prompt
    for q in re.findall(r"[「『\"']([^」』\"']{2,30})[」』\"']", f"{clean_name} {clean_prompt}"):
        _add_search(q)
        _add_match(q)

    # 3. Core tokens and stripped Chinese business stems from topic name ONLY
    if clean_name:
        for part in re.split(r"[\s/|｜、,，:：;；()（）\[\]【】+＋&＆]+", clean_name):
            p = part.strip()
            if len(p) < 2:
                continue
            _add_match(p)
            _add_search(p)
            if re.fullmatch(r"[\u4e00-\u9fa5]{3,}", p):
                for stem in _GENERIC_CN_STRIP_RE.sub(" ", p).split():
                    stem = stem.strip()
                    if len(stem) >= 2 and stem.lower() not in _STOPWORDS:
                        _add_match(stem)
                        _add_search(stem)
            m_ver = re.match(r"^([\u4e00-\u9fa5A-Za-z]+)(v\d+(?:\.\d+)?)$", p, re.I)
            if m_ver:
                _add_match(m_ver.group(1))
                _add_match(m_ver.group(2))
                _add_search(m_ver.group(2))

    # 4. Version tag standalone ONLY when this topic itself is a version (no parent_name)
    if not clean_parent:
        for v in re.findall(r"(?i)v\d+(?:\.\d+)+", f"{clean_name} {clean_prompt}"):
            _add_match(v)
            _add_search(v)

    # 5. Positive keywords from scan_prompt (skip exclude directives)
    if clean_prompt:
        for part in re.split(r"[\s/|｜、,，。:：;；()（）\[\]【】]+", clean_prompt):
            p = part.strip()
            if len(p) < 2 or len(p) > 20:
                continue
            if p.startswith(("排除", "不要", "忽略", "剔除", "只看", "重点", "关注")):
                continue
            _add_match(p)
            if len(search_terms) < 4:
                _add_search(p)

    if not search_terms and clean_name:
        search_terms.append(clean_name)
    if not match_terms and clean_name:
        match_terms.append(clean_name)

    return {
        "search_terms": search_terms[:4],
        "match_terms": match_terms[:10],
    }


def _load_scan_cache() -> list[dict[str, Any]]:
    if not CACHE_FILE.exists():
        return []
    try:
        data = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
        entries = data.get("entries") if isinstance(data, dict) else []
        return [e for e in entries if isinstance(e, dict) and e.get("cache_key")]
    except Exception:
        return []


def _get_cached_evidence(cache_key: str) -> dict[str, Any] | None:
    if not cache_key:
        return None
    for entry in _load_scan_cache():
        if entry.get("cache_key") == cache_key:
            return entry
    return None


def _save_cached_evidence(entry: dict[str, Any]) -> None:
    try:
        entries = [e for e in _load_scan_cache() if e.get("cache_key") != entry.get("cache_key")]
        entries.insert(0, entry)
        payload = {"entries": entries[:MAX_CACHE_ENTRIES]}
        CACHE_FILE.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _msg_readable_text(msg: dict[str, Any]) -> str:
    txt = _clean_text_line(str(msg.get("content", "") or ""))
    if txt:
        return txt
    if msg.get("image_keys"):
        return "[图片消息]"
    return ""


def _build_context_around(msg: dict[str, Any], chat_msgs: list[dict[str, Any]]) -> str:
    target_mid = str(msg.get("message_id", "") or "")
    idx = -1
    for i, m in enumerate(chat_msgs):
        if m.get("message_id") == target_mid:
            idx = i
            break
    if idx == -1 or not chat_msgs:
        sender = "我" if msg.get("is_self") else (msg.get("sender_name") or "同事")
        t = str(msg.get("create_time") or "")[-8:-3]
        txt = _msg_readable_text(msg)[:240]
        return f"[HIT] [{t}] {sender}: {txt}"

    start = max(0, idx - 2)
    end = min(len(chat_msgs), idx + 3)
    lines: list[str] = []
    for i in range(start, end):
        cm = chat_msgs[i]
        sender = "我" if cm.get("is_self") else (cm.get("sender_name") or "同事")
        t = str(cm.get("create_time") or "")[-8:-3]
        txt = _msg_readable_text(cm)[:220]
        if not txt:
            continue
        prefix = "[HIT] " if i == idx else ""
        lines.append(f"{prefix}[{t}] {sender}: {txt}")
    return "\n".join(lines)


def collect_topic_feishu_evidence(
    cfg: dict[str, Any],
    search_terms: list[str],
    match_terms: list[str],
    lookback_days: int,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Search Feishu messages, topic-related chats, and drive docs concurrently."""
    now = now or datetime.now(TZ_CN)
    days = max(1, min(60, int(lookback_days or 14)))
    since_dt = now - timedelta(days=days)
    self_open_id = str(cfg.get("user", {}).get("open_id", "") or "").strip()

    warnings: list[str] = []
    raw_search_msgs: list[dict[str, Any]] = []
    candidate_chats: dict[str, dict[str, Any]] = {}
    docs: list[dict[str, Any]] = []

    active_terms = [t for t in search_terms if t][:3]
    chat_terms = active_terms[:2]
    doc_term = active_terms[0] if active_terms else ""

    with ThreadPoolExecutor(max_workers=6) as pool:
        f_msg_searches = [
            (
                kw,
                pool.submit(
                    run_lark,
                    [
                        "im",
                        "+messages-search",
                        "--query",
                        kw,
                        "--start",
                        since_dt.replace(microsecond=0).isoformat(),
                        "--end",
                        now.replace(microsecond=0).isoformat(),
                        "--page-size",
                        "30",
                        "--no-reactions",
                    ],
                    timeout=20,
                ),
            )
            for kw in active_terms
        ]
        f_chat_searches = [
            (
                kw,
                pool.submit(
                    run_lark,
                    ["im", "+chat-search", "--query", kw, "--page-size", "10", "--exclude-muted"],
                    timeout=15,
                ),
            )
            for kw in chat_terms
        ]
        f_doc = (
            pool.submit(
                run_lark,
                ["drive", "+search", "--query", doc_term],
                timeout=15,
            )
            if doc_term
            else None
        )

        for kw, fut in f_msg_searches:
            res = fut.result()
            if isinstance(res, dict) and res.get("ok"):
                data_obj = res.get("data") if isinstance(res.get("data"), dict) else {}
                msgs = data_obj.get("messages")
                if isinstance(msgs, list):
                    for m in msgs:
                        if isinstance(m, dict):
                            raw_search_msgs.append(m)
            else:
                err_obj = res.get("error") if isinstance(res, dict) and isinstance(res.get("error"), dict) else {}
                err_msg = str(err_obj.get("message", "") or "搜索失败")
                warnings.append(f"搜索飞书消息「{kw}」未成功: {err_msg[:80]}")

        for _kw, fut in f_chat_searches:
            res = fut.result()
            if isinstance(res, dict) and res.get("ok"):
                data_obj = res.get("data") if isinstance(res.get("data"), dict) else {}
                chats = data_obj.get("chats")
                if isinstance(chats, list):
                    for ch in chats:
                        if not isinstance(ch, dict):
                            continue
                        cid = str(ch.get("chat_id", "") or "")
                        cname = strip_emoji(str(ch.get("name", "") or ""))
                        if cid and cid not in candidate_chats:
                            candidate_chats[cid] = {"chat_id": cid, "name": cname or cid}

        if f_doc is not None:
            dres = f_doc.result()
            if isinstance(dres, dict) and dres.get("ok"):
                data_obj = dres.get("data") if isinstance(dres.get("data"), dict) else {}
                results = data_obj.get("results")
                if isinstance(results, list):
                    for item in results:
                        if not isinstance(item, dict):
                            continue
                        meta = item.get("result_meta") if isinstance(item.get("result_meta"), dict) else {}
                        url = str(meta.get("url", "") or "").strip()
                        if not url:
                            continue
                        title = re.sub(r"<[^>]+>", "", str(item.get("title_highlighted") or "")).strip()
                        docs.append({"title": strip_emoji(title or url), "url": url})
                        if len(docs) >= 6:
                            break

    # Fetch recent messages from top 3 matched group chats
    selected_chats = list(candidate_chats.values())[:3]
    chat_window_msgs: list[dict[str, Any]] = []
    if selected_chats:
        with ThreadPoolExecutor(max_workers=3) as pool:
            futs = [
                pool.submit(
                    _fetch_chat_window,
                    ch["chat_id"],
                    ch["name"],
                    "topic_chat",
                    since_dt,
                    now,
                    self_open_id,
                    30,
                )
                for ch in selected_chats
            ]
            for fut in as_completed(futs):
                msgs, err = fut.result()
                if err:
                    warnings.append(err[:100])
                else:
                    chat_window_msgs.extend(msgs)

    dedup_msgs: dict[str, dict[str, Any]] = {}
    for rm in raw_search_msgs:
        if rm.get("deleted"):
            continue
        mid = str(rm.get("message_id", "") or "")
        cid = str(rm.get("chat_id", "") or "")
        cname = strip_emoji(str(rm.get("chat_name", "") or "")) or cid or "飞书会话"
        if not mid:
            continue
        norm_m = _normalize_msg(rm, cid, cname, "search", self_open_id)
        dedup_msgs[mid] = norm_m

    for cm in chat_window_msgs:
        mid = str(cm.get("message_id", "") or "")
        if mid and mid not in dedup_msgs:
            dedup_msgs[mid] = cm

    # Filter readable messages and sort chronologically
    all_msgs = [m for m in dedup_msgs.values() if _msg_readable_text(m)]
    all_msgs.sort(key=lambda m: str(m.get("create_time", "") or ""))

    # Keep up to 90 most relevant/recent messages
    if len(all_msgs) > 90:
        scored: list[tuple[int, dict[str, Any]]] = []
        low_terms = [t.lower() for t in match_terms]
        for idx, m in enumerate(all_msgs):
            blob = f"{m.get('chat_name', '')} {_msg_readable_text(m)}".lower()
            hits = sum(1 for lt in low_terms if lt in blob)
            score = hits * 10 + (1 if m.get("channel_type") == "search" else 0)
            scored.append((score, idx, m))  # type: ignore[misc]
        scored.sort(key=lambda x: (x[0], x[1]), reverse=True)  # type: ignore[index]
        picked_ids = {x[2].get("message_id") for x in scored[:90]}  # type: ignore[index]
        all_msgs = [m for m in all_msgs if m.get("message_id") in picked_ids]

    chat_names = {str(m.get("chat_id", "") or m.get("chat_name", "")) for m in all_msgs if m.get("chat_name")}

    return {
        "messages": all_msgs,
        "chats": selected_chats,
        "chat_count": len(chat_names),
        "docs": docs,
        "warnings": warnings,
    }


def _fetch_scan_cloud_context(
    cfg: dict[str, Any],
    target_topic_id: str,
    warnings: list[str],
) -> dict[str, Any]:
    """Fetch active cloud todos (with real UUID ids), topics, parents, llm_config, and logs concurrently."""
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        return {"todos": [], "existing_logs": [], "cloud_llm": None}

    sql_todos = (
        "SELECT id::text AS id, title, category, sub_tag, due_date, prepare, ask_who, topic_id::text AS topic_id "
        "FROM radar_item WHERE section = 'todo' AND done = false "
        "ORDER BY _updated_at DESC LIMIT 200;"
    )
    sql_topics = (
        "SELECT id::text AS id, name FROM radar_topic "
        "WHERE status <> 'suggested' ORDER BY _updated_at DESC LIMIT 200;"
    )
    sql_meta = (
        "SELECT meta_key, core_groups_json FROM radar_meta "
        "WHERE meta_key IN ('topic_parents', 'llm_config');"
    )
    has_valid_topic_id = bool(
        target_topic_id and re.fullmatch(r"[0-9a-fA-F-]{32,36}", target_topic_id)
    )
    sql_logs = (
        "SELECT log_date, content FROM radar_topic_log "
        f"WHERE topic_id = '{target_topic_id}'::uuid "
        "ORDER BY log_date DESC, _created_at DESC LIMIT 15;"
        if has_valid_topic_id
        else ""
    )

    def _run_sql(sql_str: str) -> dict[str, Any]:
        return run_lark(
            ["apps", "+db-execute", "--app-id", app_id, "--environment", "online", "--sql", sql_str, "--yes"],
            cwd=BASE_DIR,
            timeout=25,
        )

    with ThreadPoolExecutor(max_workers=4) as pool:
        fut_todos = pool.submit(_run_sql, sql_todos)
        fut_topics = pool.submit(_run_sql, sql_topics)
        fut_meta = pool.submit(_run_sql, sql_meta)
        fut_logs = pool.submit(_run_sql, sql_logs) if sql_logs else None

        res_todos = fut_todos.result()
        res_topics = fut_topics.result()
        res_meta = fut_meta.result()
        res_logs = fut_logs.result() if fut_logs is not None else None

    if not res_todos.get("ok"):
        warnings.append(f"拉取云端待办失败: {str((res_todos.get('error') or {}).get('message', ''))[:80]}")

    topic_name_raw: dict[str, str] = {}
    for row in (res_topics.get("data") if res_topics.get("ok") else None) or []:
        if not isinstance(row, dict):
            continue
        tid = str(row.get("id", "") or "").strip()
        tname = strip_emoji(str(row.get("name", "") or "")).strip()
        if tid and tname:
            topic_name_raw[tid] = tname

    parent_map: dict[str, str] = {}
    cloud_llm: dict[str, Any] | None = None
    for row in (res_meta.get("data") if res_meta.get("ok") else None) or []:
        if not isinstance(row, dict):
            continue
        mkey = str(row.get("meta_key", "") or "").strip()
        raw = row.get("core_groups_json")
        try:
            parsed = json.loads(raw) if isinstance(raw, str) else raw
        except Exception:
            parsed = None
        if not isinstance(parsed, dict):
            continue
        if mkey == "topic_parents":
            for k, v in parsed.items():
                ck = str(k or "").strip()
                cv = str(v or "").strip()
                if ck and cv and ck != cv:
                    parent_map[ck] = cv
        elif mkey == "llm_config":
            llm_tmp: dict[str, Any] = {}
            for field in ("provider", "api_base", "api_key", "model"):
                val = str(parsed.get(field) or "").strip()
                if val:
                    llm_tmp[field] = val
            if parsed.get("timeout_sec") is not None:
                try:
                    llm_tmp["timeout_sec"] = max(5, min(180, int(parsed["timeout_sec"])))
                except (TypeError, ValueError):
                    pass
            cloud_llm = llm_tmp or None

    topic_path_by_id: dict[str, str] = {}
    for tid, tname in topic_name_raw.items():
        pid = parent_map.get(tid, "")
        pname = topic_name_raw.get(pid, "") if pid and pid != tid else ""
        grand_pid = parent_map.get(pid, "") if pname else ""
        if pname and not (grand_pid and grand_pid in topic_name_raw):
            topic_path_by_id[tid] = f"{pname} / {tname}"
        else:
            topic_path_by_id[tid] = tname

    todos: list[dict[str, Any]] = []
    for row in (res_todos.get("data") if res_todos.get("ok") else None) or []:
        if not isinstance(row, dict):
            continue
        todo_uuid = str(row.get("id", "") or "").strip()
        if not todo_uuid:
            continue
        tid = str(row.get("topic_id", "") or "").strip()
        todos.append(
            {
                "id": todo_uuid,
                "title": strip_emoji(str(row.get("title", "") or "")),
                "category": strip_emoji(str(row.get("category", "") or "")) or "日常协作",
                "sub_tag": strip_emoji(str(row.get("sub_tag", "") or "")) or "常规",
                "due_date": strip_emoji(str(row.get("due_date", "") or "")) or "待定",
                "prepare": strip_emoji(str(row.get("prepare", "") or "")),
                "ask_who": strip_emoji(str(row.get("ask_who", "") or "")),
                "topic_id": tid,
                "current_topic_name": topic_path_by_id.get(tid, ""),
            }
        )

    existing_logs: list[dict[str, Any]] = []
    for row in (res_logs.get("data") if res_logs and res_logs.get("ok") else None) or []:
        if not isinstance(row, dict):
            continue
        existing_logs.append(
            {
                "log_date": str(row.get("log_date", "") or ""),
                "content": strip_emoji(str(row.get("content", "") or "")),
            }
        )

    return {
        "todos": todos,
        "existing_logs": existing_logs,
        "cloud_llm": cloud_llm,
    }


def _resolve_effective_cfg(
    cfg: dict[str, Any],
    warnings: list[str],
    prefetched_cloud_llm: dict[str, Any] | None = None,
) -> dict[str, Any]:
    effective_cfg = dict(cfg)
    local_llm = dict(cfg.get("llm") or {})
    local_provider = str(local_llm.get("provider") or "auto").strip() or "auto"
    has_local_openai_key = bool(
        str(local_llm.get("api_key") or "").strip()
        or os.environ.get("OPENAI_API_KEY", "").strip()
        or os.environ.get("DEEPSEEK_API_KEY", "").strip()
    )
    if not has_local_openai_key and local_provider == "auto":
        cloud_llm = (
            prefetched_cloud_llm
            if prefetched_cloud_llm is not None
            else fetch_cloud_llm_config(cfg, warnings)
        )
        if cloud_llm:
            merged_llm = dict(local_llm)
            cloud_provider = str(cloud_llm.get("provider") or "").strip()
            if cloud_provider:
                merged_llm["provider"] = cloud_provider
            for k in ("api_base", "api_key", "model", "timeout_sec"):
                if cloud_llm.get(k) not in ("", None) and not merged_llm.get(k):
                    merged_llm[k] = cloud_llm[k]
            effective_cfg["llm"] = merged_llm
    return effective_cfg


def _extract_json_dict(raw: str) -> dict[str, Any] | None:
    text = str(raw or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", text, re.IGNORECASE)
    if fenced:
        text = fenced.group(1).strip()
    m = re.search(r"\{[\s\S]*\}", text)
    if not m:
        return None
    try:
        parsed = json.loads(m.group(0))
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def _call_topic_scan_llm(
    prompt: str,
    cfg: dict[str, Any],
    reroll_count: int = 0,
) -> tuple[dict[str, Any] | None, str, str]:
    """Call configured LLM (OpenAI-compatible -> ai-service-llm -> claude_cli)."""
    llm_cfg = cfg.get("llm") if isinstance(cfg.get("llm"), dict) else {}
    provider = str(llm_cfg.get("provider") or "auto").strip().lower()
    if provider == "rule":
        return None, "rule", ""

    temperature = 0.35 if reroll_count > 0 else 0.15
    errs: list[str] = []

    if provider in ("auto", "openai_compatible"):
        resolved = resolve_openai_compatible_config(cfg)
        api_key = resolved["api_key"]
        endpoint = normalize_chat_completions_url(resolved["api_base"])
        model = resolved["model"] or "gpt-4o-mini"
        timeout_sec = max(15, int(resolved["timeout_sec"]))
        if api_key and endpoint.startswith(("http://", "https://")):
            body = json.dumps(
                {
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": temperature,
                },
                ensure_ascii=False,
            ).encode("utf-8")
            req = urllib.request.Request(
                endpoint,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {api_key}",
                    "User-Agent": "OffworkRadar/1.0",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    choices = data.get("choices") or []
                    content = (
                        str((choices[0].get("message") or {}).get("content") or "") if choices else ""
                    )
                    parsed = _extract_json_dict(content)
                    if parsed:
                        return parsed, f"openai:{model}", ""
                    errs.append(f"OpenAI 兼容接口（{model}）返回缺少有效 JSON")
            except Exception as exc:
                errs.append(f"OpenAI 兼容接口失败: {_sanitize_error(exc, api_key)}")

    if provider == "auto":
        ai_key = _load_ai_service_key()
        gw_url = normalize_chat_completions_url(
            str(llm_cfg.get("gateway_url") or os.environ.get("LLM_GATEWAY_URL", "") or "")
        )
        if ai_key and gw_url:
            model = str(llm_cfg.get("gateway_model") or "deepseek-flash")
            body = json.dumps(
                {
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "stream": False,
                    "thinking": {"type": "disabled"},
                },
                ensure_ascii=False,
            ).encode("utf-8")
            req = urllib.request.Request(
                gw_url,
                data=body,
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {ai_key}"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=45) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    content = data["choices"][0]["message"]["content"]
                    parsed = _extract_json_dict(content)
                    if parsed:
                        return parsed, f"gateway:{model}", ""
            except Exception as exc:
                errs.append(f"网关失败: {str(exc).replace(ai_key, '***')[:120]}")

    if provider in ("auto", "claude_cli"):
        exe = shutil.which("claude.cmd") or shutil.which("claude")
        if exe:
            try:
                proc = subprocess.Popen(
                    [exe, "-p", "--model", "haiku", "--output-format", "text"],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    shell=False,
                    **no_window_kwargs(),
                )
                stdout, _stderr = proc.communicate(input=prompt, timeout=60)
                if proc.returncode == 0:
                    parsed = _extract_json_dict(stdout or "")
                    if parsed:
                        return parsed, "claude_cli:haiku", ""
            except Exception as exc:
                errs.append(f"claude_cli 失败: {str(exc)[:100]}")

    return None, "rule", "; ".join(errs)


def _build_topic_scan_prompt(
    req: dict[str, Any],
    match_terms: list[str],
    messages: list[dict[str, Any]],
    docs: list[dict[str, Any]],
    todos: list[dict[str, Any]],
    existing_logs: list[dict[str, Any]],
    now: datetime,
) -> str:
    reroll_count = int(req.get("rerollCount") or 0)
    compact_msgs = [
        {
            "chat": str(m.get("chat_name", "") or ""),
            "sender": "我" if m.get("is_self") else str(m.get("sender_name", "") or ""),
            "time": str(m.get("create_time", "") or ""),
            "text": _msg_readable_text(m)[:260],
            "url": str(m.get("app_link", "") or ""),
        }
        for m in messages[-85:]
    ]
    compact_todos = [
        {
            "todo_id": str(t.get("id", "") or ""),
            "title": str(t.get("title", "") or ""),
            "category": str(t.get("category", "") or ""),
            "sub_tag": str(t.get("sub_tag", "") or ""),
            "due_date": str(t.get("due_date", "") or ""),
            "prepare": str(t.get("prepare", "") or "")[:120],
            "ask_who": str(t.get("ask_who", "") or "")[:80],
            "current_topic": str(t.get("current_topic_name", "") or ""),
        }
        for t in todos[:120]
    ]
    compact_logs = [
        {"date": str(lg.get("log_date", "")), "content": str(lg.get("content", ""))[:160]}
        for lg in existing_logs[:15]
    ]

    payload = {
        "today": now.strftime("%Y-%m-%d (%A)"),
        "topic_name": str(req.get("name", "") or ""),
        "category": str(req.get("category", "") or "版本迭代"),
        "parent_name": str(req.get("parentName", "") or ""),
        "scan_prompt": str(req.get("scanPrompt", "") or ""),
        "keywords": match_terms,
        "reroll_count": reroll_count,
        "existing_topic_logs": compact_logs,
        "related_docs": docs[:6],
        "feishu_messages": compact_msgs,
        "board_todos": compact_todos,
    }

    reroll_note = (
        f"注意：当前是用户第 {reroll_count} 次重 Roll 提炼，请特别结合 scan_prompt 重新梳理重点与颗粒度，避免简单重复上一版措辞。\n"
        if reroll_count > 0
        else ""
    )

    return (
        "你是产品/研发项目管理助理。用户正在创建或更新一个追踪事项，希望从给定的飞书聊天记录 feishu_messages、相关文档 related_docs 和现有待办 board_todos 中，精准整理出该事项的「基本信息建议」、「按天进展时间线」、「需关联的已有待办」和「飞书里遗漏的新待办」。\n"
        "严格要求：\n"
        "1. 绝对禁止输出任何 Emoji 表情符号，全部使用纯中文和标准标点。\n"
        "2. 仅输出合法 JSON，不要包含 Markdown 代码块或多余文字。\n"
        "3. 用户填写的 scan_prompt（扫描要求）优先级最高：若指定了关注重点、角色或排除项，必须严格遵守；无关噪声（纯打包播报、其他无关需求闲聊）不要混入。若存在 parent_name（例如父事项是版本「产品 V5.7」、当前事项是具体子需求「咨询师派单」），必须只保留与当前具体子需求 topic_name 直接相关的飞书讨论和待办，严禁把同版本下的其他无关需求（如审核、表单、星盘、投放等）混入。\n"
        "4. proposed_logs 按日期提炼有价值的进展或结论，尽量带上命中的 source_label 和 source_url；若 existing_topic_logs 中已记录完全相同的进展，请勿重复。\n"
        "5. matched_todos 必须且只能从输入 board_todos 的 todo_id 中挑选确实与本事项（或 scan_prompt）相关的待办，禁止捏造 todo_id。\n"
        "6. new_todos 仅提取飞书中明确需要本人后续跟进、且在 board_todos 中尚未存在的动作（若已当场聊完闭环则不要生成待办）。\n"
        "7. 可读性排版规范（必须严格遵守）：拒绝一大坨不分行的长段文字！在 suggested_summary、proposed_logs[].content 以及 new_todos[].prepare 中，只要包含 2 个以上要点或“结论 + 卡点/下一步”，必须使用简短句子，并用 \\n 换行分段搭配「- 要点」列表展示（每行尽量控制在 25-35 字内，小节之间可空一行 \\n\\n）。例如：\"已完成方案对齐：\\n- 派单权重按能力模型动态调整\\n- 后台新增开关控制\\n\\n待确认：\\n- 研发排期与提测时间\"。\n"
        + reroll_note
        + "8. 禁止将事项建议为已完结（done），已完结状态只能由用户手动修改；返回 JSON 结构：\n"
        '{"suggested_summary":"用简短句子或分段列表概括当前整体阶段与关键卡点",'
        '"suggested_status":"active|blocked|on_hold",'
        '"suggested_lead_owner":"主要负责人姓名（无则空）",'
        '"suggested_contacts":[{"role":"前端|后端|教研|UI|产品|投放|其他","name":"姓名"}],'
        '"proposed_logs":[{"log_date":"YYYY-MM-DD","content":"多分段换行+短句列表描述当日进展与结论","source_label":"群/私聊名","source_url":""}],'
        '"matched_todos":[{"todo_id":"来自board_todos","reason":"关联原因"}],'
        '"new_todos":[{"title":"待办标题","category":"版本迭代","sub_tag":"短标签","priority":"high|medium|low","due_date":"YYYY-MM-DD或待定","prepare":"短句或分点列表","ask_who":"需沟通","source_label":"","source_url":""}]}\n\n'
        f"输入数据：\n{json.dumps(payload, ensure_ascii=False)}"
    )


def _rule_fallback_preview(
    req: dict[str, Any],
    match_terms: list[str],
    messages: list[dict[str, Any]],
    todos: list[dict[str, Any]],
    now: datetime,
) -> dict[str, Any]:
    low_terms = [t.lower() for t in match_terms if t]
    proposed_logs: list[dict[str, Any]] = []
    seen_log_txt: set[str] = set()

    # Build message index per chat for source_context
    by_chat: dict[str, list[dict[str, Any]]] = {}
    for m in messages:
        cid = str(m.get("chat_id", "") or "")
        by_chat.setdefault(cid, []).append(m)

    for m in reversed(messages):
        txt = _msg_readable_text(m)
        if not txt or txt == "[图片消息]" or len(txt) < 6:
            continue
        blob = f"{m.get('chat_name', '')} {txt}".lower()
        if low_terms and not any(lt in blob for lt in low_terms):
            continue
        norm_key = re.sub(r"\s+", "", txt[:40])
        if norm_key in seen_log_txt:
            continue
        seen_log_txt.add(norm_key)
        dt = parse_dt(m.get("create_time"))
        ldate = dt.strftime("%Y-%m-%d") if dt else now.strftime("%Y-%m-%d")
        sender = "我" if m.get("is_self") else (m.get("sender_name") or "同事")
        cname = str(m.get("chat_name", "") or "飞书消息")
        proposed_logs.append(
            {
                "log_date": ldate,
                "content": f"{sender}：{strip_emoji(txt)[:180]}",
                "source_label": cname,
                "source_url": str(m.get("app_link", "") or ""),
                "source_context": _build_context_around(m, by_chat.get(str(m.get("chat_id", "")), [])),
            }
        )
        if len(proposed_logs) >= 12:
            break

    proposed_logs.reverse()

    matched_todos: list[dict[str, Any]] = []
    for td in todos:
        hay = (
            f"{td.get('title', '')} {td.get('sub_tag', '')} "
            f"{td.get('prepare', '')} {td.get('ask_who', '')} {td.get('category', '')}"
        ).lower()
        hits = [t for t in match_terms if t.lower() in hay]
        if hits:
            matched_todos.append(
                {
                    "todo_id": td["id"],
                    "reason": f"命中关键词：{'、'.join(hits[:3])}",
                }
            )
            if len(matched_todos) >= 20:
                break

    summary_parts: list[str] = []
    if proposed_logs:
        summary_parts.append(f"近 {req.get('lookbackDays', 14)} 天共检索到 {len(proposed_logs)} 条相关讨论")
    if matched_todos:
        summary_parts.append(f"看板已有 {len(matched_todos)} 项关联待办")
    return {
        "suggested_summary": "；".join(summary_parts) + "。" if summary_parts else "",
        "suggested_status": "active",
        "suggested_lead_owner": "",
        "suggested_contacts": [],
        "proposed_logs": proposed_logs,
        "matched_todos": matched_todos,
        "new_todos": [],
    }


def _finalize_preview(
    raw: dict[str, Any],
    cache_key: str,
    engine: str,
    keywords: list[str],
    messages: list[dict[str, Any]],
    chat_count: int,
    todos: list[dict[str, Any]],
    req: dict[str, Any],
    warnings: list[str],
    now: datetime,
) -> dict[str, Any]:
    today_str = now.strftime("%Y-%m-%d")
    by_chat: dict[str, list[dict[str, Any]]] = {}
    by_url: dict[str, dict[str, Any]] = {}
    for m in messages:
        cid = str(m.get("chat_id", "") or "")
        by_chat.setdefault(cid, []).append(m)
        u = str(m.get("app_link", "") or "").strip()
        if u:
            by_url[u] = m

    def _find_context(source_url: str, fallback_text: str) -> tuple[str, str]:
        if source_url and source_url in by_url:
            m = by_url[source_url]
            return str(m.get("chat_name", "") or ""), _build_context_around(
                m, by_chat.get(str(m.get("chat_id", "")), [])
            )
        # Fuzzy lookup in messages if source_url omitted
        snippet = re.sub(r"\s+", "", fallback_text)[:12]
        if snippet:
            for m in messages:
                if snippet in re.sub(r"\s+", "", _msg_readable_text(m)):
                    return str(m.get("chat_name", "") or ""), _build_context_around(
                        m, by_chat.get(str(m.get("chat_id", "")), [])
                    )
        return "", ""

    proposed_logs: list[dict[str, Any]] = []
    for idx, lg in enumerate(raw.get("proposed_logs") or []):
        if not isinstance(lg, dict):
            continue
        content = strip_emoji(str(lg.get("content", "") or "")).strip()[:1500]
        if not content:
            continue
        ldate = str(lg.get("log_date", "") or "").strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", ldate):
            ldate = today_str
        surl = str(lg.get("source_url", "") or "").strip()[:1000]
        slabel = strip_emoji(str(lg.get("source_label", "") or "")).strip()[:160]
        sctx = strip_emoji(str(lg.get("source_context", "") or "")).strip()[:3500]
        if not sctx:
            auto_lbl, auto_ctx = _find_context(surl, content)
            if auto_ctx:
                sctx = auto_ctx
            if not slabel and auto_lbl:
                slabel = auto_lbl
        proposed_logs.append(
            {
                "id": f"plog_{idx + 1}",
                "logDate": ldate,
                "content": content,
                "sourceLabel": slabel or "飞书检索",
                "sourceUrl": surl,
                "sourceContext": sctx,
            }
        )
        if len(proposed_logs) >= 20:
            break

    todo_by_id = {str(t["id"]): t for t in todos if t.get("id")}
    matched_todos: list[dict[str, Any]] = []
    seen_tids: set[str] = set()
    for mt in raw.get("matched_todos") or []:
        if not isinstance(mt, dict):
            continue
        tid = str(mt.get("todo_id", "") or "").strip()
        t_obj = todo_by_id.get(tid)
        if not t_obj or tid in seen_tids:
            continue
        seen_tids.add(tid)
        matched_todos.append(
            {
                "todoId": tid,
                "title": strip_emoji(str(t_obj.get("title", "") or "")),
                "category": strip_emoji(str(t_obj.get("category", "") or "日常协作")),
                "dueDate": strip_emoji(str(t_obj.get("due_date", "") or "待定")),
                "currentTopicId": str(t_obj.get("topic_id") or "") or None,
                "currentTopicName": strip_emoji(str(t_obj.get("current_topic_name", "") or "")),
                "reason": strip_emoji(str(mt.get("reason", "") or "语义匹配")).strip()[:200],
            }
        )
        if len(matched_todos) >= 25:
            break

    default_cat = strip_emoji(str(req.get("category", "") or "版本迭代")).strip() or "版本迭代"
    default_sub = strip_emoji(str(req.get("name", "") or "")).strip()[:24] or "常规"
    new_todos: list[dict[str, Any]] = []
    for idx, nt in enumerate(raw.get("new_todos") or []):
        if not isinstance(nt, dict):
            continue
        title = strip_emoji(str(nt.get("title", "") or "")).strip()[:400]
        if not title:
            continue
        prio = str(nt.get("priority", "medium") or "medium").lower()
        if prio not in _VALID_PRIORITIES:
            prio = "medium"
        surl = str(nt.get("source_url", "") or "").strip()[:1000]
        slabel = strip_emoji(str(nt.get("source_label", "") or "")).strip()[:160]
        sctx = strip_emoji(str(nt.get("source_context", "") or "")).strip()[:3500]
        if not sctx:
            auto_lbl, auto_ctx = _find_context(surl, title)
            if auto_ctx:
                sctx = auto_ctx
            if not slabel and auto_lbl:
                slabel = auto_lbl
        new_todos.append(
            {
                "id": f"ntodo_{idx + 1}",
                "title": title,
                "category": strip_emoji(str(nt.get("category", "") or default_cat))[:64] or default_cat,
                "subTag": strip_emoji(str(nt.get("sub_tag", "") or default_sub))[:64] or default_sub,
                "priority": prio,
                "dueDate": strip_emoji(str(nt.get("due_date", "") or "待定"))[:32] or "待定",
                "prepare": strip_emoji(str(nt.get("prepare", "") or ""))[:300],
                "askWho": strip_emoji(str(nt.get("ask_who", "") or ""))[:200],
                "sourceLabel": slabel or "飞书检索",
                "sourceUrl": surl,
                "sourceContext": sctx,
            }
        )
        if len(new_todos) >= 15:
            break

    raw_status = str(raw.get("suggested_status", "active") or "active")
    suggested_status = raw_status if raw_status in _VALID_STATUSES else "active"

    contacts: list[dict[str, str]] = []
    seen_c: set[str] = set()
    for c in raw.get("suggested_contacts") or []:
        if not isinstance(c, dict):
            continue
        role = strip_emoji(str(c.get("role", "") or "")).strip()[:32] or "其他"
        cname = strip_emoji(str(c.get("name", "") or "")).strip()[:64]
        if not cname or f"{role}|{cname}" in seen_c:
            continue
        seen_c.add(f"{role}|{cname}")
        contacts.append({"role": role, "name": cname})
        if len(contacts) >= 15:
            break

    return {
        "cacheKey": cache_key,
        "engine": engine,
        "keywords": keywords[:10],
        "feishuScannedCount": len(messages),
        "feishuChatCount": int(chat_count),
        "todosScannedCount": len(todos),
        "suggestedSummary": strip_emoji(str(raw.get("suggested_summary", "") or "")).strip()[:900],
        "suggestedStatus": suggested_status,
        "suggestedLeadOwner": strip_emoji(str(raw.get("suggested_lead_owner", "") or "")).strip()[:120],
        "suggestedContacts": contacts,
        "proposedLogs": proposed_logs,
        "matchedTodos": matched_todos,
        "newTodos": new_todos,
        "warnings": [strip_emoji(w)[:200] for w in warnings[:8]],
    }


def run_topic_scan(req: dict[str, Any], cfg: dict[str, Any]) -> dict[str, Any]:
    """Execute one targeted Feishu + Todo scan for a topic, supporting fast cache re-roll."""
    now = datetime.now(TZ_CN)
    name = strip_emoji(str(req.get("name", "") or "")).strip()
    parent_name = strip_emoji(str(req.get("parentName", "") or "")).strip()
    scan_prompt = strip_emoji(str(req.get("scanPrompt", "") or "")).strip()
    lookback_days = max(1, min(60, int(req.get("lookbackDays") or 14)))
    reuse_cache_key = str(req.get("reuseCacheKey", "") or "").strip()
    reroll_count = max(0, int(req.get("rerollCount") or 0))
    target_topic_id = str(req.get("topicId") or "").strip()

    kw_info = extract_search_keywords(name, parent_name, scan_prompt)
    search_terms = kw_info["search_terms"]
    match_terms = kw_info["match_terms"]
    warnings: list[str] = []

    cached = _get_cached_evidence(reuse_cache_key) if reuse_cache_key else None
    if cached is not None:
        cache_key = reuse_cache_key
        messages = list(cached.get("messages") or [])
        docs = list(cached.get("docs") or [])
        chat_count = int(cached.get("chat_count") or 0)
        warnings.extend(list(cached.get("warnings") or []))
        cloud_ctx = _fetch_scan_cloud_context(cfg, target_topic_id, warnings)
    else:
        ev_warnings: list[str] = []
        cloud_warnings: list[str] = []
        with ThreadPoolExecutor(max_workers=2) as top_pool:
            fut_ev = top_pool.submit(
                collect_topic_feishu_evidence,
                cfg,
                search_terms,
                match_terms,
                lookback_days,
                now,
            )
            fut_cloud = top_pool.submit(
                _fetch_scan_cloud_context,
                cfg,
                target_topic_id,
                cloud_warnings,
            )
            ev = fut_ev.result()
            cloud_ctx = fut_cloud.result()

        messages = ev["messages"]
        docs = ev["docs"]
        chat_count = ev["chat_count"]
        ev_warnings = list(ev["warnings"])
        warnings.extend(ev_warnings)
        warnings.extend(cloud_warnings)
        raw_sig = f"{name}|{parent_name}|{lookback_days}|{now.isoformat()}"
        cache_key = "tc_" + hashlib.sha1(raw_sig.encode("utf-8")).hexdigest()[:12]
        _save_cached_evidence(
            {
                "cache_key": cache_key,
                "created_at": now.isoformat(),
                "name": name,
                "lookback_days": lookback_days,
                "keywords": match_terms,
                "messages": messages,
                "docs": docs,
                "chat_count": chat_count,
                "warnings": ev_warnings,
            }
        )

    todos: list[dict[str, Any]] = cloud_ctx["todos"]
    existing_logs: list[dict[str, Any]] = cloud_ctx["existing_logs"]
    effective_cfg = _resolve_effective_cfg(
        cfg,
        warnings,
        prefetched_cloud_llm=cloud_ctx.get("cloud_llm"),
    )
    prompt = _build_topic_scan_prompt(
        req=req,
        match_terms=match_terms,
        messages=messages,
        docs=docs,
        todos=todos,
        existing_logs=existing_logs,
        now=now,
    )

    llm_raw, engine, llm_err = _call_topic_scan_llm(prompt, effective_cfg, reroll_count=reroll_count)
    if llm_raw is None:
        if llm_err:
            warnings.append(f"大模型调用失败，已切换关键词规则提炼：{llm_err[:120]}")
        llm_raw = _rule_fallback_preview(req, match_terms, messages, todos, now)
        engine = "rule"

    return _finalize_preview(
        raw=llm_raw,
        cache_key=cache_key,
        engine=engine,
        keywords=match_terms,
        messages=messages,
        chat_count=chat_count,
        todos=todos,
        req=req,
        warnings=warnings,
        now=now,
    )
