import { WebSocketServer } from "ws";
import { assertAllowedDevice, assertToken } from "./schemaValidator.js";
import { clockOffsetMs, utcNowIso } from "./util.js";

function send(socket, payload) {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(payload));
  }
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
    this.wss = new WebSocketServer({ server });
    this.wss.on("connection", (socket, request) => {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/ws/receiver") {
        this.handleReceiver(socket);
        return;
      }
      if (url.pathname === "/ws/browser") {
        this.handleBrowser(socket);
        return;
      }
      send(socket, { schema_version: "1.0.0", message_type: "error", code: "unknown_path", detail: url.pathname, sent_at_utc: utcNowIso() });
      socket.close();
    });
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
    const persist = this.store.persistBatch(message, receivedAt);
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
    send(socket, {
      schema_version: "1.0.0",
      message_type: "ack",
      session_id: message.session_id,
      sequence: message.sequence,
      received_at_utc: receivedAt,
      duplicate: Boolean(persist.duplicate),
    });
  }

  handleBrowser(socket) {
    this.browsers.add(socket);
    send(socket, { message_type: "server_status", payload: this.status(), sent_at_utc: utcNowIso() });
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        send(socket, errorMessage("invalid_json", "Browser payload is not JSON"));
        return;
      }
      this.onBrowserMessage(message);
    });
    socket.on("close", () => {
      this.browsers.delete(socket);
    });
  }

  onBrowserMessage(message) {
    const command = message.command || message.message_type;
    if (command === "start_session") {
      const record = this.store.startSession(message.metadata || {});
      this.sendToReceiver({
        schema_version: "1.0.0",
        message_type: "control",
        command: "start_session",
        session_id: record.sessionId,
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
