"""Silent background watcher that bridges cloud web 'Sync Feishu' clicks to local run_pipeline."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
import time
from typing import Any

from collector import TZ_CN, parse_dt
from lark_client import BASE_DIR, load_config, run_lark
from run_pipeline import run_pipeline
from topic_scanner import run_topic_scan

WATCHER_LOCK_FILE = BASE_DIR / ".watcher.lock"
WATCHER_LOG_FILE = BASE_DIR / ".sync_watcher.log"
POLL_INTERVAL_SEC = 3.0


def _log(msg: str) -> None:
    ts = datetime.now(TZ_CN).strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}\n"
    try:
        if WATCHER_LOG_FILE.exists() and WATCHER_LOG_FILE.stat().st_size > 200_000:
            WATCHER_LOG_FILE.write_text("", encoding="utf-8")
        with WATCHER_LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(line)
    except Exception:
        pass


def _acquire_single_instance_lock() -> int | None:
    WATCHER_LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(WATCHER_LOCK_FILE), os.O_CREAT | os.O_RDWR)
    if os.name == "nt":
        import msvcrt

        try:
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        except OSError:
            os.close(fd)
            return None
    try:
        os.ftruncate(fd, 0)
        os.lseek(fd, 0, os.SEEK_SET)
        os.write(fd, str(os.getpid()).encode("ascii"))
    except OSError:
        pass
    return fd


def _sql_str(val: str) -> str:
    return "'" + str(val or "").replace("'", "''") + "'"


def _read_meta_json(app_id: str, meta_key: str) -> dict[str, Any] | None:
    res = run_lark(
        [
            "apps",
            "+db-execute",
            "--app-id",
            app_id,
            "--environment",
            "online",
            "--sql",
            f"SELECT core_groups_json FROM radar_meta WHERE meta_key = {_sql_str(meta_key)} LIMIT 1;",
            "--yes",
        ],
        cwd=BASE_DIR,
        timeout=30,
    )
    if not res.get("ok"):
        return None
    rows = res.get("data")
    if not isinstance(rows, list) or not rows:
        return None
    raw = rows[0].get("core_groups_json")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _write_meta_json(app_id: str, meta_key: str, payload: dict[str, Any]) -> bool:
    serialized = json.dumps(payload, ensure_ascii=False)
    status = str(payload.get("status", "idle"))
    ts_str = str(payload.get("finishedAt") or payload.get("startedAt") or payload.get("requestedAt") or "")
    sql = (
        "INSERT INTO radar_meta (meta_key, last_run_display, window_label, core_groups_json) "
        f"VALUES ({_sql_str(meta_key)}, {_sql_str(ts_str)}, {_sql_str(status)}, {_sql_str(serialized)}) "
        "ON CONFLICT (meta_key) DO UPDATE SET "
        "last_run_display = EXCLUDED.last_run_display, "
        "window_label = EXCLUDED.window_label, "
        "core_groups_json = EXCLUDED.core_groups_json, "
        "_updated_at = CURRENT_TIMESTAMP;"
    )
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
        timeout=30,
    )
    return bool(res.get("ok"))


def _read_sync_request(app_id: str) -> dict[str, Any] | None:
    return _read_meta_json(app_id, "sync_request")


def _write_sync_request(app_id: str, payload: dict[str, Any]) -> bool:
    return _write_meta_json(app_id, "sync_request", payload)


def _process_topic_scan_once(app_id: str, cfg: dict[str, Any]) -> bool:
    req = _read_meta_json(app_id, "topic_scan_request")
    if not req or req.get("status") != "pending":
        return False

    req_id = str(req.get("requestId", "") or "")
    req_at = str(req.get("requestedAt", "") or "")
    now_iso = datetime.now(timezone.utc).isoformat()

    parsed_req = parse_dt(req_at)
    if parsed_req and (datetime.now(TZ_CN) - parsed_req).total_seconds() > 300:
        _log(f"Ignoring stale topic scan request {req_id} from {req_at}")
        stale_payload = dict(req)
        stale_payload.update(
            {
                "status": "idle",
                "finishedAt": now_iso,
                "message": "扫描请求已过期",
            }
        )
        _write_meta_json(app_id, "topic_scan_request", stale_payload)
        return False

    _log(f"Picked up topic AI scan {req_id}: {req.get('name', '')}")
    running_payload = dict(req)
    running_payload.update(
        {
            "status": "running",
            "startedAt": now_iso,
            "finishedAt": "",
            "message": "电脑端正在搜索飞书历史记录与看板待办...",
            "result": None,
        }
    )
    _write_meta_json(app_id, "topic_scan_request", running_payload)

    try:
        preview = run_topic_scan(req, cfg)
        fin_iso = datetime.now(timezone.utc).isoformat()
        logs_cnt = len(preview.get("proposedLogs") or [])
        matched_cnt = len(preview.get("matchedTodos") or [])
        new_cnt = len(preview.get("newTodos") or [])
        msg = (
            f"扫描完成（{preview.get('feishuScannedCount', 0)} 条飞书消息，"
            f"{preview.get('todosScannedCount', 0)} 项待办）：提炼 {logs_cnt} 条进展，"
            f"匹配 {matched_cnt} 项已有待办，发现 {new_cnt} 项新待办"
        )
        done_payload = dict(req)
        done_payload.update(
            {
                "status": "done",
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": msg,
                "result": preview,
            }
        )
        _write_meta_json(app_id, "topic_scan_request", done_payload)
        _log(f"Completed topic AI scan {req_id}: {msg}")
    except Exception as exc:
        fin_iso = datetime.now(timezone.utc).isoformat()
        err_txt = str(exc)[:180]
        err_payload = dict(req)
        err_payload.update(
            {
                "status": "error",
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": f"电脑端扫描异常：{err_txt}",
                "result": None,
            }
        )
        _write_meta_json(app_id, "topic_scan_request", err_payload)
        _log(f"Error in topic AI scan {req_id}: {err_txt}")
    return True


def process_once(cfg: dict[str, Any]) -> bool:
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        return False

    if _process_topic_scan_once(app_id, cfg):
        return True

    req = _read_sync_request(app_id)
    if not req or req.get("status") != "pending":
        return False

    req_id = str(req.get("requestId", "") or "")
    req_at = str(req.get("requestedAt", "") or "")
    now_iso = datetime.now(timezone.utc).isoformat()

    parsed_req = parse_dt(req_at)
    if parsed_req and (datetime.now(TZ_CN) - parsed_req).total_seconds() > 300:
        _log(f"Ignoring stale pending sync request {req_id} from {req_at}")
        _write_sync_request(
            app_id,
            {
                "requestId": req_id,
                "status": "idle",
                "requestedAt": req_at,
                "startedAt": "",
                "finishedAt": now_iso,
                "message": "同步请求已过期",
            },
        )
        return False

    _log(f"Picked up remote sync request {req_id}")
    _write_sync_request(
        app_id,
        {
            "requestId": req_id,
            "status": "running",
            "requestedAt": req_at,
            "startedAt": now_iso,
            "finishedAt": "",
            "message": "电脑正在后台静默扫描飞书记录与图片...",
        },
    )

    try:
        res = run_pipeline(notify=False, lock_wait_sec=120.0)
        fin_iso = datetime.now(timezone.utc).isoformat()
        if res.get("ok"):
            added = int((res.get("dedup_stats") or {}).get("added_new", 0))
            msg = (
                f"飞书同步完成（{res.get('window_label', '')}）："
                f"早会 {res.get('standup_count', 0)} 条，待办 {res.get('todos_count', 0)} 项"
                + (f"，新增 {added} 条" if added > 0 else "，已核对最新消息")
            )
            _write_sync_request(
                app_id,
                {
                    "requestId": req_id,
                    "status": "done",
                    "requestedAt": req_at,
                    "startedAt": now_iso,
                    "finishedAt": fin_iso,
                    "message": msg,
                },
            )
            _log(f"Completed sync {req_id}: {msg}")
        else:
            reason = str(res.get("reason") or "同步未完成")
            _write_sync_request(
                app_id,
                {
                    "requestId": req_id,
                    "status": "error",
                    "requestedAt": req_at,
                    "startedAt": now_iso,
                    "finishedAt": fin_iso,
                    "message": f"电脑端同步未执行：{reason}",
                },
            )
            _log(f"Skipped/failed sync {req_id}: {reason}")
    except Exception as exc:
        fin_iso = datetime.now(timezone.utc).isoformat()
        err_txt = str(exc)[:180]
        _write_sync_request(
            app_id,
            {
                "requestId": req_id,
                "status": "error",
                "requestedAt": req_at,
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": f"电脑端同步异常：{err_txt}",
            },
        )
        _log(f"Error in sync {req_id}: {err_txt}")
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description="Silent cloud sync watcher")
    parser.add_argument("--once", action="store_true", help="Check once and exit")
    args = parser.parse_args()

    if args.once:
        cfg = load_config()
        process_once(cfg)
        return

    lock_fd = _acquire_single_instance_lock()
    if lock_fd is None:
        return

    _log("sync_watcher started")
    try:
        while True:
            try:
                cfg = load_config()
                process_once(cfg)
            except Exception as exc:
                _log(f"Loop error: {str(exc)[:160]}")
            time.sleep(POLL_INTERVAL_SEC)
    finally:
        if os.name == "nt":
            import msvcrt

            try:
                os.lseek(lock_fd, 0, os.SEEK_SET)
                msvcrt.locking(lock_fd, msvcrt.LK_UNLCK, 1)
            except OSError:
                pass
        os.close(lock_fd)


if __name__ == "__main__":
    main()
