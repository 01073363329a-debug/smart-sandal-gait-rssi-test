from __future__ import annotations

import asyncio
import math
import random
import time
from typing import Callable

from gait_rssi.aggregator import make_sample
from gait_rssi.mapping import BeaconMapping
from gait_rssi.models import RawSample
from gait_rssi.timeutil import monotonic_ms


def pattern_rssi(pattern: str, foot: str, elapsed_s: float, baseline: dict[str, int]) -> int | None:
    """Return synthetic RSSI or None to simulate a missing advertisement."""
    left = baseline["left"]
    right = baseline["right"]
    if pattern == "missing" and 4.0 <= elapsed_s < 6.0:
        return None
    if pattern == "static":
        noise = random.randint(-1, 1)
        return (left if foot == "left" else right) + noise
    if pattern == "left_only":
        value = left
        if foot == "left":
            cycle = elapsed_s % 2.0
            if cycle < 0.7:
                value = left + int(12 * math.sin(cycle / 0.7 * math.pi))
        return value + random.randint(-1, 1)
    if pattern == "right_only":
        value = right
        if foot == "right":
            cycle = elapsed_s % 2.0
            if cycle < 0.7:
                value = right + int(12 * math.sin(cycle / 0.7 * math.pi))
        return value + random.randint(-1, 1)
    if pattern == "gait":
        phase = elapsed_s % 1.2
        if foot == "left":
            lift = math.sin(phase / 1.2 * 2 * math.pi)
        else:
            lift = math.sin((phase / 1.2 * 2 * math.pi) + math.pi)
        base = left if foot == "left" else right
        return int(base + 10 * max(0, lift)) + random.randint(-1, 1)
    return (left if foot == "left" else right) + random.randint(-1, 1)


async def run_simulator(
    *,
    mapping: BeaconMapping,
    window_ms: int,
    origin_monotonic: float,
    pattern: str,
    on_sample: Callable[[RawSample], None],
    stop_event: asyncio.Event,
    interval_s: float = 0.1,
    baseline: dict[str, int] | None = None,
) -> None:
    baseline = baseline or {"left": -62, "right": -63}
    while not stop_event.is_set():
        elapsed_s = time.monotonic() - origin_monotonic
        mono = monotonic_ms(origin_monotonic)
        for foot in ("left", "right"):
            rssi = pattern_rssi(pattern, foot, elapsed_s, baseline)
            if rssi is None:
                continue
            sample = make_sample(mapping, foot, rssi, mono, window_ms)
            on_sample(sample)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval_s)
        except asyncio.TimeoutError:
            continue
