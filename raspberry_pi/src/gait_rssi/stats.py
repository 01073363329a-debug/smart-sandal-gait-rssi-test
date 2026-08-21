from __future__ import annotations

import math
import statistics
from typing import Iterable, Sequence


def mean(values: Sequence[float]) -> float | None:
    if not values:
        return None
    return float(statistics.fmean(values))


def median(values: Sequence[float]) -> float | None:
    if not values:
        return None
    return float(statistics.median(values))


def stdev(values: Sequence[float]) -> float | None:
    if len(values) < 2:
        return 0.0 if values else None
    return float(statistics.pstdev(values))


def mad(values: Sequence[float]) -> float | None:
    mid = median(values)
    if mid is None:
        return None
    deviations = [abs(v - mid) for v in values]
    return median(deviations)


def round_or_none(value: float | None, digits: int = 3) -> float | None:
    if value is None or math.isnan(value):
        return None
    return round(float(value), digits)


def intervals(timestamps_ms: Sequence[int]) -> list[int]:
    ordered = sorted(timestamps_ms)
    return [later - earlier for earlier, later in zip(ordered, ordered[1:]) if later >= earlier]


def missing_window_ratio(sample_window_ids: Iterable[int], first_window: int, last_window: int) -> float:
    if last_window < first_window:
        return 1.0
    occupied = {wid for wid in sample_window_ids if first_window <= wid <= last_window}
    total = last_window - first_window + 1
    if total <= 0:
        return 1.0
    missing = total - len(occupied)
    return missing / total
