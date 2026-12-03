"""Silent periodic background sync for workdays (every 2 hours, zero console popup)."""

from __future__ import annotations

import argparse
from datetime import datetime
import json

from collector import TZ_CN, parse_dt
from lark_client import BASE_DIR
from run_pipeline import load_state, run_pipeline

MIN_INTERVAL_SEC = 18 * 60


def main() -> None:
    parser = argparse.ArgumentParser(description="Offwork Radar silent periodic sync")
    parser.add_argument("--force", action="store_true", help="Run regardless of workday/hour guard")
    args = parser.parse_args()

    now = datetime.now(TZ_CN)
    if not args.force:
        if now.weekday() >= 5:
            return
        if now.hour < 8 or now.hour > 22:
            return
        state = load_state()
        last_dt = parse_dt(state.get("last_run_iso"))
        if last_dt and (now - last_dt).total_seconds() < MIN_INTERVAL_SEC:
            return

    res = run_pipeline(notify=False, lock_wait_sec=0.0)
    if args.force:
        print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
