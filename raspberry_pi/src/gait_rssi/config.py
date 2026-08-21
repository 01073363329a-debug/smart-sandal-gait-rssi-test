from __future__ import annotations

import argparse
import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from gait_rssi.mapping import BeaconMapping, normalize_mac


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def _as_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    return int(raw)


def _as_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    return float(raw)


@dataclass(frozen=True)
class CollectorConfig:
    receiver_id: str
    ws_server_url: str
    token: str
    window_ms: int
    precheck_seconds: int
    heartbeat_interval_ms: int
    reconnect_min_seconds: float
    reconnect_max_seconds: float
    pending_queue_path: Path
    pending_max_bytes: int
    min_free_disk_bytes: int
    scanner_retry_min_seconds: float
    scanner_retry_max_seconds: float
    log_level: str
    schema_version: str
    mapping: BeaconMapping
    bluetooth_adapter: str | None
    simulate: bool
    simulate_pattern: str
    data_dir: Path

    @property
    def reconnect_min_ms(self) -> int:
        return int(self.reconnect_min_seconds * 1000)

    @property
    def reconnect_max_ms(self) -> int:
        return int(self.reconnect_max_seconds * 1000)


def load_default_json() -> dict[str, Any]:
    path = _repo_root() / "config" / "default.json"
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def build_config(argv: list[str] | None = None) -> CollectorConfig:
    defaults = load_default_json()
    repo = _repo_root()
    load_dotenv(repo / ".env")
    load_dotenv(Path.cwd() / ".env")

    parser = argparse.ArgumentParser(description="Gait RSSI BLE collector")
    parser.add_argument("--ws-url", default=os.environ.get("WS_SERVER_URL", "ws://127.0.0.1:8080/ws/receiver"))
    parser.add_argument("--receiver-id", default=os.environ.get("RECEIVER_ID", defaults.get("receiver_id", "rpi5-gait-test-01")))
    parser.add_argument("--simulate", action="store_true", help="Use synthetic BLE samples instead of a hardware scanner")
    parser.add_argument("--pattern", default="static", help="Simulator pattern: static, left_only, right_only, gait, missing")
    parser.add_argument("--log-level", default=os.environ.get("LOG_LEVEL", "INFO"))
    args = parser.parse_args(argv)

    beacons = defaults.get("beacons", {})
    left_mac = os.environ.get("LEFT_BEACON_MAC", beacons.get("left", {}).get("mac", "C3:00:00:3F:3B:7E"))
    right_mac = os.environ.get("RIGHT_BEACON_MAC", beacons.get("right", {}).get("mac", "C3:00:00:3F:3B:90"))
    mapping = BeaconMapping(
        left_mac=normalize_mac(left_mac),
        right_mac=normalize_mac(right_mac),
        left_name=beacons.get("left", {}).get("display_name", "왼발"),
        right_name=beacons.get("right", {}).get("display_name", "오른발"),
    )

    pending = Path(os.environ.get("PENDING_QUEUE_PATH", str(repo / "data" / "pending" / "pending.jsonl")))
    adapter = os.environ.get("BLUETOOTH_ADAPTER") or None
    token = os.environ.get("RECEIVER_TOKEN", "")

    return CollectorConfig(
        receiver_id=args.receiver_id,
        ws_server_url=args.ws_url,
        token=token,
        window_ms=_as_int("WINDOW_MS", int(defaults.get("window_ms", 500))),
        precheck_seconds=_as_int("PRECHECK_SECONDS", int(defaults.get("precheck_seconds", 60))),
        heartbeat_interval_ms=_as_int("HEARTBEAT_INTERVAL_MS", int(defaults.get("heartbeat_interval_ms", 5000))),
        reconnect_min_seconds=_as_float("RECONNECT_MIN_SECONDS", float(defaults.get("reconnect_min_seconds", 1))),
        reconnect_max_seconds=_as_float("RECONNECT_MAX_SECONDS", float(defaults.get("reconnect_max_seconds", 30))),
        pending_queue_path=pending,
        pending_max_bytes=_as_int("PENDING_MAX_BYTES", int(defaults.get("pending_max_bytes", 256 * 1024 * 1024))),
        min_free_disk_bytes=_as_int("MIN_FREE_DISK_BYTES", int(defaults.get("min_free_disk_bytes", 512 * 1024 * 1024))),
        scanner_retry_min_seconds=_as_float("SCANNER_RETRY_MIN_SECONDS", float(defaults.get("scanner_retry_min_seconds", 1))),
        scanner_retry_max_seconds=_as_float("SCANNER_RETRY_MAX_SECONDS", float(defaults.get("scanner_retry_max_seconds", 30))),
        log_level=args.log_level.upper(),
        schema_version=os.environ.get("SCHEMA_VERSION", defaults.get("schema_version", "1.0.0")),
        mapping=mapping,
        bluetooth_adapter=adapter,
        simulate=args.simulate or os.environ.get("SIMULATE", "").lower() in {"1", "true", "yes"},
        simulate_pattern=args.pattern,
        data_dir=Path(os.environ.get("DATA_DIR", str(repo / "data"))),
    )
