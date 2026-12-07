#!/usr/bin/env python3
"""Cron entry point for five observed days and three forecast days."""

from __future__ import annotations

import argparse
import fcntl
import json
import os
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from forecast_rasters import publish as publish_forecasts
from rainfall_demo import run as publish_observation

LUSAKA = ZoneInfo("Africa/Lusaka")


def load_credentials(path: Path) -> None:
    """Load a restricted KEY=VALUE file without invoking a shell."""
    if path.stat().st_mode & 0o077:
        raise PermissionError(f"credentials file must have mode 0600: {path}")
    for line_number, raw_line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            raise ValueError(f"invalid credentials line {line_number}")
        key, value = line.split("=", 1)
        key = key.strip()
        if not key or not key.replace("_", "").isalnum():
            raise ValueError(f"invalid credential name on line {line_number}")
        os.environ[key] = value.strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--boundary", type=Path)
    parser.add_argument("--grid-step", type=float, default=0.5)
    parser.add_argument("--timeout", type=int, default=30)
    parser.add_argument("--credentials-file", type=Path)
    args = parser.parse_args()
    if args.credentials_file:
        load_credentials(args.credentials_file)
    args.root.mkdir(parents=True, exist_ok=True)

    with (args.root / ".daily-job.lock").open("a", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(json.dumps({"status": "skipped", "reason": "another daily job is running"}))
            return 0

        today = datetime.now(LUSAKA).date()
        results = {"observed": [], "forecast": None}
        failed = False
        for offset in range(5, 0, -1):
            day = today - timedelta(days=offset)
            result = publish_observation(args.root / "observed", day)
            results["observed"].append({"date": day.isoformat(), **result})
            failed = failed or result["status"] == "missing"
        try:
            results["forecast"] = publish_forecasts(
                args.root, args.boundary, args.grid_step, args.timeout, today
            )
        except Exception as error:  # cron must log a structured failure and exit nonzero
            results["forecast"] = {"status": "failed", "error": str(error)}
            failed = True
        print(json.dumps({"status": "incomplete" if failed else "complete", **results}))
        return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
