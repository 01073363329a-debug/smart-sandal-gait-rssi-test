from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable


@dataclass(frozen=True)
class PendingItem:
    session_id: str
    sequence: int
    message: dict[str, Any]


class PendingQueue:
    """Append-only JSONL pending queue with crash-safe compacting."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._items: list[PendingItem] = []
        self.recover()

    def __len__(self) -> int:
        return len(self._items)

    def enqueue(self, session_id: str, sequence: int, message: dict[str, Any]) -> None:
        item = PendingItem(session_id=session_id, sequence=sequence, message=message)
        self._items.append(item)
        self._append_line({"session_id": session_id, "sequence": sequence, "acked": False, "message": message})

    def mark_acked(self, session_id: str, sequence: int) -> bool:
        before = len(self._items)
        self._items = [
            item for item in self._items if not (item.session_id == session_id and item.sequence == sequence)
        ]
        removed = before != len(self._items)
        if removed:
            self._append_line({"session_id": session_id, "sequence": sequence, "acked": True, "message": None})
            if len(self._items) == 0 or sequence % 50 == 0:
                self.compact()
        return removed

    def unacked_in_order(self) -> list[PendingItem]:
        return sorted(self._items, key=lambda item: (item.session_id, item.sequence))

    def recover(self) -> None:
        if not self.path.exists():
            self._items = []
            return
        latest: dict[tuple[str, int], PendingItem] = {}
        acked: set[tuple[str, int]] = set()
        for line in self.path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            key = (str(row.get("session_id")), int(row.get("sequence")))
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
        encoded = json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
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
