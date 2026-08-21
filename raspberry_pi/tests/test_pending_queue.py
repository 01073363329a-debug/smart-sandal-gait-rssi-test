from gait_rssi.pending_queue import PendingQueue, PendingStorageError
from gait_rssi.protocol import batch_message, next_sequence
from gait_rssi.timeutil import clock_offset_ms
from datetime import datetime, timezone


def sample_batch(sequence: int, session_id: str = "sess-1") -> dict:
    window = {
        "window_id": sequence - 1,
        "window_started_at_utc": "2026-08-21T00:00:00.000Z",
        "window_ended_at_utc": "2026-08-21T00:00:00.500Z",
        "beacons": {"left": {}, "right": {}},
    }
    return batch_message(
        receiver_id="rpi5-gait-test-01",
        session_id=session_id,
        sequence=sequence,
        window=window,
        pi_status={"scan_active": True, "uptime_s": 1, "pending_queue_depth": 0, "reconnect_count": 0, "monotonic_ms": 10},
        quality={"precheck_status": "not_run"},
        sent_at_utc="2026-08-21T00:00:00.500Z",
    )


def test_sequence_increments():
    assert next_sequence(0) == 1
    assert next_sequence(41) == 42


def test_pending_jsonl_ack_and_recovery(tmp_path):
    path = tmp_path / "pending.jsonl"
    queue = PendingQueue(path)
    queue.enqueue("sess-1", 1, sample_batch(1))
    queue.enqueue("sess-1", 2, sample_batch(2))
    assert len(queue) == 2
    assert queue.mark_acked("sess-1", 1) is True
    assert [item.sequence for item in queue.unacked_in_order()] == [2]

    revived = PendingQueue(path)
    assert [item.sequence for item in revived.unacked_in_order()] == [2]
    assert revived.unacked_in_order()[0].message["sequence"] == 2


def test_corrupt_trailing_line_is_skipped(tmp_path):
    path = tmp_path / "pending.jsonl"
    queue = PendingQueue(path)
    queue.enqueue("sess-1", 1, sample_batch(1))
    with path.open("a", encoding="utf-8") as handle:
        handle.write("{not-json\n")
    revived = PendingQueue(path)
    assert [item.sequence for item in revived.unacked_in_order()] == [1]


def test_valid_json_with_invalid_sequence_is_skipped(tmp_path):
    path = tmp_path / "pending.jsonl"
    path.write_text('{"session_id":"sess-1","sequence":"bad","acked":false,"message":{}}\n', encoding="utf-8")
    revived = PendingQueue(path)
    assert revived.unacked_in_order() == []


def test_pending_limit_rejects_before_mutating_memory(tmp_path):
    path = tmp_path / "pending.jsonl"
    queue = PendingQueue(path, max_bytes=10, min_free_bytes=0)
    try:
        queue.enqueue("sess-1", 1, sample_batch(1))
    except PendingStorageError:
        pass
    else:
        raise AssertionError("expected PendingStorageError")
    assert len(queue) == 0
    assert queue.max_sequence("sess-1") == 0


def test_low_disk_status_blocks_new_trial_data(tmp_path, monkeypatch):
    class Usage:
        free = 5

    monkeypatch.setattr("gait_rssi.pending_queue.shutil.disk_usage", lambda _path: Usage())
    queue = PendingQueue(tmp_path / "pending.jsonl", max_bytes=0, min_free_bytes=10)
    status = queue.storage_status()
    assert status["ok"] is False
    assert "free disk space" in status["reason"]


def test_clock_offset():
    local = datetime(2026, 8, 21, 0, 0, 2, tzinfo=timezone.utc)
    assert clock_offset_ms("2026-08-21T00:00:00.000Z", local) == 2000
