"""Modern Minimal Swiss Desktop Launcher (local HTTP server + Edge --app window, zero emoji)."""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time
import urllib.request
from typing import Any
import webbrowser

from lark_client import BASE_DIR, load_config, no_window_kwargs
from run_pipeline import load_state, run_pipeline


PROGRESS_FILE = BASE_DIR / ".gui_progress.json"
EDGE_PROFILE_DIR = BASE_DIR / ".edge_app_profile"
ICO_FILE = BASE_DIR / "app.ico"

EMOJI_PATTERN = re.compile(
    "["
    "\U0001F300-\U0001F5FF"
    "\U0001F600-\U0001F64F"
    "\U0001F680-\U0001F6FF"
    "\U0001F700-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0000FE00-\U0000FE0F"
    "]+",
    flags=re.UNICODE,
)


HTML_UI = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>下班归档</title>
  <link rel="icon" href="/favicon.ico" />
  <style>
    :root {
      --bg: #F8FAFC;
      --surface: #FFFFFF;
      --muted: #F1F5F9;
      --border: #E2E8F0;
      --text: #0F172A;
      --sub: #64748B;
      --primary: #2563EB;
      --primary-hover: #1D4ED8;
      --primary-soft: #EFF6FF;
      --primary-border: #BFDBFE;
      --success: #059669;
      --success-soft: #ECFDF5;
      --warning: #D97706;
      --warning-soft: #FFFBEB;
      --danger: #DC2626;
      --danger-hover: #B91C1C;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      max-width: 520px;
      margin: 0 auto;
      padding: 20px 20px 26px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .header {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }
    .title-group {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .badge {
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      background: var(--primary-soft);
      color: var(--primary);
      border: 1px solid var(--primary-border);
    }
    .last-run {
      font-size: 12px;
      color: var(--sub);
      font-variant-numeric: tabular-nums;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .card-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .muted-text {
      color: var(--sub);
      font-size: 12px;
    }
    .link-btn {
      border: none;
      background: transparent;
      color: var(--primary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 4px;
      white-space: nowrap;
    }
    .link-btn:hover { background: var(--primary-soft); }
    .groups-box {
      display: none;
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
      max-height: 150px;
      overflow-y: auto;
      gap: 6px;
      flex-wrap: wrap;
    }
    .groups-box.open { display: flex; }
    .group-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 5px;
      background: var(--bg);
      border: 1px solid var(--border);
      font-size: 11px;
      color: var(--text);
    }
    .group-reason {
      color: var(--sub);
    }
    .field-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }
    .field-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
    }
    .field-hint {
      font-size: 11px;
      color: var(--sub);
    }
    textarea {
      width: 100%;
      min-height: 88px;
      resize: vertical;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      color: var(--text);
      padding: 9px 11px;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.5;
      outline: none;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    textarea:focus {
      border-color: var(--primary);
      background: var(--surface);
    }
    .segmented {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      background: var(--muted);
      padding: 4px;
      border-radius: 9px;
      border: 1px solid var(--border);
    }
    .seg-btn {
      border: none;
      background: transparent;
      color: var(--sub);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      padding: 7px 6px;
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .seg-btn:hover { color: var(--text); }
    .seg-btn.active {
      background: var(--surface);
      color: var(--primary);
      font-weight: 600;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
    }
    .primary-btn {
      width: 100%;
      border: none;
      border-radius: 9px;
      background: var(--primary);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 14px;
      font-weight: 600;
      padding: 11px 16px;
      cursor: pointer;
      transition: background 0.15s ease, opacity 0.15s ease;
    }
    .primary-btn:hover:not(:disabled) { background: var(--primary-hover); }
    .primary-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .progress-wrap {
      width: 100%;
      height: 6px;
      border-radius: 999px;
      background: var(--muted);
      overflow: hidden;
      margin: 8px 0 6px;
    }
    .progress-bar {
      height: 100%;
      width: 0%;
      background: var(--primary);
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .step-text {
      font-size: 12px;
      font-weight: 500;
      color: var(--text);
    }
    .step-ok { color: var(--success); }
    .step-err { color: var(--danger); }
    .step-warn { color: var(--warning); }
    .detail-text {
      font-size: 12px;
      color: var(--sub);
      margin-top: 2px;
    }
    .footer-actions {
      display: none;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
    }
    .footer-actions.open { display: flex; }
    .secondary-btn {
      flex: 1;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      color: var(--text);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      padding: 9px 14px;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .secondary-btn:hover {
      background: var(--muted);
      border-color: #CBD5E1;
    }
    .danger-btn {
      border: none;
      border-radius: 8px;
      background: var(--danger);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 9px 16px;
      cursor: pointer;
      white-space: nowrap;
    }
    .danger-btn:hover { background: var(--danger-hover); }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="header">
      <div class="title-group">
        <h1 class="title">下班归档</h1>
        <span id="catchup-badge" class="badge" style="display:none;">早安补跑</span>
      </div>
      <span id="last-run" class="last-run">上次归档：读取中</span>
    </header>

    <section class="card">
      <div class="card-row">
        <span id="groups-summary" class="muted-text">已自动识别核心群：0 个</span>
        <button id="toggle-groups" type="button" class="link-btn" onclick="toggleGroups()">展开明细</button>
      </div>
      <div id="groups-box" class="groups-box"></div>
    </section>

    <section class="card">
      <div class="field-head">
        <span class="field-label">明日早会补充</span>
        <span class="field-hint">选填 · 将置顶到早会区（Ctrl+Enter 开始）</span>
      </div>
      <textarea id="standup-note" placeholder="顺手记一句明天早会要同步的事项，可留空直接点下方归档"></textarea>
    </section>

    <div class="segmented" role="group" aria-label="完成后电源操作">
      <button type="button" class="seg-btn active" data-mode="keep" onclick="setPowerMode('keep')">保留桌面</button>
      <button type="button" class="seg-btn" data-mode="shutdown" onclick="setPowerMode('shutdown')">15 秒后关机</button>
      <button type="button" class="seg-btn" data-mode="sleep" onclick="setPowerMode('sleep')">自动休眠</button>
    </div>

    <button id="run-btn" type="button" class="primary-btn" onclick="startRun()">开始下班归档</button>

    <section class="card">
      <div id="step-text" class="step-text">待命中：未下班不会自动运行</div>
      <div class="progress-wrap">
        <div id="progress-bar" class="progress-bar"></div>
      </div>
      <div id="detail-text" class="detail-text">增量扫描私聊、核心群、@我及文档评论，实时写入云端看板。</div>
    </section>

    <div id="footer-actions" class="footer-actions">
      <button id="open-board-btn" type="button" class="secondary-btn" onclick="openBoard()">打开云端早会与待办看板</button>
      <button id="cancel-power-btn" type="button" class="danger-btn" style="display:none;" onclick="cancelPower()">取消关机</button>
    </div>
  </div>

  <script>
    let powerMode = 'keep';
    let groupsOpen = false;
    let lastGroupsJson = '';

    function esc(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }

    function setPowerMode(mode) {
      powerMode = mode;
      document.querySelectorAll('.seg-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
      });
    }

    function toggleGroups() {
      groupsOpen = !groupsOpen;
      document.getElementById('groups-box').classList.toggle('open', groupsOpen);
      document.getElementById('toggle-groups').textContent = groupsOpen ? '收起' : '展开明细';
    }

    async function refreshState() {
      try {
        const res = await fetch('/api/state');
        if (!res.ok) return;
        const data = await res.json();

        document.getElementById('catchup-badge').style.display = data.catchup ? 'inline-block' : 'none';
        document.getElementById('last-run').textContent = '上次归档：' + (data.last_run_display || '暂无');

        const groups = data.core_groups || [];
        document.getElementById('groups-summary').textContent = '已自动识别核心群：' + groups.length + ' 个';
        const gJson = JSON.stringify(groups);
        if (gJson !== lastGroupsJson) {
          lastGroupsJson = gJson;
          document.getElementById('groups-box').innerHTML = groups.length
            ? groups.map(g => '<span class="group-pill"><span>' + esc(g.name) + '</span><span class="group-reason">' + esc(g.reason) + '</span></span>').join('')
            : '<span class="muted-text">首次点击归档后将自动发现核心群。</span>';
        }

        const runBtn = document.getElementById('run-btn');
        runBtn.disabled = !!data.running;
        runBtn.textContent = data.running ? '正在归档...' : (data.done_once ? '重新下班归档' : '开始下班归档');

        const bar = document.getElementById('progress-bar');
        bar.style.width = Math.max(0, Math.min(100, data.pct || 0)) + '%';

        const stepEl = document.getElementById('step-text');
        stepEl.className = 'step-text';
        if (data.countdown_sec > 0) {
          stepEl.classList.add('step-warn');
          stepEl.textContent = '归档完成，系统将在 ' + data.countdown_sec + ' 秒后自动关机';
        } else if (data.error) {
          stepEl.classList.add('step-err');
          stepEl.textContent = data.step || '归档异常';
        } else if (data.done_once && !data.running) {
          stepEl.classList.add('step-ok');
          stepEl.textContent = data.step || '下班归档完成，已云端同步至早会与待办看板';
        } else {
          stepEl.textContent = data.step || '待命中：未下班不会自动运行';
        }

        if (data.detail) {
          document.getElementById('detail-text').textContent = data.detail;
        }

        const footer = document.getElementById('footer-actions');
        const hasBoard = !!data.feishu_app_url;
        const hasCancel = data.countdown_sec > 0;
        footer.classList.toggle('open', hasBoard || hasCancel);
        document.getElementById('open-board-btn').style.display = hasBoard ? 'block' : 'none';
        document.getElementById('cancel-power-btn').style.display = hasCancel ? 'block' : 'none';
      } catch (e) {}
    }

    async function startRun() {
      const noteEl = document.getElementById('standup-note');
      const note = noteEl.value.trim();
      document.getElementById('run-btn').disabled = true;
      document.getElementById('run-btn').textContent = '正在归档...';
      try {
        const res = await fetch('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ standupNote: note, powerMode: powerMode })
        });
        if (res.ok) {
          noteEl.value = '';
        }
      } catch (e) {}
      await refreshState();
    }

    async function openBoard() {
      await fetch('/api/open-board', { method: 'POST' });
    }

    async function cancelPower() {
      await fetch('/api/cancel-power', { method: 'POST' });
      await refreshState();
    }

    document.getElementById('standup-note').addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        startRun();
      }
    });

    window.addEventListener('beforeunload', function () {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/close');
      }
    });

    try {
      window.moveTo(
        Math.max(0, Math.round((screen.availWidth - window.outerWidth) / 2)),
        Math.max(0, Math.round((screen.availHeight - window.outerHeight) / 2))
      );
    } catch (e) {}

    refreshState();
    setInterval(refreshState, 400);
  </script>
</body>
</html>
"""


class AppRuntimeState:
    """Thread-safe state shared between HTTP API and pipeline worker."""

    def __init__(self, catchup: bool = False) -> None:
        self.lock = threading.Lock()
        self.catchup = catchup
        self.running = False
        self.done_once = False
        self.pct = 0
        self.step = "待命中：未下班不会自动运行"
        self.detail = "增量扫描私聊、核心群、@我及文档评论，实时写入云端看板。"
        self.error = ""
        self.countdown_sec = 0
        self.countdown_cancelled = False
        self.should_exit = False
        self.last_heartbeat = time.monotonic()

    def snapshot(self) -> dict[str, Any]:
        cfg = load_config()
        state = load_state()

        if self.running and PROGRESS_FILE.exists():
            try:
                p = json.loads(PROGRESS_FILE.read_text(encoding="utf-8"))
                with self.lock:
                    self.pct = int(p.get("pct", self.pct))
                    if p.get("step"):
                        self.step = str(p["step"])
                    if p.get("detail"):
                        self.detail = str(p["detail"])
            except Exception:
                pass

        with self.lock:
            self.last_heartbeat = time.monotonic()
            return {
                "catchup": self.catchup,
                "running": self.running,
                "done_once": self.done_once,
                "pct": self.pct,
                "step": self.step,
                "detail": self.detail,
                "error": self.error,
                "countdown_sec": self.countdown_sec,
                "last_run_display": state.get("last_run_display", ""),
                "core_groups": state.get("core_groups", []),
                "feishu_app_url": cfg.get("outputs", {}).get("feishu_app_url", ""),
            }

    def start(self, standup_note: str, power_mode: str) -> bool:
        with self.lock:
            if self.running:
                return False
            self.running = True
            self.pct = 5
            self.step = "正在启动归档流水线..."
            self.detail = "请稍候，完成后将自动同步至云端看板。"
            self.error = ""
            self.countdown_sec = 0
            self.countdown_cancelled = False

        if PROGRESS_FILE.exists():
            try:
                PROGRESS_FILE.unlink()
            except Exception:
                pass

        t = threading.Thread(target=self._worker, args=(standup_note, power_mode), daemon=True)
        t.start()
        return True

    def _worker(self, standup_note: str, power_mode: str) -> None:
        try:
            res = run_pipeline(
                standup_note=standup_note,
                catchup=self.catchup,
                progress_json=str(PROGRESS_FILE),
            )
            st_cnt = int(res.get("standup_count", 0))
            td_cnt = int(res.get("todos_count", 0))
            with self.lock:
                self.running = False
                self.done_once = True
                self.pct = 100
                self.step = "下班归档完成，已云端同步至早会与待办看板"
                self.detail = f"早会 {st_cnt} 条 | 待办 {td_cnt} 项 | 手机飞书私聊回执已发送"

            if power_mode == "shutdown":
                self._run_shutdown_countdown()
            elif power_mode == "sleep":
                time.sleep(1.5)
                subprocess.Popen(
                    ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"],
                    shell=False,
                    **no_window_kwargs(),
                )
        except Exception as exc:
            with self.lock:
                self.running = False
                self.pct = 100
                self.error = str(exc)
                self.step = f"归档异常：{exc}"

    def _run_shutdown_countdown(self) -> None:
        with self.lock:
            self.countdown_sec = 15
            self.countdown_cancelled = False
        while True:
            time.sleep(1)
            with self.lock:
                if self.countdown_cancelled:
                    self.countdown_sec = 0
                    self.step = "已取消自动关机，归档结果已保留"
                    return
                self.countdown_sec -= 1
                if self.countdown_sec <= 0:
                    self.countdown_sec = 0
                    break
        subprocess.Popen(["shutdown", "/s", "/t", "1"], shell=False, **no_window_kwargs())

    def cancel_power(self) -> None:
        with self.lock:
            self.countdown_cancelled = True
            self.countdown_sec = 0
        try:
            subprocess.run(
                ["shutdown", "/a"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                **no_window_kwargs(),
            )
        except Exception:
            pass


def _make_handler(runtime: AppRuntimeState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, payload: dict[str, Any], status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if self.path == "/" or self.path.startswith("/?"):
                body = HTML_UI.encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if self.path == "/favicon.ico":
                if ICO_FILE.exists():
                    data = ICO_FILE.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "image/x-icon")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.send_response(HTTPStatus.NO_CONTENT)
                    self.end_headers()
                return

            if self.path == "/api/state":
                self._send_json(runtime.snapshot())
                return

            self.send_response(HTTPStatus.NOT_FOUND)
            self.end_headers()

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                body = {}

            if self.path == "/api/start":
                note = str(body.get("standupNote", "") or "")
                mode = str(body.get("powerMode", "keep") or "keep")
                started = runtime.start(note, mode)
                self._send_json({"ok": started})
                return

            if self.path == "/api/cancel-power":
                runtime.cancel_power()
                self._send_json({"ok": True})
                return

            if self.path == "/api/open-board":
                cfg = load_config()
                url = cfg.get("outputs", {}).get("feishu_app_url", "")
                if url:
                    webbrowser.open(url)
                self._send_json({"ok": bool(url)})
                return

            if self.path == "/api/close":
                with runtime.lock:
                    if not runtime.running and runtime.countdown_sec == 0:
                        runtime.should_exit = True
                self._send_json({"ok": True})
                return

            self.send_response(HTTPStatus.NOT_FOUND)
            self.end_headers()

    return Handler


def _get_center_position(win_w: int, win_h: int) -> tuple[int, int]:
    try:
        rect = wintypes.RECT()
        if ctypes.windll.user32.SystemParametersInfoW(48, 0, ctypes.byref(rect), 0):
            work_w = rect.right - rect.left
            work_h = rect.bottom - rect.top
            x = rect.left + max(0, (work_w - win_w) // 2)
            y = rect.top + max(0, (work_h - win_h) // 2)
            return x, y
    except Exception:
        pass
    try:
        user32 = ctypes.windll.user32
        screen_w = int(user32.GetSystemMetrics(0))
        screen_h = int(user32.GetSystemMetrics(1))
        return max(0, (screen_w - win_w) // 2), max(0, (screen_h - win_h) // 2)
    except Exception:
        return 100, 100


def _clear_edge_window_placement(profile_dir: Path) -> None:
    pref_path = profile_dir / "Default" / "Preferences"
    if not pref_path.exists():
        return
    try:
        data = json.loads(pref_path.read_text(encoding="utf-8"))
        browser = data.get("browser")
        if isinstance(browser, dict) and "window_placement" in browser:
            browser.pop("window_placement", None)
            pref_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _find_edge_binary() -> str | None:
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe"),
    ]
    for path in candidates:
        if path and Path(path).exists():
            return path
    return None


def _run_smoke_check() -> None:
    assert not EMOJI_PATTERN.findall(HTML_UI), "Emoji found in HTML_UI!"
    runtime = AppRuntimeState(catchup=False)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(runtime))
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5) as resp:
            assert resp.status == 200
            html_body = resp.read().decode("utf-8")
            assert "下班归档" in html_body
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=5) as resp:
            assert resp.status == 200
            st = json.loads(resp.read().decode("utf-8"))
            assert "core_groups" in st and "last_run_display" in st
    finally:
        server.shutdown()
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Offwork Radar modern desktop launcher")
    parser.add_argument("--catchup", action="store_true")
    parser.add_argument("--check-ui", action="store_true", help="Smoke-test local server & UI HTML")
    args = parser.parse_args()

    if args.check_ui:
        _run_smoke_check()
        return

    runtime = AppRuntimeState(catchup=args.catchup)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(runtime))
    port = server.server_address[1]
    srv_thread = threading.Thread(target=server.serve_forever, daemon=True)
    srv_thread.start()

    url = f"http://127.0.0.1:{port}/"
    edge_exe = _find_edge_binary()
    edge_proc: subprocess.Popen[bytes] | None = None

    if edge_exe:
        EDGE_PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        _clear_edge_window_placement(EDGE_PROFILE_DIR)
        win_x, win_y = _get_center_position(540, 650)
        edge_proc = subprocess.Popen(
            [
                edge_exe,
                f"--app={url}",
                "--window-size=540,650",
                f"--window-position={win_x},{win_y}",
                f"--user-data-dir={EDGE_PROFILE_DIR}",
                "--no-first-run",
                "--no-default-browser-check",
            ],
            shell=False,
        )
    else:
        webbrowser.open(url)

    try:
        while True:
            time.sleep(0.5)
            with runtime.lock:
                should_exit = runtime.should_exit
                busy = runtime.running or runtime.countdown_sec > 0
                stale = (time.monotonic() - runtime.last_heartbeat) > 15.0
            if should_exit and not busy:
                break
            if edge_proc is not None and edge_proc.poll() is not None and not busy and stale:
                break
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
