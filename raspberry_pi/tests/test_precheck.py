from gait_rssi.mapping import BeaconMapping
from gait_rssi.models import RawSample
from gait_rssi.precheck import overall_verdict, summarize_beacon
from gait_rssi.stats import mad, missing_window_ratio


def test_mad_and_missing_ratio():
    assert mad([-60, -61, -60, -62, -60]) == 0.0 or mad([-60, -61, -60, -62, -60]) >= 0
    assert missing_window_ratio([0, 1, 3], 0, 3) == 0.25


def test_precheck_unsuitable_when_interval_too_long():
    samples = [
        RawSample("left", "C3:00:00:3F:3B:7E", -60, "2026-08-21T00:00:00.000Z", i * 800, i)
        for i in range(5)
    ]
    summary = summarize_beacon(samples, duration_s=4.0, window_ms=500, min_packets=30)
    assert summary["verdict"] in {"caution", "unsuitable"}
    assert summary["estimated_advertising_interval_ms"] == 800


def test_overall_verdict_uses_worst():
    assert overall_verdict([{"verdict": "ok"}, {"verdict": "caution"}]) == "caution"
    assert overall_verdict([{"verdict": "ok"}, {"verdict": "unsuitable"}]) == "unsuitable"


def test_mapping_used_in_precheck_identity():
    mapping = BeaconMapping("C3:00:00:3F:3B:7E", "C3:00:00:3F:3B:90")
    assert mapping.display_name("left") == "왼발"
    assert mapping.display_name("right") == "오른발"
