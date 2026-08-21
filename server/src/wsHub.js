import { WebSocketServer } from "ws";
import { assertAllowedDevice, assertToken } from "./schemaValidator.js";
import { clockOffsetMs, utcNowIso } from "./util.js";

function send(socket, payload) {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(payload));
  }
}

export function isLoopbackAddress(address) {
  const normalized = String(address || "").toLowerCase();
  return normalized === "::1" || normalized.startsWith("127.") || normalized.startsWith("::ffff:127.");
}

export class Hub {
  constructor({ config, logger, validator, store, quality }) {
    this.config = config;
    this.logger = logger;
    this.validator = validator;
    this.store = store;
    this.quality = quality;
    this.receiver = null;
    this.browsers = new Set();
    this.lastBatchAt = null;
    this.precheck = null;
  }

  attach(server) {
    this.wss = new WebSocketServer({ server, maxPayload: this.config.wsMaxPayloadBytes });
    this.wss.on("connection", (socket, request) => {
      socket.isAlive = true;
      socket.on("pong", () => {
        socket.isAlive = true;
      });
      socket.on("error", (error) => {
        this.logger.warn("websocket connection error", { error: String(error) });
      });
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/ws/receiver") {
        this.handleReceiver(socket);
        return;
      }
      if (url.pathname === "/ws/browser") {
        this.handleBrowser(socket, request);
        return;
      }
      send(socket, { schema_version: "1.0.0", message_type: "error", code: "unknown_path", detail: url.pathname, sent_at_utc: utcNowIso() });
      socket.close();
    });
    this.heartbeatTimer = setInterval(() => this.heartbeatSweep(), this.config.wsHeartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
    this.wss.on("close", () => clearInterval(this.heartbeatTimer));
  }

  heartbeatSweep() {
    for (const socket of this.wss.clients) {
      if (socket.readyState !== undefined && socket.readyState !== 1) {
        continue;
      }
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }

  allowMessage(socket, role) {
    const now = Date.now();
    const state = socket.rateState || { startedAt: now, count: 0 };
    if (now - state.startedAt >= 1000) {
      state.startedAt = now;
      state.count = 0;
    }
    state.count += 1;
    socket.rateState = state;
    if (state.count <= this.config.wsMessageRateLimit) {
      return true;
    }
    send(socket, errorMessage("rate_limited", `${role} message rate exceeded`));
    socket.close(1008, "rate limit exceeded");
    return false;
  }

  status() {
    return {
      server: "ok",
      pi_connected: Boolean(this.receiver),
      browser_clients: this.browsers.size,
      active_session_id: this.store.activeSessionId,
      last_batch_at_utc: this.lastBatchAt,
      clock_offset_ms: this.quality.lastClockOffsetMs,
      quality: this.quality.snapshot(),
      precheck: this.precheck,
      beacons: {
        left: { display_name: "왼발", mac: this.config.leftMac },
        right: { display_name: "오른발", mac: this.config.rightMac },
      },
    };
  }

  broadcast(payload) {
    const encoded = JSON.stringify(payload);
    for (const browser of this.browsers) {
      if (browser.readyState === 1) {
        browser.send(encoded);
      }
    }
  }

  handleReceiver(socket) {
    let authed = false;
    let receiverId = null;
    socket.on("message", (raw) => {
      if (!this.allowMessage(socket, "receiver")) {
        return;
      }
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        send(socket, errorMessage("invalid_json", "Receiver payload is not JSON"));
        return;
      }
      if (!authed) {
        const result = this.authenticate(message);
        if (!result.ok) {
          send(socket, errorMessage("auth_failed", result.detail));
          this.quality.noteError(result.detail);
          socket.close();
          return;
        }
        authed = true;
        receiverId = message.receiver_id;
        if (this.receiver && this.receiver !== socket && this.receiver.readyState === 1) {
          send(socket, errorMessage("receiver_already_connected", "Another receiver is already connected"));
          socket.close(1008, "receiver already connected");
          return;
        }
        this.receiver = socket;
        this.logger.info("receiver connected", { receiver_id: receiverId });
        this.broadcast({ message_type: "server_status", payload: this.status(), sent_at_utc: utcNowIso() });
        send(socket, { schema_version: "1.0.0", message_type: "control", command: "pong", sent_at_utc: utcNowIso() });
        if (this.store.active()) {
          send(socket, {
            schema_version: "1.0.0",
            message_type: "control",
            command: "start_session",
            session_id: this.store.activeSessionId,
            next_sequence: this.store.nextSequence(this.store.activeSessionId),
            metadata: this.store.active().metadata,
            sent_at_utc: utcNowIso(),
          });
        }
        return;
      }
      this.onReceiverMessage(socket, message);
    });
    socket.on("close", () => {
      if (this.receiver === socket) {
        this.receiver = null;
        this.quality.reconnectCount += 1;
        this.logger.warn("receiver disconnected", { receiver_id: receiverId });
        this.broadcast({ message_type: "server_status", payload: this.status(), sent_at_utc: utcNowIso() });
      }
    });
  }

  authenticate(message) {
    if (message.message_type !== "hello") {
      return { ok: false, detail: "first receiver message must be hello" };
    }
    const schema = this.validator.validate(message);
    if (!schema.ok) {
      return { ok: false, detail: schema.errors.join("; ") };
    }
    const tokenError = assertToken(message, this.config.receiverToken);
    if (tokenError) {
      return { ok: false, detail: tokenError };
    }
    const deviceError = assertAllowedDevice(message, this.config);
    if (deviceError) {
      return { ok: false, detail: deviceError };
    }
    return { ok: true };
  }

  onReceiverMessage(socket, message) {
    const schema = this.validator.validate(message);
    if (!schema.ok) {
      const detail = schema.errors.join("; ");
      this.quality.noteError(detail);
      send(socket, errorMessage("schema_error", detail));
      return;
    }
    if (message.message_type === "batch") {
      this.onBatch(socket, message);
      return;
    }
    if (message.message_type === "precheck_result") {
      this.precheck = message;
      this.broadcast({ message_type: "precheck_result", payload: message, sent_at_utc: utcNowIso() });
      return;
    }
    if (message.message_type === "heartbeat") {
      send(socket, { schema_version: "1.0.0", message_type: "control", command: "pong", sent_at_utc: utcNowIso() });
      this.broadcast({ message_type: "heartbeat", payload: message, sent_at_utc: utcNowIso() });
      return;
    }
    if (message.message_type === "error") {
      this.quality.noteError(message.detail);
      this.broadcast({ message_type: "error", payload: message, sent_at_utc: utcNowIso() });
      if (["pending_storage_blocked", "pending_storage_write_failed", "missing_next_sequence"].includes(message.code)) {
        const record = this.store.stopSession();
        if (record) {
          this.broadcast({
            message_type: "session_stopped",
            payload: { ...record.metadata, stop_reason: message.code },
            sent_at_utc: utcNowIso(),
          });
        }
      }
    }
  }

  onBatch(socket, message) {
    const deviceError = assertAllowedDevice(message, this.config);
    if (deviceError) {
      this.quality.noteError(deviceError);
      send(socket, errorMessage("device_rejected", deviceError));
      return;
    }
    const receivedAt = utcNowIso();
    const offset = clockOffsetMs(message.sent_at_utc);
    if (offset !== null && Math.abs(offset) > this.config.clockOffsetWarnMs) {
      this.quality.clockWarnings += 1;
    }
    if (String(message.session_id).startsWith("idle-")) {
      this.broadcast({
        message_type: "batch",
        payload: message,
        server_received_at_utc: receivedAt,
        clock_offset_ms: offset,
        preview: true,
        sent_at_utc: receivedAt,
      });
      return;
    }
    const persist = this.store.persistBatch(message, receivedAt);
    if (persist.status === "failed" || persist.status === "rejected") {
      const detail = `batch ${message.session_id}:${message.sequence} was not stored: ${persist.error}`;
      this.quality.noteError(detail);
      send(socket, errorMessage("batch_not_stored", detail));
      this.broadcast({ message_type: "error", payload: { code: "batch_not_stored", detail }, sent_at_utc: receivedAt });
      return;
    }
    if (persist.duplicate) {
      this.quality.noteBatch(message, { duplicate: true, clockOffsetMs: offset });
    } else {
      this.quality.missingSequences = this.store.active()?.missingSequences || this.quality.missingSequences;
      this.quality.noteBatch(message, { clockOffsetMs: offset });
      this.lastBatchAt = receivedAt;
      if (!persist.duplicate) {
        this.broadcast({
          message_type: "batch",
          payload: message,
          server_received_at_utc: receivedAt,
          clock_offset_ms: offset,
          duplicate: false,
          sent_at_utc: receivedAt,
        });
      }
    }
    if (persist.derivedError) {
      const detail = `Raw JSONL is durable, but derived CSV writing failed: ${persist.derivedError}`;
      this.quality.noteError(detail);
      this.broadcast({ message_type: "error", payload: { code: "derived_csv_error", detail }, sent_at_utc: receivedAt });
      const stopped = this.store.stopSession();
      send(socket, {
        schema_version: "1.0.0",
        message_type: "control",
        command: "stop_session",
        session_id: stopped?.sessionId || message.session_id,
        reason: "derived_csv_error",
        sent_at_utc: receivedAt,
      });
      this.broadcast({
        message_type: "session_stopped",
        payload: stopped ? { ...stopped.metadata, stop_reason: "derived_csv_error" } : null,
        sent_at_utc: receivedAt,
      });
    }
    // An ACK is sent only for an fsynced JSONL batch or a sequence that was
    // confirmed in that durable file during recovery.
    send(socket, {
      schema_version: "1.0.0",
      message_type: "ack",
      session_id: message.session_id,
      sequence: message.sequence,
      received_at_utc: receivedAt,
      duplicate: Boolean(persist.duplicate),
    });
  }

  handleBrowser(socket, request) {
    socket.canControl = isLoopbackAddress(request.socket.remoteAddress);
    this.browsers.add(socket);
    send(socket, {
      message_type: "server_status",
      payload: { ...this.status(), browser_control_allowed: socket.canControl },
      sent_at_utc: utcNowIso(),
    });
    socket.on("message", (raw) => {
      if (!this.allowMessage(socket, "browser")) {
        return;
      }
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        send(socket, errorMessage("invalid_json", "Browser payload is not JSON"));
        return;
      }
      this.onBrowserMessage(socket, message);
    });
    socket.on("close", () => {
      this.browsers.delete(socket);
    });
  }

  onBrowserMessage(socket, message) {
    const command = message.command || message.message_type;
    if (["start_session", "stop_session", "start_precheck", "clear_display"].includes(command) && !socket.canControl) {
      send(socket, errorMessage("local_control_only", "Trial controls are available only on the server laptop"));
      return;
    }
    if (command === "start_session") {
      let record;
      try {
        record = this.store.startSession(message.metadata || {});
      } catch (error) {
        send(socket, errorMessage("session_start_failed", String(error)));
        return;
      }
      this.sendToReceiver({
        schema_version: "1.0.0",
        message_type: "control",
        command: "start_session",
        session_id: record.sessionId,
        next_sequence: this.store.nextSequence(record.sessionId),
        metadata: record.metadata,
        sent_at_utc: utcNowIso(),
      });
      this.broadcast({ message_type: "session_started", payload: record.metadata, sent_at_utc: utcNowIso() });
      return;
    }
    if (command === "stop_session") {
      const record = this.store.stopSession();
      this.sendToReceiver({
        schema_version: "1.0.0",
        message_type: "control",
        command: "stop_session",
        session_id: record?.sessionId || null,
        sent_at_utc: utcNowIso(),
      });
      this.broadcast({ message_type: "session_stopped", payload: record?.metadata || null, sent_at_utc: utcNowIso() });
      return;
    }
    if (command === "start_precheck") {
      this.sendToReceiver({
        schema_version: "1.0.0",
        message_type: "control",
        command: "start_precheck",
        sent_at_utc: utcNowIso(),
      });
      this.broadcast({ message_type: "precheck_started", sent_at_utc: utcNowIso() });
      return;
    }
    if (command === "clear_display") {
      this.broadcast({ message_type: "clear_display", sent_at_utc: utcNowIso() });
    }
  }

  sendToReceiver(payload) {
    if (!this.receiver) {
      this.broadcast({
        message_type: "error",
        payload: { code: "pi_offline", detail: "Raspberry Pi is not connected" },
        sent_at_utc: utcNowIso(),
      });
      return;
    }
    send(this.receiver, payload);
  }
}

function errorMessage(code, detail) {
  return {
    schema_version: "1.0.0",
    message_type: "error",
    code,
    detail,
    sent_at_utc: utcNowIso(),
  };
}
