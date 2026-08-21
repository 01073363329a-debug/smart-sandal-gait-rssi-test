import asyncio
from types import SimpleNamespace

from gait_rssi.app import CollectorApp


class FailingOnceScanner:
    def __init__(self):
        self.calls = 0
        self.restart_count = 0
        self.last_error = None

    async def run(self, stop_event, _adapter):
        self.calls += 1
        if self.calls == 1:
            raise RuntimeError("temporary BlueZ failure")
        stop_event.set()


class RecordingPublisher:
    def __init__(self):
        self.messages = []

    async def publish(self, message):
        self.messages.append(message)


def test_ble_scanner_restarts_without_stopping_other_tasks():
    async def scenario():
        app = object.__new__(CollectorApp)
        app.config = SimpleNamespace(
            simulate=False,
            bluetooth_adapter=None,
            scanner_retry_min_seconds=0.001,
            scanner_retry_max_seconds=0.001,
            receiver_id="rpi5-gait-test-01",
        )
        app.stop_event = asyncio.Event()
        app.scanner = FailingOnceScanner()
        app.publisher = RecordingPublisher()
        await app.sample_source()
        assert app.scanner.calls == 2
        assert app.scanner.restart_count == 1
        assert app.publisher.messages[0]["code"] == "ble_scanner_restart"

    asyncio.run(scenario())
