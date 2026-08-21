from __future__ import annotations

from collections import defaultdict
from typing import Iterable

from gait_rssi.models import RawSample
from gait_rssi.stats import intervals, mad, mean, median, missing_window_ratio, round_or_none, stdev


def summarize_beacon(
    samples: list[RawSample],
    *,
    duration_s: float,
    window_ms: int,
    missing_ratio_caution: float = 0.10,
    missing_ratio_unsuitable: float = 0.30,
    min_packets: int = 30,
) -> dict:
    packet_count = len(samples)
    packets_per_sec = packet_count / duration_s if duration_s > 0 else 0.0
    stamps = [sample.monotonic_ms for sample in samples]
    gaps = intervals(stamps)
    rssis = [sample.rssi for sample in samples]
    window_ids = [sample.window_id for sample in samples]
    if window_ids:
        first_window, last_window = min(window_ids), max(window_ids)
    else:
        total_windows = max(1, int(duration_s * 1000 / window_ms))
        first_window, last_window = 0, total_windows - 1
    ratio = missing_window_ratio(window_ids, first_window, last_window) if window_ids else 1.0
    estimated = median(gaps)

    verdict = "ok"
    if packet_count < min_packets or ratio >= missing_ratio_unsuitable or (estimated is not None and estimated > window_ms * 1.5):
        verdict = "unsuitable"
    elif ratio >= missing_ratio_caution or (estimated is not None and estimated > window_ms):
        verdict = "caution"

    return {
        "packet_count": packet_count,
        "packets_per_sec": round(packets_per_sec, 3),
        "mean_interval_ms": round_or_none(mean(gaps)),
        "median_interval_ms": round_or_none(median(gaps)),
        "min_interval_ms": min(gaps) if gaps else None,
        "max_interval_ms": max(gaps) if gaps else None,
        "rssi_mean": round_or_none(mean(rssis)),
        "rssi_median": round_or_none(median(rssis)),
        "rssi_stdev": round_or_none(stdev(rssis)),
        "rssi_mad": round_or_none(mad(rssis)),
        "missing_window_ratio": round(ratio, 4),
        "estimated_advertising_interval_ms": round_or_none(estimated),
        "verdict": verdict,
    }


def overall_verdict(beacon_summaries: Iterable[dict]) -> str:
    ranks = {"ok": 0, "caution": 1, "unsuitable": 2}
    worst = "ok"
    for summary in beacon_summaries:
        if ranks[summary["verdict"]] > ranks[worst]:
            worst = summary["verdict"]
    return worst


class PrecheckCollector:
    def __init__(self, duration_s: float, window_ms: int) -> None:
        self.duration_s = duration_s
        self.window_ms = window_ms
        self.samples: dict[str, list[RawSample]] = defaultdict(list)
        self.active = False

    def start(self) -> None:
        self.samples = defaultdict(list)
        self.active = True

    def add(self, sample: RawSample) -> None:
        if self.active:
            self.samples[sample.foot].append(sample)

    def finish(self, mapping, started_at_utc: str, ended_at_utc: str) -> dict:
        self.active = False
        beacons = {}
        notes = []
        for foot in ("left", "right"):
            summary = summarize_beacon(
                self.samples.get(foot, []),
                duration_s=self.duration_s,
                window_ms=self.window_ms,
            )
            summary.update(
                {
                    "foot": foot,
                    "beacon_mac": mapping.mac_for(foot),
                    "display_name": mapping.display_name(foot),
                }
            )
            beacons[foot] = summary
            if summary["estimated_advertising_interval_ms"] and summary["estimated_advertising_interval_ms"] > self.window_ms:
                notes.append(
                    f"{mapping.display_name(foot)} 추정 광고 간격 {summary['estimated_advertising_interval_ms']}ms 가 집계 주기 {self.window_ms}ms 보다 깁니다."
                )
            if summary["verdict"] != "ok":
                notes.append(f"{mapping.display_name(foot)} 사전점검 결과: {summary['verdict']}")
        verdict = overall_verdict(beacons.values())
        return {
            "schema_version": "1.0.0",
            "message_type": "precheck_result",
            "duration_s": self.duration_s,
            "started_at_utc": started_at_utc,
            "ended_at_utc": ended_at_utc,
            "overall_verdict": verdict,
            "notes": notes,
            "beacons": beacons,
        }
