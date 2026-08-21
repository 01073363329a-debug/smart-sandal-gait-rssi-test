from datetime import datetime, timezone

from gait_rssi.aggregator import WindowAggregator, aggregate_samples, make_sample
from gait_rssi.mapping import BeaconMapping
from gait_rssi.timeutil import window_id_for
from gait_rssi.app import packets_per_second, resume_sequence


def mapping():
    return BeaconMapping("C3:00:00:3F:3B:7E", "C3:00:00:3F:3B:90")


def test_window_boundaries():
    assert window_id_for(0, 500) == 0
    assert window_id_for(499, 500) == 0
    assert window_id_for(500, 500) == 1
    assert window_id_for(1230, 500) == 2


def test_aggregate_preserves_all_raw_samples():
    m = mapping()
    samples = [
        make_sample(m, "left", -60, 10, 500, "2026-08-21T00:00:00.010Z"),
        make_sample(m, "left", -70, 20, 500, "2026-08-21T00:00:00.020Z"),
        make_sample(m, "left", -65, 30, 500, "2026-08-21T00:00:00.030Z"),
    ]
    result = aggregate_samples(samples, "2026-08-21T00:00:00.000Z", "2026-08-21T00:00:00.500Z")
    assert result["sample_count"] == 3
    assert result["latest_rssi"] == -65
    assert result["min_rssi"] == -70
    assert result["max_rssi"] == -60
    assert result["mean_rssi"] == -65.0
    assert result["median_rssi"] == -65
    assert result["rssi_range"] == 10
    assert result["missing"] is False


def test_missing_window_does_not_copy_previous():
    result = aggregate_samples([], "2026-08-21T00:00:00.500Z", "2026-08-21T00:00:01.000Z")
    assert result["missing"] is True
    assert result["sample_count"] == 0
    assert result["latest_rssi"] is None
    assert result["median_rssi"] is None


def test_flush_emits_complete_window_and_keeps_raw():
    m = mapping()
    emitted = []
    agg = WindowAggregator(
        mapping=m,
        window_ms=500,
        origin_monotonic=0.0,
        origin_utc=datetime(2026, 8, 21, tzinfo=timezone.utc),
        on_window=emitted.append,
    )
    for rssi, mono in ((-61, 10), (-63, 40), (-80, 80)):
        agg.add_sample(make_sample(m, "left", rssi, mono, 500, "2026-08-21T00:00:00.010Z"))
    agg.add_sample(make_sample(m, "right", -62, 20, 500, "2026-08-21T00:00:00.020Z"))
    windows = agg.flush_ready(current_monotonic_ms=500)
    assert len(windows) == 1
    left = windows[0]["beacons"]["left"]
    right = windows[0]["beacons"]["right"]
    assert len(left["samples"]) == 3
    assert left["aggregate"]["min_rssi"] == -80
    assert left["aggregate"]["max_rssi"] == -61
    assert right["aggregate"]["missing"] is False
    assert right["aggregate"]["sample_count"] == 1


def test_packets_per_second_uses_raw_count_and_window_size():
    assert packets_per_second(5, 500) == 10.0
    assert packets_per_second(1, 500) == 2.0
    assert packets_per_second(0, 500) == 0.0
    assert packets_per_second(5, 1000) == 5.0


def test_resume_sequence_accounts_for_server_and_pending_state():
    assert resume_sequence(21, 0) == 20
    assert resume_sequence(21, 22) == 22
