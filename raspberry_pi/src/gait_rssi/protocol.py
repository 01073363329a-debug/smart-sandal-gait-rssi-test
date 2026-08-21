from __future__ import annotations

from typing import Any

from gait_rssi.timeutil import utc_now_iso


SCHEMA_VERSION = "1.0.0"


def batch_message(
    *,
    receiver_id: str,
    session_id: str,
    sequence: int,
    window: dict[str, Any],
    pi_status: dict[str, Any],
    quality: dict[str, Any],
    sent_at_utc: str | None = None,
) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "message_type": "batch",
        "receiver_id": receiver_id,
        "session_id": session_id,
        "sequence": sequence,
        "sent_at_utc": sent_at_utc or utc_now_iso(),
        "window_started_at_utc": window["window_started_at_utc"],
        "window_ended_at_utc": window["window_ended_at_utc"],
        "window_id": window["window_id"],
        "beacons": window["beacons"],
        "pi_status": pi_status,
        "quality": quality,
    }


def hello_message(receiver_id: str, token: str, hostname: str | None = None) -> dict[str, Any]:
    payload = {
        "schema_version": SCHEMA_VERSION,
        "message_type": "hello",
        "receiver_id": receiver_id,
        "token": token,
        "sent_at_utc": utc_now_iso(),
        "client_role": "receiver",
    }
    if hostname:
        payload["hostname"] = hostname
    return payload


def heartbeat_message(receiver_id: str, session_id: str | None, monotonic_ms_value: int, scan_active: bool) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "message_type": "heartbeat",
        "receiver_id": receiver_id,
        "session_id": session_id,
        "sent_at_utc": utc_now_iso(),
        "monotonic_ms": monotonic_ms_value,
        "scan_active": scan_active,
    }


def next_sequence(current: int) -> int:
    if current < 0:
        raise ValueError("sequence cannot be negative")
    return current + 1
