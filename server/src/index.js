import http from "node:http";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { QualityTracker } from "./qualityTracker.js";
import { createHttpApp } from "./httpRoutes.js";
import { createValidator } from "./schemaValidator.js";
import { SessionStore } from "./sessionStore.js";
import { Hub } from "./wsHub.js";

export function createServer(overrides = {}) {
  const config = loadConfig(overrides);
  const logger = createLogger(config.logLevel);
  const validator = createValidator(config.schemaPath);
  const store = new SessionStore(config.sessionDir, { logger });
  const quality = new QualityTracker();
  const hub = new Hub({ config, logger, validator, store, quality });
  const app = createHttpApp({ config, store, hub });
  const server = http.createServer(app);
  hub.attach(server);
  return { config, logger, validator, store, quality, hub, app, server };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  const { config, logger, server } = createServer();
  if (!config.receiverToken) {
    logger.warn("RECEIVER_TOKEN is empty; Raspberry Pi connections will be rejected");
  }
  server.listen(config.port, config.host, () => {
    logger.info("gait rssi server listening", {
      host: config.host,
      port: config.port,
      dashboard: `http://127.0.0.1:${config.port}/`,
    });
  });
}
