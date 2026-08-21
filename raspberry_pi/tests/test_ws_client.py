import asyncio
from datetime import datetime, timezone

from gait_rssi.aggregator import WindowAggregator, make_sample
from gait_rssi.mapping import BeaconMapping
from gait_rssi.pending_queue import PendingQueue
from gait_rssi.protocol import batch_message
from gait_rssi.scanner import BeaconScanner
from gait_rssi.ws_client import WebSocketPublisher, backoff_seconds


class FakeSocket:
    def __init__(self):
        self.sent = []
        self._incoming = asyncio.Queue()

    async def send(self, payload):
        self.sent.append(payload)

    async def recv(self):
        return await self._incoming.get()

    async def close(self):
        return None

    async def put(self, payload):
        await self._incoming.put(payload)


def test_mac_filter_with_mocked_ble_callback():
    mapping = BeaconMapping("C3:00:00:3F:3B:7E", "C3:00:00:3F:3B:90")
    received = []
    scanner = BeaconScanner(mapping, 500, 0.0, received.append)
    left = scanner.handle_advertisement("c3:00:00:3f:3b:7e", -55)
    unknown = scanner.handle_advertisement("aa:bb:cc:dd:ee:ff", -40)
    right = scanner.handle_advertisement("C3:00:00:3F:3B:90", -70)
    assert unknown is None
    assert left.foot == "left"
    assert right.foot == "right"
    assert scanner.accepted == 2
    assert scanner.ignored == 1


def test_backoff_bounds():
    assert backoff_seconds(0) == 1
    assert backoff_seconds(1) == 2
    assert backoff_seconds(10) == 30


def test_reconnect_replays_unacked(tmp_path):
    async def scenario():
        queue = PendingQueue(tmp_path / "pending.jsonl")
        mapping = BeaconMapping("C3:00:00:3F:3B:7E", "C3:00:00:3F:3B:90")
        emitted = []
        agg = WindowAggregator(mapping, 500, 0.0, datetime(2026, 8, 21, tzinfo=timezone.utc), emitted.append)
        agg.add_sample(make_sample(mapping, "left", -60, 10, 500, "2026-08-21T00:00:00.010Z"))
        window = agg.flush_current(0)
        message = batch_message(
            receiver_id="rpi5-gait-test-01",
            session_id="sess-1",
            sequence=1,
            window=window,
            pi_status={"scan_active": True, "uptime_s": 1, "pending_queue_depth": 1, "reconnect_count": 0, "monotonic_ms": 10},
            quality={"precheck_status": "not_run"},
            sent_at_utc="2026-08-21T00:00:00.500Z",
        )
        queue.enqueue("sess-1", 1, message)
        socket = FakeSocket()

        async def connect_fn(_url):
            return socket

        publisher = WebSocketPublisher(
            "ws://127.0.0.1:8080/ws/receiver",
            "rpi5-gait-test-01",
            "test-token",
            queue,
            connect_fn=connect_fn,
        )
        stop = asyncio.Event()
        task = asyncio.create_task(
            publisher.run(stop, lambda: "sess-1", lambda: True, lambda: 10)
        )
        await publisher.wait_connected(timeout=1)
        # hello + replayed batch
        await asyncio.sleep(0.05)
        assert any('"message_type":"batch"' in item for item in socket.sent)
        await socket.put('{"schema_version":"1.0.0","message_type":"ack","session_id":"sess-1","sequence":1,"received_at_utc":"2026-08-21T00:00:00.600Z"}')
        await asyncio.sleep(0.05)
        assert len(queue) == 0
        stop.set()
        await asyncio.wait_for(task, timeout=1)

    asyncio.run(scenario())
