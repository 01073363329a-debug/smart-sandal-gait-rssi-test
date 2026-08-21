from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Callable

from gait_rssi.mapping import BeaconMapping
from gait_rssi.models import RawSample
from gait_rssi.stats import mean, median, round_or_none
from gait_rssi.timeutil import format_utc, window_bounds_ms, window_id_for


def aggregate_samples(
    samples: list[RawSample],
    window_started_at_utc: str,
    window_ended_at_utc: str,
) -> dict:
    if not samples:
        return {
            "sample_count": 0,
            "latest_rssi": None,
            "min_rssi": None,
            "max_rssi": None,
            "mean_rssi": None,
            "median_rssi": None,
            "rssi_range": None,
            "missing": True,
            "window_started_at_utc": window_started_at_utc,
            "window_ended_at_utc": window_ended_at_utc,
        }

    ordered = sorted(samples, key=lambda item: (item.monotonic_ms, item.received_at_utc))
    rssis = [sample.rssi for sample in ordered]
    min_rssi = min(rssis)
    max_rssi = max(rssis)
    return {
        "sample_count": len(ordered),
        "latest_rssi": ordered[-1].rssi,
        "min_rssi": min_rssi,
        "max_rssi": max_rssi,
        "mean_rssi": round_or_none(mean(rssis)),
        "median_rssi": round_or_none(median(rssis)),
        "rssi_range": max_rssi - min_rssi,
        "missing": False,
        "window_started_at_utc": window_started_at_utc,
        "window_ended_at_utc": window_ended_at_utc,
    }


def utc_from_origin(origin_utc: datetime, monotonic_ms_value: int) -> str:
    return format_utc(origin_utc + timedelta(milliseconds=monotonic_ms_value))


@dataclass
class WindowAggregator:
    mapping: BeaconMapping
    window_ms: int
    origin_monotonic: float
    origin_utc: datetime
    on_window: Callable[[dict], None]
    _buffers: dict[int, list[RawSample]] = field(default_factory=lambda: defaultdict(list))
    _next_window_id: int = 0
    _closed_windows: set[int] = field(default_factory=set)

    def add_sample(self, sample: RawSample) -> None:
        if sample.window_id in self._closed_windows:
            # Late packet after flush: keep it as its own raw record in the next open
            # window only if it still belongs to an unflushed window. Otherwise drop
            # from aggregation but never copy a previous RSSI forward.
            return
        self._buffers[sample.window_id].append(sample)

    def assign_window(self, monotonic_ms_value: int) -> int:
        return window_id_for(monotonic_ms_value, self.window_ms)

    def flush_ready(self, current_monotonic_ms: int) -> list[dict]:
        current_window = window_id_for(current_monotonic_ms, self.window_ms)
        flushed: list[dict] = []
        while self._next_window_id < current_window:
            flushed.append(self._flush_window(self._next_window_id))
            self._next_window_id += 1
        return flushed

    def flush_current(self, window_id: int) -> dict:
        payload = self._flush_window(window_id)
        self._next_window_id = max(self._next_window_id, window_id + 1)
        return payload

    def _flush_window(self, window_id: int) -> dict:
        samples = self._buffers.pop(window_id, [])
        self._closed_windows.add(window_id)
        start_ms, end_ms = window_bounds_ms(window_id, self.window_ms)
        started = utc_from_origin(self.origin_utc, start_ms)
        ended = utc_from_origin(self.origin_utc, end_ms)
        by_foot: dict[str, list[RawSample]] = {"left": [], "right": []}
        for sample in samples:
            by_foot[sample.foot].append(sample)

        beacons = {}
        for foot in ("left", "right"):
            foot_samples = by_foot[foot]
            beacons[foot] = {
                "foot": foot,
                "beacon_mac": self.mapping.mac_for(foot),
                "display_name": self.mapping.display_name(foot),
                "samples": [sample.to_dict() for sample in foot_samples],
                "aggregate": aggregate_samples(foot_samples, started, ended),
            }

        payload = {
            "window_id": window_id,
            "window_started_at_utc": started,
            "window_ended_at_utc": ended,
            "beacons": beacons,
        }
        self.on_window(payload)
        return payload


def make_sample(
    mapping: BeaconMapping,
    foot: str,
    rssi: int,
    monotonic_ms_value: int,
    window_ms: int,
    received_at_utc: str | None = None,
) -> RawSample:
    received = received_at_utc or format_utc(datetime.now(timezone.utc))
    return RawSample(
        foot=foot,
        beacon_mac=mapping.mac_for(foot),
        rssi=int(rssi),
        received_at_utc=received,
        monotonic_ms=int(monotonic_ms_value),
        window_id=window_id_for(monotonic_ms_value, window_ms),
    )
