import fs from "node:fs";
import path from "node:path";
import { utcNowIso } from "./util.js";

const WINDOW_HEADER = [
  "session_id",
  "sequence",
  "window_id",
  "window_started_at_utc",
  "window_ended_at_utc",
  "sent_at_utc",
  "server_received_at_utc",
  "receiver_id",
  "foot",
  "display_name",
  "beacon_mac",
  "sample_count",
  "latest_rssi",
  "min_rssi",
  "max_rssi",
  "mean_rssi",
  "median_rssi",
  "rssi_range",
  "missing",
].join(",");

const RAW_HEADER = [
  "session_id",
  "sequence",
  "window_id",
  "foot",
  "display_name",
  "beacon_mac",
  "rssi",
  "received_at_utc",
  "monotonic_ms",
].join(",");

function csvCell(value) {
  if (value === null || value === undefined) {
    return "";
  }
  const text = String(value);
  if (/[",\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export class SessionStore {
  constructor(sessionDir) {
    this.sessionDir = sessionDir;
    fs.mkdirSync(sessionDir, { recursive: true });
    this.sessions = new Map();
    this.activeSessionId = null;
    this.seenGlobal = new Set();
  }

  startSession(metadata = {}) {
    const sessionId = metadata.session_id || `session-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    const dir = path.join(this.sessionDir, sessionId);
    fs.mkdirSync(dir, { recursive: true });
    const record = {
      sessionId,
      dir,
      metadata: {
        ...metadata,
        session_id: sessionId,
        started_at_utc: utcNowIso(),
        ended_at_utc: null,
      },
      jsonl: path.join(dir, `${sessionId}.jsonl`),
      windowsCsv: path.join(dir, `${sessionId}-windows.csv`),
      rawCsv: path.join(dir, `${sessionId}-raw.csv`),
      metaFile: path.join(dir, `${sessionId}-meta.json`),
      seenSequences: new Set(),
      lastSequence: 0,
      missingSequences: 0,
      duplicateBatches: 0,
    };
    fs.writeFileSync(record.windowsCsv, `${WINDOW_HEADER}\n`, "utf8");
    fs.writeFileSync(record.rawCsv, `${RAW_HEADER}\n`, "utf8");
    fs.writeFileSync(record.metaFile, JSON.stringify(record.metadata, null, 2), "utf8");
    this.sessions.set(sessionId, record);
    this.activeSessionId = sessionId;
    return record;
  }

  stopSession() {
    const record = this.active();
    if (!record) {
      return null;
    }
    record.metadata.ended_at_utc = utcNowIso();
    fs.writeFileSync(record.metaFile, JSON.stringify(record.metadata, null, 2), "utf8");
    this.activeSessionId = null;
    return record;
  }

  active() {
    return this.activeSessionId ? this.sessions.get(this.activeSessionId) : null;
  }

  get(sessionId) {
    return this.sessions.get(sessionId);
  }

  persistBatch(message, serverReceivedAtUtc) {
    const key = `${message.session_id}:${message.sequence}`;
    if (this.seenGlobal.has(key)) {
      const record = this.sessions.get(message.session_id);
      if (record) {
        record.duplicateBatches += 1;
      }
      return { persisted: false, duplicate: true, missing: record?.missingSequences || 0 };
    }
    this.seenGlobal.add(key);

    const record = this.active();
    if (!record || record.sessionId !== message.session_id) {
      return { persisted: false, duplicate: false, missing: 0 };
    }
    if (record.lastSequence > 0 && message.sequence > record.lastSequence + 1) {
      record.missingSequences += message.sequence - record.lastSequence - 1;
    }
    record.seenSequences.add(message.sequence);
    record.lastSequence = Math.max(record.lastSequence, message.sequence);
    fs.appendFileSync(record.jsonl, `${JSON.stringify(message)}\n`, "utf8");
    for (const foot of ["left", "right"]) {
      const beacon = message.beacons[foot];
      const agg = beacon.aggregate;
      const row = [
        record.sessionId,
        message.sequence,
        message.window_id,
        message.window_started_at_utc,
        message.window_ended_at_utc,
        message.sent_at_utc,
        serverReceivedAtUtc,
        message.receiver_id,
        foot,
        beacon.display_name,
        beacon.beacon_mac,
        agg.sample_count,
        agg.latest_rssi,
        agg.min_rssi,
        agg.max_rssi,
        agg.mean_rssi,
        agg.median_rssi,
        agg.rssi_range,
        agg.missing,
      ].map(csvCell);
      fs.appendFileSync(record.windowsCsv, `${row.join(",")}\n`, "utf8");
      for (const sample of beacon.samples) {
        const raw = [
          record.sessionId,
          message.sequence,
          sample.window_id,
          sample.foot,
          beacon.display_name,
          sample.beacon_mac,
          sample.rssi,
          sample.received_at_utc,
          sample.monotonic_ms,
        ].map(csvCell);
        fs.appendFileSync(record.rawCsv, `${raw.join(",")}\n`, "utf8");
      }
    }
    return { persisted: true, duplicate: false, missing: record.missingSequences };
  }

  listSessions() {
    return [...this.sessions.values()].map((item) => ({
      session_id: item.sessionId,
      metadata: item.metadata,
      files: {
        jsonl: path.basename(item.jsonl),
        windowsCsv: path.basename(item.windowsCsv),
        rawCsv: path.basename(item.rawCsv),
      },
    }));
  }
}
