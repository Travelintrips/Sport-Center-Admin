import ZKLib from "node-zklib";
import constants from "node-zklib/constants.js";
import { normalizeUsers, normalizeLogs, sendSnapshot } from "./x904-almano-prod-snapshot.mjs";
import { shouldUploadAuthenticatedSnapshot } from "./x904-vmsc-lan-freshness.mjs";
import { buildVmscAuthKey } from "./x904-vmsc-device-auth.mjs";

const jsonOutput = process.argv.includes("--json");
const mode = process.argv.includes("--auto") ? "auto" : process.argv.includes("--sync") ? "sync" : "dry-run";

function emitResult(result) {
  if (jsonOutput) {
    process.stdout.write(JSON.stringify({ schemaVersion: 1, ...result }) + "\n");
  }
}

const readConfig = () => new Promise((resolve, reject) => {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => {
    text += chunk;
    if (text.length > 8192) reject(new Error("INPUT_TOO_LARGE"));
  });
  process.stdin.on("end", () => {
    try { resolve(JSON.parse(text.trim())); } catch { reject(new Error("INVALID_CONFIG")); }
  });
});

const bounded = async (task, limit, socket) => {
  let timer;
  try {
    return await Promise.race([
      task(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { socket?.destroy(); } catch { /* ignore */ }
          reject(new Error("DEVICE_READ_TIMEOUT"));
        }, limit);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

let machine = null;
let stage = "configuration";

try {
  const cfg = await readConfig();
  if (cfg?.target !== "PROD" || !/^192\.168\.100\.185$/.test(cfg.deviceIp ?? "") ||
      typeof cfg.commKey !== "string") {
    throw new Error("INVALID_PROD_CONFIGURATION");
  }

  machine = new ZKLib(cfg.deviceIp, 4370, 8000, 4000);
  stage = "tcp_connect";
  await bounded(() => machine.createSocket(), 15000, machine?.zklibTcp?.socket);

  const tcp = machine.zklibTcp;
  stage = "authentication";
  const packet = buildVmscAuthKey(cfg.commKey, tcp.sessionId);
  const response = await bounded(
    () => tcp.executeCmd(constants.COMMANDS.CMD_AUTH, packet),
    12000,
    tcp.socket,
  );
  if (!Buffer.isBuffer(response) || response.length < 2 || response.readUInt16LE(0) !== 2000) {
    throw new Error("DEVICE_AUTH_FAILED");
  }

  stage = "device_info";
  const info = await bounded(
    () => tcp.executeCmd(constants.COMMANDS.CMD_GET_FREE_SIZES, ""),
    12000,
    tcp.socket,
  );
  if (!Buffer.isBuffer(info) || info.length < 76 || info.readUInt16LE(0) !== 2000) {
    throw new Error("DEVICE_INFO_FAILED");
  }

  const reportedUsers = info.readUInt32LE(24);
  const reportedLogs = info.readUInt32LE(40);

  stage = "users";
  const userReply = await bounded(() => tcp.getUsers(), 25000, tcp.socket);
  if (userReply.err) throw new Error("USER_TRANSFER_INCOMPLETE");
  const users = normalizeUsers(userReply.data);

  stage = "logs";
  const logReply = await bounded(() => tcp.getAttendances(() => {}), 90000, tcp.socket);
  if (logReply.err) {
    if (!jsonOutput) {
      console.error("LOG_TRANSFER_DIAGNOSTIC=" +
        String(logReply.err.message ?? "UNKNOWN").replace(/[^A-Za-z0-9 _!]/g, "").slice(0, 100));
    }
    throw new Error("LOG_TRANSFER_INCOMPLETE");
  }
  const logs = normalizeLogs(logReply.data);

  if (users.length !== reportedUsers || logs.length !== reportedLogs) {
    throw new Error("DEVICE_COUNT_MISMATCH");
  }
  if (mode === "auto" && cfg.previous &&
      Number.isSafeInteger(cfg.previous.logs) && logs.length < cfg.previous.logs) {
    throw new Error("DEVICE_LOG_COUNT_DECREASED");
  }

  if (!jsonOutput) {
    console.log("read_authenticated=true");
    console.log("device_user_count=" + users.length);
    console.log("device_log_count=" + logs.length);
  }

  if (mode === "dry-run") {
    emitResult({
      status: "DRY_RUN",
      readAuthenticated: true,
      deviceUserCount: users.length,
      deviceLogCount: logs.length,
      durableDatabaseAck: false,
      storedUsers: null,
      storedLogs: null,
      snapshotId: null,
    });
    if (!jsonOutput) console.log("mode=dry-run; no network upload; machine unchanged");
  } else if (mode === "auto" &&
      !shouldUploadAuthenticatedSnapshot(cfg.previous, users.length, logs.length, Date.now())) {
    emitResult({
      status: "UP_TO_DATE",
      readAuthenticated: true,
      deviceUserCount: users.length,
      deviceLogCount: logs.length,
      durableDatabaseAck: false,
      storedUsers: null,
      storedLogs: null,
      snapshotId: null,
    });
    if (!jsonOutput) console.log("up_to_date=true");
  } else {
    stage = "prod_ingest";
    const receipt = await sendSnapshot({
      endpoint: cfg.endpoint,
      serial: cfg.serial,
      ingestKey: cfg.ingestKey,
      users,
      logs,
    });
    if (receipt?.durableAck !== true ||
        receipt.users !== users.length ||
        receipt.logs !== logs.length ||
        typeof receipt.snapshotId !== "string" ||
        receipt.snapshotId.length === 0) {
      throw new Error("INCOMPLETE_DURABLE_ACK");
    }
    emitResult({
      status: "ACKED",
      readAuthenticated: true,
      deviceUserCount: users.length,
      deviceLogCount: logs.length,
      durableDatabaseAck: true,
      storedUsers: receipt.users,
      storedLogs: receipt.logs,
      snapshotId: receipt.snapshotId,
    });
    if (!jsonOutput) {
      console.log("durable_database_ack=true");
      console.log("stored_users=" + receipt.users);
      console.log("stored_logs=" + receipt.logs);
      console.log("snapshot_id=" + receipt.snapshotId);
    }
  }
} catch (error) {
  const code = error instanceof Error
    ? error.message.replace(/[^A-Z0-9_]/g, "").slice(0, 60) || "UNKNOWN"
    : "UNKNOWN";
  if (jsonOutput) {
    emitResult({ status: "ERROR", stage, code });
  } else {
    console.error("FAILED_STAGE=" + stage);
    console.error("failure_code=" + code);
  }
  process.exitCode = 1;
} finally {
  try { await machine?.disconnect(); } catch { /* no device changes */ }
}
