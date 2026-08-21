from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Awaitable, Callable, Optional

from gait_rssi.pending_queue import PendingQueue
from gait_rssi.protocol import heartbeat_message, hello_message
from gait_rssi.timeutil import utc_now_iso

logger = logging.getLogger(__name__)

ConnectFn = Callable[..., Any]
ControlHandler = Callable[[dict[str, Any]], Awaitable[None] | None]


class WebSocketPublisher:
    def __init__(
        self,
        url: str,
        receiver_id: str,
        token: str,
        queue: PendingQueue,
        reconnect_min_s: float = 1.0,
        reconnect_max_s: float = 30.0,
        heartbeat_interval_s: float = 5.0,
        connect_fn: ConnectFn | None = None,
        on_control: ControlHandler | None = None,
    ) -> None:
        self.url = url
        self.receiver_id = receiver_id
        self.token = token
        self.queue = queue
        self.reconnect_min_s = reconnect_min_s
        self.reconnect_max_s = reconnect_max_s
        self.heartbeat_interval_s = heartbeat_interval_s
        self.connect_fn = connect_fn
        self.on_control = on_control
        self.connected = False
        self.reconnect_count = 0
        self._socket: Any | None = None
        self._send_lock = asyncio.Lock()
        self._connected_event = asyncio.Event()

    async def _connect(self):
        if self.connect_fn is not None:
            return await self.connect_fn(self.url)
        import websockets

        return await websockets.connect(self.url, ping_interval=20, ping_timeout=20)

    async def run(self, stop_event: asyncio.Event, session_id_provider: Callable[[], Optional[str]], scan_active_provider: Callable[[], bool], monotonic_provider: Callable[[], int]) -> None:
        delay = self.reconnect_min_s
        while not stop_event.is_set():
            try:
                socket = await self._connect()
            except Exception as exc:
                self.connected = False
                self._connected_event.clear()
                self.reconnect_count += 1
                logger.warning("websocket connect failed: %s; retry in %.1fs", exc, delay)
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=delay)
                except asyncio.TimeoutError:
                    pass
                delay = min(delay * 2, self.reconnect_max_s)
                continue

            delay = self.reconnect_min_s
            self._socket = socket
            self.connected = True
            self._connected_event.set()
            logger.info("websocket connected")
            try:
                await self._send_json(hello_message(self.receiver_id, self.token))
                await self._replay_pending()
                receiver = asyncio.create_task(self._receive_loop(socket, stop_event))
                heartbeat = asyncio.create_task(
                    self._heartbeat_loop(stop_event, session_id_provider, scan_active_provider, monotonic_provider)
                )
                stop_wait = asyncio.create_task(stop_event.wait())
                done, pending = await asyncio.wait(
                    {receiver, heartbeat, stop_wait},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in pending:
                    task.cancel()
                for task in done:
                    exc = task.exception() if not task.cancelled() else None
                    if exc:
                        raise exc
            except Exception as exc:
                logger.warning("websocket session ended: %s", exc)
            finally:
                self.connected = False
                self._connected_event.clear()
                self._socket = None
                try:
                    await socket.close()
                except Exception:
                    pass
                if not stop_event.is_set():
                    self.reconnect_count += 1
                    logger.info("websocket reconnect scheduled in %.1fs", delay)
                    try:
                        await asyncio.wait_for(stop_event.wait(), timeout=delay)
                    except asyncio.TimeoutError:
                        pass
                    delay = min(max(delay * 2, self.reconnect_min_s), self.reconnect_max_s)

    async def publish(self, message: dict[str, Any]) -> None:
        if message.get("message_type") == "batch" and not str(message.get("session_id", "")).startswith("idle-"):
            self.queue.enqueue(message["session_id"], message["sequence"], message)
        if not self.connected or self._socket is None:
            return
        try:
            await self._send_json(message)
        except Exception as exc:
            logger.warning("websocket send failed: %s", exc)
            self.connected = False

    async def wait_connected(self, timeout: float | None = None) -> bool:
        try:
            await asyncio.wait_for(self._connected_event.wait(), timeout=timeout)
            return True
        except asyncio.TimeoutError:
            return False

    async def _replay_pending(self) -> None:
        for item in self.queue.unacked_in_order():
            await self._send_json(item.message)

    async def _heartbeat_loop(self, stop_event: asyncio.Event, session_id_provider, scan_active_provider, monotonic_provider) -> None:
        while not stop_event.is_set():
            await self._send_json(
                heartbeat_message(
                    self.receiver_id,
                    session_id_provider(),
                    monotonic_provider(),
                    scan_active_provider(),
                )
            )
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=self.heartbeat_interval_s)
            except asyncio.TimeoutError:
                continue

    async def _receive_loop(self, socket: Any, stop_event: asyncio.Event) -> None:
        while not stop_event.is_set():
            raw = await socket.recv()
            if raw is None:
                break
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                logger.warning("invalid json from server")
                continue
            await self._handle_server_message(message)

    async def _handle_server_message(self, message: dict[str, Any]) -> None:
        kind = message.get("message_type")
        if kind == "ack":
            self.queue.mark_acked(message["session_id"], int(message["sequence"]))
            return
        if kind in {"control", "error", "pong"}:
            if self.on_control:
                result = self.on_control(message)
                if asyncio.iscoroutine(result):
                    await result

    async def _send_json(self, message: dict[str, Any]) -> None:
        if self._socket is None:
            raise RuntimeError("socket is not connected")
        payload = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
        async with self._send_lock:
            await self._socket.send(payload)


def backoff_seconds(attempt: int, minimum: float = 1.0, maximum: float = 30.0) -> float:
    delay = minimum * (2 ** max(0, attempt))
    return min(max(delay, minimum), maximum)
