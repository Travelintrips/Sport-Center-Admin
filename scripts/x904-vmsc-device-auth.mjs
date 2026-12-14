/**
 * ZKTeco VMSC communication-key packet builder.
 * Kept separate from the network runner so the byte-level contract can be tested
 * without connecting to a physical device.
 */
export function buildVmscAuthKey(commKey, sessionId) {
  if (typeof commKey !== "string" || !/^\d{1,10}$/.test(commKey) ||
      BigInt(commKey) > 0xffffffffn) {
    throw new Error("INVALID_COMM_KEY");
  }

  let session;
  try { session = BigInt(sessionId ?? 0); } catch { throw new Error("INVALID_SESSION_ID"); }
  if (session < 0n || session > 0xffffffffn) throw new Error("INVALID_SESSION_ID");

  const value = BigInt(commKey);
  let reversed = 0n;
  for (let bit = 0n; bit < 32n; bit++) {
    reversed = (reversed << 1n) | ((value >> bit) & 1n);
  }

  const mixed = Number((reversed + session) & 0xffffffffn);
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(mixed);
  for (let index = 0; index < 4; index++) {
    bytes[index] ^= [90, 75, 83, 79][index];
  }
  return Buffer.from([
    bytes[2] ^ 50,
    bytes[3] ^ 50,
    50,
    bytes[1] ^ 50,
  ]);
}
