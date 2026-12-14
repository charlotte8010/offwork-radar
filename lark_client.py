"""Lark CLI subprocess wrapper for Windows with DPAPI-compatible env setup."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any


BASE_DIR = Path(__file__).resolve().parent
_RESOLVED_LARK_CLI: str | None = None


def _get_lark_cmd_prefix() -> list[str]:
    global _RESOLVED_LARK_CLI
    if _RESOLVED_LARK_CLI is None:
        found = shutil.which("lark-cli")
        _RESOLVED_LARK_CLI = found if found else "lark-cli"
    exe = _RESOLVED_LARK_CLI
    if os.name == "nt" and exe.lower().endswith((".cmd", ".bat")):
        return ["cmd", "/c", exe]
    return [exe]


def no_window_kwargs() -> dict[str, Any]:
    """Return Windows subprocess kwargs that suppress flashing console windows."""
    if os.name != "nt":
        return {}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 0
    return {"creationflags": flags, "startupinfo": si}


def _build_env() -> dict[str, str]:
    env = os.environ.copy()
    env["LARK_CLI_NO_PROXY"] = "1"
    env["LARKSUITE_CLI_NO_UPDATE_NOTIFIER"] = "1"
    env["LARKSUITE_CLI_NO_SKILLS_NOTIFIER"] = "1"
    return env


def run_lark(
    args: list[str],
    cwd: Path | str | None = None,
    timeout: int = 45,
) -> dict[str, Any]:
    """Execute a lark-cli command and return parsed JSON output or error dict."""
    cmd = [*_get_lark_cmd_prefix(), *args]
    win_kw = no_window_kwargs()
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd or BASE_DIR),
            env=_build_env(),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            shell=False,
            **win_kw,
        )
    except FileNotFoundError:
        proc = subprocess.run(
            ["cmd", "/c", "lark-cli", *args],
            cwd=str(cwd or BASE_DIR),
            env=_build_env(),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            shell=False,
            **win_kw,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "error": {"type": "timeout", "message": f"lark-cli timed out: {' '.join(args)}"},
        }
    except Exception as exc:
        return {
            "ok": False,
            "error": {"type": "exception", "message": str(exc)},
        }

    raw = (proc.stdout or "").strip()
    if not raw:
        err_txt = (proc.stderr or "").strip()
        return {
            "ok": False,
            "returncode": proc.returncode,
            "error": {"type": "empty_output", "message": err_txt or "No output from lark-cli"},
        }

    # Some commands print progress lines before JSON; locate the first JSON object
    idx = raw.find("{")
    if idx > 0:
        raw_json = raw[idx:]
    else:
        raw_json = raw

    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, dict):
            return parsed
        return {"ok": True, "data": parsed}
    except json.JSONDecodeError:
        return {
            "ok": False,
            "returncode": proc.returncode,
            "raw": raw[:1000],
            "error": {"type": "json_decode", "message": (proc.stderr or raw)[:400]},
        }


def load_config(config_path: Path | None = None) -> dict[str, Any]:
    """Load config.json from disk."""
    path = config_path or (BASE_DIR / "config.json")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_config(cfg: dict[str, Any], config_path: Path | None = None) -> None:
    """Persist updated config.json safely."""
    path = config_path or (BASE_DIR / "config.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
        f.write("\n")
