import fs from "node:fs";
import Ajv from "ajv";
import addFormats from "ajv-formats";

export function createValidator(schemaPath) {
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const validateAny = ajv.compile(schema);

  function validate(message) {
    const ok = validateAny(message);
    return {
      ok,
      errors: ok ? [] : (validateAny.errors || []).map((err) => `${err.instancePath || "/"} ${err.message}`),
    };
  }

  return { schema, validate };
}

export function assertAllowedDevice(message, config) {
  if (!config.allowedReceiverIds.includes(message.receiver_id)) {
    return `receiver_id ${message.receiver_id} is not allowed`;
  }
  if (message.message_type !== "batch") {
    return null;
  }
  for (const foot of ["left", "right"]) {
    const beacon = message.beacons?.[foot];
    const expected = foot === "left" ? config.leftMac : config.rightMac;
    if (!beacon) {
      return `missing beacon ${foot}`;
    }
    if (beacon.foot !== foot) {
      return `beacon foot mismatch for ${foot}: ${beacon.foot}`;
    }
    if (String(beacon.beacon_mac).toUpperCase() !== expected.toUpperCase()) {
      return `unexpected MAC for ${foot}: ${beacon.beacon_mac}`;
    }
    for (const sample of beacon.samples || []) {
      if (sample.foot !== foot) {
        return `raw sample foot mismatch for ${foot}: ${sample.foot}`;
      }
      if (String(sample.beacon_mac).toUpperCase() !== expected.toUpperCase()) {
        return `raw sample MAC mismatch for ${foot}: ${sample.beacon_mac}`;
      }
    }
  }
  return null;
}

export function assertToken(message, expectedToken) {
  if (!expectedToken) {
    return "RECEIVER_TOKEN is not configured on the server";
  }
  if (message.token !== expectedToken) {
    return "invalid receiver token";
  }
  return null;
}
