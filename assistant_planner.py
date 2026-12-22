"""Local AI Workbench planner with direct Feishu search bridge for the sync daemon."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
import os
import re
import shutil
import subprocess
import time
from typing import Any, Callable
import urllib.request

from analyzer import (
    _load_ai_service_key,
    _sanitize_error,
    normalize_chat_completions_url,
    resolve_openai_compatible_config,
    strip_emoji,
)
from assistant_feishu import run_assistant_feishu_search
from collector import TZ_CN
from lark_client import BASE_DIR, no_window_kwargs, run_lark

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_VALID_PRIORITIES = ("high", "medium", "low")
_VALID_SECTIONS = ("standup", "todo")
_VALID_OP_TYPES = ("create_item", "update_item", "create_topic", "update_topic", "add_topic_log")
_DEFAULT_CATEGORIES = ["版本迭代", "2027规划", "马甲包与审核", "数据复盘", "日常协作"]


def _clean_uuid(val: Any) -> str | None:
    if not isinstance(val, str):
        return None
    s = val.strip()
    return s if _UUID_RE.match(s) else None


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


def _query_rows(app_id: str, sql: str, timeout: int = 30) -> list[dict[str, Any]]:
    res = run_lark(
        [
            "apps",
            "+db-execute",
            "--app-id",
            app_id,
            "--environment",
            "online",
            "--sql",
            sql,
            "--yes",
        ],
        cwd=BASE_DIR,
        timeout=timeout,
    )
    if not isinstance(res, dict) or not res.get("ok"):
        return []
    data = res.get("data")
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    return []


def _fetch_board_context(app_id: str) -> dict[str, Any]:
    sql_items = (
        "SELECT id, section, title, category, sub_tag, priority, due_date, ask_who, prepare, "
        "topic_id, on_hold FROM radar_item WHERE done = false "
        "ORDER BY _created_at DESC LIMIT 220;"
    )
    sql_topics = (
        "SELECT id, name, category, status, lead_owner, contacts_json, summary "
        "FROM radar_topic WHERE status <> 'suggested' "
        "ORDER BY last_activity_date DESC, _created_at DESC LIMIT 200;"
    )
    sql_logs = (
        "SELECT topic_id, log_date, content FROM radar_topic_log "
        "ORDER BY log_date DESC, _created_at DESC LIMIT 450;"
    )
    sql_meta = (
        "SELECT meta_key, core_groups_json FROM radar_meta "
        "WHERE meta_key IN ('categories', 'topic_parents', 'pinned_ids', 'llm_config');"
    )

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_items = pool.submit(_query_rows, app_id, sql_items)
        f_topics = pool.submit(_query_rows, app_id, sql_topics)
        f_logs = pool.submit(_query_rows, app_id, sql_logs)
        f_meta = pool.submit(_query_rows, app_id, sql_meta)
        item_rows = f_items.result()
        topic_rows = f_topics.result()
        log_rows = f_logs.result()
        meta_rows = f_meta.result()

    meta_map: dict[str, Any] = {}
    for mr in meta_rows:
        mkey = str(mr.get("meta_key") or "").strip()
        raw = mr.get("core_groups_json")
        if not mkey or not isinstance(raw, str) or not raw.strip():
            continue
        try:
            meta_map[mkey] = json.loads(raw)
        except Exception:
            continue

    categories_raw = meta_map.get("categories")
    categories = (
        [str(c).strip() for c in categories_raw if isinstance(c, str) and c.strip()]
        if isinstance(categories_raw, list) and categories_raw
        else list(_DEFAULT_CATEGORIES)
    )
    topic_parents_raw = meta_map.get("topic_parents")
    topic_parents: dict[str, str] = {}
    if isinstance(topic_parents_raw, dict):
        for k, v in topic_parents_raw.items():
            if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip() and k.strip() != v.strip():
                topic_parents[k.strip()] = v.strip()

    pinned_raw = meta_map.get("pinned_ids")
    pinned_item_ids: set[str] = set()
    if isinstance(pinned_raw, dict) and isinstance(pinned_raw.get("itemIds"), list):
        pinned_item_ids = {str(x).strip() for x in pinned_raw["itemIds"] if isinstance(x, str) and x.strip()}

    cloud_llm = meta_map.get("llm_config") if isinstance(meta_map.get("llm_config"), dict) else None

    topic_name_by_id: dict[str, str] = {}
    formal_topic_ids: set[str] = set()
    for tr in topic_rows:
        tid = str(tr.get("id") or "").strip()
        if not tid:
            continue
        formal_topic_ids.add(tid)
        topic_name_by_id[tid] = strip_emoji(str(tr.get("name") or ""))

    logs_by_topic: dict[str, list[dict[str, str]]] = {}
    for lr in log_rows:
        tid = str(lr.get("topic_id") or "").strip()
        if not tid:
            continue
        bucket = logs_by_topic.setdefault(tid, [])
        if len(bucket) >= 3:
            continue
        bucket.append(
            {
                "logDate": str(lr.get("log_date") or "")[:10],
                "content": strip_emoji(str(lr.get("content") or ""))[:180],
            }
        )

    topic_context: list[dict[str, Any]] = []
    for tr in topic_rows:
        tid = str(tr.get("id") or "").strip()
        if not tid:
            continue
        pid = topic_parents.get(tid)
        if pid not in formal_topic_ids or pid == tid:
            pid = None
        contacts: list[dict[str, str]] = []
        raw_contacts = tr.get("contacts_json")
        if isinstance(raw_contacts, str) and raw_contacts.strip():
            try:
                parsed_c = json.loads(raw_contacts)
                if isinstance(parsed_c, list):
                    for c in parsed_c[:20]:
                        if isinstance(c, dict) and c.get("role") and c.get("name"):
                            contacts.append(
                                {
                                    "role": strip_emoji(str(c["role"]))[:32],
                                    "name": strip_emoji(str(c["name"]))[:64],
                                }
                            )
            except Exception:
                pass
        topic_context.append(
            {
                "id": tid,
                "name": topic_name_by_id.get(tid, ""),
                "parentId": pid,
                "parentName": topic_name_by_id.get(pid, "") if pid else "",
                "category": strip_emoji(str(tr.get("category") or "")),
                "status": str(tr.get("status") or "active"),
                "leadOwner": strip_emoji(str(tr.get("lead_owner") or "")),
                "contacts": contacts,
                "summary": strip_emoji(str(tr.get("summary") or ""))[:220],
                "recentLogs": logs_by_topic.get(tid, []),
            }
        )

    standup_items: list[dict[str, Any]] = []
    todo_items: list[dict[str, Any]] = []
    valid_item_ids: set[str] = set()
    for ir in item_rows:
        iid = str(ir.get("id") or "").strip()
        if not iid:
            continue
        valid_item_ids.add(iid)
        sec = str(ir.get("section") or "todo").strip()
        tid = str(ir.get("topic_id") or "").strip() or None
        if sec == "standup":
            if len(standup_items) < 35:
                standup_items.append(
                    {
                        "id": iid,
                        "title": strip_emoji(str(ir.get("title") or "")),
                        "category": strip_emoji(str(ir.get("category") or "")),
                        "subTag": strip_emoji(str(ir.get("sub_tag") or "")),
                        "priority": str(ir.get("priority") or "medium"),
                        "dueDate": strip_emoji(str(ir.get("due_date") or "待定")),
                        "askWho": strip_emoji(str(ir.get("ask_who") or "")),
                        "prepare": strip_emoji(str(ir.get("prepare") or "")),
                        "topicId": tid,
                    }
                )
        else:
            if len(todo_items) < 120:
                todo_items.append(
                    {
                        "id": iid,
                        "title": strip_emoji(str(ir.get("title") or "")),
                        "category": strip_emoji(str(ir.get("category") or "")),
                        "subTag": strip_emoji(str(ir.get("sub_tag") or "")),
                        "priority": str(ir.get("priority") or "medium"),
                        "dueDate": strip_emoji(str(ir.get("due_date") or "待定")),
                        "askWho": strip_emoji(str(ir.get("ask_who") or "")),
                        "prepare": strip_emoji(str(ir.get("prepare") or "")),
                        "onHold": bool(ir.get("on_hold")),
                        "pinned": iid in pinned_item_ids,
                        "topicId": tid,
                        "topicName": topic_name_by_id.get(tid, "") if tid else "",
                    }
                )

    return {
        "categories": categories,
        "standup": standup_items,
        "todos": todo_items,
        "topics": topic_context,
        "valid_item_ids": valid_item_ids,
        "valid_topic_ids": formal_topic_ids,
        "cloud_llm": cloud_llm,
    }


def _merge_effective_cfg(cfg: dict[str, Any], cloud_llm: dict[str, Any] | None) -> dict[str, Any]:
    effective_cfg = dict(cfg)
    local_llm = dict(cfg.get("llm") or {})
    local_provider = str(local_llm.get("provider") or "auto").strip() or "auto"
    has_local_openai_key = bool(
        str(local_llm.get("api_key") or "").strip()
        or os.environ.get("OPENAI_API_KEY", "").strip()
        or os.environ.get("DEEPSEEK_API_KEY", "").strip()
    )
    if not has_local_openai_key and local_provider == "auto" and isinstance(cloud_llm, dict):
        merged_llm = dict(local_llm)
        cloud_provider = str(cloud_llm.get("provider") or "").strip()
        if cloud_provider:
            merged_llm["provider"] = cloud_provider
        for k in ("api_base", "api_key", "model", "timeout_sec"):
            if cloud_llm.get(k) not in ("", None) and not merged_llm.get(k):
                merged_llm[k] = cloud_llm[k]
        effective_cfg["llm"] = merged_llm
    return effective_cfg


def _build_system_prompt() -> str:
    return (
        "你是用户的「早会与待办看板 AI 工作台助手」。你只能通过输出合法 JSON 来回答问题、触发飞书操作，或生成可供用户勾选确认的看板变更提案。\n"
        "核心铁律：\n"
        "1. 绝对禁止输出任何 Emoji；禁止输出 Markdown 代码块标记以外的多余文本，只返回一个完整合法 JSON 对象。\n"
        "2. 回复与内容必须使用简体中文，语言精炼，多要点时用短句子配「- 要点」换行列表（每行 25-35 字内）。\n"
        "3. 硬性安全护栏：\n"
        "   - 禁止删除任何待办或事项；\n"
        '   - 禁止将任何事项的 status 设为 "done"（已完结只能由用户手动切换；事项 status 仅允许 "active"|"blocked"|"on_hold"）；\n'
        "   - 更新既有待办/事项时，item_id / topic_id 必须严格来自输入 standup / todos / topics 的真实 UUID，绝不可编造。\n"
        "4. 飞书协同判断与去重规则：\n"
        '   - 如果用户明确要求“同步飞书 / 拉取最新飞书全量消息”，令 feishu_action={"type":"full_sync","reason":"..."} 且 operations=[]。\n'
        "   - 只要用户说“拉一下 / 拉取 / 搜一下 / 查一下 / 翻一下 / 看看”某个主题、某人或某群的相关信息（例如“拉一下某主题相关”“查最近7天我和某位同事聊了什么”“翻一下飞书里关于某事的讨论”），"
        "即使当前看板 standup / todos 里已有部分相关条目，只要 has_feishu_context 为 false，"
        '就必须先令 feishu_action={"type":"search_feishu","queries":["核心业务词"],"person_name":"人名或空","chat_name":"群名或空","lookback_days":14,"reason":"..."} 且 operations=[]，严禁跳过飞书检索直接作答。\n'
        "   - 如果 has_feishu_context 为 true，严禁再触发 feishu_action（必须置为 null），请直接结合 feishu_context 与现有看板生成最终答复与 operations。\n"
        "   - 生成 operations 时，若 todos 中已有同主题未完成待办，优先使用 update_item 将其关联到目标事项（填 topic_id 或 topic_ref_name），不要重复 create_item 相同内容；仅针对飞书新发现的动作使用 create_item。\n"
        "   - 如果用户只是查询看板现状、新增/修改/挂起/归类待办或拆分事项（且未要求去飞书拉取/搜索），feishu_action 置为 null。\n"
        "5. 返回 JSON 结构：\n"
        "{\n"
        '  "reply": "给用户的中文答复，简要说明结论或本批变更思路",\n'
        '  "feishu_action": null 或 {"type":"full_sync","reason":"..."} 或 {"type":"search_feishu","queries":[],"person_name":"","chat_name":"","lookback_days":7,"reason":"..."},\n'
        '  "operations": [\n'
        "    {\n"
        '      "type": "create_item"|"update_item"|"create_topic"|"update_topic"|"add_topic_log",\n'
        '      "summary": "1句话清晰描述这条改动，用于给用户预览勾选",\n'
        '      // create_item: section("todo"|"standup"), title, category, sub_tag, priority("high"|"medium"|"low"), due_date, prepare, ask_who, topic_id(可空), topic_ref_name(要关联的新建或已有事项名), source_label, source_url\n'
        "      // update_item: item_id(必填真实id), title, category, sub_tag, priority, due_date, prepare, ask_who, topic_id, topic_ref_name, on_hold(boolean), done(boolean), pinned(boolean) — 仅填需要修改的字段\n"
        '      // create_topic: name, category, parent_id(可空), parent_ref_name(父事项名), status("active"|"blocked"|"on_hold"), topic_summary, lead_owner, contacts([{"role":"前端|后端|教研|UI|产品|投放|其他","name":"姓名"}])\n'
        '      // update_topic: topic_id(必填真实id), name, category, parent_id, parent_ref_name, status("active"|"blocked"|"on_hold"), topic_summary, lead_owner, contacts — 仅填需要修改的字段\n'
        '      // add_topic_log: topic_id(或 topic_ref_name), log_date("YYYY-MM-DD"), content, source_label, source_url\n'
        "    }\n"
        "  ]\n"
        "}"
    )


def _call_chat_llm(messages: list[dict[str, str]], cfg: dict[str, Any]) -> tuple[str, str, str]:
    """Call local LLM chain with multi-turn messages: OpenAI-compatible -> ai-service-llm -> claude CLI."""
    llm_cfg = cfg.get("llm") if isinstance(cfg.get("llm"), dict) else {}
    provider = str(llm_cfg.get("provider") or "auto").strip().lower()
    if provider == "rule":
        return "", "rule", "当前模型模式设为仅规则提取，无法执行 AI 工作台规划"

    errs: list[str] = []

    if provider in ("auto", "openai_compatible"):
        resolved = resolve_openai_compatible_config(cfg)
        api_key = resolved["api_key"]
        endpoint = normalize_chat_completions_url(resolved["api_base"])
        model = resolved["model"] or "gpt-4o-mini"
        timeout_sec = max(20, min(90, int(resolved["timeout_sec"] or 60)))
        if api_key and endpoint.startswith(("http://", "https://")):
            body = json.dumps(
                {
                    "model": model,
                    "messages": messages,
                    "temperature": 0.2,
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
                        str((choices[0].get("message") or {}).get("content") or "").strip()
                        if choices
                        else ""
                    )
                    if content:
                        return content, f"openai:{model}", ""
                    errs.append(f"OpenAI 兼容接口（{model}）返回内容为空")
            except Exception as exc:
                errs.append(f"OpenAI 兼容接口失败: {_sanitize_error(exc, api_key)}")

    if provider in ("auto", "ai_service_gateway"):
        ai_key = _load_ai_service_key()
        gw_url = normalize_chat_completions_url(
            str(llm_cfg.get("gateway_url") or os.environ.get("LLM_GATEWAY_URL", "") or "")
        )
        if ai_key and gw_url:
            model = str(llm_cfg.get("gateway_model") or "deepseek-flash")
            body = json.dumps(
                {
                    "model": model,
                    "messages": messages,
                    "stream": False,
                    "thinking": {"type": "disabled"},
                    "temperature": 0.2,
                },
                ensure_ascii=False,
            ).encode("utf-8")
            req = urllib.request.Request(
                gw_url,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {ai_key}",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    choices = data.get("choices") or []
                    content = (
                        str((choices[0].get("message") or {}).get("content") or "").strip()
                        if choices
                        else ""
                    )
                    if content:
                        return content, f"gateway:{model}", ""
                    errs.append(f"模型网关（{model}）返回内容为空")
            except Exception as exc:
                errs.append(f"模型网关失败: {_sanitize_error(exc, ai_key)}")
        elif not ai_key:
            errs.append("未找到本机 ai-service-llm 密钥")
        else:
            errs.append("未配置 LLM_GATEWAY_URL 或 gateway_url")

    if provider in ("auto", "claude_cli"):
        exe = shutil.which("claude.cmd") or shutil.which("claude")
        if exe:
            flat_parts: list[str] = []
            for m in messages:
                role = m.get("role", "user")
                label = "SYSTEM" if role == "system" else ("ASSISTANT" if role == "assistant" else "USER")
                flat_parts.append(f"[{label}]\n{m.get('content', '')}")
            flat_prompt = "\n\n".join(flat_parts)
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
                stdout, _stderr = proc.communicate(input=flat_prompt, timeout=60)
                if proc.returncode == 0 and (stdout or "").strip():
                    return stdout.strip(), "claude_cli:haiku", ""
                errs.append(f"claude_cli 退出码 {proc.returncode}")
            except Exception as exc:
                errs.append(f"claude_cli 失败: {str(exc)[:120]}")
        else:
            errs.append("未找到本机 claude CLI")

    return "", "none", "；".join(errs)[:240] or "未找到可用的本地大模型通道"


def _sanitize_contacts(raw_contacts: Any) -> list[dict[str, str]]:
    if not isinstance(raw_contacts, list):
        return []
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    for item in raw_contacts:
        if not isinstance(item, dict):
            continue
        role = strip_emoji(str(item.get("role") or "")).strip()[:32]
        name = strip_emoji(str(item.get("name") or "")).strip()[:64]
        if not role or not name:
            continue
        key = f"{role}|{name}"
        if key in seen:
            continue
        seen.add(key)
        result.append({"role": role, "name": name})
        if len(result) >= 30:
            break
    return result


def _sanitize_topic_status(raw: Any) -> str | None:
    if raw in ("active", "blocked", "on_hold"):
        return str(raw)
    if raw == "done":
        return "active"
    return None


def _parse_plan_output(
    raw_content: str,
    engine: str,
    valid_item_ids: set[str],
    valid_topic_ids: set[str],
    has_feishu_ctx: bool,
    today_str: str,
) -> dict[str, Any]:
    parsed = _extract_json_dict(raw_content)
    if not parsed:
        return {
            "reply": strip_emoji(raw_content)[:2000] or "已完成分析。",
            "engine": engine,
            "feishuAction": None,
            "operations": [],
            "warnings": ["模型未返回结构化 JSON，已按纯文本回复展示"],
        }

    warnings: list[str] = []
    feishu_action: dict[str, Any] | None = None
    raw_fa = parsed.get("feishu_action")
    if not has_feishu_ctx and isinstance(raw_fa, dict):
        fa_type = str(raw_fa.get("type") or "").strip()
        if fa_type == "full_sync":
            feishu_action = {
                "type": "full_sync",
                "reason": strip_emoji(str(raw_fa.get("reason") or ""))[:200] or "同步最新飞书消息并刷新看板",
            }
        elif fa_type == "search_feishu":
            raw_q = raw_fa.get("queries")
            queries = (
                [strip_emoji(str(q)).strip()[:60] for q in raw_q if isinstance(q, str) and strip_emoji(q).strip()][:5]
                if isinstance(raw_q, list)
                else []
            )
            person_name = strip_emoji(str(raw_fa.get("person_name") or raw_fa.get("personName") or "")).strip()[:80]
            chat_name = strip_emoji(str(raw_fa.get("chat_name") or raw_fa.get("chatName") or "")).strip()[:120]
            if queries or person_name or chat_name:
                raw_days = raw_fa.get("lookback_days", raw_fa.get("lookbackDays", 7))
                try:
                    lookback_days = max(1, min(60, int(raw_days or 7)))
                except (TypeError, ValueError):
                    lookback_days = 7
                fa_obj: dict[str, Any] = {
                    "type": "search_feishu",
                    "queries": queries,
                    "lookbackDays": lookback_days,
                    "reason": strip_emoji(str(raw_fa.get("reason") or ""))[:200] or "检索近期飞书沟通记录",
                }
                if person_name:
                    fa_obj["personName"] = person_name
                if chat_name:
                    fa_obj["chatName"] = chat_name
                feishu_action = fa_obj

    operations: list[dict[str, Any]] = []
    raw_ops = parsed.get("operations") if isinstance(parsed.get("operations"), list) else []
    ts_ms = int(time.time() * 1000)
    for idx, entry in enumerate(raw_ops):
        if len(operations) >= 30:
            break
        if not isinstance(entry, dict):
            continue
        op_type = str(entry.get("type") or "").strip()
        if op_type not in _VALID_OP_TYPES:
            continue
        op_id = f"op_{ts_ms}_{idx}"
        raw_tid = _clean_uuid(entry.get("topic_id") or entry.get("topicId"))
        if raw_tid not in valid_topic_ids:
            raw_tid = None
        raw_pid = _clean_uuid(entry.get("parent_id") or entry.get("parentId"))
        if raw_pid not in valid_topic_ids:
            raw_pid = None
        topic_ref = strip_emoji(str(entry.get("topic_ref_name") or entry.get("topicRefName") or "")).strip()[:120]
        parent_ref = strip_emoji(str(entry.get("parent_ref_name") or entry.get("parentRefName") or "")).strip()[:120]

        if op_type == "create_item":
            title = strip_emoji(str(entry.get("title") or "")).strip()[:500]
            if not title:
                continue
            section = str(entry.get("section") or "todo").strip()
            if section not in _VALID_SECTIONS:
                section = "todo"
            priority = str(entry.get("priority") or "medium").strip()
            if priority not in _VALID_PRIORITIES:
                priority = "medium"
            op: dict[str, Any] = {
                "opId": op_id,
                "type": "create_item",
                "summary": strip_emoji(str(entry.get("summary") or ""))[:260]
                or f"新建{'早会' if section == 'standup' else '待办'}：{title[:48]}",
                "section": section,
                "title": title,
                "category": strip_emoji(str(entry.get("category") or "")).strip()[:64] or "版本迭代",
                "subTag": strip_emoji(str(entry.get("sub_tag") or entry.get("subTag") or "")).strip()[:64] or "常规",
                "priority": priority,
                "dueDate": strip_emoji(str(entry.get("due_date") or entry.get("dueDate") or "")).strip()[:32] or "待定",
                "prepare": strip_emoji(str(entry.get("prepare") or "")).strip()[:500],
                "askWho": strip_emoji(str(entry.get("ask_who") or entry.get("askWho") or "")).strip()[:200],
                "topicId": raw_tid,
                "sourceLabel": strip_emoji(str(entry.get("source_label") or entry.get("sourceLabel") or "")).strip()[:120] or "AI工作台",
                "sourceUrl": str(entry.get("source_url") or entry.get("sourceUrl") or "").strip()[:1000],
                "sourceContext": strip_emoji(str(entry.get("source_context") or entry.get("sourceContext") or "")).strip()[:1800],
            }
            if topic_ref:
                op["topicRefName"] = topic_ref
            operations.append(op)
        elif op_type == "update_item":
            item_id = _clean_uuid(entry.get("item_id") or entry.get("itemId"))
            if not item_id or item_id not in valid_item_ids:
                warnings.append(f"跳过无效待办更新（未找到匹配ID：{item_id or '空'}）")
                continue
            op = {
                "opId": op_id,
                "type": "update_item",
                "itemId": item_id,
                "summary": strip_emoji(str(entry.get("summary") or ""))[:260] or "更新已有待办内容",
            }
            if isinstance(entry.get("title"), str) and strip_emoji(entry["title"]).strip():
                op["title"] = strip_emoji(entry["title"]).strip()[:500]
            if isinstance(entry.get("category"), str) and strip_emoji(entry["category"]).strip():
                op["category"] = strip_emoji(entry["category"]).strip()[:64]
            sub_val = entry.get("sub_tag") if "sub_tag" in entry else entry.get("subTag")
            if isinstance(sub_val, str) and strip_emoji(sub_val).strip():
                op["subTag"] = strip_emoji(sub_val).strip()[:64]
            if entry.get("priority") in _VALID_PRIORITIES:
                op["priority"] = entry["priority"]
            due_val = entry.get("due_date") if "due_date" in entry else entry.get("dueDate")
            if isinstance(due_val, str) and strip_emoji(due_val).strip():
                op["dueDate"] = strip_emoji(due_val).strip()[:32]
            if isinstance(entry.get("prepare"), str):
                op["prepare"] = strip_emoji(entry["prepare"]).strip()[:500]
            ask_val = entry.get("ask_who") if "ask_who" in entry else entry.get("askWho")
            if isinstance(ask_val, str):
                op["askWho"] = strip_emoji(ask_val).strip()[:200]
            if raw_tid is not None:
                op["topicId"] = raw_tid
            elif "topic_id" in entry and entry.get("topic_id") is None:
                op["topicId"] = None
            if topic_ref:
                op["topicRefName"] = topic_ref
            hold_val = entry.get("on_hold") if "on_hold" in entry else entry.get("onHold")
            if isinstance(hold_val, bool):
                op["onHold"] = hold_val
            if isinstance(entry.get("done"), bool):
                op["done"] = entry["done"]
            if isinstance(entry.get("pinned"), bool):
                op["pinned"] = entry["pinned"]
            operations.append(op)
        elif op_type == "create_topic":
            name = strip_emoji(str(entry.get("name") or "")).strip()[:120]
            if not name:
                continue
            if entry.get("status") == "done":
                warnings.append(f"事项“{name}”已拦截AI设定的已完结状态，自动调整为推进中")
            raw_sum = entry.get("topic_summary")
            if not isinstance(raw_sum, str):
                raw_sum = entry.get("topicSummary")
            if not isinstance(raw_sum, str):
                raw_sum = entry.get("summary_text")
            op = {
                "opId": op_id,
                "type": "create_topic",
                "summary": strip_emoji(str(entry.get("summary") or ""))[:260] or f"新建事项：{name}",
                "name": name,
                "category": strip_emoji(str(entry.get("category") or "")).strip()[:64] or "版本迭代",
                "parentId": raw_pid,
                "status": _sanitize_topic_status(entry.get("status")) or "active",
                "topicSummary": strip_emoji(str(raw_sum or "")).strip()[:1000],
                "leadOwner": strip_emoji(str(entry.get("lead_owner") or entry.get("leadOwner") or "")).strip()[:120],
                "contacts": _sanitize_contacts(entry.get("contacts")),
            }
            if parent_ref:
                op["parentRefName"] = parent_ref
            operations.append(op)
        elif op_type == "update_topic":
            target_id = _clean_uuid(entry.get("topic_id") or entry.get("topicTargetId"))
            if not target_id or target_id not in valid_topic_ids:
                warnings.append(f"跳过无效事项更新（未找到匹配ID：{target_id or '空'}）")
                continue
            if entry.get("status") == "done":
                warnings.append("已忽略AI将事项改为“已完结”的建议（已完结仅限手动修改）")
            op = {
                "opId": op_id,
                "type": "update_topic",
                "topicTargetId": target_id,
                "summary": strip_emoji(str(entry.get("summary") or ""))[:260] or "更新事项信息",
            }
            if isinstance(entry.get("name"), str) and strip_emoji(entry["name"]).strip():
                op["name"] = strip_emoji(entry["name"]).strip()[:120]
            if isinstance(entry.get("category"), str) and strip_emoji(entry["category"]).strip():
                op["category"] = strip_emoji(entry["category"]).strip()[:64]
            if raw_pid is not None:
                op["parentId"] = raw_pid
            elif "parent_id" in entry and entry.get("parent_id") is None:
                op["parentId"] = None
            if parent_ref:
                op["parentRefName"] = parent_ref
            safe_status = _sanitize_topic_status(entry.get("status"))
            if safe_status and entry.get("status") != "done":
                op["status"] = safe_status
            raw_sum = entry.get("topic_summary") if "topic_summary" in entry else entry.get("topicSummary")
            if isinstance(raw_sum, str):
                op["topicSummary"] = strip_emoji(raw_sum).strip()[:1000]
            raw_owner = entry.get("lead_owner") if "lead_owner" in entry else entry.get("leadOwner")
            if isinstance(raw_owner, str):
                op["leadOwner"] = strip_emoji(raw_owner).strip()[:120]
            if isinstance(entry.get("contacts"), list):
                op["contacts"] = _sanitize_contacts(entry["contacts"])
            operations.append(op)
        elif op_type == "add_topic_log":
            content_txt = strip_emoji(str(entry.get("content") or "")).strip()[:2000]
            if not content_txt or (not raw_tid and not topic_ref):
                continue
            raw_date = str(entry.get("log_date") or entry.get("logDate") or "").strip()
            log_date = raw_date if _DATE_RE.match(raw_date) else today_str
            op = {
                "opId": op_id,
                "type": "add_topic_log",
                "summary": strip_emoji(str(entry.get("summary") or ""))[:260] or f"补充进展记录（{log_date}）",
                "topicId": raw_tid,
                "logDate": log_date,
                "content": content_txt,
                "sourceLabel": strip_emoji(str(entry.get("source_label") or entry.get("sourceLabel") or "")).strip()[:120] or "AI工作台",
                "sourceUrl": str(entry.get("source_url") or entry.get("sourceUrl") or "").strip()[:1000],
            }
            if topic_ref:
                op["topicRefName"] = topic_ref
            operations.append(op)

    raw_reply = parsed.get("reply")
    if isinstance(raw_reply, str) and strip_emoji(raw_reply).strip():
        reply_text = strip_emoji(raw_reply).strip()[:3000]
    elif operations:
        reply_text = f"已为你整理{len(operations)}项待确认变更，请勾选核对后执行。"
    elif feishu_action:
        reply_text = str(feishu_action.get("reason") or "准备执行飞书操作。")
    else:
        reply_text = "已完成分析。"

    return {
        "reply": reply_text,
        "engine": engine,
        "feishuAction": feishu_action,
        "operations": operations,
        "warnings": [strip_emoji(w)[:240] for w in warnings[:15]],
    }


def _build_messages(
    user_message: str,
    history: list[dict[str, Any]],
    board_ctx: dict[str, Any],
    feishu_ctx: dict[str, Any] | None,
    today_str: str,
) -> list[dict[str, str]]:
    context_payload = {
        "today": today_str,
        "categories": board_ctx["categories"],
        "has_feishu_context": feishu_ctx is not None,
        "standup": board_ctx["standup"],
        "todos": board_ctx["todos"],
        "topics": board_ctx["topics"],
        "feishu_context": feishu_ctx,
    }
    messages: list[dict[str, str]] = [{"role": "system", "content": _build_system_prompt()}]
    for h in history[-8:]:
        if not isinstance(h, dict):
            continue
        content = str(h.get("content") or "").strip()
        if not content:
            continue
        role = "assistant" if h.get("role") == "assistant" else "user"
        messages.append({"role": role, "content": content[:1200]})
    messages.append(
        {
            "role": "user",
            "content": (
                f"当前看板与上下文数据（JSON）：\n{json.dumps(context_payload, ensure_ascii=False)}\n\n"
                f"用户当前指令：\n{user_message}"
            ),
        }
    )
    return messages


def run_assistant_plan(
    req: dict[str, Any],
    cfg: dict[str, Any],
    on_progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Plan AI workbench response locally, with seamless two-phase Feishu search when needed."""
    user_message = strip_emoji(str(req.get("userMessage") or req.get("message") or "")).strip()[:2000]
    if not user_message:
        raise ValueError("工作台指令为空")

    app_id = str(cfg.get("outputs", {}).get("feishu_app_id") or "").strip()
    if not app_id:
        raise RuntimeError("未配置 outputs.feishu_app_id")

    history = req.get("history") if isinstance(req.get("history"), list) else []
    initial_feishu_ctx = req.get("feishuContext") if isinstance(req.get("feishuContext"), dict) else None
    today_str = datetime.now(TZ_CN).strftime("%Y-%m-%d")

    if on_progress:
        on_progress("正在读取最新看板上下文并分析指令...")

    board_ctx = _fetch_board_context(app_id)
    effective_cfg = _merge_effective_cfg(cfg, board_ctx.get("cloud_llm"))

    messages_p1 = _build_messages(user_message, history, board_ctx, initial_feishu_ctx, today_str)
    raw_content, engine, err = _call_chat_llm(messages_p1, effective_cfg)
    if not raw_content:
        raise RuntimeError(f"本机大模型调用失败：{err}")

    plan = _parse_plan_output(
        raw_content,
        engine,
        board_ctx["valid_item_ids"],
        board_ctx["valid_topic_ids"],
        initial_feishu_ctx is not None,
        today_str,
    )

    fa = plan.get("feishuAction")
    if initial_feishu_ctx is None and isinstance(fa, dict) and fa.get("type") == "search_feishu":
        kw_label = "、".join(
            [str(x) for x in (fa.get("queries") or []) if x]
            + ([str(fa.get("personName"))] if fa.get("personName") else [])
            + ([str(fa.get("chatName"))] if fa.get("chatName") else [])
        ) or "相关关键词"
        if on_progress:
            on_progress(f"正在检索飞书相关聊天与文档（关键词：{kw_label[:48]}）...")

        search_result = run_assistant_feishu_search(fa, cfg)
        msg_cnt = int(search_result.get("messageCount") or 0)
        chat_cnt = int(search_result.get("chatCount") or 0)
        doc_cnt = len(search_result.get("docs") or [])
        if on_progress:
            on_progress(
                f"已检索到{msg_cnt}条飞书消息（{chat_cnt}个会话、{doc_cnt}篇文档），正在生成看板变更方案..."
            )

        messages_p2 = _build_messages(user_message, history, board_ctx, search_result, today_str)
        raw_p2, engine_p2, err_p2 = _call_chat_llm(messages_p2, effective_cfg)
        if not raw_p2:
            raise RuntimeError(f"飞书检索完成但二阶段规划失败：{err_p2}")

        plan = _parse_plan_output(
            raw_p2,
            engine_p2,
            board_ctx["valid_item_ids"],
            board_ctx["valid_topic_ids"],
            True,
            today_str,
        )
        plan["feishuAction"] = None
        search_note = f"已自动检索飞书近{search_result.get('lookbackDays', 7)}天记录：{msg_cnt}条消息、{chat_cnt}个会话、{doc_cnt}篇文档。"
        if search_note not in plan["reply"]:
            plan["reply"] = f"{search_note}\n\n{plan['reply']}"
        for w in (search_result.get("warnings") or [])[:3]:
            if w and w not in plan["warnings"]:
                plan["warnings"].append(w)

    return plan
