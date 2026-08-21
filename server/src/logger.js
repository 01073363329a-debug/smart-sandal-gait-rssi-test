export function createLogger(level = "INFO") {
  const ranks = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 };
  const min = ranks[level.toUpperCase()] ?? 20;
  const write = (severity, message, extra = {}) => {
    if ((ranks[severity] ?? 20) < min) {
      return;
    }
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: severity,
      msg: message,
      ...extra,
    });
    if (severity === "ERROR") {
      console.error(line);
    } else {
      console.log(line);
    }
  };
  return {
    debug: (message, extra) => write("DEBUG", message, extra),
    info: (message, extra) => write("INFO", message, extra),
    warn: (message, extra) => write("WARN", message, extra),
    error: (message, extra) => write("ERROR", message, extra),
  };
}
