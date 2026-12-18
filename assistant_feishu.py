"""Targeted Feishu search bridge for the AI Workbench drawer."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
import re
from typing import Any

from analyzer import _clean_text_line, strip_emoji
from collector import TZ_CN, _fetch_chat_window, _normalize_msg
from lark_client import run_lark


def _msg_readable_text(msg: dict[str, Any]) -> str:
    txt = _clean_text_line(str(msg.get("content", "") or ""))
    if txt:
        return txt
    if msg.get("image_keys"):
        return "[图片消息]"
    return ""


def _build_source_url(msg: dict[str, Any]) -> str:
    link = str(msg.get("app_link") or "").strip()
    if link:
        return link
    cid = str(msg.get("chat_id") or "").strip()
    if cid:
        return f"https://applink.feishu.cn/client/chat/open?openChatId={cid}"
    return ""


def run_assistant_feishu_search(req: dict[str, Any], cfg: dict[str, Any]) -> dict[str, Any]:
    """Search Feishu P2P chats, group chats, messages, and Drive docs for AI Workbench."""
    now = datetime.now(TZ_CN)
    raw_days = req.get("lookbackDays", 7)
    try:
        days = max(1, min(60, int(raw_days or 7)))
    except (TypeError, ValueError):
        days = 7
    since_dt = now - timedelta(days=days)
    self_open_id = str(cfg.get("user", {}).get("open_id", "") or "").strip()

    raw_queries = req.get("queries") or []
    queries: list[str] = []
    if isinstance(raw_queries, list):
        for q in raw_queries:
            cq = strip_emoji(str(q or "")).strip()[:60]
            if cq and cq not in queries:
                queries.append(cq)
            if len(queries) >= 4:
                break

    person_name = strip_emoji(str(req.get("personName") or "")).strip()[:80]
    chat_name = strip_emoji(str(req.get("chatName") or "")).strip()[:120]

    warnings: list[str] = []
    raw_search_msgs: list[dict[str, Any]] = []
    candidate_chats: dict[str, dict[str, Any]] = {}
    docs: list[dict[str, Any]] = []

    search_terms: list[str] = list(queries)
    if person_name and person_name not in search_terms:
        search_terms.append(person_name)
    if chat_name and chat_name not in search_terms:
        search_terms.append(chat_name)
    search_terms = search_terms[:4]

    doc_query = queries[0] if queries else (chat_name or person_name)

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
            for kw in search_terms[:3]
        ]
        f_p2p_msgs = (
            pool.submit(
                run_lark,
                [
                    "im",
                    "+messages-search",
                    "--chat-type",
                    "p2p",
                    "--start",
                    since_dt.replace(microsecond=0).isoformat(),
                    "--end",
                    now.replace(microsecond=0).isoformat(),
                    "--page-size",
                    "50",
                    "--no-reactions",
                ],
                timeout=20,
            )
            if person_name
            else None
        )
        f_p2p_chats = (
            pool.submit(
                run_lark,
                ["im", "+chat-list", "--types=p2p", "--page-size", "50"],
                timeout=15,
            )
            if person_name
            else None
        )
        f_shortcuts = pool.submit(run_lark, ["im", "+feed-shortcut-list"], timeout=15) if person_name else None
        chat_kw = chat_name or (queries[0] if queries else "")
        f_chat_search = (
            pool.submit(
                run_lark,
                ["im", "+chat-search", "--query", chat_kw, "--page-size", "10"],
                timeout=15,
            )
            if chat_kw
            else None
        )
        f_doc = (
            pool.submit(run_lark, ["drive", "+search", "--query", doc_query], timeout=15)
            if doc_query
            else None
        )

        for kw, fut in f_msg_searches:
            res = fut.result()
            if isinstance(res, dict) and res.get("ok"):
                data_obj = res.get("data") if isinstance(res.get("data"), dict) else {}
                for m in data_obj.get("messages") or []:
                    if isinstance(m, dict):
                        raw_search_msgs.append(m)
            else:
                err_obj = res.get("error") if isinstance(res, dict) and isinstance(res.get("error"), dict) else {}
                warnings.append(f"搜索飞书消息「{kw}」失败: {str(err_obj.get('message', ''))[:80]}")

        if f_p2p_msgs is not None:
            res_p2p = f_p2p_msgs.result()
            if isinstance(res_p2p, dict) and res_p2p.get("ok"):
                data_obj = res_p2p.get("data") if isinstance(res_p2p.get("data"), dict) else {}
                for m in data_obj.get("messages") or []:
                    if not isinstance(m, dict) or m.get("deleted"):
                        continue
                    cid = str(m.get("chat_id", "") or "")
                    sender = m.get("sender") if isinstance(m.get("sender"), dict) else {}
                    sname = strip_emoji(str(sender.get("name", "") or ""))
                    cname = strip_emoji(str(m.get("chat_name", "") or ""))
                    if cid and (person_name.lower() in sname.lower() or person_name.lower() in cname.lower()):
                        candidate_chats.setdefault(
                            cid,
                            {"chat_id": cid, "name": f"私聊:{sname or person_name}"},
                        )
                        raw_search_msgs.append(m)

        if f_p2p_chats is not None:
            res_plist = f_p2p_chats.result()
            if isinstance(res_plist, dict) and res_plist.get("ok"):
                data_obj = res_plist.get("data") if isinstance(res_plist.get("data"), dict) else {}
                for ch in data_obj.get("chats") or []:
                    if not isinstance(ch, dict):
                        continue
                    cid = str(ch.get("chat_id", "") or "")
                    cname = strip_emoji(str(ch.get("name", "") or ""))
                    if cid and person_name.lower() in cname.lower():
                        candidate_chats.setdefault(cid, {"chat_id": cid, "name": f"私聊:{cname}"})

        if f_shortcuts is not None:
            res_sc = f_shortcuts.result()
            if isinstance(res_sc, dict) and res_sc.get("ok"):
                data_obj = res_sc.get("data") if isinstance(res_sc.get("data"), dict) else {}
                for sc in data_obj.get("shortcuts") or []:
                    if not isinstance(sc, dict):
                        continue
                    det = sc.get("detail") if isinstance(sc.get("detail"), dict) else {}
                    cid = str(det.get("chat_id") or sc.get("feed_card_id") or "")
                    cname = strip_emoji(str(det.get("name", "") or ""))
                    if cid and cname and person_name.lower() in cname.lower():
                        label = f"私聊:{cname}" if det.get("chat_mode") == "p2p" else cname
                        candidate_chats.setdefault(cid, {"chat_id": cid, "name": label})

        if f_chat_search is not None:
            res_ch = f_chat_search.result()
            if isinstance(res_ch, dict) and res_ch.get("ok"):
                data_obj = res_ch.get("data") if isinstance(res_ch.get("data"), dict) else {}
                for ch in data_obj.get("chats") or []:
                    if not isinstance(ch, dict):
                        continue
                    cid = str(ch.get("chat_id", "") or "")
                    cname = strip_emoji(str(ch.get("name", "") or ""))
                    if cid:
                        candidate_chats.setdefault(cid, {"chat_id": cid, "name": cname or cid})

        if f_doc is not None:
            dres = f_doc.result()
            if isinstance(dres, dict) and dres.get("ok"):
                data_obj = dres.get("data") if isinstance(dres.get("data"), dict) else {}
                for item in data_obj.get("results") or []:
                    if not isinstance(item, dict):
                        continue
                    meta = item.get("result_meta") if isinstance(item.get("result_meta"), dict) else {}
                    url = str(meta.get("url", "") or "").strip()
                    if not url:
                        continue
                    title = re.sub(r"<[^>]+>", "", str(item.get("title_highlighted") or "")).strip()
                    docs.append({"title": strip_emoji(title or url)[:160], "url": url[:800]})
                    if len(docs) >= 6:
                        break

    selected_chats = list(candidate_chats.values())[:4]
    chat_window_msgs: list[dict[str, Any]] = []
    if selected_chats:
        with ThreadPoolExecutor(max_workers=4) as pool:
            futs = [
                pool.submit(
                    _fetch_chat_window,
                    ch["chat_id"],
                    ch["name"],
                    "assistant_search",
                    since_dt,
                    now,
                    self_open_id,
                    45,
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
        cname = strip_emoji(str(rm.get("chat_name", "") or ""))
        if not cname and cid in candidate_chats:
            cname = candidate_chats[cid]["name"]
        if not mid:
            continue
        dedup_msgs[mid] = _normalize_msg(rm, cid, cname or cid or "飞书会话", "search", self_open_id)

    for cm in chat_window_msgs:
        mid = str(cm.get("message_id", "") or "")
        if mid and mid not in dedup_msgs:
            dedup_msgs[mid] = cm

    all_msgs = [m for m in dedup_msgs.values() if _msg_readable_text(m)]
    all_msgs.sort(key=lambda m: str(m.get("create_time", "") or ""))
    if len(all_msgs) > 70:
        all_msgs = all_msgs[-70:]

    brief_msgs: list[dict[str, str]] = []
    chat_set: set[str] = set()
    for m in all_msgs:
        cname = strip_emoji(str(m.get("chat_name", "") or "")) or "飞书会话"
        chat_set.add(cname)
        sender = "我" if m.get("is_self") else (strip_emoji(str(m.get("sender_name", "") or "")) or "同事")
        brief_msgs.append(
            {
                "chatName": cname[:120],
                "sender": sender[:60],
                "time": str(m.get("create_time", "") or "")[:19],
                "content": _msg_readable_text(m)[:260],
                "sourceUrl": _build_source_url(m)[:800],
            }
        )

    return {
        "queries": queries,
        "personName": person_name,
        "chatName": chat_name,
        "lookbackDays": days,
        "messageCount": len(brief_msgs),
        "chatCount": len(chat_set),
        "messages": brief_msgs,
        "docs": docs,
        "warnings": [strip_emoji(w)[:180] for w in warnings[:8]],
    }
