import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { test } from "node:test";
import { Hub, isLoopbackAddress } from "../src/wsHub.js";
import { QualityTracker } from "../src/qualityTracker.js";
import { SessionStore } from "../src/sessionStore.js";

const config = {
  allowedReceiverIds: ["rpi5-gait-test-01"],
  receiverToken: "token",
  leftMac: "C3:00:00:3F:3B:7E",
  rightMac: "C3:00:00:3F:3B:90",
  clockOffsetWarnMs: 2000,
  wsMessageRateLimit: 50,
};
const logger = { info() {}, warn() {}, error() {} };

function beacon(foot, mac) {
  return {
    foot,
    beacon_mac: mac,
    display_name: foot === "left" ? "왼발" : "오른발",
    samples: [{
      foot,
      beacon_mac: mac,
      rssi: -60,
      received_at_utc: "2026-08-21T00:00:00.010Z",
      monotonic_ms: 10,
      window_id: 0,
    }],
    aggregate: {
      sample_count: 1,
      latest_rssi: -60,
      min_rssi: -60,
      max_rssi: -60,
      mean_rssi: -60,
      median_rssi: -60,
      rssi_range: 0,
      missing: false,
    },
  };
}

function batch(sessionId, sequence = 1) {
  return {
    schema_version: "1.0.0",
    message_type: "batch",
    receiver_id: "rpi5-gait-test-01",
    session_id: sessionId,
    sequence,
    sent_at_utc: "2026-08-21T00:00:00.500Z",
    window_started_at_utc: "2026-08-21T00:00:00.000Z",
    window_ended_at_utc: "2026-08-21T00:00:00.500Z",
    window_id: sequence - 1,
    beacons: {
      left: beacon("left", config.leftMac),
      right: beacon("right", config.rightMac),
    },
    pi_status: { reconnect_count: 0, pending_queue_depth: 0, scan_active: true },
    quality: { samples_per_sec: { left: 2, right: 2 }, missing_windows: { left: 0, right: 0 } },
  };
}

function fakeSocket() {
  const messages = [];
  return {
    readyState: 1,
    messages,
    send(raw) {
      messages.push(JSON.parse(String(raw)));
    },
  };
}

function makeHub(store, configOverrides = {}) {
  return new Hub({
    config: { ...config, ...configOverrides },
    logger,
    validator: { validate: () => ({ ok: true, errors: [] }) },
    store,
    quality: new QualityTracker(),
  });
}

test("Hub does not ACK a batch when durable JSONL writing fails", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-hub-failure-"));
  const store = new SessionStore(root, { logger, sessionIdFactory: () => "sess-failure" });
  const record = store.startSession({});
  const invalidTarget = path.join(root, "directory-instead-of-jsonl");
  fs.mkdirSync(invalidTarget);
  record.jsonl = invalidTarget;
  const socket = fakeSocket();
  makeHub(store).onBatch(socket, batch(record.sessionId));
  assert.equal(socket.messages.some((message) => message.message_type === "ack"), false);
  assert.equal(socket.messages.some((message) => message.code === "batch_not_stored"), true);
});

test("Hub ACKs a duplicate only after it exists in durable JSONL", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-hub-duplicate-"));
  const store = new SessionStore(root, { logger, sessionIdFactory: () => "sess-duplicate" });
  const record = store.startSession({});
  const hub = makeHub(store);
  const first = fakeSocket();
  hub.onBatch(first, batch(record.sessionId));
  assert.equal(first.messages.find((message) => message.message_type === "ack")?.duplicate, false);
  const revived = new SessionStore(root, { logger });
  const duplicate = fakeSocket();
  makeHub(revived).onBatch(duplicate, batch(record.sessionId));
  assert.equal(duplicate.messages.find((message) => message.message_type === "ack")?.duplicate, true);
});

test("derived CSV failure keeps raw JSONL but stops the active session", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-hub-csv-failure-"));
  const store = new SessionStore(root, { logger, sessionIdFactory: () => "sess-csv-failure" });
  const record = store.startSession({});
  const invalidTarget = path.join(root, "directory-instead-of-csv");
  fs.mkdirSync(invalidTarget);
  record.windowsCsv = invalidTarget;
  const socket = fakeSocket();
  makeHub(store).onBatch(socket, batch(record.sessionId));
  assert.equal(socket.messages.some((message) => message.message_type === "ack"), true);
  assert.equal(socket.messages.some((message) => message.command === "stop_session"), true);
  assert.equal(store.activeSessionId, null);
  assert.equal(fs.readFileSync(record.jsonl, "utf8").trim().split("\n").length, 1);
});

test("heartbeat sweep terminates stale sockets and pings live sockets", () => {
  let terminated = 0;
  let pinged = 0;
  const hub = makeHub(new SessionStore(fs.mkdtempSync(path.join(os.tmpdir(), "gait-heartbeat-")), { logger }));
  hub.wss = {
    clients: new Set([
      { isAlive: false, terminate: () => { terminated += 1; } },
      { isAlive: true, readyState: 1, ping: () => { pinged += 1; } },
    ]),
  };
  hub.heartbeatSweep();
  assert.equal(terminated, 1);
  assert.equal(pinged, 1);
});

test("receiver storage errors close the active session", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-storage-stop-"));
  const store = new SessionStore(root, { logger, sessionIdFactory: () => "sess-storage" });
  store.startSession({});
  const hub = makeHub(store);
  hub.onReceiverMessage(fakeSocket(), {
    schema_version: "1.0.0",
    message_type: "error",
    code: "pending_storage_blocked",
    detail: "disk is below the configured threshold",
    sent_at_utc: "2026-08-21T00:00:00.000Z",
  });
  assert.equal(store.activeSessionId, null);
  assert.ok(store.get("sess-storage").metadata.ended_at_utc);
});

test("loopback detection keeps remote browsers read-only", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.0.20"), false);
});

test("WebSocket server applies an explicit maximum payload", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-payload-"));
  const hub = makeHub(new SessionStore(root, { logger }), {
    wsMaxPayloadBytes: 2048,
    wsHeartbeatIntervalMs: 15000,
  });
  const server = http.createServer();
  hub.attach(server);
  assert.equal(hub.wss.options.maxPayload, 2048);
  clearInterval(hub.heartbeatTimer);
});

test("message rate limiter closes an abusive client", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-rate-"));
  const hub = makeHub(new SessionStore(root, { logger }), { wsMessageRateLimit: 1 });
  const socket = fakeSocket();
  let closeCode = null;
  socket.close = (code) => { closeCode = code; };
  assert.equal(hub.allowMessage(socket, "browser"), true);
  assert.equal(hub.allowMessage(socket, "browser"), false);
  assert.equal(closeCode, 1008);
  assert.equal(socket.messages.some((message) => message.code === "rate_limited"), true);
});
