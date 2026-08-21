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
from gait_rssi.pending_queue import PendingQueue, PendingStorageError
from gait_rssi.precheck import PrecheckCollector
from gait_rssi.protocol import SCHEMA_VERSION, batch_message, next_sequence
from gait_rssi.scanner import BeaconScanner
from gait_rssi.timeutil import format_utc, monotonic_ms, utc_now, utc_now_iso
from gait_rssi.ws_client import WebSocketPublisher

logger = logging.getLogger(__name__)


def packets_per_second(sample_count: int, window_ms: int) -> float:
    if window_ms <= 0:
        raise ValueError("window_ms must be positive")
    return round(max(0, int(sample_count)) / (window_ms / 1000), 3)


def resume_sequence(server_next_sequence: int, pending_max_sequence: int) -> int:
    if server_next_sequence < 1 or pending_max_sequence < 0:
        raise ValueError("invalid sequence state")
    return max(server_next_sequence - 1, pending_max_sequence)


class CollectorApp:
    def __init__(self, config: CollectorConfig) -> None:
        self.config = config
        self.origin_monotonic = time.monotonic()
        self.origin_utc = utc_now()
        self.stop_event = asyncio.Event()
        self.session_id = f"idle-{uuid.uuid4()}"
        self.sequence = 0
        self.precheck_status = "not_run"
        self.queue = PendingQueue(
            config.pending_queue_path,
            max_bytes=config.pending_max_bytes,
            min_free_bytes=config.min_free_disk_bytes,
        )
        self.precheck = PrecheckCollector(config.precheck_seconds, config.window_ms)
        self.missing_counts = {"left": 0, "right": 0}
        self.window_counts = {"left": 0, "right": 0}
        self.storage_error: str | None = None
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
            "scanner_restart_count": self.scanner.restart_count,
            "scanner_last_error": self.scanner.last_error,
            "pending_storage": self.queue.storage_status(),
        }

    def quality(self, window: dict[str, Any] | None = None) -> dict[str, Any]:
        def rate(foot: str) -> float:
            if window is None:
                return 0.0
            count = window["beacons"][foot]["aggregate"]["sample_count"]
            return packets_per_second(count, self.config.window_ms)

        return {
            "precheck_status": self.precheck_status,
            "clock_offset_ms": None,
            "samples_per_sec": {"left": rate("left"), "right": rate("right")},
            "missing_windows": dict(self.missing_counts),
            "storage_error": self.storage_error,
        }

    def on_sample(self, sample: RawSample) -> None:
        self.aggregator.add_sample(sample)
        self.precheck.add(sample)

    async def handle_control(self, message: dict[str, Any]) -> None:
        command = message.get("command") or message.get("message_type")
        if command == "start_session":
            session_id = message.get("session_id")
            try:
                requested_next = int(message.get("next_sequence"))
            except (TypeError, ValueError):
                await self.report_error(
                    "missing_next_sequence",
                    "The server did not provide a safe next_sequence; session start was rejected.",
                )
                return
            storage = self.queue.storage_status()
            if not storage["ok"]:
                self.storage_error = storage["reason"]
                await self.report_error("pending_storage_blocked", self.storage_error)
                return
            if not isinstance(session_id, str) or not session_id or requested_next < 1:
                await self.report_error("invalid_start_session", "Invalid session_id or next_sequence")
                return
            self.session_id = session_id
            # Pending batches keep their original sequence. Fresh batches start
            # after both the durable server state and every local pending item.
            self.sequence = resume_sequence(requested_next, self.queue.max_sequence(session_id))
            self.storage_error = None
            logger.info("session started", extra={"session_id": self.session_id})
        elif command == "stop_session":
            logger.info("session stop requested")
            self.session_id = f"idle-{uuid.uuid4()}"
            self.sequence = 0
        elif command == "start_precheck":
            asyncio.create_task(self.run_precheck())

    async def run_precheck(self) -> None:
        logger.info("precheck started", extra={"seconds": self.config.precheck_seconds})
        self.precheck.start(monotonic_ms(self.origin_monotonic))
        started = utc_now_iso()
        await asyncio.sleep(self.config.precheck_seconds)
        ended = utc_now_iso()
        result = self.precheck.finish(self.config.mapping, started, ended)
        result["receiver_id"] = self.config.receiver_id
        result["session_id"] = self.session_id
        result["sent_at_utc"] = utc_now_iso()
        self.precheck_status = result["overall_verdict"]
        await self.publisher.publish(result)

    async def report_error(self, code: str, detail: str) -> None:
        logger.error("collector error %s: %s", code, detail)
        await self.publisher.publish(
            {
                "schema_version": SCHEMA_VERSION,
                "message_type": "error",
                "code": code,
                "detail": detail,
                "receiver_id": self.config.receiver_id,
                "sent_at_utc": utc_now_iso(),
            }
        )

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
            quality=self.quality(window),
        )
        try:
            await self.publisher.publish(message)
        except PendingStorageError as exc:
            # Continuing an active trial without a durable pending write would
            # create an unreported data hole. Stop loudly instead.
            self.storage_error = str(exc)
            await self.report_error("pending_storage_write_failed", self.storage_error)
            self.stop_event.set()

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
        delay = self.config.scanner_retry_min_seconds
        while not self.stop_event.is_set():
            try:
                await self.scanner.run(self.stop_event, self.config.bluetooth_adapter)
                return
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.scanner.restart_count += 1
                self.scanner.last_error = f"{type(exc).__name__}: {exc}"
                logger.exception("BLE scanner failed; retrying in %.1fs", delay)
                await self.report_error("ble_scanner_restart", self.scanner.last_error)
                try:
                    await asyncio.wait_for(self.stop_event.wait(), timeout=delay)
                except asyncio.TimeoutError:
                    pass
                delay = min(delay * 2, self.config.scanner_retry_max_seconds)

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
