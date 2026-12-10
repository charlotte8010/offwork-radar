"""Structured extractor for Morning Standup items and categorized Todos (LLM + rule fallback)."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from collector import TZ_CN, parse_dt
from lark_client import no_window_kwargs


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

STANDUP_KINDS = ("个人备忘", "需协调", "明日重点", "今日进展")

LLM_PROVIDERS = ("auto", "openai_compatible", "claude_cli", "rule")

_BUG_SIGNAL_RE = re.compile(
    r"(?i)(bug|报错|异常|崩溃|闪退|卡死|故障|告警|拒审|阻塞|中断|无法|失败|打不开|白屏|不显示|(?:bug|线上|紧急)修复|排查|hotfix)"
)
_SERVICE_DEPLOY_RE = re.compile(
    r"(?i)(?:^|[\s:：\]])(?:\*\*|[a-z0-9])*[a-z][a-z0-9_-]{2,}(?:server|service|admin|fe|web|api|live|app|gateway|worker|job)\b\s*(?:上线|发版|发布|部署|热更|灰度)"
)
_BUNDLED_NOISE_RE = re.compile(
    r"(?:自动打包|打包成功|打包完成|工作空间都?合并|合入主干|合并分支)"
)


def is_pure_deploy_broadcast(m: dict[str, Any], keep_bug_triage: bool = True) -> bool:
    """Return True for pure deploy/merge announcements in bystander group messages."""
    if not isinstance(m, dict):
        return False
    if m.get("is_self"):
        return False
    if m.get("relevance") in ("direct_mention", "self_participated"):
        return False
    if m.get("channel_type") in ("self_memo", "p2p", "mention"):
        return False
    txt = strip_emoji(str(m.get("content", "") or ""))
    if not txt:
        return False
    if keep_bug_triage and _BUG_SIGNAL_RE.search(txt):
        return False
    return bool(_SERVICE_DEPLOY_RE.search(txt) or _BUNDLED_NOISE_RE.search(txt))


_RESOLVED_CLOSING_RE = re.compile(
    r"(?i)(?:^|[\s，,。!！?？])(?:ok|okay|好的|好哒|收到|明白|了解|可以|没问题|就这样吧|就这样|不需要(?:额外|再)?(?:考虑|修改|改)?|不用(?:再|额外)?|不看了|太好了|太棒了|已解决|解决了|搞定|完成了|没啥问题|我觉得ok|行的|行|嗯嗯)(?:$|[\s，,。!！?？吧啦了~])"
)
_FOLLOWUP_INTENT_RE = re.compile(
    r"(?:我明天|我晚点|我待会|我一会|我周|我来|我去看|我整理|我发你|我同步|我确认|我核对|得跟|要找|还得|再问|待跟进|待确认)"
)


def mask_api_key(key: str) -> str:
    """Return a masked representation of an API key without exposing secrets."""
    clean = str(key or "").strip()
    if not clean:
        return ""
    if len(clean) <= 8:
        return "****"
    return f"{clean[:4]}...{clean[-4:]}"


def normalize_chat_completions_url(api_base: str) -> str:
    """Normalize an OpenAI-compatible base URL or relay endpoint to /chat/completions."""
    raw = str(api_base or "").strip().rstrip("/")
    if not raw:
        return ""
    if raw.endswith("/chat/completions"):
        return raw
    parsed = urllib.parse.urlparse(raw)
    path = (parsed.path or "").rstrip("/")
    if not path:
        return f"{raw}/v1/chat/completions"
    return f"{raw}/chat/completions"


def normalize_models_url(api_base: str) -> str:
    """Normalize an OpenAI-compatible base URL or relay endpoint to /models."""
    raw = str(api_base or "").strip().rstrip("/")
    if not raw:
        return ""
    if raw.endswith("/chat/completions"):
        raw = raw[: -len("/chat/completions")].rstrip("/")
    if raw.endswith("/models"):
        return raw
    parsed = urllib.parse.urlparse(raw)
    path = (parsed.path or "").rstrip("/")
    if not path:
        return f"{raw}/v1/models"
    return f"{raw}/models"


def resolve_openai_compatible_config(cfg: dict[str, Any] | None) -> dict[str, Any]:
    """Resolve effective OpenAI-compatible config (local config > env vars)."""
    llm_cfg = (cfg or {}).get("llm") if isinstance(cfg, dict) else {}
    if not isinstance(llm_cfg, dict):
        llm_cfg = {}

    cfg_key = str(llm_cfg.get("api_key") or "").strip()
    env_openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    env_deepseek_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()

    if cfg_key:
        api_key = cfg_key
        key_source = "config"
    elif env_openai_key:
        api_key = env_openai_key
        key_source = "env:OPENAI_API_KEY"
    elif env_deepseek_key:
        api_key = env_deepseek_key
        key_source = "env:DEEPSEEK_API_KEY"
    else:
        api_key = ""
        key_source = ""

    api_base = str(
        llm_cfg.get("api_base")
        or os.environ.get("OPENAI_API_BASE")
        or os.environ.get("OPENAI_BASE_URL")
        or ("https://api.deepseek.com/v1" if key_source == "env:DEEPSEEK_API_KEY" else "https://api.openai.com/v1")
    ).strip()

    model = str(
        llm_cfg.get("model")
        or os.environ.get("OPENAI_MODEL")
        or (
            "deepseek-chat"
            if ("deepseek" in api_base.lower() or key_source == "env:DEEPSEEK_API_KEY")
            else "gpt-4o-mini"
        )
    ).strip()

    try:
        raw_timeout = int(llm_cfg.get("timeout_sec") or 45)
    except (TypeError, ValueError):
        raw_timeout = 45
    timeout_sec = max(5, min(180, raw_timeout))

    return {
        "api_base": api_base,
        "api_key": api_key,
        "key_source": key_source,
        "model": model,
        "timeout_sec": timeout_sec,
    }


def strip_emoji(text: str) -> str:
    """Remove all emoji characters while preserving line breaks and bullet lists."""
    if not text:
        return ""
    cleaned = EMOJI_PATTERN.sub("", str(text))
    cleaned = cleaned.replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t]{2,}", " ", line).strip() for line in cleaned.split("\n")]
    result = "\n".join(lines).strip()
    return re.sub(r"\n{3,}", "\n\n", result)


def _make_id(prefix: str, text: str) -> str:
    norm = re.sub(r"\s+", "", text.lower())
    h = hashlib.sha1(norm.encode("utf-8")).hexdigest()[:10]
    return f"{prefix}_{h}"


def _clean_text_line(content: str) -> str:
    s = (content or "").strip()
    if not s or s.startswith("【下班归档】"):
        return ""
    if s.startswith("Android APP (") or s.startswith("iOS APP ("):
        return ""
    if s.startswith("[Image:") or s.startswith("[File:") or s.startswith("[Sticker"):
        return ""
    s = re.sub(r"!\[Image\]\([^)]+\)", "", s)
    s = re.sub(r":[A-Z_]+:", "", s)
    s = re.sub(r"@_user_\d+\s*", "", s)
    s = strip_emoji(s)
    # Skip pure URL lines with no surrounding action text
    s_no_url = re.sub(r"https?://\S+", "", s).strip()
    if not re.search(r"[\u4e00-\u9fa5A-Za-z0-9]", s_no_url):
        return ""
    # Strip pure punctuation / filler chatter
    if not re.search(r"[\u4e00-\u9fa5A-Za-z0-9]", s) or len(s) < 3:
        return ""
    return s


def _merge_self_memos(self_msgs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge consecutive '↑' or reply_to follow-up messages in self chat with their parent message."""
    merged: list[dict[str, Any]] = []
    by_mid: dict[str, dict[str, Any]] = {}
    for m in self_msgs:
        txt = _clean_text_line(m.get("content", ""))
        if not txt:
            continue
        reply_to = str(m.get("reply_to", "") or "").strip()
        if reply_to and reply_to in by_mid:
            parent = by_mid[reply_to]
            parent["content"] = f"{parent['content']}（补充：{txt}）"
            continue
        if (txt.startswith("↑") or txt.startswith("^")) and merged:
            extra = txt.lstrip("↑^ ").strip()
            if extra:
                merged[-1]["content"] = f"{merged[-1]['content']}（补充：{extra}）"
            continue
        item = dict(m)
        item["content"] = txt
        merged.append(item)
        mid = str(item.get("message_id", "") or "").strip()
        if mid:
            by_mid[mid] = item
    return merged


def _split_numbered_items(text: str) -> list[str]:
    """Split numbered lines like '1. xxx / 2. yyy' or multiline items."""
    body = re.sub(r"^(?:明天)?早会[：:\s]*", "", text.strip())
    lines = [ln.strip() for ln in re.split(r"[\r\n]+", body) if ln.strip()]
    items: list[str] = []
    for ln in lines:
        parts = re.split(r"(?:^|\s)\d+[.、]\s*", ln)
        parts = [p.strip() for p in parts if p.strip()]
        if parts:
            items.extend(parts)
        else:
            items.append(ln)
    return items


def _infer_category_and_tag(text: str, chat_name: str, categories: list[str]) -> tuple[str, str]:
    blob = f"{chat_name} {text}"
    low = blob.lower()

    # Sub-tag inference
    sub_tag = "常规事项"
    ver_m = re.search(r"(?i)(v\d+\.\d+(?:\.\d+)?)", blob)
    if ver_m:
        ver_str = ver_m.group(1).upper()
        sub_tag = ver_str
    elif "规划" in blob or "roadmap" in low:
        sub_tag = "长期规划"
    elif "渠道" in blob or "ios" in low or "拒审" in blob or "审核" in blob or "合规" in blob or "风控" in blob:
        if "合规" in blob or "风控" in blob:
            sub_tag = "合规与风控"
        elif "ios" in low or "拒审" in blob or "审核" in blob:
            sub_tag = "应用商店审核"
        else:
            sub_tag = "渠道审核"
    elif "会员" in blob or "月卡" in blob or "季卡" in blob or "年卡" in blob or "svip" in low:
        sub_tag = "会员权益"
    elif "复盘" in blob or "单用户价值" in blob or "结论" in blob or "roi" in low or "周报" in blob:
        sub_tag = "数据复盘"

    # Category inference
    if any(k in low for k in ("规划", "roadmap")):
        cat = "长期规划"
    elif any(k in low for k in ("拒审", "ios", "审核", "隐私", "合规", "风控", "渠道")):
        cat = "渠道与审核"
    elif any(k in low for k in ("复盘", "单用户价值", "结论", "数据", "周报", "roi", "留存", "转化")):
        cat = "数据复盘"
    elif any(k in low for k in ("版本", "v1.", "v2.", "上线", "会员", "权益", "打包", "验收", "热更", "走查")):
        cat = "版本迭代"
    else:
        cat = "日常协作"

    if cat not in categories:
        categories.append(cat)
    return cat, sub_tag


def _infer_due_date(text: str, ref_dt: datetime) -> str:
    low = text.lower()
    if "今天" in text or "今日" in text or "下班前" in text:
        return ref_dt.strftime("%Y-%m-%d")
    if "明天" in text or "明日" in text or "早会" in text:
        return (ref_dt + timedelta(days=1)).strftime("%Y-%m-%d")
    if "后天" in text:
        return (ref_dt + timedelta(days=2)).strftime("%Y-%m-%d")
    if "这个版本" in text or "本版本" in text:
        return "本版本内"
    text_no_ver = re.sub(r"(?i)v?\d+\.\d+\.\d+", "", text)
    m_date = re.search(r"(\d{1,2})[./月](\d{1,2})[日号]?", text_no_ver)
    if m_date:
        mm, dd = int(m_date.group(1)), int(m_date.group(2))
        if 1 <= mm <= 12 and 1 <= dd <= 31:
            return f"{ref_dt.year}-{mm:02d}-{dd:02d}"
    weekdays = {"周一": 0, "周二": 1, "周三": 2, "周四": 3, "周五": 4, "周六": 5, "周日": 6}
    for wk, wd in weekdays.items():
        if wk in text:
            diff = (wd - ref_dt.weekday()) % 7
            if diff == 0 and ("下" + wk) in text:
                diff = 7
            return (ref_dt + timedelta(days=diff)).strftime("%Y-%m-%d")
    if "高" in low or "尽快" in text or "紧急" in text:
        return (ref_dt + timedelta(days=1)).strftime("%Y-%m-%d")
    return "待定"


def _infer_ask_and_prepare(text: str, chat_name: str, is_p2p_peer: bool) -> tuple[str, str]:
    ask_who = "暂无需追问"
    prepare = "梳理需求背景与当前状态"

    # Explicit "找XX" / "问XX" / "@XX"
    m_ask = re.search(
        r"(?:找|问一下|问下|问|确认下|联系|找一下)\s*([A-Za-z0-9\u4e00-\u9fa5]{1,5}?(?:哥|姐|总|老师|同学)|[A-Za-z0-9\u4e00-\u9fa5]{2,3})(?=[去来把对聊看确说]|$|[，,。\s（(])",
        text,
    )
    if m_ask:
        who = m_ask.group(1)
        bad_words = {"一下", "一个", "什么", "哪里", "原因", "结论", "位置", "探索页", "优化", "我们", "大家", "是否", "能不能", "今天", "明天"}
        if who not in bad_words and not any(b in who for b in ("探索", "优化", "版本", "需求", "数据")):
            extra = ""
            m_par = re.search(r"[（(]([^）)]{2,20})[）)]", text[m_ask.end():])
            if m_par:
                extra = f"（{m_par.group(1)}）"
            ask_who = f"{who}{extra}"
    elif is_p2p_peer and chat_name.startswith("私聊:"):
        ask_who = chat_name.split(":", 1)[1]

    if "登录" in text or "手机" in text:
        prepare = "提前预约登录验证码与账号权限"
    elif "结论" in text or "原因" in text or "单用户价值" in text or "复盘" in text:
        prepare = "拉取对应周期留存、付费与分渠道明细数据"
    elif "会员" in text or "权益" in text or "折算" in text:
        prepare = "核对现有会员文档权益矩阵与价格配置表"
    elif "拒审" in text or "ab版" in text.lower() or "审核" in text:
        prepare = "导出后台历史提审与被拒原因截图"
    elif "文档" in text or "评论" in text or "http" in text:
        prepare = "打开关联飞书文档核对修改上下文"
    elif "直播" in text or "榜单" in text or "派单" in text:
        prepare = "整理对应页面交互位置与竞品参考截图"

    return strip_emoji(ask_who), strip_emoji(prepare)


def _is_resolved_in_chat(
    chat_msgs: list[dict[str, Any]],
    idx: int,
    is_strong_action: bool,
) -> bool:
    """Return True if user already replied and closed the topic without creating a new follow-up."""
    cur = chat_msgs[idx]
    cur_dt = parse_dt(cur.get("create_time"))
    upper = min(len(chat_msgs), idx + 9)
    for j in range(idx + 1, upper):
        nxt = chat_msgs[j]
        nxt_dt = parse_dt(nxt.get("create_time"))
        if cur_dt and nxt_dt:
            delta = (nxt_dt - cur_dt).total_seconds()
            if delta < 0:
                continue
            if delta > 1200:
                break
        if not nxt.get("is_self"):
            continue
        reply_txt = _clean_text_line(nxt.get("content", ""))
        if not reply_txt:
            continue
        if _FOLLOWUP_INTENT_RE.search(reply_txt):
            return False
        if not is_strong_action:
            return True
        if _RESOLVED_CLOSING_RE.search(reply_txt):
            return True
    return False


def rule_fallback_analyze(
    signals: dict[str, Any],
    cfg: dict[str, Any],
    standup_note: str = "",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Deterministic zero-dependency extractor tuned for Feishu memos, P2P, groups, and doc comments."""
    now = now or datetime.now(TZ_CN)
    today_str = now.strftime("%Y-%m-%d")
    categories = list(cfg.get("categories", ["版本迭代", "2027规划", "马甲包与审核", "数据复盘", "日常协作"]))

    standup: list[dict[str, Any]] = []
    todos: list[dict[str, Any]] = []

    # 0. Manual standup note from launcher
    if standup_note and standup_note.strip():
        for line in _split_numbered_items(strip_emoji(standup_note)):
            standup.append(
                {
                    "id": _make_id("st", line),
                    "kind": "个人备忘",
                    "text": line,
                    "source_label": "下班归档手动输入",
                    "source_url": "",
                    "done": False,
                }
            )

    # 1. Self memo chat (highest fidelity personal backlog)
    self_msgs = _merge_self_memos(signals.get("self_msgs", []))
    for m in reversed(self_msgs):  # newest first
        txt = m["content"]
        url = m.get("app_link", "")
        if re.match(r"^(?:明天)?早会[：:\s]", txt):
            for part in _split_numbered_items(txt):
                kind = "需协调" if any(k in part for k in ("问", "确认", "对齐", "拉齐")) else "个人备忘"
                standup.append(
                    {
                        "id": _make_id("st", part),
                        "kind": kind,
                        "text": part,
                        "source_label": "个人私聊备忘",
                        "source_url": url,
                        "done": False,
                    }
                )
                cat, sub = _infer_category_and_tag(part, "个人备忘", categories)
                ask_who, prepare = _infer_ask_and_prepare(part, "个人备忘", False)
                todos.append(
                    {
                        "id": _make_id("td", part),
                        "title": part,
                        "category": cat,
                        "sub_tag": sub,
                        "priority": "high",
                        "due_date": (now + timedelta(days=1)).strftime("%Y-%m-%d"),
                        "prepare": prepare,
                        "ask_who": ask_who,
                        "is_self_promise": False,
                        "source_label": "个人私聊早会备忘",
                        "source_url": url,
                        "done": False,
                        "created_date": today_str,
                    }
                )
            continue

        # Multi-topic self line like "渠道整改、业务复盘、季度规划"
        cat, sub = _infer_category_and_tag(txt, "个人备忘", categories)
        due = _infer_due_date(txt, now)
        ask_who, prepare = _infer_ask_and_prepare(txt, "个人备忘", False)
        prio = "high" if any(k in txt for k in ("这个版本", "拒审", "结论", "明天", "上线", "27roadmap", "2027")) else "medium"
        todos.append(
            {
                "id": _make_id("td", txt),
                "title": txt,
                "category": cat,
                "sub_tag": sub,
                "priority": prio,
                "due_date": due,
                "prepare": prepare,
                "ask_who": ask_who,
                "is_self_promise": False,
                "source_label": f"个人备忘 ({m.get('create_time', '')})",
                "source_url": url,
                "done": False,
                "created_date": today_str,
            }
        )

    # 2. P2P chats & Group chats & Mentions
    promise_kw = ("我明天", "我晚点", "我待会", "我一会", "我周", "我来", "我去看", "我整理", "我发你", "我同步", "我确认")
    action_kw = ("需要", "麻烦", "请", "帮忙", "确认", "看一下", "同步", "发我", "给出", "补充", "验收", "排期", "下掉", "改一下", "上线", "拒审", "截止")

    keep_bug_triage = bool(cfg.get("relevance_rules", {}).get("keep_bug_triage", True))
    raw_chat_msgs = [
        *signals.get("p2p_msgs", []),
        *signals.get("mention_msgs", []),
        *signals.get("group_msgs", []),
    ]
    by_chat_fallback: dict[str, list[dict[str, Any]]] = {}
    seen_fallback_mids: set[str] = set()
    for m in raw_chat_msgs:
        mid = str(m.get("message_id", "") or "")
        if mid and mid in seen_fallback_mids:
            continue
        if mid:
            seen_fallback_mids.add(mid)
        ckey = str(m.get("chat_id") or m.get("chat_name") or "")
        by_chat_fallback.setdefault(ckey, []).append(m)

    for ckey, chat_msgs in by_chat_fallback.items():
        chat_msgs.sort(key=lambda x: str(x.get("create_time", "") or ""))
        for idx, m in enumerate(chat_msgs):
            txt = _clean_text_line(m.get("content", ""))
            if not txt or len(txt) < 6:
                continue
            if m.get("sender_type") == "bot":
                continue
            is_self = bool(m.get("is_self"))
            ch_type = m.get("channel_type", "")
            relevance = str(m.get("relevance") or "")
            is_high_rel = ch_type in ("p2p", "mention") or relevance in (
                "direct_mention",
                "self_participated",
            )
            if not is_high_rel and is_pure_deploy_broadcast(m, keep_bug_triage=keep_bug_triage):
                continue
            is_promise = is_self and any(k in txt for k in promise_kw)
            has_action_kw = any(k in txt for k in action_kw)
            is_rhetorical_q = ("？！" in txt or "！？" in txt or "哈哈" in txt) and not has_action_kw
            is_question = (not is_rhetorical_q) and ("?" in txt or "？" in txt) and len(txt) >= 8
            if is_high_rel:
                is_strong_action = ch_type == "mention" or relevance == "direct_mention" or has_action_kw
                is_request = (not is_self) and (is_strong_action or is_question)
            else:
                is_strong_action = False
                is_request = (not is_self) and bool(
                    keep_bug_triage and _BUG_SIGNAL_RE.search(txt) and len(txt) >= 10
                )

            if not (is_promise or is_request):
                continue
            # Skip short conversational acks
            if txt in ("好的", "收到", "没问题", "谢谢", "辛苦", "可以", "ok", "OK", "嗯嗯"):
                continue
            if is_request and _is_resolved_in_chat(chat_msgs, idx, is_strong_action):
                continue

            title = txt if len(txt) <= 72 else (txt[:69] + "...")
            if is_promise:
                title = f"[个人承诺] {title}"
            cat, sub = _infer_category_and_tag(txt, m.get("chat_name", ""), categories)
            due = _infer_due_date(txt, now)
            ask_who, prepare = _infer_ask_and_prepare(txt, m.get("chat_name", ""), ch_type == "p2p" and not is_self)
            sender_label = m.get("sender_name") or "对方"
            todos.append(
                {
                    "id": _make_id("td", f"{m.get('chat_name')}_{title}"),
                    "title": title,
                    "category": cat,
                    "sub_tag": sub,
                    "priority": "high" if (ch_type == "mention" or is_promise or due != "待定") else "medium",
                    "due_date": due,
                    "prepare": prepare,
                    "ask_who": ask_who if ask_who != "暂无需追问" else (sender_label if not is_self else "对方确认验收"),
                    "is_self_promise": is_promise,
                    "source_label": f"{m.get('chat_name', '')} · {sender_label}",
                    "source_url": m.get("app_link", ""),
                    "done": False,
                    "created_date": today_str,
                }
            )

    # 3. Document comments
    for cm in signals.get("doc_comments", []):
        txt = strip_emoji(cm.get("text", ""))
        if not txt:
            continue
        doc_title = strip_emoji(cm.get("doc_title", "云文档"))
        title = f"处理文档评论《{doc_title}》: {txt[:56]}"
        cat, sub = _infer_category_and_tag(f"{doc_title} {txt}", doc_title, categories)
        todos.append(
            {
                "id": _make_id("td", f"{doc_title}_{txt}"),
                "title": title,
                "category": cat,
                "sub_tag": sub,
                "priority": "high",
                "due_date": (now + timedelta(days=1)).strftime("%Y-%m-%d"),
                "prepare": f"核对引用段落：{strip_emoji(cm.get('quote', ''))[:40] or '查看评论定位'}",
                "ask_who": "评论发起人",
                "is_self_promise": False,
                "source_label": f"文档评论 · {doc_title}",
                "source_url": cm.get("doc_url", ""),
                "done": False,
                "created_date": today_str,
            }
        )

    # Supplement standup with top urgent items if standup is still sparse
    seen_st = {s["id"] for s in standup}
    seen_texts = {re.sub(r"\s+", "", s["text"]) for s in standup}
    for td in todos:
        if len(standup) >= 6:
            break
        if td["priority"] == "high" and not td["title"].startswith("[个人承诺]"):
            if re.sub(r"\s+", "", td["title"]) in seen_texts:
                continue
            kind = "需协调" if td["ask_who"] != "暂无需追问" else "明日重点"
            text = td["title"]
            if td["ask_who"] != "暂无需追问":
                text = f"{text}（对接：{td['ask_who']}）"
            sid = _make_id("st", text)
            if sid not in seen_st:
                seen_st.add(sid)
                seen_texts.add(re.sub(r"\s+", "", td["title"]))
                standup.append(
                    {
                        "id": sid,
                        "kind": kind,
                        "text": text,
                        "source_label": td["source_label"],
                        "source_url": td["source_url"],
                        "done": False,
                    }
                )

    return {
        "standup": standup,
        "todos": todos,
        "engine": "rule_fallback",
    }


def _prompt_msg_text(m: dict[str, Any]) -> str:
    txt = _clean_text_line(m.get("content", ""))
    has_img = bool(m.get("image_keys"))
    if txt:
        return f"{txt} [附带图片]" if has_img else txt
    if has_img and (m.get("channel_type") in ("self_memo", "p2p") or m.get("is_self")):
        return "[图片消息]"
    return ""


def _compact_existing_items_for_prompt(
    existing_items: list[dict[str, Any]] | None,
    now: datetime,
) -> list[dict[str, Any]]:
    if not existing_items:
        return []
    cutoff_date = (now - timedelta(days=3)).strftime("%Y-%m-%d")
    selected: list[dict[str, Any]] = []
    for item in existing_items:
        if not isinstance(item, dict):
            continue
        done = bool(item.get("done", False))
        on_hold = bool(item.get("on_hold", False))
        created = str(item.get("created_date", "") or "")
        if done and created and created < cutoff_date:
            continue
        title = _item_title(item)
        if not title:
            continue
        selected.append(
            {
                "item_key": str(item.get("id") or item.get("item_key") or ""),
                "section": str(item.get("section", "todo") or "todo"),
                "title": title[:160],
                "done": done,
                "on_hold": on_hold,
                "source_url": str(item.get("source_url", "") or ""),
            }
        )
    selected.sort(key=lambda x: (1 if x["done"] else 0))
    return selected[:80]


def _compact_existing_topics_for_prompt(
    existing_topics: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    if not existing_topics:
        return []
    priority_order = {"blocked": 0, "active": 1, "on_hold": 2, "suggested": 3, "done": 4}
    valid_topics = [t for t in existing_topics if isinstance(t, dict) and t.get("name")]

    def _topic_sort_key(t: dict[str, Any]) -> tuple[int, str]:
        return (
            priority_order.get(str(t.get("status", "active")), 2),
            "" if not t.get("last_activity_date") else str(t.get("last_activity_date")),
        )

    valid_ids = {str(t.get("id", "") or ""): t for t in valid_topics if t.get("id")}
    top_level: list[dict[str, Any]] = []
    children_by_parent: dict[str, list[dict[str, Any]]] = {}
    for t in valid_topics:
        pid = str(t.get("parent_id") or "").strip()
        if pid and pid in valid_ids and pid != str(t.get("id", "") or ""):
            children_by_parent.setdefault(pid, []).append(t)
        else:
            top_level.append(t)

    top_level.sort(key=_topic_sort_key)
    ordered: list[dict[str, Any]] = []
    for pt in top_level:
        ordered.append(pt)
        pt_id = str(pt.get("id", "") or "")
        if pt_id and pt_id in children_by_parent:
            children = sorted(children_by_parent[pt_id], key=_topic_sort_key)
            ordered.extend(children)

    compact: list[dict[str, Any]] = []
    for t in ordered[:60]:
        entry: dict[str, Any] = {
            "topic_key": str(t.get("topic_key", "") or ""),
            "name": strip_emoji(str(t.get("name", "") or ""))[:80],
            "status": str(t.get("status", "active") or "active"),
            "category": strip_emoji(str(t.get("category", "") or "")),
            "summary": strip_emoji(str(t.get("summary", "") or ""))[:140],
        }
        parent_name = strip_emoji(str(t.get("parent_name") or "")).strip()
        if parent_name:
            entry["parent"] = parent_name[:48]
            path_val = strip_emoji(str(t.get("path") or f"{parent_name} / {entry['name']}")).strip()
            entry["path"] = path_val[:96]
        compact.append(entry)
    return compact


def _build_llm_prompt(
    signals: dict[str, Any],
    cfg: dict[str, Any],
    standup_note: str,
    now: datetime,
    existing_items: list[dict[str, Any]] | None = None,
    existing_topics: list[dict[str, Any]] | None = None,
    dismissed_items: list[dict[str, Any]] | None = None,
) -> str:
    rel_rules = cfg.get("relevance_rules") if isinstance(cfg.get("relevance_rules"), dict) else {}
    user_role = str(rel_rules.get("role") or "产品经理").strip() or "产品经理"
    keep_bug_triage = bool(rel_rules.get("keep_bug_triage", True))
    exclude_topics = list(rel_rules.get("exclude_bystander_topics") or [])

    compact_self = [
        {"time": m["create_time"], "text": m["content"][:300], "url": m["app_link"]}
        for m in _merge_self_memos(signals.get("self_msgs", []))
    ]
    for m in signals.get("self_msgs", []):
        if m.get("image_keys") and not _clean_text_line(m.get("content", "")):
            compact_self.append({"time": m["create_time"], "text": "[图片消息]", "url": m["app_link"]})
    compact_self.sort(key=lambda x: str(x.get("time", "")))

    p2p_candidates = [
        m for m in signals.get("p2p_msgs", []) if _prompt_msg_text(m)
    ]
    p2p_candidates.sort(key=lambda m: str(m.get("create_time", "") or ""))
    compact_p2p = [
        {
            "chat": m["chat_name"],
            "sender": "我" if m["is_self"] else m["sender_name"],
            "time": m["create_time"],
            "text": _prompt_msg_text(m)[:220],
            "url": m["app_link"],
        }
        for m in p2p_candidates[-60:]
    ]

    rel_weight = {"direct_mention": 0, "self_participated": 1, "bystander": 2}
    raw_group_candidates: list[dict[str, Any]] = []
    for m in (*signals.get("mention_msgs", []), *signals.get("group_msgs", [])):
        if not _prompt_msg_text(m):
            continue
        if m.get("sender_type") == "bot" or "打包" in (m.get("sender_name") or ""):
            continue
        if is_pure_deploy_broadcast(m, keep_bug_triage=keep_bug_triage):
            continue
        raw_group_candidates.append(m)

    raw_group_candidates.sort(
        key=lambda m: (
            rel_weight.get(
                str(m.get("relevance") or ("direct_mention" if m.get("channel_type") == "mention" else "bystander")),
                2,
            ),
            str(m.get("create_time") or ""),
        )
    )
    compact_group = [
        {
            "chat": m["chat_name"],
            "sender": "我" if m["is_self"] else m["sender_name"],
            "relevance": str(
                m.get("relevance")
                or ("direct_mention" if m.get("channel_type") == "mention" else "bystander")
            ),
            "time": m["create_time"],
            "text": _prompt_msg_text(m)[:240],
            "url": m["app_link"],
        }
        for m in raw_group_candidates
    ][:80]

    compact_docs = signals.get("doc_comments", [])[:20]
    compact_existing = _compact_existing_items_for_prompt(existing_items, now)
    compact_topics = _compact_existing_topics_for_prompt(existing_topics)

    payload: dict[str, Any] = {
        "today": now.strftime("%Y-%m-%d (%A)"),
        "user_name": cfg.get("user", {}).get("name", ""),
        "user_role": user_role,
        "keep_bug_triage": keep_bug_triage,
        "exclude_bystander_topics": exclude_topics,
        "preferred_categories": cfg.get("categories", []),
        "manual_standup_note": standup_note,
        "existing_board_items": compact_existing,
        "existing_topics": compact_topics,
        "self_memo_messages": compact_self,
        "p2p_messages": compact_p2p,
        "group_and_mention_messages": compact_group,
        "unresolved_doc_comments": compact_docs,
    }

    return (
        f"你是极简高效的个人工作助理，服务对象是一位「{user_role}」。请根据以下增量飞书消息与文档评论，提炼「明日早会发言清单」、「结构化待办清单」以及「专项事项每日进度」。\n"
        "严格要求：\n"
        "1. 绝对禁止输出任何 Emoji 表情符号（包括对勾、圆点、火苗等符号，一律使用纯中文和标准标点）。\n"
        "2. 仅输出合法 JSON，不要包含 Markdown 代码块包裹或多余解释。\n"
        "3. 去重对齐：existing_board_items 是看板上已经存在的条目（含已归档 done=true 的旧条目）。如果某件事已在 existing_board_items 中存在且没有实质性新进展（尤其是同一条消息或同义复述），严禁重复输出！如果新消息是对某条未完成已有事项的进展补充或口径更新，请在该输出对象中附带 \"merge_into_key\": \"<对应item_key>\"，系统会原地更新而非新建重复卡片。\n"
        "4. 必保通道（高召回底线，严禁漏掉未闭环事项）：\n"
        "   - self_memo_messages、manual_standup_note、unresolved_doc_comments 中的工作事项必须完整提炼；\n"
        "   - p2p_messages（所有私聊）与 group_and_mention_messages 中 relevance 为 \"direct_mention\" 或 \"self_participated\" 的消息里，凡是尚未解决的跟进/协同/排期/审核/产品/Bug事项必须完整保留，不得误删；\n"
        "   - 但必须按时间顺序完整阅读同一会话上下文：如果对方提问、发设计图或确认口径后，后续消息中本人已给出明确答复或双方已达成一致收口（如“ok / 我觉得ok / 就这样 / 不需要额外考虑 / 迁好了 / 太好了”），且没有遗留需要我后续跟进的新动作，属于已当场聊完闭环，严禁生成 todo 待办（仅当结论对 existing_topics 有明确里程碑推进时，才写入简短 topic_updates 或 今日进展）。\n"
        "5. 旁观群聊精准降噪（仅作用于 relevance=\"bystander\" 的群消息）：\n"
        "   - 当 relevance=\"bystander\" 时，结合用户角色「" + user_role + "」仅根据 exclude_bystander_topics 过滤纯非本人职责内容（纯单个服务上线/打包/合分支播报、纯底层技术运维与参数调优、纯投放与广告运营日常如返点/媒体对账/归因/回传参数，以及群内明确 A @B 对话派活且不需要产品介入的他人事务）；\n"
        "   - 务必保留旁观群聊中的线上 Bug 排查、异常告警、功能故障/闪退分析与渠道审核拒审阻塞问题，以及产品版本上线/全量进度同步和与 existing_topics（当前在跟事项）相关的实质进展。\n"
        "6. standup 数组置顶明天早会要说的内容：优先拆分 manual_standup_note 和 self_memo_messages 中明确带“早会/明天早会”的条目；再补充 2-4 条今日重要进展或明日需协调重点。kind 只能是：个人备忘、需协调、明日重点、今日进展。\n"
        "7. todos 数组仅提取真正需要本人后续跟进的工作事项（严禁把已当场聊完闭环的对话、纯生活闲聊、无实质动作的碎句或仅有 [图片消息] 但上下文无未完待办动作的聊天写入 todos）；category 优先归入 preferred_categories（如 版本迭代、长期规划、渠道与审核、数据复盘、日常协作）；sub_tag 给出精准短标签；due_date 换算成 YYYY-MM-DD 或节点词（无则“待定”）；prepare 写前置动作，ask_who 写需找谁确认什么（无则“暂无需追问”）。\n"
        "8. 事项进度归集：existing_topics 是用户长期跟进的专项清单。若 todo 明确属于某个专项，填入 topic_key 或 topic_name；topic_updates 数组提取各专项新进展（命中填 topic_key 且 is_new_topic=false；仅当出现明确跨多日持续推进的新大专项时设 is_new_topic=true，禁止把一次性琐事拆成新专项）。若已有事项存在父事项与子需求（带有 parent / path 字段，如「产品 V5.7 / 派单优化」），当对话讨论某个具体子需求时，必须优先匹配并填入该具体子需求的 topic_key 和 topic_name，不要笼统归到父版本事项；只有讨论整体发版/公共排期或尚未建立对应子需求时，才归到父事项。\n"
        "9. 可读性排版规范（必须严格遵守）：\n"
        "   - 拒绝一大坨不分行的长段落！在 topic_updates 的 progress、summary 以及 todos 的 prepare 中，凡是包含 2 个及以上要点、多个子需求、或“进展 + 卡点/下一步”的，必须使用短句子，并用换行符 \\n 分段配合「- 要点」无序列表分行展示（每行尽量不超过 25-35 字）；\n"
        "   - 例如进展写法：\"已对齐 5.7 范围：\\n- 纳入：咨询师派单、服务时长修改\\n- 待定：评价维度调整\\n\\n卡点：需先和研发确认接口排期\"；单条简单结论也保持精炼短句。\n"
        "10. JSON 格式必须为：\n"
        '{"standup":[{"kind":"个人备忘","text":"...","source_label":"...","source_url":"...","merge_into_key":""}],'
        '"todos":[{"title":"...","category":"...","sub_tag":"...","priority":"high|medium|low","due_date":"...","prepare":"...","ask_who":"...","is_self_promise":false,"source_label":"...","source_url":"...","merge_into_key":"","topic_key":"","topic_name":""}],'
        '"topic_updates":[{"topic_key":"","topic_name":"...","is_new_topic":false,"category":"...","summary":"简明短句或分段列表概括当前阶段","owners":"相关人","log_date":"YYYY-MM-DD","progress":"多分段短句+列表描述具体进展","source_label":"...","source_url":"..."}]}\n\n'
        f"输入数据：\n{json.dumps(payload, ensure_ascii=False)}"
    )


def _load_ai_service_key() -> str:
    env_key = os.environ.get("AI_SERVICE_LLM_API_KEY", "").strip()
    if env_key:
        return env_key
    key_file = Path.home() / ".config" / "ai-service-llm" / "api-key"
    try:
        if key_file.is_file():
            return key_file.read_text(encoding="utf-8").strip()
    except Exception:
        pass
    return ""


def _try_ai_service_gateway(prompt: str, cfg: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    api_key = _load_ai_service_key()
    gateway_url = str(
        cfg.get("llm", {}).get("gateway_url")
        or os.environ.get("AI_SERVICE_LLM_BASE_URL", "")
    ).strip()
    if not api_key or not gateway_url:
        return None, "未配置自定义 LLM 网关地址或密钥"
    model = cfg.get("llm", {}).get("gateway_model") or "deepseek-flash"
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
        gateway_url,
        data=body,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            content = data["choices"][0]["message"]["content"]
            m = re.search(r"\{[\s\S]*\}", content)
            if m:
                parsed = json.loads(m.group(0))
                if isinstance(parsed, dict) and ("standup" in parsed or "todos" in parsed):
                    return parsed, ""
            return None, "ai-service-llm 网关返回 JSON 格式不符合要求"
    except Exception as exc:
        err_msg = str(exc).replace(api_key, "***")
        return None, f"ai-service-llm 网关调用失败: {err_msg[:160]}"


def _try_claude_cli(prompt: str, timeout_sec: int) -> tuple[dict[str, Any] | None, str]:
    exe = shutil.which("claude.cmd") or shutil.which("claude")
    if not exe:
        return None, "未找到 claude CLI"
    proc = None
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
        stdout, stderr = proc.communicate(input=prompt, timeout=timeout_sec)
    except subprocess.TimeoutExpired:
        if proc is not None:
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    **no_window_kwargs(),
                )
            except Exception:
                proc.kill()
        return None, f"claude_cli 超时({timeout_sec}s)"
    except Exception as exc:
        return None, f"claude_cli 执行异常: {str(exc)[:120]}"
    if proc.returncode != 0:
        err_txt = (stdout or stderr or "").strip().splitlines()
        hint = err_txt[0][:160] if err_txt else f"returncode={proc.returncode}"
        return None, f"claude_cli 失败: {hint}"
    raw = (stdout or "").strip()
    m = re.search(r"\{[\s\S]*\}", raw)
    if not m:
        return None, "claude_cli 返回无有效 JSON"
    try:
        parsed = json.loads(m.group(0))
        if isinstance(parsed, dict) and ("standup" in parsed or "todos" in parsed):
            return parsed, ""
    except json.JSONDecodeError:
        return None, "claude_cli 返回 JSON 解析失败"
    return None, "claude_cli 返回结构缺少 standup/todos"


def _extract_json_payload(raw: str) -> dict[str, Any] | None:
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
        if isinstance(parsed, dict) and ("standup" in parsed or "todos" in parsed):
            return parsed
    except json.JSONDecodeError:
        return None
    return None


def _sanitize_error(exc: Exception, api_key: str) -> str:
    msg = str(exc)
    if isinstance(exc, urllib.error.HTTPError):
        try:
            body_txt = exc.read().decode("utf-8", errors="replace").strip()
            if body_txt:
                msg = f"HTTP {exc.code}: {body_txt[:220]}"
            else:
                msg = f"HTTP {exc.code}: {exc.reason}"
        except Exception:
            msg = f"HTTP {exc.code}"
    if api_key:
        msg = msg.replace(api_key, "***")
    return msg[:220]


def _try_openai_compatible(prompt: str, cfg: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    resolved = resolve_openai_compatible_config(cfg)
    api_key = resolved["api_key"]
    if not api_key:
        return None, "未配置 OpenAI 兼容 API Key"
    endpoint = normalize_chat_completions_url(resolved["api_base"])
    if not endpoint.startswith(("http://", "https://")):
        return None, "OpenAI 兼容接口地址需以 http:// 或 https:// 开头"
    model = resolved["model"] or "gpt-4o-mini"
    timeout_sec = int(resolved["timeout_sec"])

    body = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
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
            content = str((choices[0].get("message") or {}).get("content") or "") if choices else ""
            parsed = _extract_json_payload(content)
            if parsed:
                return parsed, ""
            return None, f"OpenAI 兼容接口（{model}）返回内容不含有效 JSON"
    except Exception as exc:
        return None, f"OpenAI 兼容接口调用失败: {_sanitize_error(exc, api_key)}"


def test_llm_connection(
    api_base: str,
    api_key: str,
    model: str,
    timeout_sec: int = 15,
) -> dict[str, Any]:
    """Send a minimal probe request to verify relay/OpenAI-compatible API connectivity."""
    clean_base = str(api_base or "").strip()
    clean_key = str(api_key or "").strip()
    clean_model = str(model or "").strip()
    endpoint = normalize_chat_completions_url(clean_base)

    if not endpoint or not endpoint.startswith(("http://", "https://")):
        return {
            "ok": False,
            "latency_ms": 0,
            "endpoint": endpoint,
            "model": clean_model,
            "reply": "",
            "message": "接口地址需以 http:// 或 https:// 开头",
        }
    if not clean_key:
        return {
            "ok": False,
            "latency_ms": 0,
            "endpoint": endpoint,
            "model": clean_model,
            "reply": "",
            "message": "请先填写 API Key",
        }
    if not clean_model:
        return {
            "ok": False,
            "latency_ms": 0,
            "endpoint": endpoint,
            "model": clean_model,
            "reply": "",
            "message": "请先填写模型名称（Model）",
        }

    safe_timeout = max(3, min(60, int(timeout_sec or 15)))
    body = json.dumps(
        {
            "model": clean_model,
            "messages": [{"role": "user", "content": "Reply with OK"}],
            "max_tokens": 16,
            "temperature": 0,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {clean_key}",
            "User-Agent": "OffworkRadar/1.0",
        },
        method="POST",
    )
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=safe_timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            latency_ms = int((time.monotonic() - t0) * 1000)
            data = json.loads(raw)
            choices = data.get("choices") or []
            if not choices:
                return {
                    "ok": False,
                    "latency_ms": latency_ms,
                    "endpoint": endpoint,
                    "model": clean_model,
                    "reply": "",
                    "message": "接口返回缺少 choices 字段，请检查是否兼容 OpenAI 格式",
                }
            reply = str((choices[0].get("message") or {}).get("content") or "").strip()[:120]
            resp_model = str(data.get("model") or clean_model)
            return {
                "ok": True,
                "latency_ms": latency_ms,
                "endpoint": endpoint,
                "model": resp_model,
                "reply": reply or "OK",
                "message": f"连接成功（{latency_ms} ms，模型：{resp_model}）",
            }
    except Exception as exc:
        latency_ms = int((time.monotonic() - t0) * 1000)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "endpoint": endpoint,
            "model": clean_model,
            "reply": "",
            "message": f"连接失败（{latency_ms} ms）：{_sanitize_error(exc, clean_key)}",
        }


def fetch_llm_models(
    api_base: str,
    api_key: str = "",
    timeout_sec: int = 15,
) -> dict[str, Any]:
    """Fetch available model IDs from an OpenAI-compatible /models endpoint."""
    clean_base = str(api_base or "").strip()
    clean_key = str(api_key or "").strip()
    endpoint = normalize_models_url(clean_base)

    if not endpoint or not endpoint.startswith(("http://", "https://")):
        return {
            "ok": False,
            "models": [],
            "endpoint": endpoint,
            "latency_ms": 0,
            "message": "接口地址需以 http:// 或 https:// 开头",
        }

    headers = {"User-Agent": "OffworkRadar/1.0", "Accept": "application/json"}
    if clean_key:
        headers["Authorization"] = f"Bearer {clean_key}"

    safe_timeout = max(3, min(60, int(timeout_sec or 15)))
    req = urllib.request.Request(endpoint, headers=headers, method="GET")
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=safe_timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            latency_ms = int((time.monotonic() - t0) * 1000)
            payload = json.loads(raw)

            raw_items: list[Any] = []
            if isinstance(payload, list):
                raw_items = payload
            elif isinstance(payload, dict):
                if isinstance(payload.get("data"), list):
                    raw_items = payload["data"]
                elif isinstance(payload.get("models"), list):
                    raw_items = payload["models"]

            seen: set[str] = set()
            models: list[str] = []
            for entry in raw_items:
                mid = ""
                if isinstance(entry, str):
                    mid = entry.strip()
                elif isinstance(entry, dict):
                    mid = str(entry.get("id") or entry.get("name") or "").strip()
                if mid and mid not in seen:
                    seen.add(mid)
                    models.append(mid)
                    if len(models) >= 500:
                        break

            if not models:
                return {
                    "ok": False,
                    "models": [],
                    "endpoint": endpoint,
                    "latency_ms": latency_ms,
                    "message": f"接口已响应（{latency_ms} ms），但未返回可用模型列表（可手动填写模型名）",
                }
            return {
                "ok": True,
                "models": models,
                "endpoint": endpoint,
                "latency_ms": latency_ms,
                "message": f"成功拉取 {len(models)} 个模型（{latency_ms} ms）",
            }
    except Exception as exc:
        latency_ms = int((time.monotonic() - t0) * 1000)
        return {
            "ok": False,
            "models": [],
            "endpoint": endpoint,
            "latency_ms": latency_ms,
            "message": f"拉取模型失败（{latency_ms} ms）：{_sanitize_error(exc, clean_key)}",
        }


def _sanitize_analysis(raw: dict[str, Any], engine: str, today_str: str) -> dict[str, Any]:
    standup: list[dict[str, Any]] = []
    for item in raw.get("standup", []):
        txt = strip_emoji(item.get("text", ""))
        if not txt:
            continue
        kind = strip_emoji(item.get("kind", "个人备忘"))
        if kind not in STANDUP_KINDS:
            kind = "个人备忘"
        entry_st: dict[str, Any] = {
            "id": _make_id("st", txt),
            "kind": kind,
            "text": txt,
            "source_label": strip_emoji(item.get("source_label", "")),
            "source_url": str(item.get("source_url", "") or ""),
            "done": False,
        }
        merge_key = str(item.get("merge_into_key", "") or "").strip()
        if merge_key:
            entry_st["merge_into_key"] = merge_key
        standup.append(entry_st)

    todos: list[dict[str, Any]] = []
    for item in raw.get("todos", []):
        title = strip_emoji(item.get("title", ""))
        if not title:
            continue
        prio = str(item.get("priority", "medium")).lower()
        if prio not in ("high", "medium", "low"):
            prio = "medium"
        entry_td: dict[str, Any] = {
            "id": _make_id("td", title),
            "title": title,
            "category": strip_emoji(item.get("category", "日常协作")) or "日常协作",
            "sub_tag": strip_emoji(item.get("sub_tag", "常规")) or "常规",
            "priority": prio,
            "due_date": strip_emoji(item.get("due_date", "待定")) or "待定",
            "prepare": strip_emoji(item.get("prepare", "梳理上下文与材料")) or "梳理上下文与材料",
            "ask_who": strip_emoji(item.get("ask_who", "暂无需追问")) or "暂无需追问",
            "is_self_promise": bool(item.get("is_self_promise", False)),
            "source_label": strip_emoji(item.get("source_label", "")),
            "source_url": str(item.get("source_url", "") or ""),
            "topic_key": strip_emoji(str(item.get("topic_key", "") or "")).strip(),
            "topic_name": strip_emoji(str(item.get("topic_name", "") or "")).strip(),
            "done": False,
            "created_date": today_str,
        }
        merge_key = str(item.get("merge_into_key", "") or "").strip()
        if merge_key:
            entry_td["merge_into_key"] = merge_key
        todos.append(entry_td)

    topic_updates: list[dict[str, Any]] = []
    for tu in raw.get("topic_updates", []):
        if not isinstance(tu, dict):
            continue
        tname = strip_emoji(str(tu.get("topic_name", "") or "")).strip()
        tkey = strip_emoji(str(tu.get("topic_key", "") or "")).strip()
        progress = strip_emoji(str(tu.get("progress", "") or "")).strip()
        if not progress or (not tname and not tkey):
            continue
        ldate = str(tu.get("log_date", "") or "").strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", ldate):
            ldate = today_str
        topic_updates.append(
            {
                "topic_key": tkey,
                "topic_name": tname[:120],
                "is_new_topic": bool(tu.get("is_new_topic", False)),
                "category": strip_emoji(str(tu.get("category", "版本迭代") or "版本迭代"))[:64],
                "summary": strip_emoji(str(tu.get("summary", "") or ""))[:400],
                "owners": strip_emoji(str(tu.get("owners", "") or ""))[:200],
                "log_date": ldate,
                "progress": progress,
                "source_label": strip_emoji(str(tu.get("source_label", "") or ""))[:160],
                "source_url": str(tu.get("source_url", "") or ""),
            }
        )

    return {"standup": standup, "todos": todos, "topic_updates": topic_updates, "engine": engine}


def _extract_url_keys(url: str) -> tuple[str, str, str]:
    """Extract (chat_id, position, thread_id) from a Feishu applink URL."""
    if not url:
        return "", "", ""
    m_chat = re.search(r"(?:openChatId|open_chat_id)=([A-Za-z0-9_]+)", url)
    m_pos = re.search(r"position=(\d+)", url)
    m_thr = re.search(r"(?:open_thread_id|openthreadid)=([A-Za-z0-9_]+)", url)
    return (
        m_chat.group(1) if m_chat else "",
        m_pos.group(1) if m_pos else "",
        m_thr.group(1) if m_thr else "",
    )


def _format_msg_line(m: dict[str, Any], is_hit: bool) -> str:
    raw = str(m.get("content", "") or "")
    cleaned = re.sub(r"\[Image:\s*[^\]]+\]", "[图片]", raw)
    cleaned = re.sub(r"!\[Image\]\([^)]+\)", "[图片]", cleaned)
    cleaned = re.sub(r":[A-Z_]+:", "", cleaned)
    cleaned = re.sub(r"@_user_\d+\s*", "", cleaned)
    cleaned = strip_emoji(re.sub(r"[\r\n]+", " ", cleaned)).strip()
    if not cleaned:
        cleaned = "[非文本消息]"
    if len(cleaned) > 180:
        cleaned = cleaned[:177] + "..."
    sender = "我" if m.get("is_self") else (strip_emoji(m.get("sender_name", "")) or "成员")
    t_str = str(m.get("create_time", "") or "")
    short_t = t_str[-5:] if len(t_str) >= 5 else t_str
    prefix = "[HIT] " if is_hit else ""
    return f"{prefix}{short_t} {sender}：{cleaned}".strip()


def _make_image_stub(m: dict[str, Any], key: str) -> dict[str, Any]:
    sender = "我" if m.get("is_self") else (strip_emoji(m.get("sender_name", "")) or "成员")
    t_str = str(m.get("create_time", "") or "")
    short_t = t_str[-5:] if len(t_str) >= 5 else t_str
    return {
        "key": key,
        "message_id": str(m.get("message_id", "") or ""),
        "sender": sender,
        "time": t_str,
        "short_time": short_t,
        "label": f"{short_t} {sender} · 图片".strip(),
        "message_url": str(m.get("app_link", "") or ""),
    }


def _collect_all_chat_msgs(signals: dict[str, Any]) -> list[dict[str, Any]]:
    seen_ids: set[str] = set()
    all_msgs: list[dict[str, Any]] = []
    for m in (
        *signals.get("self_msgs", []),
        *signals.get("p2p_msgs", []),
        *signals.get("mention_msgs", []),
        *signals.get("group_msgs", []),
    ):
        mid = str(m.get("message_id", "") or "")
        if mid and mid in seen_ids:
            continue
        if mid:
            seen_ids.add(mid)
        all_msgs.append(m)
    return all_msgs


def _append_standalone_image_todos(
    result: dict[str, Any],
    signals: dict[str, Any],
    by_chat: dict[str, list[dict[str, Any]]],
    cfg: dict[str, Any],
    now: datetime,
    claimed_keys: set[str],
) -> None:
    """Create standalone image todo cards only for self_memo images; chat images attach to real todos only."""
    all_msgs = _collect_all_chat_msgs(signals)
    candidates: list[dict[str, Any]] = []
    for m in all_msgs:
        if m.get("channel_type") != "self_memo":
            continue
        if m.get("msg_type") == "sticker" or m.get("sender_type") == "bot":
            continue
        keys = [k for k in m.get("image_keys", []) if k not in claimed_keys]
        if not keys:
            continue
        item_m = dict(m)
        item_m["_unclaimed_keys"] = keys
        candidates.append(item_m)

    if not candidates:
        return

    candidates.sort(key=lambda x: (str(x.get("chat_id", "")), str(x.get("create_time", ""))))

    # Group consecutive images in same chat & same sender within 5 minutes
    groups: list[list[dict[str, Any]]] = []
    for m in candidates:
        m_dt = parse_dt(m.get("create_time"))
        if groups:
            prev = groups[-1][-1]
            same_chat = prev.get("chat_id") == m.get("chat_id")
            same_sender = prev.get("sender_id") == m.get("sender_id")
            prev_dt = parse_dt(prev.get("create_time"))
            within_5min = bool(m_dt and prev_dt and abs((m_dt - prev_dt).total_seconds()) <= 300)
            if same_chat and same_sender and within_5min:
                groups[-1].append(m)
                continue
        groups.append([m])

    categories = list(cfg.get("categories", ["版本迭代", "2027规划", "马甲包与审核", "数据复盘", "日常协作"]))
    today_str = now.strftime("%Y-%m-%d")
    existing_ids = {t.get("id") for t in result.get("todos", [])}

    for grp in groups:
        stubs: list[dict[str, Any]] = []
        seen_k: set[str] = set()
        extra_snippets: list[str] = []
        for gm in grp:
            txt = _clean_text_line(gm.get("content", ""))
            if txt and txt not in extra_snippets:
                extra_snippets.append(txt)
            for k in gm.get("_unclaimed_keys", []):
                if k not in seen_k:
                    seen_k.add(k)
                    claimed_keys.add(k)
                    stubs.append(_make_image_stub(gm, k))

        if not stubs:
            continue

        first_m = grp[0]
        last_m = grp[-1]
        cid = str(first_m.get("chat_id", "") or "")
        ch_type = first_m.get("channel_type", "")
        chat_name = strip_emoji(first_m.get("chat_name", "")) or "飞书会话"
        sender_name = strip_emoji(first_m.get("sender_name", "")) or "对方"
        t_str = str(first_m.get("create_time", "") or "")
        short_t = t_str[-5:] if len(t_str) >= 5 else t_str
        cnt = len(stubs)
        snippet = extra_snippets[0][:28] if extra_snippets else ""

        if ch_type == "self_memo":
            title = f"个人备忘图片：{snippet}（{cnt}张，{short_t}）" if snippet else f"个人备忘图片（{cnt}张，{short_t}）"
            src_label = f"个人备忘 ({t_str})" if t_str else "个人备忘"
            ask_who = "暂无需追问"
        elif ch_type == "p2p":
            peer = chat_name.split(":", 1)[1] if ":" in chat_name else chat_name
            if first_m.get("is_self"):
                title = f"发给 {peer} 的图片（{cnt}张，{short_t}）"
            else:
                title = f"{chat_name} 相关图片（{cnt}张，{short_t}）"
            src_label = f"{chat_name} · {'我' if first_m.get('is_self') else sender_name}"
            ask_who = peer if not first_m.get("is_self") else "暂无需追问"
        else:
            who_tag = "我发送的图片" if first_m.get("is_self") else f"{sender_name} 相关图片"
            title = f"{chat_name} · {who_tag}（{cnt}张，{short_t}）"
            src_label = f"{chat_name} · {'我' if first_m.get('is_self') else sender_name}"
            ask_who = sender_name if not first_m.get("is_self") else "暂无需追问"

        cat, sub = _infer_category_and_tag(f"{title} {' '.join(extra_snippets)}", chat_name, categories)
        if sub == "常规事项":
            sub = "图片备忘"

        chat_msgs = by_chat.get(cid, [])
        first_mid = first_m.get("message_id")
        last_mid = last_m.get("message_id")
        hit_indices = [i for i, cm in enumerate(chat_msgs) if cm.get("message_id") in (first_mid, last_mid)]
        grp_msg_ids = {gm.get("message_id") for gm in grp}
        if chat_msgs:
            start = max(0, (min(hit_indices) if hit_indices else len(chat_msgs) - 5) - 2)
            end = min(len(chat_msgs), (max(hit_indices) if hit_indices else len(chat_msgs) - 1) + 3)
            src_ctx = "\n".join(
                _format_msg_line(chat_msgs[idx], chat_msgs[idx].get("message_id") in grp_msg_ids)
                for idx in range(start, end)
            )
        else:
            src_ctx = _format_msg_line(first_m, True)

        td_id = _make_id("td", f"img_{cid}_{'_'.join(s['key'] for s in stubs[:3])}")
        if td_id in existing_ids:
            continue
        existing_ids.add(td_id)

        result.setdefault("todos", []).append(
            {
                "id": td_id,
                "title": strip_emoji(title),
                "category": cat,
                "sub_tag": sub,
                "priority": "medium" if ch_type != "self_memo" else "high",
                "due_date": "待定",
                "prepare": "点击「图片」查看原图详情",
                "ask_who": ask_who,
                "is_self_promise": False,
                "source_label": strip_emoji(src_label),
                "source_url": str(first_m.get("app_link", "") or ""),
                "source_context": src_ctx,
                "pending_images": stubs,
                "done": False,
                "created_date": today_str,
            }
        )


def attach_source_contexts(
    result: dict[str, Any],
    signals: dict[str, Any],
    cfg: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Attach surrounding 3-5 message context lines and related images to each standup/todo item."""
    by_chat: dict[str, list[dict[str, Any]]] = {}
    for m in _collect_all_chat_msgs(signals):
        cid = str(m.get("chat_id", "") or "")
        if cid:
            by_chat.setdefault(cid, []).append(m)

    for cid, lst in by_chat.items():
        lst.sort(key=lambda x: str(x.get("create_time", "") or ""))

    doc_by_url: dict[str, dict[str, Any]] = {}
    for cm in signals.get("doc_comments", []):
        u = str(cm.get("doc_url", "") or "")
        if u:
            doc_by_url[u] = cm

    claimed_keys: set[str] = set()

    for item in (*result.get("standup", []), *result.get("todos", []), *result.get("topic_updates", [])):
        surl = str(item.get("source_url", "") or "")
        if not surl:
            item.setdefault("source_context", "")
            continue

        if surl in doc_by_url:
            if not item.get("source_context"):
                cm = doc_by_url[surl]
                lines: list[str] = []
                quote = strip_emoji(cm.get("quote", ""))
                if quote:
                    lines.append(f"引用段落：{quote[:160]}")
                lines.append(f"[HIT] 评论：{strip_emoji(cm.get('text', ''))[:240]}")
                item["source_context"] = "\n".join(lines)
            continue

        cid, pos, thr = _extract_url_keys(surl)
        chat_msgs = by_chat.get(cid, [])
        if not chat_msgs:
            item.setdefault("source_context", "")
            continue

        hit_idx = -1
        for i, m in enumerate(chat_msgs):
            if m.get("app_link") == surl:
                hit_idx = i
                break
        if hit_idx == -1 and (pos or thr):
            for i, m in enumerate(chat_msgs):
                link = str(m.get("app_link", "") or "")
                if pos and f"position={pos}" in link:
                    hit_idx = i
                    break
                if thr and (thr in str(m.get("thread_id", "")) or thr in link):
                    hit_idx = i
                    break

        if hit_idx == -1:
            if not item.get("source_context"):
                window = chat_msgs[-5:]
                item["source_context"] = "\n".join(_format_msg_line(m, False) for m in window)
            continue

        start = max(0, hit_idx - 2)
        end = min(len(chat_msgs), hit_idx + 3)
        if not item.get("source_context"):
            item["source_context"] = "\n".join(
                _format_msg_line(chat_msgs[idx], idx == hit_idx) for idx in range(start, end)
            )

        hit_msg = chat_msgs[hit_idx]
        hit_dt = parse_dt(hit_msg.get("create_time"))
        hit_sender = hit_msg.get("sender_id")
        hit_reply = str(hit_msg.get("reply_to", "") or "")
        hit_mid = str(hit_msg.get("message_id", "") or "")
        ch_type = hit_msg.get("channel_type", "")

        stubs: list[dict[str, Any]] = list(item.get("pending_images", []))
        seen_k = {s.get("key") for s in stubs if s.get("key")}
        img_start = max(0, hit_idx - 6)
        img_end = min(len(chat_msgs), hit_idx + 7)
        for idx in range(img_start, img_end):
            cand = chat_msgs[idx]
            keys = cand.get("image_keys", [])
            if not keys:
                continue
            if idx != hit_idx:
                cand_mid = str(cand.get("message_id", "") or "")
                cand_reply = str(cand.get("reply_to", "") or "")
                is_related = (
                    ch_type in ("self_memo", "p2p", "mention")
                    or bool(cand.get("is_self"))
                    or bool(hit_sender and cand.get("sender_id") == hit_sender)
                    or bool(hit_reply and cand_mid == hit_reply)
                    or bool(hit_mid and cand_reply == hit_mid)
                )
                if not is_related:
                    continue
                if hit_dt:
                    cand_dt = parse_dt(cand.get("create_time"))
                    if cand_dt and abs((cand_dt - hit_dt).total_seconds()) > 600:
                        continue
            for k in keys:
                if k not in seen_k:
                    seen_k.add(k)
                    claimed_keys.add(k)
                    stubs.append(_make_image_stub(cand, k))
        if stubs:
            item["pending_images"] = stubs

    _append_standalone_image_todos(
        result,
        signals,
        by_chat,
        cfg or {},
        now or datetime.now(TZ_CN),
        claimed_keys,
    )

    return result


def analyze_signals(
    signals: dict[str, Any],
    cfg: dict[str, Any],
    standup_note: str = "",
    now: datetime | None = None,
    existing_items: list[dict[str, Any]] | None = None,
    existing_topics: list[dict[str, Any]] | None = None,
    dismissed_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Run LLM extraction when available, otherwise fall back cleanly to deterministic parser."""
    now = now or datetime.now(TZ_CN)
    today_str = now.strftime("%Y-%m-%d")
    provider = cfg.get("llm", {}).get("provider", "auto")
    timeout_sec = int(cfg.get("llm", {}).get("claude_timeout_sec", 25))

    has_input = any(
        [
            standup_note.strip(),
            signals.get("self_msgs"),
            signals.get("p2p_msgs"),
            signals.get("group_msgs"),
            signals.get("mention_msgs"),
            signals.get("doc_comments"),
        ]
    )
    if not has_input:
        return {"standup": [], "todos": [], "topic_updates": [], "engine": "empty"}

    if provider in ("auto", "openai_compatible", "env_api", "ai_service_gateway", "claude_cli"):
        prompt = _build_llm_prompt(
            signals,
            cfg,
            standup_note,
            now,
            existing_items=existing_items,
            existing_topics=existing_topics,
            dismissed_items=dismissed_items,
        )
    else:
        prompt = ""

    llm_errors: list[str] = []

    if provider in ("auto", "openai_compatible", "env_api"):
        parsed, oai_err = _try_openai_compatible(prompt, cfg)
        if parsed:
            return attach_source_contexts(
                _sanitize_analysis(parsed, "openai_compatible", today_str), signals, cfg=cfg, now=now
            )
        if oai_err:
            llm_errors.append(oai_err)

    if provider in ("auto", "ai_service_gateway"):
        parsed, gw_err = _try_ai_service_gateway(prompt, cfg)
        if parsed:
            return attach_source_contexts(
                _sanitize_analysis(parsed, "ai_service_gateway", today_str), signals, cfg=cfg, now=now
            )
        if gw_err:
            llm_errors.append(gw_err)

    if provider in ("auto", "claude_cli"):
        parsed, cli_err = _try_claude_cli(prompt, timeout_sec=timeout_sec)
        if parsed:
            return attach_source_contexts(
                _sanitize_analysis(parsed, "claude_cli", today_str), signals, cfg=cfg, now=now
            )
        if cli_err:
            llm_errors.append(cli_err)

    fallback_res = attach_source_contexts(
        rule_fallback_analyze(signals, cfg, standup_note=standup_note, now=now),
        signals,
        cfg=cfg,
        now=now,
    )
    if llm_errors:
        fallback_res["llm_warning"] = "；".join(llm_errors)
    return fallback_res


def _item_title(item: dict[str, Any]) -> str:
    return strip_emoji(str(item.get("title") or item.get("text") or "")).strip()


def _source_signature(url: str) -> str:
    s = str(url or "").strip()
    if not s:
        return ""
    cid, pos, thr = _extract_url_keys(s)
    if cid and pos:
        return f"chat:{cid}:pos:{pos}"
    if cid and thr:
        return f"chat:{cid}:thr:{thr}"
    m_cm = re.search(r"comment_id=([A-Za-z0-9_]+)", s)
    if m_cm:
        base = s.split("#", 1)[0].split("?", 1)[0].rstrip("/")
        return f"doc:{base}:cm:{m_cm.group(1)}"
    return s.rstrip("/")


_GENERIC_VERB_RE = re.compile(
    r"(?:确认|跟进|推进|处理|更新|同步|回复|分析|排查|核实|核对|梳理|完善|增加|给出|重新|一下|相关|问题|情况|事项|记录)"
)


def _normalize_for_dedup(text: str) -> str:
    s = strip_emoji(text or "")
    s = re.sub(r"^\[个人承诺\]\s*", "", s)
    s = re.sub(r"^(?:明天)?早会[：:\s]*", "", s)
    s = re.sub(r"^\d+[.、]\s*", "", s)
    s = s.lower()
    s = re.sub(r"[+＆&加和与及]", "+", s)
    s = re.sub(r"[\s\-_—–·•:：,，.。!！?？()（）\[\]【】《》「」\"'、/\\~～]+", "", s)
    return s


def _char_bigrams(s: str) -> set[str]:
    if len(s) < 2:
        return {s} if s else set()
    return {s[i : i + 2] for i in range(len(s) - 1)}


def _raw_similarity(na: str, nb: str) -> float:
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    seq = SequenceMatcher(None, na, nb).ratio()
    bg_a = _char_bigrams(na)
    bg_b = _char_bigrams(nb)
    union_len = len(bg_a | bg_b)
    jaccard = (len(bg_a & bg_b) / union_len) if union_len else 0.0
    sim = max(seq, jaccard)
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter) >= 6 and shorter in longer:
        sim = max(sim, 0.78)
    return sim


def _title_similarity(a: str, b: str) -> float:
    na = _normalize_for_dedup(a)
    nb = _normalize_for_dedup(b)
    return _raw_similarity(na, nb)


def _core_similarity(a: str, b: str) -> float:
    na = _GENERIC_VERB_RE.sub("", _normalize_for_dedup(a))
    nb = _GENERIC_VERB_RE.sub("", _normalize_for_dedup(b))
    if len(na) < 5 or len(nb) < 5:
        return 0.0
    return _raw_similarity(na, nb)


def _extract_image_key_set(item: dict[str, Any]) -> set[str]:
    keys: set[str] = set()
    for field in ("source_images", "pending_images"):
        for img in item.get(field) or []:
            if isinstance(img, dict):
                k = str(img.get("key", "") or "").strip()
                if k:
                    keys.add(k)
    return keys


def _is_duplicate_pair(new_item: dict[str, Any], old_item: dict[str, Any], section: str) -> bool:
    if new_item.get("id") and new_item.get("id") == old_item.get("id"):
        return True

    t_new = _item_title(new_item)
    t_old = _item_title(old_item)
    sim = _title_similarity(t_new, t_old)

    new_imgs = _extract_image_key_set(new_item)
    old_imgs = _extract_image_key_set(old_item)
    if new_imgs and old_imgs and (new_imgs & old_imgs):
        is_standalone_img = ("图片" in t_new and "张" in t_new) or ("图片" in t_old and "张" in t_old)
        if is_standalone_img or sim >= 0.35:
            return True

    sig_new = _source_signature(str(new_item.get("source_url", "") or ""))
    sig_old = _source_signature(str(old_item.get("source_url", "") or ""))
    if sig_new and sig_new == sig_old:
        if sim >= 0.38:
            return True

    na = _normalize_for_dedup(t_new)
    nb = _normalize_for_dedup(t_old)

    cid_n, pos_n, _ = _extract_url_keys(str(new_item.get("source_url", "") or ""))
    cid_o, pos_o, _ = _extract_url_keys(str(old_item.get("source_url", "") or ""))
    if (
        cid_n
        and cid_n == cid_o
        and pos_n.isdigit()
        and pos_o.isdigit()
        and abs(int(pos_n) - int(pos_o)) <= 5
        and len(na) >= 4
    ):
        old_blob = _normalize_for_dedup(t_old + " " + str(old_item.get("source_context", "") or ""))
        if na in old_blob:
            return True

    if len(na) >= 6 and len(nb) >= 6:
        if max(sim, _core_similarity(t_new, t_old)) >= 0.65:
            return True

    return False


def _merge_image_lists(
    new_item: dict[str, Any],
    old_item: dict[str, Any] | None,
) -> bool:
    """Merge pending/source images without losing uploaded paths. Returns True if old_item gained new keys."""
    if not old_item:
        return False
    old_src = list(old_item.get("source_images", []) or [])
    old_pend = list(old_item.get("pending_images", []) or [])
    old_keys = {str(x.get("key", "") or "") for x in (*old_src, *old_pend) if isinstance(x, dict)}

    new_pend = list(new_item.get("pending_images", []) or [])
    new_src = list(new_item.get("source_images", []) or [])
    incoming = [*new_src, *new_pend]

    gained = False
    merged_pend: list[dict[str, Any]] = []
    seen_k: set[str] = set()
    for entry in (*old_src, *old_pend, *incoming):
        if not isinstance(entry, dict):
            continue
        k = str(entry.get("key", "") or "")
        if not k or k in seen_k:
            continue
        seen_k.add(k)
        if k not in old_keys:
            gained = True
        merged_pend.append(entry)

    if merged_pend:
        old_item["pending_images"] = merged_pend
    return gained


def _prune_dismissed_items(prev_state: dict[str, Any], now: datetime) -> list[dict[str, Any]]:
    cutoff = (now - timedelta(days=14)).strftime("%Y-%m-%d")
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for entry in prev_state.get("dismissed_items", []) or []:
        if not isinstance(entry, dict):
            continue
        eid = str(entry.get("id", "") or "")
        dat = str(entry.get("dismissed_at", "") or "")
        if not eid or eid in seen_ids:
            continue
        if dat and dat < cutoff:
            continue
        seen_ids.add(eid)
        out.append(entry)
    return out


def _matches_dismissed(item: dict[str, Any], dismissed_list: list[dict[str, Any]]) -> bool:
    iid = str(item.get("id", "") or "")
    t_new = _item_title(item)
    sig_new = _source_signature(str(item.get("source_url", "") or ""))
    for d in dismissed_list:
        if iid and iid == d.get("id"):
            return True
        t_old = str(d.get("title", "") or "")
        sim = _title_similarity(t_new, t_old)
        sig_old = _source_signature(str(d.get("source_url", "") or ""))
        if sig_new and sig_old and sig_new == sig_old and sim >= 0.38:
            return True
        if sim >= 0.72:
            return True
    return False


def _merge_batch_item_in_place(dst: dict[str, Any], src: dict[str, Any], section: str) -> None:
    _merge_image_lists(src, dst)
    if len(str(src.get("source_context", "") or "")) > len(str(dst.get("source_context", "") or "")):
        dst["source_context"] = src["source_context"]
    if not dst.get("source_url") and src.get("source_url"):
        dst["source_url"] = src["source_url"]
    t_src = _item_title(src)
    t_dst = _item_title(dst)
    if len(t_src) > len(t_dst) and section == "todo":
        dst["title"] = t_src
    elif len(t_src) > len(t_dst) and section == "standup":
        dst["text"] = t_src
        dst["title"] = t_src


def _dedup_section_batch(items: list[dict[str, Any]], section: str) -> tuple[list[dict[str, Any]], int]:
    kept: list[dict[str, Any]] = []
    dropped = 0
    for item in items:
        matched: dict[str, Any] | None = None
        for existing in kept:
            if _is_duplicate_pair(item, existing, section):
                matched = existing
                break
        if matched is not None:
            _merge_batch_item_in_place(matched, item, section)
            dropped += 1
        else:
            kept.append(item)
    return kept, dropped


def _merge_into_existing_item(
    target: dict[str, Any],
    new_item: dict[str, Any],
    section: str,
    explicit_merge: bool,
) -> bool:
    """Merge new details into an existing active cloud item. Returns True if cloud DB update is needed."""
    changed = False
    if _merge_image_lists(new_item, target):
        changed = True

    new_ctx = str(new_item.get("source_context", "") or "")
    old_ctx = str(target.get("source_context", "") or "")
    if new_ctx and len(new_ctx) > len(old_ctx):
        target["source_context"] = new_ctx
        changed = True

    if explicit_merge:
        if section == "todo":
            for field in ("prepare", "ask_who", "due_date"):
                val = str(new_item.get(field, "") or "").strip()
                if val and val not in ("待定", "暂无需追问", "梳理上下文与材料") and val != target.get(field):
                    target[field] = val
                    changed = True
            new_title = _item_title(new_item)
            if new_title and new_title != _item_title(target):
                target["title"] = new_title
                changed = True
        else:
            new_title = _item_title(new_item)
            if new_title and new_title != _item_title(target):
                target["text"] = new_title
                target["title"] = new_title
                changed = True

    return changed


def _match_topic_in_cloud(
    topic_key: str,
    topic_name: str,
    topics_by_key: dict[str, dict[str, Any]],
    cloud_topics: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if topic_key and topic_key in topics_by_key:
        return topics_by_key[topic_key]
    if not topic_name:
        return None
    norm_name = _normalize_for_dedup(topic_name)
    leaf_raw = topic_name.split("/")[-1].strip() if "/" in topic_name else ""
    norm_leaf = _normalize_for_dedup(leaf_raw) if leaf_raw else ""

    best: dict[str, Any] | None = None
    best_score = 0.0
    for ct in cloud_topics:
        ct_name = str(ct.get("name", "") or "")
        ct_path = str(ct.get("path", "") or "")
        norm_ct_name = _normalize_for_dedup(ct_name)
        score = _raw_similarity(norm_name, norm_ct_name)
        if ct_path and ct_path != ct_name:
            score = max(score, _raw_similarity(norm_name, _normalize_for_dedup(ct_path)))
        if norm_leaf:
            score = max(score, _raw_similarity(norm_leaf, norm_ct_name))
        if score < 0.78:
            continue

        is_child = bool(ct.get("parent_id"))
        best_is_child = bool(best.get("parent_id")) if best is not None else False
        if (
            best is None
            or score > best_score + 0.02
            or (abs(score - best_score) <= 0.02 and is_child and not best_is_child)
        ):
            best = ct
            best_score = score
    return best


def _reconcile_topics_and_logs(
    topic_updates: list[dict[str, Any]],
    todos_list: list[dict[str, Any]],
    cloud_topics_bundle: dict[str, Any] | None,
    today_str: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, int]]:
    cloud_topics = [
        dict(x) for x in ((cloud_topics_bundle or {}).get("topics") or []) if isinstance(x, dict)
    ]
    recent_logs = [
        dict(x) for x in ((cloud_topics_bundle or {}).get("recent_logs") or []) if isinstance(x, dict)
    ]
    topics_by_key: dict[str, dict[str, Any]] = {
        str(t["topic_key"]): t for t in cloud_topics if t.get("topic_key")
    }
    topics_by_id: dict[str, dict[str, Any]] = {
        str(t["id"]): t for t in cloud_topics if t.get("id")
    }

    logs_by_topic_date: dict[tuple[str, str], list[str]] = {}
    for lg in recent_logs:
        tid = str(lg.get("topic_id", "") or "")
        ldate = str(lg.get("log_date", "") or "")
        lcontent = str(lg.get("content", "") or "")
        if not tid or not ldate or not lcontent:
            continue
        tp = topics_by_id.get(tid)
        if tp and tp.get("topic_key"):
            logs_by_topic_date.setdefault((str(tp["topic_key"]), ldate), []).append(lcontent)

    upsert_topics_map: dict[str, dict[str, Any]] = {}
    upsert_logs: list[dict[str, Any]] = []
    seen_log_keys: set[str] = set()
    suggested_by_name: dict[str, str] = {}

    for tu in topic_updates:
        if not isinstance(tu, dict):
            continue
        tkey_in = str(tu.get("topic_key", "") or "").strip()
        tname_in = strip_emoji(str(tu.get("topic_name", "") or "")).strip()
        progress = strip_emoji(str(tu.get("progress", "") or "")).strip()
        if not progress:
            continue
        ldate = str(tu.get("log_date", "") or today_str).strip() or today_str

        matched = _match_topic_in_cloud(tkey_in, tname_in, topics_by_key, cloud_topics)
        if matched is not None:
            resolved_key = str(matched["topic_key"])
            resolved_name = str(matched["name"])
            resolved_status = str(matched.get("status", "active") or "active")
        else:
            if not tu.get("is_new_topic") or len(tname_in) < 3:
                continue
            resolved_key = tkey_in or _make_id("tp", tname_in)
            if resolved_key in suggested_by_name:
                resolved_key = suggested_by_name[resolved_key]
            norm_in = _normalize_for_dedup(tname_in)
            if norm_in in suggested_by_name:
                resolved_key = suggested_by_name[norm_in]
            else:
                suggested_by_name[norm_in] = resolved_key
            resolved_name = tname_in
            resolved_status = "suggested"

        prev_tp = upsert_topics_map.get(resolved_key)
        if prev_tp is None:
            upsert_topics_map[resolved_key] = {
                "topic_key": resolved_key,
                "name": resolved_name,
                "category": strip_emoji(str(tu.get("category", "版本迭代") or "版本迭代"))[:64],
                "status": resolved_status,
                "summary": strip_emoji(str(tu.get("summary", "") or "")),
                "owners": strip_emoji(str(tu.get("owners", "") or "")),
                "last_activity_date": ldate,
            }
        elif ldate > prev_tp["last_activity_date"]:
            prev_tp["last_activity_date"] = ldate

        existing_contents = logs_by_topic_date.setdefault((resolved_key, ldate), [])
        is_dup = any(_title_similarity(progress, old_c) >= 0.72 for old_c in existing_contents)
        if is_dup:
            continue

        log_key = _make_id("tl", f"{resolved_key}|{ldate}|{progress[:50]}")
        if log_key in seen_log_keys:
            continue
        seen_log_keys.add(log_key)
        existing_contents.append(progress)
        upsert_logs.append(
            {
                "log_key": log_key,
                "topic_key": resolved_key,
                "log_date": ldate,
                "content": progress,
                "source_type": "feishu",
                "source_label": strip_emoji(str(tu.get("source_label", "") or "")),
                "source_url": str(tu.get("source_url", "") or ""),
                "source_context": strip_emoji(str(tu.get("source_context", "") or "")),
                "source_images": tu.get("source_images") or [],
            }
        )

    # Link incoming todos to cloud or newly-suggested topics
    for td in todos_list:
        if not isinstance(td, dict):
            continue
        if td.get("topic_id"):
            continue
        td_tkey = str(td.get("topic_key", "") or "").strip()
        td_tname = strip_emoji(str(td.get("topic_name", "") or "")).strip()
        matched = _match_topic_in_cloud(td_tkey, td_tname, topics_by_key, cloud_topics)
        if matched is not None:
            td["topic_id"] = str(matched.get("id", "") or "")
            td["topic_key"] = str(matched.get("topic_key", "") or "")
            continue
        norm_tname = _normalize_for_dedup(td_tname) if td_tname else ""
        if td_tkey and td_tkey in upsert_topics_map:
            td["topic_key"] = td_tkey
        elif norm_tname and norm_tname in suggested_by_name:
            td["topic_key"] = suggested_by_name[norm_tname]

    upsert_topics = list(upsert_topics_map.values())
    t_stats = {"topics_touched": len(upsert_topics), "topic_logs_added": len(upsert_logs)}
    return upsert_topics, upsert_logs, t_stats


def reconcile_and_deduplicate(
    new_result: dict[str, Any],
    prev_state: dict[str, Any],
    cloud_items: list[dict[str, Any]] | None,
    now: datetime,
    cloud_topics_bundle: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Reconcile new extractions against cloud truth and 4-layer deduplication rules."""
    today_str = now.strftime("%Y-%m-%d")
    dismissed = _prune_dismissed_items(prev_state, now)
    dismissed_ids = {d["id"] for d in dismissed}

    if cloud_items is not None:
        cloud_id_set = {str(x.get("id", "") or "") for x in cloud_items if x.get("id")}
        for old in (*prev_state.get("standup", []), *prev_state.get("todos", [])):
            oid = str(old.get("id", "") or "")
            if oid and oid not in cloud_id_set and oid not in dismissed_ids:
                dismissed_ids.add(oid)
                dismissed.append(
                    {
                        "id": oid,
                        "section": str(old.get("section") or ("standup" if "text" in old else "todo")),
                        "title": _item_title(old),
                        "source_url": str(old.get("source_url", "") or ""),
                        "dismissed_at": today_str,
                    }
                )
        base_standup = [dict(x) for x in cloud_items if x.get("section") == "standup"]
        base_todos = [dict(x) for x in cloud_items if x.get("section") != "standup"]
    else:
        base_standup = [dict(x) for x in prev_state.get("standup", [])]
        base_todos = [dict(x) for x in prev_state.get("todos", [])]

    stats = {
        "batch_deduped": 0,
        "skipped_dismissed": 0,
        "skipped_existing": 0,
        "merged_into_existing": 0,
        "added_new": 0,
    }

    def process_section(
        incoming_raw: list[dict[str, Any]],
        base_list: list[dict[str, Any]],
        section: str,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        incoming, batch_drop = _dedup_section_batch(
            [dict(x) for x in incoming_raw],
            section,
        )
        stats["batch_deduped"] += batch_drop

        by_id = {str(x.get("id", "") or ""): x for x in base_list if x.get("id")}
        new_added: list[dict[str, Any]] = []
        upsert_list: list[dict[str, Any]] = []
        upsert_ids: set[str] = set()

        for item in incoming:
            merge_key = str(item.pop("merge_into_key", "") or "").strip()
            if _matches_dismissed(item, dismissed):
                stats["skipped_dismissed"] += 1
                continue

            target: dict[str, Any] | None = by_id.get(merge_key) if merge_key else None
            explicit_merge = target is not None
            if target is None:
                for old in base_list:
                    if _is_duplicate_pair(item, old, section):
                        target = old
                        break

            if target is not None:
                if target.get("done") or target.get("on_hold"):
                    stats["skipped_existing"] += 1
                    continue
                updated = _merge_into_existing_item(target, item, section, explicit_merge)
                if updated:
                    stats["merged_into_existing"] += 1
                    tid = str(target.get("id", "") or "")
                    if tid and tid not in upsert_ids:
                        upsert_ids.add(tid)
                        upsert_list.append(target)
                else:
                    stats["skipped_existing"] += 1
                continue

            if section == "standup":
                item.setdefault("section", "standup")
                item.setdefault("created_date", today_str)
            else:
                item.setdefault("section", "todo")
                item.setdefault("created_date", today_str)
            item_id = str(item.get("id", "") or "")
            if item_id:
                by_id[item_id] = item
                upsert_ids.add(item_id)
            new_added.append(item)
            upsert_list.append(item)
            stats["added_new"] += 1

        final_list = [*new_added, *base_list]
        return final_list, upsert_list

    final_standup, upsert_standup = process_section(
        new_result.get("standup", []), base_standup, "standup"
    )
    final_todos, upsert_todos = process_section(
        new_result.get("todos", []), base_todos, "todo"
    )

    for entry in (*final_standup, *final_todos):
        entry.pop("merge_into_key", None)

    upsert_topics, upsert_topic_logs, topic_stats = _reconcile_topics_and_logs(
        new_result.get("topic_updates", []),
        upsert_todos,
        cloud_topics_bundle=cloud_topics_bundle,
        today_str=today_str,
    )
    stats.update(topic_stats)

    return {
        "standup": final_standup,
        "todos": final_todos,
        "upsert_standup": upsert_standup,
        "upsert_todos": upsert_todos,
        "upsert_topics": upsert_topics,
        "upsert_topic_logs": upsert_topic_logs,
        "dismissed_items": dismissed,
        "dedup_stats": stats,
    }


def merge_with_state(
    new_result: dict[str, Any],
    prev_state: dict[str, Any],
    now: datetime,
) -> dict[str, Any]:
    """Backward-compatible wrapper around reconcile_and_deduplicate using local prev_state."""
    res = reconcile_and_deduplicate(new_result, prev_state, cloud_items=None, now=now)
    return {
        "standup": res["standup"],
        "todos": res["todos"],
    }
