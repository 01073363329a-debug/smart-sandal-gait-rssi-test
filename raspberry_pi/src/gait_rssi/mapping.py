from __future__ import annotations

from dataclasses import dataclass


HEX = set("0123456789ABCDEF")


def normalize_mac(mac: str) -> str:
    if mac is None:
        raise ValueError("MAC address is required")
    hex_only = "".join(ch for ch in str(mac).upper() if ch in HEX)
    if len(hex_only) != 12:
        raise ValueError(f"Invalid MAC address: {mac}")
    return ":".join(hex_only[i : i + 2] for i in range(0, 12, 2))


@dataclass(frozen=True)
class BeaconMapping:
    left_mac: str
    right_mac: str
    left_name: str = "왼발"
    right_name: str = "오른발"

    def __post_init__(self) -> None:
        object.__setattr__(self, "left_mac", normalize_mac(self.left_mac))
        object.__setattr__(self, "right_mac", normalize_mac(self.right_mac))
        if self.left_mac == self.right_mac:
            raise ValueError("Left and right beacons must have different MAC addresses")

    @property
    def allowed_macs(self) -> set[str]:
        return {self.left_mac, self.right_mac}

    def foot_for(self, mac: str) -> str | None:
        try:
            normalized = normalize_mac(mac)
        except ValueError:
            return None
        if normalized == self.left_mac:
            return "left"
        if normalized == self.right_mac:
            return "right"
        return None

    def display_name(self, foot: str) -> str:
        if foot == "left":
            return self.left_name
        if foot == "right":
            return self.right_name
        raise ValueError(f"Unknown foot: {foot}")

    def mac_for(self, foot: str) -> str:
        if foot == "left":
            return self.left_mac
        if foot == "right":
            return self.right_mac
        raise ValueError(f"Unknown foot: {foot}")
