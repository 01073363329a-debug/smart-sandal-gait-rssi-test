#!/usr/bin/env python3
"""Start the Node server, send simulated gait batches, and assert CSV/JSONL output."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "raspberry_pi" / "src"
sys.path.insert(0, str(SRC))

from gait_rssi.aggregator import WindowAggregator, make_sample
from gait_rssi.mapping import BeaconMapping
from gait_rssi.pending_queue import PendingQueue
from gait_rssi.protocol import batch_message
from gait_rssi.ws_client import WebSocketPublisher
import asyncio
from datetime import datetime, timezone


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


async def send_pattern(
    url: str,
    token: str,
    session_id: str,
    pattern: str,
    seconds: float = 2.0,
    next_sequence: int = 1,
) -> None:
    mapping = BeaconMapping("C3:00:00:3F:3B:7E", "C3:00:00:3F:3B:90")
    queue = PendingQueue(ROOT / "data" / "pending" / "integration-pending.jsonl")
    publisher = WebSocketPublisher(url, "rpi5-gait-test-01", token, queue, reconnect_min_s=1, reconnect_max_s=2)
    stop = asyncio.Event()
    task = asyncio.create_task(publisher.run(stop, lambda: session_id, lambda: True, lambda: 0))
    assert await publisher.wait_connected(timeout=5)

    from gait_rssi.simulator import pattern_rssi

    origin = datetime(2026, 8, 21, tzinfo=timezone.utc)
    agg = WindowAggregator(mapping, 500, 0.0, origin, lambda _w: None)
    elapsed = 0.0
    mono = 0
    seq = next_sequence - 1
    while elapsed < seconds:
        for foot in ("left", "right"):
            rssi = pattern_rssi(pattern, foot, elapsed, {"left": -62, "right": -63})
            if rssi is None:
                continue
            agg.add_sample(make_sample(mapping, foot, rssi, mono, 500, origin.isoformat().replace("+00:00", "Z")))
        windows = agg.flush_ready(mono + 1)
        for window in windows:
            seq += 1
            await publisher.publish(
                batch_message(
                    receiver_id="rpi5-gait-test-01",
                    session_id=session_id,
                    sequence=seq,
                    window=window,
                    pi_status={"scan_active": True, "uptime_s": elapsed, "pending_queue_depth": len(queue), "reconnect_count": 0, "monotonic_ms": mono},
                    quality={"precheck_status": "not_run"},
                )
            )
        await asyncio.sleep(0.05)
        elapsed += 0.05
        mono += 50
    await asyncio.sleep(0.3)
    stop.set()
    await asyncio.wait_for(task, timeout=2)


def main() -> int:
    port = free_port()
    env = os.environ.copy()
    env["RECEIVER_TOKEN"] = "integration-token"
    env["SERVER_PORT"] = str(port)
    env["SERVER_HOST"] = "127.0.0.1"
    env["SESSION_DIR"] = str(ROOT / "data" / "sessions-integration")
    env["DATA_DIR"] = str(ROOT / "data")
    server = subprocess.Popen(
        ["node", "src/index.js"],
        cwd=str(ROOT / "server"),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        deadline = time.time() + 10
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1) as resp:
                    if resp.status == 200:
                        break
            except Exception:
                time.sleep(0.2)
        else:
            print(server.stdout.read() if server.stdout else "no server output")
            raise SystemExit("server did not start")

        # start session via browser-less HTTP is not available; use websocket from python
        import json as jsonlib
        try:
            import websockets
        except ImportError:
            subprocess.check_call([sys.executable, "-m", "pip", "install", "websockets"])
            import websockets

        async def start_and_send():
            async with websockets.connect(f"ws://127.0.0.1:{port}/ws/browser") as browser:
                await browser.recv()
                await browser.send(jsonlib.dumps({
                    "message_type": "control",
                    "command": "start_session",
                    "metadata": {"phase": "sim"},
                }))
                while True:
                    raw = await asyncio.wait_for(browser.recv(), timeout=3)
                    msg = jsonlib.loads(raw)
                    if msg.get("message_type") == "session_started":
                        session_id = msg["payload"]["session_id"]
                        break
            await send_pattern(
                f"ws://127.0.0.1:{port}/ws/receiver",
                "integration-token",
                session_id,
                "gait",
                seconds=1.2,
            )
            return session_id

        session_id = asyncio.run(start_and_send())
        session_dir = ROOT / "data" / "sessions-integration" / session_id
        csv_path = session_dir / f"{session_id}-windows.csv"
        jsonl_path = session_dir / f"{session_id}.jsonl"
        if not csv_path.exists() or not jsonl_path.exists():
            print("missing output files", session_dir)
            print(list(session_dir.parent.glob("**/*")))
            return 1
        csv_text = csv_path.read_text(encoding="utf-8")
        if "left" not in csv_text or "right" not in csv_text:
            print("CSV missing foot columns")
            return 1
        print("INTEGRATION_OK", csv_path)
        return 0
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()


if __name__ == "__main__":
    raise SystemExit(main())
