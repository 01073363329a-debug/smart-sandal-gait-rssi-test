#!/usr/bin/env python3
"""Standalone simulator entry for Windows/dev PCs without BLE hardware."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "raspberry_pi" / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from gait_rssi.app import main


if __name__ == "__main__":
    args = sys.argv[1:]
    if "--simulate" not in args:
        args = ["--simulate", *args]
    raise SystemExit(main(args))
