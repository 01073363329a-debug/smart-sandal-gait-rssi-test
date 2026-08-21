import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, "..");
export const REPO_ROOT = path.resolve(SERVER_ROOT, "..");

dotenv.config({ path: path.join(REPO_ROOT, ".env") });
dotenv.config({ path: path.join(SERVER_ROOT, ".env") });

function readDefaultConfig() {
  const file = path.join(REPO_ROOT, "config", "default.json");
  if (!fs.existsSync(file)) {
    return {};
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function asInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  return Number.parseInt(raw, 10);
}

export function loadConfig(overrides = {}) {
  const defaults = readDefaultConfig();
  const beacons = defaults.beacons || {};
  return {
    host: process.env.SERVER_HOST || "0.0.0.0",
    port: asInt("SERVER_PORT", defaults.server_port || 8080),
    receiverToken: process.env.RECEIVER_TOKEN || "",
    allowedReceiverIds: (process.env.ALLOWED_RECEIVER_IDS || defaults.receiver_id || "rpi5-gait-test-01")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    leftMac: (process.env.LEFT_BEACON_MAC || beacons.left?.mac || "C3:00:00:3F:3B:7E").toUpperCase(),
    rightMac: (process.env.RIGHT_BEACON_MAC || beacons.right?.mac || "C3:00:00:3F:3B:90").toUpperCase(),
    clockOffsetWarnMs: asInt("CLOCK_OFFSET_WARN_MS", defaults.clock_offset_warn_ms || 2000),
    wsMaxPayloadBytes: asInt("WS_MAX_PAYLOAD_BYTES", defaults.ws_max_payload_bytes || 1048576),
    wsHeartbeatIntervalMs: asInt("WS_HEARTBEAT_INTERVAL_MS", defaults.ws_heartbeat_interval_ms || 15000),
    wsMessageRateLimit: asInt("WS_MESSAGE_RATE_LIMIT", defaults.ws_message_rate_limit || 50),
    dataDir: path.resolve(REPO_ROOT, process.env.DATA_DIR || "data"),
    sessionDir: path.resolve(REPO_ROOT, process.env.SESSION_DIR || "data/sessions"),
    schemaPath: path.join(REPO_ROOT, "shared", "schema", "websocket-messages.schema.json"),
    publicDir: path.join(SERVER_ROOT, "public"),
    logLevel: process.env.LOG_LEVEL || "INFO",
    ...overrides,
  };
}
