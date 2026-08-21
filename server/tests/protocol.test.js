import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { WebSocket } from "ws";
import { createServer } from "../src/index.js";
import { assertAllowedDevice, assertToken } from "../src/schemaValidator.js";
import { loadConfig } from "../src/config.js";

const TOKEN = "test-token-please-change";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gait-rssi-"));
const { server, store, validator, hub } = createServer({
  port: 0,
  host: "127.0.0.1",
  receiverToken: TOKEN,
  sessionDir: path.join(tmp, "sessions"),
  dataDir: tmp,
});
let generatedSessionNumber = 1;
store.sessionIdFactory = () => `sess-${generatedSessionNumber++}`;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

after(async () => {
  if (hub.wss) {
    for (const client of hub.wss.clients) {
      client.terminate();
    }
    hub.wss.close();
  }
  server.close();
  await once(server, "close");
});

function port() {
  return server.address().port;
}

function sample(foot, mac, rssi = -60) {
  return {
    foot,
    beacon_mac: mac,
    rssi,
    received_at_utc: "2026-08-21T00:00:00.010Z",
    monotonic_ms: 10,
    window_id: 0,
  };
}

function beacon(foot, mac, extra = {}) {
  const missing = extra.missing || false;
  const samples = extra.samples || (missing ? [] : [sample(foot, mac)]);
  return {
    foot,
    beacon_mac: mac,
    display_name: foot === "left" ? "왼발" : "오른발",
    samples,
    aggregate: {
      sample_count: samples.length,
      latest_rssi: missing ? null : -60,
      min_rssi: missing ? null : -60,
      max_rssi: missing ? null : -60,
      mean_rssi: missing ? null : -60,
      median_rssi: missing ? null : -60,
      rssi_range: missing ? null : 0,
      missing,
      window_started_at_utc: "2026-08-21T00:00:00.000Z",
      window_ended_at_utc: "2026-08-21T00:00:00.500Z",
    },
  };
}

function batch(sequence = 1, overrides = {}) {
  return {
    schema_version: "1.0.0",
    message_type: "batch",
    receiver_id: "rpi5-gait-test-01",
    session_id: "sess-1",
    sequence,
    sent_at_utc: "2026-08-21T00:00:00.500Z",
    window_started_at_utc: "2026-08-21T00:00:00.000Z",
    window_ended_at_utc: "2026-08-21T00:00:00.500Z",
    window_id: sequence - 1,
    beacons: {
      left: beacon("left", "C3:00:00:3F:3B:7E"),
      right: beacon("right", "C3:00:00:3F:3B:90"),
    },
    pi_status: {
      scan_active: true,
      uptime_s: 1,
      pending_queue_depth: 0,
      reconnect_count: 0,
      monotonic_ms: 500,
    },
    quality: { precheck_status: "not_run" },
    ...overrides,
  };
}

function hello(token = TOKEN) {
  return {
    schema_version: "1.0.0",
    message_type: "hello",
    receiver_id: "rpi5-gait-test-01",
    token,
    sent_at_utc: "2026-08-21T00:00:00.000Z",
    client_role: "receiver",
  };
}

function waitMessage(ws) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 3000);
    ws.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(raw)));
    });
  });
}

async function connect(url) {
  const ws = new WebSocket(url);
  const first = waitMessage(ws);
  await once(ws, "open");
  return { ws, first };
}

function waitFor(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout waiting for message")), 4000);
    const onMsg = (raw) => {
      const parsed = JSON.parse(String(raw));
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off("message", onMsg);
        resolve(parsed);
      }
    };
    ws.on("message", onMsg);
  });
}

test("JSON Schema accepts a valid batch and rejects a broken batch", () => {
  assert.equal(validator.validate(batch()).ok, true);
  assert.equal(validator.validate({ message_type: "batch" }).ok, false);
  const startControl = {
    schema_version: "1.0.0",
    message_type: "control",
    command: "start_session",
    session_id: "sess-1",
    sent_at_utc: "2026-08-21T00:00:00.000Z",
  };
  assert.equal(validator.validate(startControl).ok, false);
  assert.equal(validator.validate({ ...startControl, next_sequence: 21 }).ok, true);
});

test("auth token helper rejects and allows", () => {
  assert.equal(assertToken({ token: TOKEN }, TOKEN), null);
  assert.match(assertToken({ token: "nope" }, TOKEN), /invalid/);
});

test("unknown MAC is rejected", () => {
  const cfg = loadConfig({ leftMac: "C3:00:00:3F:3B:7E", rightMac: "C3:00:00:3F:3B:90", allowedReceiverIds: ["rpi5-gait-test-01"] });
  const bad = batch(1, {
    beacons: {
      left: beacon("left", "AA:BB:CC:DD:EE:FF"),
      right: beacon("right", "C3:00:00:3F:3B:90"),
    },
  });
  assert.match(assertAllowedDevice(bad, cfg), /unexpected MAC/);
});

test("nested beacon and raw sample foot must match their side", () => {
  const cfg = loadConfig({ leftMac: "C3:00:00:3F:3B:7E", rightMac: "C3:00:00:3F:3B:90", allowedReceiverIds: ["rpi5-gait-test-01"] });
  const bad = batch();
  bad.beacons.left.samples[0].foot = "right";
  assert.match(assertAllowedDevice(bad, cfg), /foot mismatch/);
});

test("receiver auth, ack, duplicate sequence, browser broadcast, session files", async () => {
  store.startSession({ session_id: "sess-1", phase: "A" });
  const browserConn = await connect(`ws://127.0.0.1:${port()}/ws/browser`);
  const helloStatus = await browserConn.first;
  assert.equal(helloStatus.message_type, "server_status");
  const browser = browserConn.ws;
  const browserBatch = waitFor(browser, (msg) => msg.message_type === "batch");

  const badConn = await connect(`ws://127.0.0.1:${port()}/ws/receiver`);
  badConn.ws.send(JSON.stringify(hello("wrong")));
  const denied = await badConn.first;
  assert.equal(denied.message_type, "error");
  badConn.ws.close();

  const receiverConn = await connect(`ws://127.0.0.1:${port()}/ws/receiver`);
  const ackWait = waitFor(receiverConn.ws, (msg) => msg.message_type === "ack" && msg.sequence === 1 && !msg.duplicate);
  receiverConn.ws.send(JSON.stringify(hello()));
  const authed = await receiverConn.first;
  assert.ok(authed.message_type === "control" || authed.command === "pong" || authed.command === "start_session");
  receiverConn.ws.send(JSON.stringify(batch(1)));
  const ack = await ackWait;
  assert.equal(ack.sequence, 1);
  const broadcast = await browserBatch;
  assert.equal(broadcast.payload.sequence, 1);

  const dupWait = waitFor(receiverConn.ws, (msg) => msg.message_type === "ack" && msg.duplicate === true);
  receiverConn.ws.send(JSON.stringify(batch(1)));
  const dupAck = await dupWait;
  assert.equal(dupAck.duplicate, true);

  const record = store.get("sess-1");
  assert.equal(fs.existsSync(record.jsonl), true);
  assert.equal(fs.existsSync(record.windowsCsv), true);
  const jsonl = fs.readFileSync(record.jsonl, "utf8").trim().split("\n");
  assert.equal(jsonl.length, 1);
  const csv = fs.readFileSync(record.windowsCsv, "utf8");
  assert.match(csv, /left/);
  assert.match(csv, /right/);

  receiverConn.ws.close();
  browser.close();
});

test("invalid message is rejected after auth", async () => {
  const receiverConn = await connect(`ws://127.0.0.1:${port()}/ws/receiver`);
  const errWait = waitFor(receiverConn.ws, (msg) => msg.message_type === "error");
  receiverConn.ws.send(JSON.stringify(hello()));
  await receiverConn.first;
  receiverConn.ws.send(JSON.stringify({ schema_version: "1.0.0", message_type: "batch", receiver_id: "rpi5-gait-test-01" }));
  const err = await errWait;
  assert.equal(err.code, "schema_error");
  receiverConn.ws.close();
});

test("a second receiver is rejected instead of replacing the first", async () => {
  const firstConn = await connect(`ws://127.0.0.1:${port()}/ws/receiver`);
  firstConn.ws.send(JSON.stringify(hello()));
  await firstConn.first;

  const secondConn = await connect(`ws://127.0.0.1:${port()}/ws/receiver`);
  secondConn.ws.send(JSON.stringify(hello()));
  const denied = await secondConn.first;
  assert.equal(denied.code, "receiver_already_connected");
  firstConn.ws.close();
  secondConn.ws.close();
});

test("session start and stop from browser", async () => {
  const browserConn = await connect(`ws://127.0.0.1:${port()}/ws/browser`);
  await browserConn.first;
  const startedWait = waitFor(browserConn.ws, (msg) => msg.message_type === "session_started");
  browserConn.ws.send(JSON.stringify({ message_type: "control", command: "start_session", metadata: { phase: "B", trial_number: "2" } }));
  const started = await startedWait;
  assert.ok(started.payload.session_id);
  const stoppedWait = waitFor(browserConn.ws, (msg) => msg.message_type === "session_stopped");
  browserConn.ws.send(JSON.stringify({ message_type: "control", command: "stop_session" }));
  const stopped = await stoppedWait;
  assert.ok(stopped.payload.ended_at_utc);
  browserConn.ws.close();
});

test("dashboard static assets are present for offline use", () => {
  const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
  const files = [
    "index.html",
    "css/app.css",
    "js/app.js",
    "js/charts.js",
    "vendor/chart.umd.min.js",
  ];
  for (const rel of files) {
    const full = path.join(publicDir, rel);
    assert.equal(fs.existsSync(full), true, rel);
  }
  const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  const appSource = fs.readFileSync(path.join(publicDir, "js", "app.js"), "utf8");
  const chartSource = fs.readFileSync(path.join(publicDir, "js", "charts.js"), "utf8");
  assert.match(html, /vendor\/chart\.umd\.min\.js/);
  assert.match(html, /chart-legend/);
  assert.match(html, /왼발/);
  assert.match(html, /오른발/);
  assert.doesNotMatch(html, /cdn\./);
  assert.doesNotMatch(appSource, /innerHTML|insertAdjacentHTML/);
  assert.match(appSource, /for \(const sample of samples/);
  assert.match(appSource, /sample\.received_at_utc/);
  assert.match(appSource, /textContent/);
  assert.match(chartSource, /showLine: false/);
});
