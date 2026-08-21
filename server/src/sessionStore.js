import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { utcNowIso } from "./util.js";

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const WINDOW_HEADER = [
  "session_id", "sequence", "window_id", "window_started_at_utc", "window_ended_at_utc",
  "sent_at_utc", "server_received_at_utc", "receiver_id", "foot", "display_name",
  "beacon_mac", "sample_count", "latest_rssi", "min_rssi", "max_rssi", "mean_rssi",
  "median_rssi", "rssi_range", "missing",
].join(",");

const RAW_HEADER = [
  "session_id", "sequence", "window_id", "foot", "display_name", "beacon_mac", "rssi",
  "received_at_utc", "monotonic_ms",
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

function appendDurable(file, text) {
  const fd = fs.openSync(file, "a");
  try {
    fs.writeSync(fd, text, null, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function generatedSessionId() {
  return `session-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

export function isValidSessionId(sessionId) {
  return typeof sessionId === "string" && SESSION_ID_PATTERN.test(sessionId);
}

export class SessionStore {
  constructor(sessionDir, { logger = console, sessionIdFactory = generatedSessionId } = {}) {
    this.sessionDir = path.resolve(sessionDir);
    this.logger = logger;
    this.sessionIdFactory = sessionIdFactory;
    fs.mkdirSync(this.sessionDir, { recursive: true });
    this.sessions = new Map();
    this.activeSessionId = null;
    this.recoverSessions();
  }

  sessionPath(sessionId) {
    if (!isValidSessionId(sessionId)) {
      throw new Error("invalid session id");
    }
    const resolved = path.resolve(this.sessionDir, sessionId);
    const relative = path.relative(this.sessionDir, resolved);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("session path escapes SESSION_DIR");
    }
    return resolved;
  }

  buildRecord(sessionId, metadata, dir = this.sessionPath(sessionId)) {
    return {
      sessionId,
      dir,
      metadata,
      jsonl: path.join(dir, `${sessionId}.jsonl`),
      windowsCsv: path.join(dir, `${sessionId}-windows.csv`),
      rawCsv: path.join(dir, `${sessionId}-raw.csv`),
      metaFile: path.join(dir, `${sessionId}-meta.json`),
      seenSequences: new Set(),
      lastSequence: 0,
      missingSequences: 0,
      duplicateBatches: 0,
    };
  }

  recoverSessions() {
    const activeCandidates = [];
    for (const entry of fs.readdirSync(this.sessionDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidSessionId(entry.name)) {
        continue;
      }
      try {
        const dir = this.sessionPath(entry.name);
        const metaFile = path.join(dir, `${entry.name}-meta.json`);
        if (!fs.existsSync(metaFile)) {
          continue;
        }
        const metadata = JSON.parse(fs.readFileSync(metaFile, "utf8"));
        if (metadata.session_id !== entry.name) {
          throw new Error("metadata session_id does not match directory");
        }
        const record = this.buildRecord(entry.name, metadata, dir);
        this.recoverSequences(record);
        this.ensureDerivedFiles(record);
        this.sessions.set(record.sessionId, record);
        if (metadata.ended_at_utc === null) {
          activeCandidates.push(record);
        }
      } catch (error) {
        this.logger.warn?.("session recovery skipped", { session_id: entry.name, error: String(error) });
      }
    }
    activeCandidates.sort((a, b) => String(a.metadata.started_at_utc).localeCompare(String(b.metadata.started_at_utc)));
    this.activeSessionId = activeCandidates.at(-1)?.sessionId || null;
  }

  recoverSequences(record) {
    if (!fs.existsSync(record.jsonl)) {
      fs.writeFileSync(record.jsonl, "", { encoding: "utf8", flag: "wx" });
      return;
    }
    const lines = fs.readFileSync(record.jsonl, "utf8").split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) {
        continue;
      }
      try {
        const message = JSON.parse(line);
        const sequence = Number(message.sequence);
        if (message.session_id !== record.sessionId || !Number.isInteger(sequence) || sequence < 1) {
          throw new Error("invalid persisted batch identity");
        }
        record.seenSequences.add(sequence);
        record.lastSequence = Math.max(record.lastSequence, sequence);
      } catch (error) {
        this.logger.warn?.("invalid persisted batch skipped", {
          session_id: record.sessionId,
          line: index + 1,
          error: String(error),
        });
      }
    }
    record.missingSequences = Math.max(0, record.lastSequence - record.seenSequences.size);
  }

  ensureDerivedFiles(record) {
    if (!fs.existsSync(record.windowsCsv)) {
      fs.writeFileSync(record.windowsCsv, `${WINDOW_HEADER}\n`, "utf8");
    }
    if (!fs.existsSync(record.rawCsv)) {
      fs.writeFileSync(record.rawCsv, `${RAW_HEADER}\n`, "utf8");
    }
  }

  startSession(metadata = {}) {
    if (this.active()) {
      this.stopSession();
    }
    const sessionId = this.sessionIdFactory();
    const dir = this.sessionPath(sessionId);
    if (fs.existsSync(dir)) {
      throw new Error("generated session id already exists");
    }
    fs.mkdirSync(dir, { recursive: false });
    const { session_id: _ignored, ...safeMetadata } = metadata;
    const record = this.buildRecord(sessionId, {
      ...safeMetadata,
      session_id: sessionId,
      started_at_utc: utcNowIso(),
      ended_at_utc: null,
    }, dir);
    fs.writeFileSync(record.jsonl, "", { encoding: "utf8", flag: "wx" });
    fs.writeFileSync(record.windowsCsv, `${WINDOW_HEADER}\n`, { encoding: "utf8", flag: "wx" });
    fs.writeFileSync(record.rawCsv, `${RAW_HEADER}\n`, { encoding: "utf8", flag: "wx" });
    fs.writeFileSync(record.metaFile, JSON.stringify(record.metadata, null, 2), { encoding: "utf8", flag: "wx" });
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
    return isValidSessionId(sessionId) ? this.sessions.get(sessionId) : undefined;
  }

  nextSequence(sessionId) {
    const record = this.get(sessionId);
    return record ? record.lastSequence + 1 : 1;
  }

  persistBatch(message, serverReceivedAtUtc) {
    const record = this.get(message.session_id);
    if (record?.seenSequences.has(message.sequence)) {
      record.duplicateBatches += 1;
      return { status: "duplicate", persisted: false, duplicate: true, missing: record.missingSequences };
    }
    if (!record || this.activeSessionId !== record.sessionId) {
      return { status: "rejected", persisted: false, duplicate: false, missing: 0, error: "session is not active" };
    }

    let windowRows;
    let rawRows;
    try {
      ({ windowRows, rawRows } = this.csvRows(record, message, serverReceivedAtUtc));
      appendDurable(record.jsonl, `${JSON.stringify(message)}\n`);
    } catch (error) {
      return { status: "failed", persisted: false, duplicate: false, missing: record.missingSequences, error: String(error) };
    }

    // JSONL is the authoritative raw record. Only after its fsync succeeds can
    // this sequence participate in duplicate detection or receive an ACK.
    record.seenSequences.add(message.sequence);
    record.lastSequence = Math.max(record.lastSequence, message.sequence);
    record.missingSequences = Math.max(0, record.lastSequence - record.seenSequences.size);

    let derivedError = null;
    try {
      fs.appendFileSync(record.windowsCsv, windowRows.join(""), "utf8");
      fs.appendFileSync(record.rawCsv, rawRows.join(""), "utf8");
    } catch (error) {
      derivedError = String(error);
      this.logger.error?.("derived CSV write failed after durable JSONL commit", {
        session_id: record.sessionId,
        sequence: message.sequence,
        error: derivedError,
      });
    }
    return { status: "stored", persisted: true, duplicate: false, missing: record.missingSequences, derivedError };
  }

  csvRows(record, message, serverReceivedAtUtc) {
    const windowRows = [];
    const rawRows = [];
    for (const foot of ["left", "right"]) {
      const beacon = message.beacons[foot];
      const agg = beacon.aggregate;
      const row = [
        record.sessionId, message.sequence, message.window_id, message.window_started_at_utc,
        message.window_ended_at_utc, message.sent_at_utc, serverReceivedAtUtc, message.receiver_id,
        foot, beacon.display_name, beacon.beacon_mac, agg.sample_count, agg.latest_rssi,
        agg.min_rssi, agg.max_rssi, agg.mean_rssi, agg.median_rssi, agg.rssi_range, agg.missing,
      ].map(csvCell);
      windowRows.push(`${row.join(",")}\n`);
      for (const sample of beacon.samples) {
        const raw = [
          record.sessionId, message.sequence, sample.window_id, sample.foot, beacon.display_name,
          sample.beacon_mac, sample.rssi, sample.received_at_utc, sample.monotonic_ms,
        ].map(csvCell);
        rawRows.push(`${raw.join(",")}\n`);
      }
    }
    return { windowRows, rawRows };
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
