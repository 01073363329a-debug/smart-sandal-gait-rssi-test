import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { isValidSessionId, SessionStore } from "../src/sessionStore.js";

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

function beacon(foot, mac) {
  const samples = [sample(foot, mac)];
  return {
    foot,
    beacon_mac: mac,
    display_name: foot === "left" ? "왼발" : "오른발",
    samples,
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

function batch(sessionId, sequence) {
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
      left: beacon("left", "C3:00:00:3F:3B:7E"),
      right: beacon("right", "C3:00:00:3F:3B:90"),
    },
  };
}

test("server-generated session ids cannot escape SESSION_DIR", () => {
  assert.equal(isValidSessionId("sess-1"), true);
  for (const value of ["", "../outside", "..\\outside", "/tmp/outside", "a".repeat(65)]) {
    assert.equal(isValidSessionId(value), false, value);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-session-path-"));
  const store = new SessionStore(root, { sessionIdFactory: () => "safe-session" });
  const record = store.startSession({ session_id: "../ignored", phase: "A" });
  assert.equal(record.sessionId, "safe-session");
  assert.equal(record.dir.startsWith(path.resolve(root) + path.sep), true);
});

test("restart recovery restores exact sequences and next sequence", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-session-recovery-"));
  const first = new SessionStore(root, { sessionIdFactory: () => "sess-recovery" });
  const record = first.startSession({ phase: "A" });
  assert.equal(first.persistBatch(batch(record.sessionId, 1), "2026-08-21T00:00:01.000Z").status, "stored");
  assert.equal(first.persistBatch(batch(record.sessionId, 3), "2026-08-21T00:00:02.000Z").status, "stored");

  const revived = new SessionStore(root);
  assert.equal(revived.activeSessionId, "sess-recovery");
  assert.deepEqual([...revived.active().seenSequences].sort((a, b) => a - b), [1, 3]);
  assert.equal(revived.active().missingSequences, 1);
  assert.equal(revived.nextSequence("sess-recovery"), 4);
  assert.equal(revived.persistBatch(batch("sess-recovery", 1), "2026-08-21T00:00:03.000Z").status, "duplicate");
  assert.equal(revived.persistBatch(batch("sess-recovery", 2), "2026-08-21T00:00:04.000Z").status, "stored");
  const lines = fs.readFileSync(revived.active().jsonl, "utf8").trim().split("\n");
  assert.equal(lines.length, 3);
});

test("failed durable JSONL write does not mark a sequence stored", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gait-session-failure-"));
  const store = new SessionStore(root, { sessionIdFactory: () => "sess-failure" });
  const record = store.startSession({ phase: "A" });
  const invalidTarget = path.join(root, "not-a-file");
  fs.mkdirSync(invalidTarget);
  record.jsonl = invalidTarget;
  const result = store.persistBatch(batch(record.sessionId, 1), "2026-08-21T00:00:01.000Z");
  assert.equal(result.status, "failed");
  assert.equal(record.seenSequences.has(1), false);
  assert.equal(record.lastSequence, 0);
});
