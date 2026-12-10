"""Smart core-group discovery and concurrent 4-channel Feishu signal collector."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
import re
from typing import Any

from lark_client import run_lark


TZ_CN = timezone(timedelta(hours=8))

EMOJI_PATTERN = re.compile(
    "["
    "\U0001F300-\U0001F5FF"
    "\U0001F600-\U0001F64F"
    "\U0001F680-\U0001F6FF"
    "\U0001F700-\U0001F77F"
    "\U0001F780-\U0001F7FF"
    "\U0001F800-\U0001F8FF"
    "\U0001F900-\U0001F9FF"
    "\U0001FA00-\U0001FA6F"
    "\U0001FA70-\U0001FAFF"
    "\U00002600-\U000026FF"
    "\U00002700-\U000027BF"
    "\U0000FE00-\U0000FE0F"
    "\U0001F1E0-\U0001F1FF"
    "]+",
    flags=re.UNICODE,
)


def _strip_emoji(text: str) -> str:
    if not text:
        return ""
    cleaned = EMOJI_PATTERN.sub("", str(text))
    return re.sub(r"\s{2,}", " ", cleaned).strip()


def parse_dt(val: Any) -> datetime | None:
    """Parse Feishu timestamps (YYYY-MM-DD HH:MM, ISO8601, or unix seconds/ms)."""
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        ts = float(val)
        if ts > 1e12:
            ts /= 1000.0
        try:
            return datetime.fromtimestamp(ts, tz=TZ_CN)
        except Exception:
            return None
    s = str(val).strip()
    if not s:
        return None
    if s.isdigit():
        return parse_dt(int(s))
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=TZ_CN)
        except ValueError:
            pass
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=TZ_CN)
        return dt.astimezone(TZ_CN)
    except ValueError:
        return None


def _matches_any(text: str, keywords: list[str]) -> bool:
    low = (text or "").lower()
    return any(k.lower() in low for k in keywords if k)


def _check_version_group_active(chat: dict[str, Any], cutoff_ver: datetime) -> dict[str, Any] | None:
    cid = chat.get("chat_id", "")
    name = _strip_emoji(chat.get("name", "")) or cid
    last_res = run_lark(
        ["im", "+chat-messages-list", "--chat-id", cid, "--page-size", "1", "--no-reactions"]
    )
    if last_res.get("ok"):
        msgs = last_res.get("data", {}).get("messages", [])
        if msgs:
            mdt = parse_dt(msgs[0].get("create_time"))
            if mdt and mdt >= cutoff_ver:
                return {"chat_id": cid, "name": name, "reason": "活跃版本群"}
    return None


def discover_core_groups(
    cfg: dict[str, Any],
    now: datetime | None = None,
    warnings: list[str] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Discover core group chats concurrently and return (core_groups, pinned_p2ps)."""
    now = now or datetime.now(TZ_CN)
    warn = warnings if warnings is not None else []
    rules = cfg.get("core_group_rules", {})
    include_pinned = bool(rules.get("include_pinned", True))
    version_re = re.compile(rules.get("version_regex", r"(?i)(v\d+\.\d+|版本|上线|热更|迭代)"))
    active_days = int(rules.get("version_active_days", 21))
    biz_kw = list(rules.get("business_keywords", []))
    excl_kw = list(rules.get("exclude_keywords", []))
    manual_inc = set(rules.get("manual_include_ids", []))
    manual_exc = set(rules.get("manual_exclude_ids", []))
    mention_only_kw = list(rules.get("mention_only_keywords", []))
    mention_only_ids = set(rules.get("mention_only_ids", []))

    core_map: dict[str, dict[str, Any]] = {}
    pinned_p2p: list[dict[str, Any]] = []

    # 1. Pinned shortcuts & first page of active groups in parallel
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_sc = pool.submit(run_lark, ["im", "+feed-shortcut-list"])
        f_grp = pool.submit(
            run_lark, ["im", "+chat-list", "--types=group", "--exclude-muted", "--page-size", "50"]
        )
        sc_res = f_sc.result()
        grp_res1 = f_grp.result()

    if sc_res.get("ok"):
        for sc in sc_res.get("data", {}).get("shortcuts", []):
            det = sc.get("detail", {})
            cid = det.get("chat_id") or sc.get("feed_card_id")
            if not cid or cid in manual_exc:
                continue
            mode = det.get("chat_mode", "")
            raw_name = det.get("name", "")
            clean_name = _strip_emoji(raw_name)
            if mode == "p2p":
                pinned_p2p.append(
                    {
                        "chat_id": cid,
                        "target_id": det.get("p2p_target_id", ""),
                        "name": clean_name or det.get("p2p_target_id", "置顶私聊"),
                    }
                )
            elif mode == "group" and include_pinned:
                if _matches_any(raw_name, excl_kw) and cid not in manual_inc:
                    continue
                core_map[cid] = {
                    "chat_id": cid,
                    "name": clean_name or cid,
                    "reason": "置顶群",
                }
    else:
        warn.append(f"读取置顶会话失败: {sc_res.get('error', {}).get('message', 'unknown')}")

    fetched_groups: list[dict[str, Any]] = []
    if grp_res1.get("ok"):
        d1 = grp_res1.get("data", {})
        fetched_groups.extend(d1.get("chats", []))
        cur_data = d1
        for _ in range(2):
            if not cur_data.get("has_more") or not cur_data.get("page_token"):
                break
            nxt = run_lark(
                [
                    "im",
                    "+chat-list",
                    "--types=group",
                    "--exclude-muted",
                    "--page-size",
                    "50",
                    "--page-token",
                    cur_data["page_token"],
                ]
            )
            if not nxt.get("ok"):
                break
            cur_data = nxt.get("data", {})
            fetched_groups.extend(cur_data.get("chats", []))
    else:
        warn.append(f"拉取群列表失败: {grp_res1.get('error', {}).get('message', 'unknown')}")

    cutoff_ver = now - timedelta(days=active_days)
    version_candidates: list[dict[str, Any]] = []

    for g in fetched_groups:
        cid = g.get("chat_id", "")
        raw_name = g.get("name", "")
        clean_name = _strip_emoji(raw_name) or cid
        if not cid or cid in manual_exc or cid in core_map:
            continue
        if cid in manual_inc:
            core_map[cid] = {"chat_id": cid, "name": clean_name, "reason": "手动指定"}
            continue
        if _matches_any(raw_name, excl_kw):
            continue
        if version_re.search(raw_name or ""):
            version_candidates.append(g)
            continue
        if _matches_any(raw_name, biz_kw):
            core_map[cid] = {"chat_id": cid, "name": clean_name, "reason": "业务产研群"}

    if version_candidates:
        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(_check_version_group_active, g, cutoff_ver) for g in version_candidates]
            for fut in as_completed(futs):
                hit = fut.result()
                if hit and hit["chat_id"] not in core_map:
                    core_map[hit["chat_id"]] = hit

    core_list: list[dict[str, Any]] = []
    for item in core_map.values():
        cid = item.get("chat_id", "")
        is_mention_only = (
            cid in mention_only_ids or _matches_any(item.get("name", ""), mention_only_kw)
        ) and (cid not in manual_inc)
        entry = dict(item)
        entry["monitor_mode"] = "mention_only" if is_mention_only else "full"
        if is_mention_only and "仅@我" not in str(entry.get("reason", "")):
            entry["reason"] = f"{entry.get('reason', '核心群')}·仅@我"
        core_list.append(entry)

    core_list.sort(key=lambda x: (x["monitor_mode"], x["reason"], x["name"]))
    return core_list, pinned_p2p


def annotate_and_filter_group_messages(
    group_msgs: list[dict[str, Any]],
    core_groups: list[dict[str, Any]],
    self_open_id: str,
    self_name: str,
    keep_at_all: bool = True,
) -> list[dict[str, Any]]:
    """Tag each group message with relevance and keep only direct/participated msgs for mention_only groups."""
    mention_only_cids = {
        str(g.get("chat_id", "") or "")
        for g in core_groups
        if g.get("monitor_mode") == "mention_only"
    }
    clean_self_name = _strip_emoji(self_name)

    def _is_direct_mention(msg: dict[str, Any]) -> bool:
        raw = str(msg.get("content", "") or "")
        if not raw:
            return False
        if self_open_id and self_open_id in raw:
            return True
        if clean_self_name and (f"@{clean_self_name}" in raw or clean_self_name in raw):
            return True
        if keep_at_all and ("@_all" in raw or "@所有人" in raw or 'user_id="all"' in raw):
            return True
        return False

    by_chat: dict[str, list[dict[str, Any]]] = {}
    for m in group_msgs:
        by_chat.setdefault(str(m.get("chat_id", "") or ""), []).append(m)

    result: list[dict[str, Any]] = []
    for cid, msgs in by_chat.items():
        self_mids = {
            str(m.get("message_id", "") or "")
            for m in msgs
            if m.get("is_self") and m.get("message_id")
        }
        self_threads = {
            str(m.get("thread_id", "") or "")
            for m in msgs
            if m.get("is_self") and m.get("thread_id")
        }
        self_times = [
            dt
            for m in msgs
            if m.get("is_self")
            for dt in (parse_dt(m.get("create_time")),)
            if dt is not None
        ]

        is_mention_only_chat = cid in mention_only_cids
        for m in msgs:
            is_self = bool(m.get("is_self"))
            if not is_self and _is_direct_mention(m):
                relevance = "direct_mention"
            else:
                reply_to = str(m.get("reply_to", "") or "")
                thread_id = str(m.get("thread_id", "") or "")
                cdt = parse_dt(m.get("create_time"))
                near_self = bool(
                    cdt and any(abs((cdt - st).total_seconds()) <= 300 for st in self_times)
                )
                if (
                    is_self
                    or (reply_to and reply_to in self_mids)
                    or (thread_id and thread_id in self_threads)
                    or near_self
                ):
                    relevance = "self_participated"
                else:
                    relevance = "bystander"

            m["relevance"] = relevance
            if is_mention_only_chat and relevance == "bystander":
                continue
            result.append(m)

    return result


def _extract_image_keys(content: str, msg_type: str) -> list[str]:
    """Extract unique Feishu image keys from a message, ignoring stickers."""
    if msg_type == "sticker" or not content:
        return []
    keys: list[str] = []
    seen: set[str] = set()
    patterns = (
        r"\[Image:\s*(img_[A-Za-z0-9_-]+)\]",
        r"!\[Image\]\((img_[A-Za-z0-9_-]+)\)",
        r'"image_key"\s*:\s*"(img_[A-Za-z0-9_-]+)"',
    )
    for pat in patterns:
        for match in re.findall(pat, content):
            if match and match not in seen:
                seen.add(match)
                keys.append(match)
    return keys


def _normalize_msg(
    m: dict[str, Any],
    chat_id: str,
    chat_name: str,
    channel_type: str,
    self_open_id: str,
) -> dict[str, Any]:
    sender = m.get("sender", {}) or {}
    sender_id = sender.get("id", "")
    msg_type = str(m.get("msg_type", "text") or "text")
    raw_content = str(m.get("content", "") or "")
    return {
        "message_id": m.get("message_id", ""),
        "chat_id": chat_id,
        "chat_name": _strip_emoji(chat_name),
        "channel_type": channel_type,
        "sender_id": sender_id,
        "sender_name": _strip_emoji(sender.get("name", "")),
        "sender_type": sender.get("sender_type", "user"),
        "is_self": sender_id == self_open_id,
        "create_time": m.get("create_time", ""),
        "msg_type": msg_type,
        "content": raw_content,
        "image_keys": _extract_image_keys(raw_content, msg_type),
        "reply_to": m.get("reply_to", ""),
        "thread_id": m.get("thread_id", ""),
        "app_link": m.get("message_app_link", ""),
    }


def _fetch_chat_window(
    chat_id: str,
    chat_name: str,
    channel_type: str,
    since_dt: datetime,
    end_dt: datetime,
    self_open_id: str,
    page_size: int = 50,
) -> tuple[list[dict[str, Any]], str | None]:
    res = run_lark(
        [
            "im",
            "+chat-messages-list",
            "--chat-id",
            chat_id,
            "--start",
            since_dt.isoformat(),
            "--end",
            end_dt.isoformat(),
            "--order",
            "asc",
            "--page-size",
            str(page_size),
            "--no-reactions",
        ]
    )
    if not isinstance(res, dict) or not res.get("ok"):
        err_obj = res.get("error") if isinstance(res, dict) and isinstance(res.get("error"), dict) else {}
        return [], f"拉取会话 [{_strip_emoji(chat_name)}] 失败: {err_obj.get('message', '')}"
    out: list[dict[str, Any]] = []
    data_obj = res.get("data") if isinstance(res.get("data"), dict) else {}
    for m in data_obj.get("messages") or []:
        if not isinstance(m, dict) or m.get("deleted"):
            continue
        out.append(_normalize_msg(m, chat_id, chat_name, channel_type, self_open_id))
    return out, None


def _fetch_doc_comments(doc: dict[str, Any], since_dt: datetime) -> list[dict[str, Any]]:
    c_res = run_lark(
        ["drive", "+list-comments", "--url", doc["url"], "--solved-status", "false", "--page-size", "20"]
    )
    if not c_res.get("ok"):
        return []
    comments = c_res.get("data", {}).get("items", []) or c_res.get("data", {}).get("comments", [])
    items: list[dict[str, Any]] = []
    for cm in comments:
        cdt = parse_dt(cm.get("update_time") or cm.get("create_time"))
        if cdt and cdt < since_dt - timedelta(days=3):
            continue
        replies = cm.get("reply_list", {}).get("replies", []) if isinstance(cm.get("reply_list"), dict) else []
        texts = []
        for rp in replies:
            elems = rp.get("content", {}).get("elements", []) if isinstance(rp.get("content"), dict) else []
            parts = []
            for el in elems:
                if isinstance(el, dict):
                    tr = el.get("text_run", {})
                    if isinstance(tr, dict) and tr.get("text"):
                        parts.append(tr["text"])
            if parts:
                texts.append("".join(parts))
        summary = " | ".join(texts).strip()
        if not summary:
            continue
        cid_str = cm.get("comment_id", "")
        link = f"{doc['url']}?comment_id={cid_str}" if cid_str else doc["url"]
        items.append(
            {
                "doc_title": _strip_emoji(doc["title"]),
                "doc_url": link,
                "quote": _strip_emoji(cm.get("quote", "")),
                "text": _strip_emoji(summary),
                "time": cdt.strftime("%Y-%m-%d %H:%M") if cdt else "",
            }
        )
    return items


def collect_signals(
    cfg: dict[str, Any],
    since_dt: datetime,
    end_dt: datetime,
) -> dict[str, Any]:
    """Collect incremental signals concurrently from self chat, P2P, core groups, mentions, and doc comments."""
    warnings: list[str] = []
    user_cfg = cfg.get("user", {})
    self_open_id = user_cfg.get("open_id", "")
    self_p2p = user_cfg.get("self_p2p_chat_id", "")

    core_groups, pinned_p2ps = discover_core_groups(cfg, now=end_dt, warnings=warnings)
    core_ids = {g["chat_id"] for g in core_groups}

    self_msgs: list[dict[str, Any]] = []
    p2p_msgs: list[dict[str, Any]] = []
    group_msgs: list[dict[str, Any]] = []
    mention_msgs: list[dict[str, Any]] = []
    doc_comments: list[dict[str, Any]] = []

    with ThreadPoolExecutor(max_workers=6) as pool:
        f_self = (
            pool.submit(
                _fetch_chat_window,
                self_p2p,
                "个人备忘(发给自己)",
                "self_memo",
                since_dt,
                end_dt,
                self_open_id,
                50,
            )
            if self_p2p
            else None
        )
        f_pinned_p2ps = [
            pool.submit(
                _fetch_chat_window,
                p["chat_id"],
                f"私聊:{p['name']}",
                "p2p",
                since_dt,
                end_dt,
                self_open_id,
                30,
            )
            for p in pinned_p2ps
            if p["chat_id"] != self_p2p
        ]
        f_p2p_search = pool.submit(
            run_lark,
            [
                "im",
                "+messages-search",
                "--chat-type",
                "p2p",
                "--start",
                since_dt.isoformat(),
                "--end",
                end_dt.isoformat(),
                "--page-size",
                "40",
                "--no-reactions",
            ],
        )
        f_groups = [
            pool.submit(
                _fetch_chat_window,
                g["chat_id"],
                g["name"],
                "core_group",
                since_dt,
                end_dt,
                self_open_id,
                50,
            )
            for g in core_groups
        ]
        f_at = pool.submit(
            run_lark,
            [
                "im",
                "+messages-search",
                "--is-at-me",
                "--start",
                since_dt.replace(microsecond=0).isoformat(),
                "--end",
                end_dt.replace(microsecond=0).isoformat(),
                "--page-size",
                "30",
                "--no-reactions",
            ],
        )
        doc_query = str(user_cfg.get("name", "") or "").strip()
        f_doc_search = pool.submit(run_lark, ["drive", "+search", "--query", doc_query]) if doc_query else None

        if f_self:
            self_msgs, err = f_self.result()
            if err:
                warnings.append(err)

        for fut in f_pinned_p2ps:
            msgs, _ = fut.result()
            if msgs:
                peer_names = [m["sender_name"] for m in msgs if not m["is_self"] and m["sender_name"]]
                if peer_names:
                    for m in msgs:
                        m["chat_name"] = f"私聊:{peer_names[0]}"
                p2p_msgs.extend(msgs)

        p2p_seen = {m["message_id"] for m in (*self_msgs, *p2p_msgs) if m["message_id"]}
        p2p_search_res = f_p2p_search.result()
        if p2p_search_res.get("ok"):
            for m in p2p_search_res.get("data", {}).get("messages", []):
                mid = m.get("message_id", "")
                cid = m.get("chat_id", "")
                if not mid or mid in p2p_seen or cid == self_p2p:
                    continue
                p2p_seen.add(mid)
                cname = m.get("chat_name") or m.get("sender", {}).get("name") or cid
                p2p_msgs.append(_normalize_msg(m, cid, f"私聊:{cname}", "p2p", self_open_id))

        for fut in f_groups:
            msgs, err = fut.result()
            if err:
                warnings.append(err)
            else:
                group_msgs.extend(msgs)

        keep_at_all = bool(cfg.get("relevance_rules", {}).get("keep_at_all", True))
        group_msgs = annotate_and_filter_group_messages(
            group_msgs,
            core_groups,
            self_open_id=self_open_id,
            self_name=self_name,
            keep_at_all=keep_at_all,
        )

        seen_msg_ids = {m["message_id"] for m in (*self_msgs, *p2p_msgs, *group_msgs) if m["message_id"]}
        at_res = f_at.result()
        if at_res.get("ok"):
            for m in at_res.get("data", {}).get("messages", []):
                mid = m.get("message_id", "")
                cid = m.get("chat_id", "")
                if not mid or mid in seen_msg_ids or cid in core_ids:
                    continue
                if m.get("chat_type") != "group":
                    continue
                raw_txt = str(m.get("content", "") or "")
                # Skip noisy company-wide @all announcements outside core groups
                if "@_all" in raw_txt or 'user_id="all"' in raw_txt:
                    continue
                seen_msg_ids.add(mid)
                cname = m.get("chat_name") or cid or "群聊(@我)"
                norm_m = _normalize_msg(m, cid, cname, "mention", self_open_id)
                norm_m["relevance"] = "direct_mention"
                mention_msgs.append(norm_m)
        else:
            warnings.append(f"检索@我消息失败: {at_res.get('error', {}).get('message', '')}")

        doc_res = f_doc_search.result() if f_doc_search else {"ok": False}
        candidate_docs: dict[str, dict[str, Any]] = {}
        doc_cutoff = since_dt - timedelta(days=7)
        if doc_res.get("ok"):
            for item in doc_res.get("data", {}).get("results", []):
                meta = item.get("result_meta", {})
                token = meta.get("token", "")
                url = meta.get("url", "")
                dtype = (meta.get("doc_types") or "").lower()
                if not url or dtype not in ("docx", "doc", "sheet", "bitable", "slides", ""):
                    continue
                upd = parse_dt(meta.get("update_time_iso") or meta.get("update_time"))
                last_open = parse_dt(meta.get("last_open_time_iso") or meta.get("last_open_time"))
                ref_dt = max([d for d in (upd, last_open) if d is not None], default=None)
                if ref_dt and ref_dt < doc_cutoff:
                    continue
                title = re.sub(r"<[^>]+>", "", item.get("title_highlighted") or "").strip() or token
                candidate_docs[url] = {"url": url, "title": title, "ref_dt": ref_dt}

        sorted_docs = sorted(
            candidate_docs.values(),
            key=lambda x: x["ref_dt"] or datetime(1970, 1, 1, tzinfo=TZ_CN),
            reverse=True,
        )[:6]

        if sorted_docs:
            f_comments = [pool.submit(_fetch_doc_comments, doc, since_dt) for doc in sorted_docs]
            for fut in as_completed(f_comments):
                doc_comments.extend(fut.result())

    return {
        "since": since_dt.isoformat(),
        "end": end_dt.isoformat(),
        "core_groups": core_groups,
        "self_msgs": self_msgs,
        "p2p_msgs": p2p_msgs,
        "group_msgs": group_msgs,
        "mention_msgs": mention_msgs,
        "doc_comments": doc_comments,
        "warnings": warnings,
    }
