from __future__ import annotations

import asyncio
import logging
import sys
from typing import Awaitable, Callable

from gait_rssi.mapping import BeaconMapping, normalize_mac
from gait_rssi.models import RawSample
from gait_rssi.timeutil import monotonic_ms, utc_now_iso, window_id_for

logger = logging.getLogger(__name__)

OnSample = Callable[[RawSample], Awaitable[None] | None]


def bleak_scanner_kwargs(adapter: str | None = None) -> dict:
    """Return only documented BleakScanner arguments for the current OS."""
    kwargs: dict = {}
    if sys.platform.startswith("linux"):
        kwargs["scanning_mode"] = "active"
        bluez: dict = {
            "filters": {
                "Transport": "le",
                # BlueZ reports repeated advertisements when duplicate-data
                # filtering is disabled by setting this discovery filter true.
                "DuplicateData": True,
            }
        }
        if adapter:
            bluez["adapter"] = adapter
        kwargs["bluez"] = bluez
    elif adapter:
        logger.warning("BLUETOOTH_ADAPTER is Linux/BlueZ specific; ignoring on this OS")
    return kwargs


class BeaconScanner:
    def __init__(
        self,
        mapping: BeaconMapping,
        window_ms: int,
        origin_monotonic: float,
        on_sample: OnSample,
    ) -> None:
        self.mapping = mapping
        self.window_ms = window_ms
        self.origin_monotonic = origin_monotonic
        self.on_sample = on_sample
        self.active = False
        self.accepted = 0
        self.ignored = 0
        self.restart_count = 0
        self.last_error: str | None = None

    def handle_advertisement(self, address: str, rssi: int | None) -> RawSample | None:
        if rssi is None:
            return None
        try:
            mac = normalize_mac(address)
        except ValueError:
            self.ignored += 1
            return None
        foot = self.mapping.foot_for(mac)
        if foot is None:
            self.ignored += 1
            return None
        import time

        mono = monotonic_ms(self.origin_monotonic, time.monotonic())
        sample = RawSample(
            foot=foot,
            beacon_mac=mac,
            rssi=int(rssi),
            received_at_utc=utc_now_iso(),
            monotonic_ms=mono,
            window_id=window_id_for(mono, self.window_ms),
        )
        self.accepted += 1
        return sample

    async def run(self, stop_event: asyncio.Event, adapter: str | None = None) -> None:
        try:
            from bleak import BLEDevice, BleakScanner
            from bleak.backends.scanner import AdvertisementData
        except ImportError as exc:
            raise RuntimeError("bleak is required for hardware scanning. Install raspberry_pi/requirements.txt") from exc

        def callback(device: BLEDevice, adv: AdvertisementData) -> None:
            sample = self.handle_advertisement(device.address, adv.rssi)
            if sample is None:
                return
            result = self.on_sample(sample)
            if asyncio.iscoroutine(result):
                asyncio.create_task(result)

        kwargs = bleak_scanner_kwargs(adapter)
        logger.info("starting BLE scan", extra={"kwargs": str(kwargs)})
        self.active = True
        try:
            async with BleakScanner(callback, **kwargs):
                await stop_event.wait()
        finally:
            self.active = False
            logger.info("BLE scan stopped")
