"""Silent background watcher that bridges cloud web 'Sync Feishu' clicks to local run_pipeline."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
import time
from typing import Any

from assistant_feishu import run_assistant_feishu_search
from assistant_planner import run_assistant_plan
from collector import TZ_CN, parse_dt
from lark_client import BASE_DIR, load_config, run_lark
from run_pipeline import run_pipeline
from topic_scanner import run_topic_scan

WATCHER_LOCK_FILE = BASE_DIR / ".watcher.lock"
WATCHER_LOG_FILE = BASE_DIR / ".sync_watcher.log"
POLL_INTERVAL_SEC = 1.5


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


def _read_meta_json_batch(app_id: str, meta_keys: list[str]) -> dict[str, dict[str, Any]]:
    keys_sql = ", ".join(_sql_str(k) for k in meta_keys)
    res = run_lark(
        [
            "apps",
            "+db-execute",
            "--app-id",
            app_id,
            "--environment",
            "online",
            "--sql",
            f"SELECT meta_key, core_groups_json FROM radar_meta WHERE meta_key IN ({keys_sql});",
            "--yes",
        ],
        cwd=BASE_DIR,
        timeout=30,
    )
    out: dict[str, dict[str, Any]] = {}
    if not res.get("ok"):
        return out
    rows = res.get("data")
    if not isinstance(rows, list):
        return out
    for row in rows:
        if not isinstance(row, dict):
            continue
        mkey = str(row.get("meta_key", "") or "").strip()
        raw = row.get("core_groups_json")
        if not mkey or not isinstance(raw, str) or not raw.strip():
            continue
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                out[mkey] = parsed
        except Exception:
            continue
    return out


def _read_meta_json(app_id: str, meta_key: str) -> dict[str, Any] | None:
    return _read_meta_json_batch(app_id, [meta_key]).get(meta_key)


def _write_meta_json(app_id: str, meta_key: str, payload: dict[str, Any]) -> tuple[bool, str]:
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
        "_updated_at = CURRENT_TIMESTAMP;\n"
    )
    safe_key = "".join(ch if ch.isalnum() or ch in ("_", "-") else "_" for ch in meta_key)
    tmp_sql_file = BASE_DIR / f".meta_write_{safe_key}_{os.getpid()}.sql"
    try:
        tmp_sql_file.write_text(sql, encoding="utf-8")
        res = run_lark(
            [
                "apps",
                "+db-execute",
                "--app-id",
                app_id,
                "--environment",
                "online",
                "--file",
                f"./{tmp_sql_file.name}",
                "--yes",
            ],
            cwd=BASE_DIR,
            timeout=45,
        )
    except Exception as exc:
        return False, str(exc)[:180]
    finally:
        try:
            if tmp_sql_file.exists():
                tmp_sql_file.unlink()
        except Exception:
            pass

    if res.get("ok"):
        return True, ""
    err_obj = res.get("error") if isinstance(res.get("error"), dict) else {}
    err_msg = str(err_obj.get("message") or res.get("raw") or "写入云端状态失败")[:180]
    return False, err_msg


def _read_sync_request(app_id: str) -> dict[str, Any] | None:
    return _read_meta_json(app_id, "sync_request")


def _write_sync_request(app_id: str, payload: dict[str, Any]) -> bool:
    ok, err = _write_meta_json(app_id, "sync_request", payload)
    if not ok and err:
        _log(f"Failed to write sync_request: {err}")
    return ok


def _shrink_scan_preview_context(payload: dict[str, Any]) -> dict[str, Any]:
    """Shrink verbose sourceContext fields as a safeguard if DB write hits payload limits."""
    cloned = json.loads(json.dumps(payload, ensure_ascii=False))
    result = cloned.get("result")
    if isinstance(result, dict):
        for key in ("proposedLogs", "newTodos"):
            items = result.get(key)
            if isinstance(items, list):
                for entry in items:
                    if isinstance(entry, dict) and isinstance(entry.get("sourceContext"), str):
                        entry["sourceContext"] = entry["sourceContext"][:300]
    return cloned


def _process_topic_scan_once(
    app_id: str,
    cfg: dict[str, Any],
    prefetched_req: dict[str, Any] | None = None,
) -> bool:
    req = prefetched_req if prefetched_req is not None else _read_meta_json(app_id, "topic_scan_request")
    if not req or req.get("status") != "pending":
        return False

    req_id = str(req.get("requestId", "") or "")
    req_at = str(req.get("requestedAt", "") or "")
    now_iso = datetime.now(timezone.utc).isoformat()
    t0 = time.monotonic()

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
            "message": "电脑端正在并发检索飞书记录与云端待办...",
            "result": None,
        }
    )
    ok_run, err_run = _write_meta_json(app_id, "topic_scan_request", running_payload)
    if not ok_run:
        _log(f"Warn: failed to write running state for {req_id}: {err_run}")

    try:
        preview = run_topic_scan(req, cfg)
        elapsed = time.monotonic() - t0
        fin_iso = datetime.now(timezone.utc).isoformat()
        logs_cnt = len(preview.get("proposedLogs") or [])
        matched_cnt = len(preview.get("matchedTodos") or [])
        new_cnt = len(preview.get("newTodos") or [])
        msg = (
            f"扫描完成（{preview.get('feishuScannedCount', 0)} 条飞书消息，"
            f"{preview.get('todosScannedCount', 0)} 项待办，耗时 {elapsed:.1f}s）："
            f"提炼 {logs_cnt} 条进展，匹配 {matched_cnt} 项已有待办，发现 {new_cnt} 项新待办"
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
        ok_write, err_write = _write_meta_json(app_id, "topic_scan_request", done_payload)
        if not ok_write:
            _log(f"Warn: initial done write failed for {req_id}: {err_write}; retrying compacted payload")
            ok_write, err_write = _write_meta_json(
                app_id,
                "topic_scan_request",
                _shrink_scan_preview_context(done_payload),
            )
        if ok_write:
            _log(f"Completed topic AI scan {req_id} in {elapsed:.1f}s: {msg}")
        else:
            _log(f"Error: failed writing done payload for {req_id}: {err_write}")
            err_payload = dict(req)
            err_payload.update(
                {
                    "status": "error",
                    "startedAt": now_iso,
                    "finishedAt": fin_iso,
                    "message": f"写回扫描结果失败：{err_write[:120]}",
                    "result": None,
                }
            )
            _write_meta_json(app_id, "topic_scan_request", err_payload)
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


def _shrink_assistant_feishu_payload(payload: dict[str, Any]) -> dict[str, Any]:
    cloned = json.loads(json.dumps(payload, ensure_ascii=False))
    result = cloned.get("result")
    if isinstance(result, dict):
        msgs = result.get("messages")
        if isinstance(msgs, list):
            trimmed: list[dict[str, Any]] = []
            for entry in msgs[-35:]:
                if isinstance(entry, dict):
                    item = dict(entry)
                    if isinstance(item.get("content"), str):
                        item["content"] = item["content"][:140]
                    trimmed.append(item)
            result["messages"] = trimmed
    return cloned


def _process_assistant_feishu_once(
    app_id: str,
    cfg: dict[str, Any],
    prefetched_req: dict[str, Any] | None = None,
) -> bool:
    req = (
        prefetched_req
        if prefetched_req is not None
        else _read_meta_json(app_id, "assistant_feishu_search")
    )
    if not req or req.get("status") != "pending":
        return False

    req_id = str(req.get("requestId", "") or "")
    req_at = str(req.get("requestedAt", "") or "")
    now_iso = datetime.now(timezone.utc).isoformat()
    t0 = time.monotonic()

    parsed_req = parse_dt(req_at)
    if parsed_req and (datetime.now(TZ_CN) - parsed_req).total_seconds() > 300:
        _log(f"Ignoring stale assistant feishu search {req_id} from {req_at}")
        stale_payload = dict(req)
        stale_payload.update({"status": "idle", "finishedAt": now_iso, "message": "飞书检索请求已过期"})
        _write_meta_json(app_id, "assistant_feishu_search", stale_payload)
        return False

    _log(f"Picked up assistant feishu search {req_id}")
    running_payload = dict(req)
    running_payload.update(
        {
            "status": "running",
            "startedAt": now_iso,
            "finishedAt": "",
            "message": "电脑端正在并发检索飞书聊天与文档...",
            "result": None,
        }
    )
    _write_meta_json(app_id, "assistant_feishu_search", running_payload)

    try:
        result = run_assistant_feishu_search(req, cfg)
        elapsed = time.monotonic() - t0
        fin_iso = datetime.now(timezone.utc).isoformat()
        msg = (
            f"检索完成（{result.get('messageCount', 0)} 条消息，"
            f"{result.get('chatCount', 0)} 个会话，{len(result.get('docs') or [])} 篇文档，"
            f"耗时 {elapsed:.1f}s）"
        )
        done_payload = dict(req)
        done_payload.update(
            {
                "status": "done",
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": msg,
                "result": result,
            }
        )
        ok_write, err_write = _write_meta_json(app_id, "assistant_feishu_search", done_payload)
        if not ok_write:
            _log(f"Warn: assistant feishu write failed for {req_id}: {err_write}; retrying trimmed")
            ok_write, err_write = _write_meta_json(
                app_id,
                "assistant_feishu_search",
                _shrink_assistant_feishu_payload(done_payload),
            )
        if ok_write:
            _log(f"Completed assistant feishu search {req_id} in {elapsed:.1f}s: {msg}")
        else:
            err_payload = dict(req)
            err_payload.update(
                {
                    "status": "error",
                    "startedAt": now_iso,
                    "finishedAt": fin_iso,
                    "message": f"写回检索结果失败：{err_write[:120]}",
                    "result": None,
                }
            )
            _write_meta_json(app_id, "assistant_feishu_search", err_payload)
    except Exception as exc:
        fin_iso = datetime.now(timezone.utc).isoformat()
        err_txt = str(exc)[:180]
        err_payload = dict(req)
        err_payload.update(
            {
                "status": "error",
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": f"电脑端检索异常：{err_txt}",
                "result": None,
            }
        )
        _write_meta_json(app_id, "assistant_feishu_search", err_payload)
        _log(f"Error in assistant feishu search {req_id}: {err_txt}")
    return True


def _shrink_assistant_plan_payload(payload: dict[str, Any]) -> dict[str, Any]:
    cloned = json.loads(json.dumps(payload, ensure_ascii=False))
    result = cloned.get("result")
    if isinstance(result, dict):
        ops = result.get("operations")
        if isinstance(ops, list):
            for entry in ops:
                if isinstance(entry, dict) and isinstance(entry.get("sourceContext"), str):
                    entry["sourceContext"] = entry["sourceContext"][:240]
    if isinstance(cloned.get("feishuContext"), dict):
        cloned["feishuContext"] = None
    return cloned


def _process_assistant_plan_once(
    app_id: str,
    cfg: dict[str, Any],
    prefetched_req: dict[str, Any] | None = None,
) -> bool:
    req = (
        prefetched_req
        if prefetched_req is not None
        else _read_meta_json(app_id, "assistant_plan_job")
    )
    if not req or req.get("status") != "pending":
        return False

    req_id = str(req.get("requestId", "") or "")
    req_at = str(req.get("requestedAt", "") or "")
    now_iso = datetime.now(timezone.utc).isoformat()
    t0 = time.monotonic()

    parsed_req = parse_dt(req_at)
    if parsed_req and (datetime.now(TZ_CN) - parsed_req).total_seconds() > 180:
        _log(f"Ignoring stale assistant plan job {req_id} from {req_at}")
        stale_payload = dict(req)
        stale_payload.update({"status": "idle", "finishedAt": now_iso, "message": "本地规划请求已过期"})
        _write_meta_json(app_id, "assistant_plan_job", stale_payload)
        return False

    _log(f"Picked up assistant plan job {req_id}")

    def _emit_progress(msg_txt: str) -> None:
        running_payload = dict(req)
        running_payload.update(
            {
                "status": "running",
                "startedAt": now_iso,
                "finishedAt": "",
                "message": msg_txt[:180],
                "result": None,
            }
        )
        _write_meta_json(app_id, "assistant_plan_job", running_payload)

    _emit_progress("电脑端已接单，正在读取看板并调用大模型...")

    try:
        plan_result = run_assistant_plan(req, cfg, on_progress=_emit_progress)
        elapsed = time.monotonic() - t0
        fin_iso = datetime.now(timezone.utc).isoformat()
        ops_cnt = len(plan_result.get("operations") or [])
        done_msg = (
            f"规划完成（耗时{elapsed:.1f}s，生成{ops_cnt}项待确认变更）"
            if ops_cnt > 0
            else f"规划完成（耗时{elapsed:.1f}s）"
        )
        done_payload = dict(req)
        done_payload.update(
            {
                "status": "done",
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": done_msg,
                "result": plan_result,
            }
        )
        ok_write, err_write = _write_meta_json(app_id, "assistant_plan_job", done_payload)
        if not ok_write:
            _log(f"Warn: assistant plan write failed for {req_id}: {err_write}; retrying trimmed")
            ok_write, err_write = _write_meta_json(
                app_id,
                "assistant_plan_job",
                _shrink_assistant_plan_payload(done_payload),
            )
        if ok_write:
            _log(f"Completed assistant plan job {req_id} in {elapsed:.1f}s: {done_msg}")
        else:
            err_payload = dict(req)
            err_payload.update(
                {
                    "status": "error",
                    "startedAt": now_iso,
                    "finishedAt": fin_iso,
                    "message": f"写回规划结果失败：{err_write[:120]}",
                    "result": None,
                }
            )
            _write_meta_json(app_id, "assistant_plan_job", err_payload)
    except Exception as exc:
        fin_iso = datetime.now(timezone.utc).isoformat()
        err_txt = str(exc)[:180]
        err_payload = dict(req)
        err_payload.update(
            {
                "status": "error",
                "startedAt": now_iso,
                "finishedAt": fin_iso,
                "message": f"电脑端AI规划异常：{err_txt}",
                "result": None,
            }
        )
        _write_meta_json(app_id, "assistant_plan_job", err_payload)
        _log(f"Error in assistant plan job {req_id}: {err_txt}")
    return True


def process_once(cfg: dict[str, Any]) -> bool:
    app_id = cfg.get("outputs", {}).get("feishu_app_id", "").strip()
    if not app_id:
        return False

    batch = _read_meta_json_batch(
        app_id,
        ["assistant_plan_job", "assistant_feishu_search", "topic_scan_request", "sync_request"],
    )
    ap_req = batch.get("assistant_plan_job")
    if ap_req and ap_req.get("status") == "pending":
        if _process_assistant_plan_once(app_id, cfg, prefetched_req=ap_req):
            return True

    af_req = batch.get("assistant_feishu_search")
    if af_req and af_req.get("status") == "pending":
        if _process_assistant_feishu_once(app_id, cfg, prefetched_req=af_req):
            return True

    topic_req = batch.get("topic_scan_request")
    if topic_req and topic_req.get("status") == "pending":
        if _process_topic_scan_once(app_id, cfg, prefetched_req=topic_req):
            return True

    req = batch.get("sync_request")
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
