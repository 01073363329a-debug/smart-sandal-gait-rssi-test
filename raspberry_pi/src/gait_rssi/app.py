from __future__ import annotations

import asyncio
import logging
import socket
import time
import uuid
from typing import Any

from gait_rssi.aggregator import WindowAggregator
from gait_rssi.config import CollectorConfig, build_config
from gait_rssi.logging_setup import setup_logging
from gait_rssi.models import RawSample
from gait_rssi.pending_queue import PendingQueue
from gait_rssi.precheck import PrecheckCollector
from gait_rssi.protocol import SCHEMA_VERSION, batch_message, next_sequence
from gait_rssi.scanner import BeaconScanner
from gait_rssi.timeutil import format_utc, monotonic_ms, utc_now, utc_now_iso
from gait_rssi.ws_client import WebSocketPublisher

logger = logging.getLogger(__name__)


class CollectorApp:
    def __init__(self, config: CollectorConfig) -> None:
        self.config = config
        self.origin_monotonic = time.monotonic()
        self.origin_utc = utc_now()
        self.stop_event = asyncio.Event()
        self.session_id = f"idle-{uuid.uuid4()}"
        self.sequence = 0
        self.precheck_status = "not_run"
        self.queue = PendingQueue(config.pending_queue_path)
        self.precheck = PrecheckCollector(config.precheck_seconds, config.window_ms)
        self.missing_counts = {"left": 0, "right": 0}
        self.window_counts = {"left": 0, "right": 0}
        self.publisher = WebSocketPublisher(
            url=config.ws_server_url,
            receiver_id=config.receiver_id,
            token=config.token,
            queue=self.queue,
            reconnect_min_s=config.reconnect_min_seconds,
            reconnect_max_s=config.reconnect_max_seconds,
            heartbeat_interval_s=config.heartbeat_interval_ms / 1000,
            on_control=self.handle_control,
        )
        self.aggregator = WindowAggregator(
            mapping=config.mapping,
            window_ms=config.window_ms,
            origin_monotonic=self.origin_monotonic,
            origin_utc=self.origin_utc,
            on_window=lambda window: None,
        )
        self.scanner = BeaconScanner(
            mapping=config.mapping,
            window_ms=config.window_ms,
            origin_monotonic=self.origin_monotonic,
            on_sample=self.on_sample,
        )
        self._sample_source_task: asyncio.Task | None = None

    def pi_status(self) -> dict[str, Any]:
        bleak_version = None
        try:
            import bleak

            bleak_version = getattr(bleak, "__version__", None)
        except Exception:
            bleak_version = None
        return {
            "scan_active": self.scanner.active or self.config.simulate,
            "uptime_s": round(time.monotonic() - self.origin_monotonic, 3),
            "pending_queue_depth": len(self.queue),
            "reconnect_count": self.publisher.reconnect_count,
            "monotonic_ms": monotonic_ms(self.origin_monotonic),
            "bluetooth_adapter": self.config.bluetooth_adapter,
            "bleak_version": bleak_version,
            "hostname": socket.gethostname(),
        }

    def quality(self) -> dict[str, Any]:
        def rate(foot: str) -> float:
            total = self.window_counts[foot]
            if total == 0:
                return 0.0
            filled = total - self.missing_counts[foot]
            return round((filled / total) * (1000 / self.config.window_ms), 3)

        return {
            "precheck_status": self.precheck_status,
            "clock_offset_ms": None,
            "samples_per_sec": {"left": rate("left"), "right": rate("right")},
            "missing_windows": dict(self.missing_counts),
        }

    def on_sample(self, sample: RawSample) -> None:
        self.aggregator.add_sample(sample)
        self.precheck.add(sample)

    async def handle_control(self, message: dict[str, Any]) -> None:
        command = message.get("command") or message.get("message_type")
        if command == "start_session":
            self.session_id = message.get("session_id") or str(uuid.uuid4())
            self.sequence = 0
            logger.info("session started", extra={"session_id": self.session_id})
        elif command == "stop_session":
            logger.info("session stop requested")
            self.session_id = f"idle-{uuid.uuid4()}"
            self.sequence = 0
        elif command == "start_precheck":
            asyncio.create_task(self.run_precheck())

    async def run_precheck(self) -> None:
        logger.info("precheck started", extra={"seconds": self.config.precheck_seconds})
        self.precheck.start()
        started = utc_now_iso()
        await asyncio.sleep(self.config.precheck_seconds)
        ended = utc_now_iso()
        result = self.precheck.finish(self.config.mapping, started, ended)
        result["receiver_id"] = self.config.receiver_id
        result["session_id"] = self.session_id
        result["sent_at_utc"] = utc_now_iso()
        self.precheck_status = result["overall_verdict"]
        await self.publisher.publish(result)

    async def flush_loop(self) -> None:
        while not self.stop_event.is_set():
            current = monotonic_ms(self.origin_monotonic)
            windows = self.aggregator.flush_ready(current)
            for window in windows:
                await self.emit_window(window)
            try:
                await asyncio.wait_for(self.stop_event.wait(), timeout=self.config.window_ms / 1000)
            except asyncio.TimeoutError:
                continue

    async def emit_window(self, window: dict[str, Any]) -> None:
        for foot in ("left", "right"):
            self.window_counts[foot] += 1
            if window["beacons"][foot]["aggregate"]["missing"]:
                self.missing_counts[foot] += 1
        self.sequence = next_sequence(self.sequence)
        message = batch_message(
            receiver_id=self.config.receiver_id,
            session_id=self.session_id,
            sequence=self.sequence,
            window=window,
            pi_status=self.pi_status(),
            quality=self.quality(),
        )
        await self.publisher.publish(message)

    async def sample_source(self) -> None:
        if self.config.simulate:
            from gait_rssi.simulator import run_simulator

            self.scanner.active = True
            try:
                await run_simulator(
                    mapping=self.config.mapping,
                    window_ms=self.config.window_ms,
                    origin_monotonic=self.origin_monotonic,
                    pattern=self.config.simulate_pattern,
                    on_sample=self.on_sample,
                    stop_event=self.stop_event,
                )
            finally:
                self.scanner.active = False
            return
        await self.scanner.run(self.stop_event, self.config.bluetooth_adapter)

    async def run(self) -> None:
        if not self.config.token:
            logger.warning("RECEIVER_TOKEN is empty; the server will reject the connection")
        tasks = [
            asyncio.create_task(self.publisher.run(
                self.stop_event,
                lambda: self.session_id,
                lambda: self.scanner.active or self.config.simulate,
                lambda: monotonic_ms(self.origin_monotonic),
            ), name="ws"),
            asyncio.create_task(self.flush_loop(), name="flush"),
            asyncio.create_task(self.sample_source(), name="scan"),
        ]
        try:
            await asyncio.gather(*tasks)
        except asyncio.CancelledError:
            self.stop_event.set()
            raise
        finally:
            self.stop_event.set()
            for task in tasks:
                task.cancel()


def main(argv: list[str] | None = None) -> int:
    config = build_config(argv)
    config.data_dir.mkdir(parents=True, exist_ok=True)
    setup_logging(config.log_level, config.data_dir / "collector.log")
    logger.info(
        "collector starting",
        extra={
            "receiver_id": config.receiver_id,
            "simulate": config.simulate,
            "schema_version": SCHEMA_VERSION,
            "origin_utc": format_utc(utc_now()),
        },
    )
    app = CollectorApp(config)
    try:
        asyncio.run(app.run())
    except KeyboardInterrupt:
        logger.info("collector interrupted")
    return 0
