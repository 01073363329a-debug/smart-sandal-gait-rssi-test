const HEX = /[^0-9A-Fa-f]/g;

export function normalizeMac(mac) {
  if (!mac) {
    throw new Error("MAC address is required");
  }
  const hex = String(mac).toUpperCase().replace(HEX, "");
  if (hex.length !== 12) {
    throw new Error(`Invalid MAC address: ${mac}`);
  }
  return hex.match(/.{2}/g).join(":");
}

export function utcNowIso() {
  return new Date().toISOString().replace(/\.(\d{3})\d+Z$/, ".$1Z");
}

export function clockOffsetMs(remoteIso, localDate = new Date()) {
  const remote = Date.parse(remoteIso);
  if (Number.isNaN(remote)) {
    return null;
  }
  return localDate.getTime() - remote;
}
