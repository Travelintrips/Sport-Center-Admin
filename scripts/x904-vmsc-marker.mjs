import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_MARKER_BYTES = 16 * 1024;
const ACK_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recovered(reason) {
  return { previous: null, recovered: true, reason };
}

function markerError(code, cause) {
  const error = new Error(code, { cause });
  error.code = code;
  return error;
}

function decodeCliInput(raw) {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return raw.subarray(2).toString("utf16le");
  }
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    const body = Buffer.from(raw.subarray(2));
    if (body.length % 2 === 0) body.swap16();
    return body.toString("utf16le");
  }
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    return raw.subarray(3).toString("utf8");
  }
  if (raw.length >= 4 && raw.length % 2 === 0) {
    let zeroHighBytes = 0;
    for (let i = 1; i < raw.length; i += 2) {
      if (raw[i] === 0) zeroHighBytes++;
    }
    if (zeroHighBytes >= Math.floor(raw.length / 4)) {
      return raw.toString("utf16le");
    }
  }
  return raw.toString("utf8");
}

function validAckTimestamp(value) {
  return typeof value === "string" && ACK_TIMESTAMP.test(value) &&
    Number.isFinite(Date.parse(value));
}

/**
 * Read the VMSC ACK marker. A missing marker is a normal first-run state.
 * Corrupt JSON/shape is recoverable and forces a complete authenticated refresh.
 * File-system access errors are not hidden.
 */
export async function readVmscMarker(markerPath) {
  let raw;
  try {
    raw = await readFile(markerPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { previous: null, recovered: false, reason: "missing" };
    }
    throw markerError("MARKER_READ_FAILED", error);
  }

  if (raw.byteLength > MAX_MARKER_BYTES) return recovered("oversized");
  let markerText;
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    // Windows PowerShell 5.1 Set-Content wrote the legacy marker as UTF-16LE.
    markerText = raw.subarray(2).toString("utf16le");
  } else if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    markerText = raw.subarray(3).toString("utf8");
  } else {
    markerText = raw.toString("utf8");
  }
  let parsed;
  try {
    parsed = JSON.parse(markerText);
  } catch {
    return recovered("invalid_json");
  }

  if (!isRecord(parsed) ||
      !Number.isSafeInteger(parsed.users) || parsed.users < 0 ||
      !Number.isSafeInteger(parsed.logs) || parsed.logs < 0) {
    return recovered("invalid_shape");
  }

  const ackValid = validAckTimestamp(parsed.last_ack_utc);
  return {
    previous: {
      users: parsed.users,
      logs: parsed.logs,
      last_ack_utc: ackValid ? parsed.last_ack_utc : null,
    },
    recovered: !ackValid,
    reason: ackValid ? "ok" : "invalid_ack",
  };
}

/**
 * Atomically replace the marker on the same volume. The temp file is unique,
 * exclusively created, flushed before rename, and removed after any failure.
 */
export async function writeVmscMarkerAtomic(markerPath, marker) {
  if (!isRecord(marker) ||
      !Number.isSafeInteger(marker.users) || marker.users < 0 ||
      !Number.isSafeInteger(marker.logs) || marker.logs < 0 ||
      !validAckTimestamp(marker.last_ack_utc)) {
    throw markerError("MARKER_WRITE_FAILED", new Error("INVALID_MARKER"));
  }

  const serialized = JSON.stringify({
    users: marker.users,
    logs: marker.logs,
    last_ack_utc: marker.last_ack_utc,
  }) + "\n";
  const tempName = "." + basename(markerPath) + "." + process.pid + "." + randomUUID() + ".tmp";
  const tempPath = join(dirname(markerPath), tempName);
  let handle;
  try {
    handle = await open(tempPath, "wx", 0o600);
    await handle.writeFile(serialized, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    // Node/libuv uses MoveFileExW(MOVEFILE_REPLACE_EXISTING) on Windows.
    // ACL/sharing failures still propagate; the previous marker is not pre-deleted.
    await rename(tempPath, markerPath);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    throw markerError("MARKER_WRITE_FAILED", error);
  } finally {
    await rm(tempPath, { force: true }).catch(() => {});
  }
}

async function runCli() {
  const [command, markerPath] = process.argv.slice(2);
  if (!markerPath || !["read", "write"].includes(command)) {
    throw markerError("MARKER_USAGE_ERROR");
  }
  if (command === "read") {
    process.stdout.write(JSON.stringify(await readVmscMarker(markerPath)) + "\n");
    return;
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  let marker;
  try {
    marker = JSON.parse(decodeCliInput(Buffer.concat(chunks)));
  } catch (error) {
    throw markerError("MARKER_WRITE_FAILED", error);
  }
  await writeVmscMarkerAtomic(markerPath, marker);
  process.stdout.write("MARKER_WRITE_OK\n");
}

export function isVmscMarkerCliEntry(moduleUrl = import.meta.url, argvPath = process.argv[1], platform = process.platform) {
  if (typeof argvPath !== "string" || argvPath.length === 0) return false;
  let modulePath;
  try { modulePath = fileURLToPath(moduleUrl); } catch { return false; }
  const canonicalPath = (candidate) => {
    const absolute = resolve(candidate);
    let canonical = absolute;
    try { canonical = realpathSync.native(absolute); } catch { /* compare resolved paths if realpath is unavailable */ }
    if (platform === "win32") {
      if (canonical.slice(0, 4) === "\\\\?\\") canonical = canonical.slice(4);
      canonical = canonical.toLowerCase();
    }
    return canonical;
  };
  return canonicalPath(modulePath) === canonicalPath(argvPath);
}

if (isVmscMarkerCliEntry() && ["read", "write"].includes(process.argv[2])) {
  runCli().catch((error) => {
    const safeCode = error?.code === "MARKER_USAGE_ERROR" ? error.code :
      error?.code === "MARKER_READ_FAILED" ? error.code : "MARKER_WRITE_FAILED";
    const causeDetail = typeof error?.cause?.code === "string" &&
      /^[A-Z0-9_]+$/.test(error.cause.code) ? error.cause.code :
      error?.cause?.message === "INVALID_MARKER" ? "INVALID_MARKER" :
      error?.cause?.name === "SyntaxError" ? "INVALID_JSON" : "";
    process.stderr.write(safeCode + (causeDetail ? ":" + causeDetail : "") + "\n");
    process.exitCode = 1;
  });
}