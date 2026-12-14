// Refresh complete, authenticated LAN log evidence well before the 90-minute
// signed check-in TTL. No ACK is assumed: the caller advances last_ack_utc only
// after the server confirms durable users/logs/complete receipt.
export const LAN_REFRESH_INTERVAL_MS = 60 * 60 * 1000;
export function shouldUploadAuthenticatedSnapshot(previous, users, logs, nowMs = Date.now()) {
  if (!Number.isSafeInteger(users) || users < 0 ||
      !Number.isSafeInteger(logs) || logs < 0 ||
      !Number.isFinite(nowMs)) throw new Error("INVALID_DEVICE_COUNTS_OR_CLOCK");
  if (!previous || !Number.isSafeInteger(previous.users) ||
      !Number.isSafeInteger(previous.logs) ||
      previous.users !== users || previous.logs !== logs) return true;
  const ackAt = typeof previous.last_ack_utc === "string" ?
    Date.parse(previous.last_ack_utc) : NaN;
  if (!Number.isFinite(ackAt)) return true;
  const age = nowMs - ackAt;
  return age < 0 || age >= LAN_REFRESH_INTERVAL_MS;
}
