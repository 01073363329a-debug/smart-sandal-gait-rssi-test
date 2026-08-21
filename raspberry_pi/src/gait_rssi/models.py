from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class RawSample:
    foot: str
    beacon_mac: str
    rssi: int
    received_at_utc: str
    monotonic_ms: int
    window_id: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
