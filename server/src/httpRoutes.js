import fs from "node:fs";
import path from "node:path";
import express from "express";

export function createHttpApp({ config, store, hub }) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(config.publicDir));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, status: hub.status() });
  });

  app.get("/api/status", (_req, res) => {
    res.json(hub.status());
  });

  app.get("/api/sessions", (_req, res) => {
    res.json({ sessions: store.listSessions() });
  });

  app.get("/api/sessions/:id/download/:kind", (req, res) => {
    const record = store.get(req.params.id);
    if (!record) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    const files = {
      jsonl: record.jsonl,
      windows: record.windowsCsv,
      raw: record.rawCsv,
      csv: record.windowsCsv,
    };
    const file = files[req.params.kind];
    if (!file || !fs.existsSync(file)) {
      res.status(404).json({ error: "file not found" });
      return;
    }
    res.download(file, path.basename(file));
  });

  app.get("/api/active-download/:kind", (req, res) => {
    const record = store.active() || [...store.sessions.values()].at(-1);
    if (!record) {
      res.status(404).json({ error: "no session available" });
      return;
    }
    const files = {
      jsonl: record.jsonl,
      csv: record.windowsCsv,
      windows: record.windowsCsv,
      raw: record.rawCsv,
    };
    const file = files[req.params.kind];
    if (!file || !fs.existsSync(file)) {
      res.status(404).json({ error: "file not found" });
      return;
    }
    res.download(file, path.basename(file));
  });

  return app;
}
