"""End-to-end Offwork Radar CLI pipeline (cloud-synced single web board)."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import json
import os
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Iterator

from analyzer import analyze_signals, reconcile_and_deduplicate
from collector import TZ_CN, collect_signals, parse_dt
from lark_client import BASE_DIR, load_config
from render_web import render_dashboard
from sync_feishu import (
    fetch_cloud_items,
    fetch_cloud_llm_config,
    fetch_cloud_topics,
    notify_self_im,
    sync_images_to_miaoda,
    sync_to_cloud_db,
)


STATE_FILE = BASE_DIR / "state.json"
DIST_DIR = BASE_DIR / "dist"
LOCK_FILE = BASE_DIR / ".pipeline.lock"


@contextmanager
def acquire_pipeline_lock(wait_sec: float = 120.0) -> Iterator[bool]:
    """Acquire an OS-level exclusive lock so scheduled/remote/manual runs never overlap."""
    LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(LOCK_FILE), os.O_CREAT | os.O_RDWR)
    locked = False
    deadline = time.monotonic() + max(0.0, wait_sec)
    try:
        if os.name == "nt":
            import msvcrt

            while True:
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                    locked = True
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        break
                    time.sleep(0.5)
        else:
            locked = True

        if locked:
            try:
                os.ftruncate(fd, 0)
                os.lseek(fd, 0, os.SEEK_SET)
                os.write(fd, str(os.getpid()).encode("ascii"))
            except OSError:
                pass
        yield locked
    finally:
        if locked and os.name == "nt":
            import msvcrt

            try:
                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            except OSError:
                pass
        os.close(fd)


def load_state() -> dict[str, Any]:
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_state(state: dict[str, Any]) -> None:
    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_progress(
    progress_path: Path | None,
    pct: int,
    step: str,
    detail: str = "",
    done: bool = False,
    extra: dict[str, Any] | None = None,
) -> None:
    if not progress_path:
        return
    payload: dict[str, Any] = {
        "pct": pct,
        "step": step,
        "detail": detail,
        "done": done,
    }
    if extra:
        payload.update(extra)
    try:
        progress_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def run_pipeline(
    standup_note: str = "",
    hours: int | None = None,
    dry_run: bool = False,
    catchup: bool = False,
    progress_json: str = "",
    notify: bool = True,
    lock_wait_sec: float = 120.0,
) -> dict[str, Any]:
    with acquire_pipeline_lock(wait_sec=lock_wait_sec) as got_lock:
        if not got_lock:
            return {"ok": False, "skipped": True, "reason": "另一条归档任务正在运行中"}
        return _run_pipeline_unlocked(
            standup_note=standup_note,
            hours=hours,
            dry_run=dry_run,
            catchup=catchup,
            progress_json=progress_json,
            notify=notify,
        )


def _run_pipeline_unlocked(
    standup_note: str = "",
    hours: int | None = None,
    dry_run: bool = False,
    catchup: bool = False,
    progress_json: str = "",
    notify: bool = True,
) -> dict[str, Any]:
    cfg = load_config()
    prev_state = load_state()
    now = datetime.now(TZ_CN)
    prog_path = Path(progress_json) if progress_json else None

    if hours is not None and hours > 0:
        since_dt = now - timedelta(hours=hours)
    else:
        last_iso = prev_state.get("last_run_iso")
        parsed_last = parse_dt(last_iso) if last_iso else None
        if parsed_last and (now - parsed_last) < timedelta(days=7):
            since_dt = parsed_last
        else:
            since_dt = now - timedelta(hours=24)

    window_label = f"{since_dt.strftime('%m-%d %H:%M')} 至 {now.strftime('%m-%d %H:%M')}"
    prefix = "开机补跑" if catchup else "下班归档"

    write_progress(prog_path, 15, f"{prefix}：正在自动识别核心群与扫描飞书增量线索...")
    signals = collect_signals(cfg, since_dt, now)
    warnings = list(signals.get("warnings", []))

    write_progress(prog_path, 36, "正在拉取云端已有看板条目与追踪事项...")
    cloud_items = fetch_cloud_items(cfg, warnings)
    cloud_topics_bundle = fetch_cloud_topics(cfg, warnings)

    write_progress(
        prog_path,
        48,
        "正在提炼明日早会要点、分类待办与事项每日进度...",
        detail=(
            f"核心群 {len(signals.get('core_groups', []))} 个，"
            f"私聊 {len(signals.get('self_msgs', [])) + len(signals.get('p2p_msgs', []))} 条，"
            f"群消息 {len(signals.get('group_msgs', [])) + len(signals.get('mention_msgs', []))} 条，"
            f"文档评论 {len(signals.get('doc_comments', []))} 条"
        ),
    )
    effective_cfg = dict(cfg)
    local_llm = dict(cfg.get("llm") or {})
    local_provider = str(local_llm.get("provider") or "auto").strip() or "auto"
    has_local_llm_key = bool(
        str(local_llm.get("api_key") or "").strip()
        or str(local_llm.get("gateway_url") or "").strip()
        or os.environ.get("OPENAI_API_KEY", "").strip()
        or os.environ.get("DEEPSEEK_API_KEY", "").strip()
        or os.environ.get("AI_SERVICE_LLM_API_KEY", "").strip()
    )
    if not has_local_llm_key and local_provider == "auto":
        cloud_llm = fetch_cloud_llm_config(cfg, warnings)
        if cloud_llm:
            merged_llm = dict(local_llm)
            for k, v in cloud_llm.items():
                if v not in ("", None) and not merged_llm.get(k):
                    merged_llm[k] = v
            effective_cfg["llm"] = merged_llm

    analysis = analyze_signals(
        signals,
        effective_cfg,
        standup_note=standup_note,
        now=now,
        existing_items=cloud_items,
        existing_topics=(cloud_topics_bundle or {}).get("topics"),
        dismissed_items=prev_state.get("dismissed_items"),
    )
    if analysis.get("llm_warning"):
        warnings.append(str(analysis["llm_warning"]))
    reconciled = reconcile_and_deduplicate(
        analysis,
        prev_state,
        cloud_items,
        now=now,
        cloud_topics_bundle=cloud_topics_bundle,
    )

    new_state: dict[str, Any] = {
        "last_run_iso": now.isoformat(),
        "last_run_date": now.strftime("%Y-%m-%d"),
        "last_run_display": now.strftime("%Y-%m-%d %H:%M"),
        "window_label": window_label,
        "engine": analysis.get("engine", ""),
        "core_groups": signals.get("core_groups", []),
        "standup": reconciled["standup"],
        "todos": reconciled["todos"],
        "dismissed_items": reconciled["dismissed_items"],
        "dedup_stats": reconciled["dedup_stats"],
        "warnings": warnings,
    }

    write_progress(prog_path, 62, "正在同步相关图片至云端存储...")
    sync_images_to_miaoda(new_state, cfg, new_state["warnings"], dry_run=dry_run)

    write_progress(prog_path, 74, "正在生成本地备份看板...")
    html_path = render_dashboard(new_state, cfg, DIST_DIR)

    app_url = cfg.get("outputs", {}).get("feishu_app_url", "")

    if not dry_run:
        write_progress(prog_path, 84, "正在增量写入云端数据库（保留已勾选与分组状态）...")
        sync_to_cloud_db(
            new_state,
            cfg,
            new_state["warnings"],
            upsert_standup=reconciled["upsert_standup"],
            upsert_todos=reconciled["upsert_todos"],
            upsert_topics=reconciled.get("upsert_topics"),
            upsert_topic_logs=reconciled.get("upsert_topic_logs"),
        )

        if notify:
            write_progress(prog_path, 94, "正在发送手机飞书归档回执...")
            notify_self_im(new_state, cfg, new_state["warnings"])

        save_state(new_state)

    summary = {
        "ok": True,
        "engine": new_state["engine"],
        "window_label": window_label,
        "core_groups_count": len(new_state["core_groups"]),
        "core_groups": new_state["core_groups"],
        "standup_count": len(new_state["standup"]),
        "todos_count": len(new_state["todos"]),
        "upsert_standup_count": len(reconciled["upsert_standup"]),
        "upsert_todos_count": len(reconciled["upsert_todos"]),
        "upsert_topics_count": len(reconciled.get("upsert_topics", [])),
        "upsert_topic_logs_count": len(reconciled.get("upsert_topic_logs", [])),
        "dedup_stats": reconciled["dedup_stats"],
        "html_path": str(html_path),
        "feishu_app_url": app_url,
        "warnings": new_state["warnings"],
    }
    write_progress(prog_path, 100, "归档完成", done=True, extra=summary)
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Offwork Radar pipeline")
    parser.add_argument("--standup-note", default="", help="Optional manual standup item(s)")
    parser.add_argument("--hours", type=int, default=None, help="Override lookback hours")
    parser.add_argument("--dry-run", action="store_true", help="Collect & render locally without pushing to cloud")
    parser.add_argument("--catchup", action="store_true", help="Mark run as morning catchup")
    parser.add_argument("--no-notify", action="store_true", help="Skip sending self IM receipt notification")
    parser.add_argument("--progress-json", default="", help="Optional path to write live progress JSON")
    args = parser.parse_args()

    res = run_pipeline(
        standup_note=args.standup_note,
        hours=args.hours,
        dry_run=args.dry_run,
        catchup=args.catchup,
        progress_json=args.progress_json,
        notify=not args.no_notify,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
