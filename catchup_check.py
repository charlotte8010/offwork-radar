"""Boot-time catchup check: opens OffworkApp in catchup mode if the previous workday was missed."""

from __future__ import annotations

import subprocess
import sys
from datetime import datetime, timedelta

from collector import TZ_CN
from lark_client import BASE_DIR, no_window_kwargs
from run_pipeline import load_state


def prev_workday(today: datetime) -> datetime:
    wd = today.weekday()  # Mon=0 .. Sun=6
    if wd == 0:
        return today - timedelta(days=3)
    if wd == 6:
        return today - timedelta(days=2)
    return today - timedelta(days=1)


def main() -> None:
    now = datetime.now(TZ_CN)
    if now.weekday() >= 5:
        return

    state = load_state()
    last_date = state.get("last_run_date", "")
    expected_date = prev_workday(now).strftime("%Y-%m-%d")
    today_date = now.strftime("%Y-%m-%d")

    if last_date >= expected_date or last_date == today_date:
        return

    pythonw = sys.executable.replace("python.exe", "pythonw.exe")
    exe = pythonw if sys.executable.endswith("python.exe") else sys.executable
    subprocess.Popen(
        [exe, str(BASE_DIR / "offwork_app.py"), "--catchup"],
        cwd=str(BASE_DIR),
        **no_window_kwargs(),
    )


if __name__ == "__main__":
    main()
