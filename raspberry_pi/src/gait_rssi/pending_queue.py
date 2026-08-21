from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable


logger = logging.getLogger(__name__)


class PendingStorageError(RuntimeError):
    """Raised when a batch cannot be placed durably in the pending queue."""


@dataclass(frozen=True)
class PendingItem:
    session_id: str
    sequence: int
    message: dict[str, Any]


class PendingQueue:
    """Append-only JSONL pending queue with crash-safe compacting."""

    def __init__(
        self,
        path: str | Path,
        *,
        max_bytes: int = 256 * 1024 * 1024,
        min_free_bytes: int = 512 * 1024 * 1024,
    ) -> None:
        self.path = Path(path)
        self.max_bytes = max(0, int(max_bytes))
        self.min_free_bytes = max(0, int(min_free_bytes))
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._items: list[PendingItem] = []
        self.recover()

    def __len__(self) -> int:
        return len(self._items)

    def enqueue(self, session_id: str, sequence: int, message: dict[str, Any]) -> None:
        row = {"session_id": session_id, "sequence": sequence, "acked": False, "message": message}
        encoded = self._encode_line(row)
        status = self.storage_status(extra_bytes=len(encoded.encode("utf-8")))
        if not status["ok"]:
            raise PendingStorageError(status["reason"])
        item = PendingItem(session_id=session_id, sequence=sequence, message=message)
        # Append and fsync first. Memory must never claim that a batch is queued
        # when the crash-safe on-disk write actually failed.
        self._append_encoded(encoded)
        self._items.append(item)

    def mark_acked(self, session_id: str, sequence: int) -> bool:
        before = len(self._items)
        remaining = [item for item in self._items if not (item.session_id == session_id and item.sequence == sequence)]
        removed = before != len(remaining)
        if removed:
            # Record the ACK durably before removing it from memory. A failed
            # ACK write causes a harmless replay instead of silent data loss.
            self._append_line({"session_id": session_id, "sequence": sequence, "acked": True, "message": None})
            self._items = remaining
            if len(self._items) == 0 or sequence % 50 == 0:
                self.compact()
        return removed

    def unacked_in_order(self) -> list[PendingItem]:
        return sorted(self._items, key=lambda item: (item.session_id, item.sequence))

    def max_sequence(self, session_id: str) -> int:
        sequences = [item.sequence for item in self._items if item.session_id == session_id]
        return max(sequences, default=0)

    def storage_status(self, *, extra_bytes: int = 0) -> dict[str, Any]:
        current_bytes = self.path.stat().st_size if self.path.exists() else 0
        free_bytes = shutil.disk_usage(self.path.parent).free
        projected_bytes = current_bytes + max(0, int(extra_bytes))
        reasons = []
        if self.max_bytes and projected_bytes > self.max_bytes:
            reasons.append(f"pending queue would exceed {self.max_bytes} bytes")
        if self.min_free_bytes and free_bytes - max(0, int(extra_bytes)) < self.min_free_bytes:
            reasons.append(f"free disk space would fall below {self.min_free_bytes} bytes")
        return {
            "ok": not reasons,
            "reason": "; ".join(reasons),
            "queue_bytes": current_bytes,
            "projected_queue_bytes": projected_bytes,
            "free_bytes": free_bytes,
            "max_bytes": self.max_bytes,
            "min_free_bytes": self.min_free_bytes,
        }

    def recover(self) -> None:
        if not self.path.exists():
            self._items = []
            return
        latest: dict[tuple[str, int], PendingItem] = {}
        acked: set[tuple[str, int]] = set()
        for line_number, line in enumerate(self.path.read_text(encoding="utf-8").splitlines(), start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
                session_id = row.get("session_id")
                sequence = int(row.get("sequence"))
                if not isinstance(session_id, str) or not session_id or sequence < 1:
                    raise ValueError("invalid session_id or sequence")
            except (json.JSONDecodeError, TypeError, ValueError) as exc:
                logger.warning("skipping invalid pending row %s: %s", line_number, type(exc).__name__)
                continue
            key = (session_id, sequence)
            if row.get("acked"):
                acked.add(key)
                latest.pop(key, None)
                continue
            message = row.get("message")
            if isinstance(message, dict):
                latest[key] = PendingItem(session_id=key[0], sequence=key[1], message=message)
        self._items = [item for key, item in latest.items() if key not in acked]
        self._items.sort(key=lambda item: (item.session_id, item.sequence))

    def compact(self) -> None:
        payload = [
            {
                "session_id": item.session_id,
                "sequence": item.sequence,
                "acked": False,
                "message": item.message,
            }
            for item in self.unacked_in_order()
        ]
        self._atomic_rewrite(payload)

    def _append_line(self, row: dict[str, Any]) -> None:
        self._append_encoded(self._encode_line(row))

    @staticmethod
    def _encode_line(row: dict[str, Any]) -> str:
        return json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"

    def _append_encoded(self, encoded: str) -> None:
        with self.path.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())

    def _atomic_rewrite(self, rows: Iterable[dict[str, Any]]) -> None:
        directory = self.path.parent
        directory.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix="pending-", suffix=".jsonl.tmp", dir=str(directory))
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                for row in rows:
                    handle.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, self.path)
        finally:
            if os.path.exists(tmp_name):
                try:
                    os.remove(tmp_name)
                except OSError:
                    pass
