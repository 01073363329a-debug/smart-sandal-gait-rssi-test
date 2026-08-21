from __future__ import annotations

from datetime import datetime, timezone


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_now_iso() -> str:
    return format_utc(utc_now())


def format_utc(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def monotonic_ms(origin: float, now: float | None = None) -> int:
    import time

    current = time.monotonic() if now is None else now
    return max(0, int((current - origin) * 1000))


def clock_offset_ms(remote_utc_iso: str, local_dt: datetime | None = None) -> int:
    local = local_dt or utc_now()
    remote = datetime.fromisoformat(remote_utc_iso.replace("Z", "+00:00"))
    return int((local - remote).total_seconds() * 1000)


def window_id_for(monotonic_ms_value: int, window_ms: int) -> int:
    if window_ms <= 0:
        raise ValueError("window_ms must be positive")
    return monotonic_ms_value // window_ms


def window_bounds_ms(window_id: int, window_ms: int) -> tuple[int, int]:
    start = window_id * window_ms
    return start, start + window_ms
