import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LAN_REFRESH_INTERVAL_MS, shouldUploadAuthenticatedSnapshot as shouldUpload } from "./x904-vmsc-lan-freshness.mjs";
import { buildVmscAuthKey } from "./x904-vmsc-device-auth.mjs";
import { sendSnapshot } from "./x904-almano-prod-snapshot.mjs";
import { isVmscMarkerCliEntry, readVmscMarker, writeVmscMarkerAtomic } from "./x904-vmsc-marker.mjs";

const now = Date.parse("2026-12-10T10:00:00.000Z");
const previous = (mins, users = 110, logs = 15768) => ({
  users,
  logs,
  last_ack_utc: new Date(now - mins * 60000).toISOString(),
});

test("refresh before the 90-minute attested scan LAN TTL", () => {
  assert.equal(LAN_REFRESH_INTERVAL_MS, 3600000);
  assert.equal(shouldUpload(previous(59), 110, 15768, now), false);
  assert.equal(shouldUpload(previous(60), 110, 15768, now), true);
  assert.equal(shouldUpload(previous(90), 110, 15768, now), true);
  assert.equal(shouldUpload(previous(1440), 110, 15768, now), true);
});

test("unchanged inventory does not trigger duplicate full uploads every minute", () => {
  for (let minute = 0; minute < 60; minute++) {
    assert.equal(shouldUpload(previous(minute), 110, 15768, now), false);
  }
});

test("new attendance or changed inventory forces an immediate durable snapshot", () => {
  assert.equal(shouldUpload(previous(1), 110, 15769, now), true);
  assert.equal(shouldUpload(previous(1), 111, 15768, now), true);
});

test("missing, invalid or future ACK fails closed and requires refresh", () => {
  for (const marker of [
    null,
    undefined,
    {},
    { users: 110, logs: 15768, last_ack_utc: "bad" },
    previous(-1),
  ]) {
    assert.equal(shouldUpload(marker, 110, 15768, now), true);
  }
});

test("invalid device counts and invalid clock are rejected", () => {
  for (const args of [[-1, 15768], [110, -1], [110, NaN], [2.3, 15768]]) {
    assert.throws(
      () => shouldUpload(previous(1), ...args, now),
      /INVALID_DEVICE_COUNTS_OR_CLOCK/,
    );
  }
  assert.throws(() => shouldUpload(previous(1), 110, 15768, NaN), /INVALID_DEVICE_COUNTS_OR_CLOCK/);
});

test("VMSC auth packet matches fixed protocol vectors", () => {
  const vectors = [
    ["0", 0, [97, 125, 50, 121]],
    ["1", 0, [97, 253, 50, 121]],
    ["123456", 0x1234, [38, 127, 50, 235]],
    ["123456", "4660", [38, 127, 50, 235]],
    ["4294967295", 0xffffffff, [158, 130, 50, 134]],
    ["237", 65535, [97, 202, 50, 134]],
  ];
  for (const [commKey, sessionId, expected] of vectors) {
    assert.deepEqual([...buildVmscAuthKey(commKey, sessionId)], expected);
  }
});

test("VMSC auth packet rejects malformed communication keys and session IDs", () => {
  for (const commKey of ["", "1.2", "-1", "4294967296", "12345678901", 1, null]) {
    assert.throws(() => buildVmscAuthKey(commKey, 0), /INVALID_COMM_KEY/);
  }
  for (const sessionId of [-1, 0x100000000, NaN, "not-a-session", 1.5]) {
    assert.throws(() => buildVmscAuthKey("1", sessionId), /INVALID_SESSION_ID/);
  }
});

test("15,768-log full snapshot stays within measured request and payload budgets", async () => {
  const users = Array.from({ length: 110 }, (_, index) => ({
    pin: String(index + 1),
    uid: index,
    name: "Fixture User " + (index + 1),
    role: 0,
  }));
  const logs = Array.from({ length: 15768 }, (_, index) => ({
    index,
    pin: String((index % 110) + 1),
    uid: index % 110,
    occurred: "2026-12-10 10:00:00",
  }));
  const snapshotId = "sc915-load-fixture-15768";
  const requests = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    requests.push({
      path,
      bytes: Buffer.byteLength(init.body, "utf8"),
      eventCount: Array.isArray(body.events) ? body.events.length : 0,
    });
    let payload;
    if (path.endsWith("/internal/gym-x904/lan/users")) {
      payload = { ok: true, snapshotId, acknowledged: body.userCount };
    } else if (path.endsWith("/internal/gym-x904/lan/logs")) {
      payload = {
        ok: true,
        snapshotId,
        acknowledged: body.events.length,
        storedOrRefreshed: body.events.length,
      };
    } else if (path.endsWith("/internal/gym-x904/lan/complete")) {
      payload = {
        ok: true,
        snapshotId,
        verifiedStored: true,
        users: body.userCount,
        logs: body.deviceLogCount,
      };
    } else {
      throw new Error("UNEXPECTED_FIXTURE_ENDPOINT");
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const receipt = await sendSnapshot({
    endpoint: "https://nzdweipzckfszczzqtuw.supabase.co/functions/v1/x904-lan-prod/api",
    serial: "TDBD234200545",
    ingestKey: "fixture-ingest-key-with-more-than-thirty-two-characters",
    users,
    logs,
    fetchImpl,
    snapshotId,
  });

  const logRequests = requests.filter(request => request.path.endsWith("/internal/gym-x904/lan/logs"));
  const totalBytes = requests.reduce((sum, request) => sum + request.bytes, 0);
  const largestRequest = Math.max(...requests.map(request => request.bytes));
  assert.equal(receipt.durableAck, true);
  assert.equal(receipt.users, 110);
  assert.equal(receipt.logs, 15768);
  assert.equal(receipt.snapshotId, snapshotId);
  assert.equal(requests.length, 34);
  assert.equal(logRequests.length, 32);
  assert.ok(logRequests.every(request => request.eventCount > 0 && request.eventCount <= 500));
  assert.ok(largestRequest <= 64 * 1024, "largest request exceeded 64 KiB: " + largestRequest);
  assert.ok(totalBytes <= 2 * 1024 * 1024, "total serialized payload exceeded 2 MiB: " + totalBytes);
});

test("snapshot cannot report durable success when the final database receipt is incomplete", async () => {
  const users = [{ pin: "1", uid: 1, name: "Fixture", role: 0 }];
  const logs = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    const payload = path.endsWith("/users")
      ? { ok: true, snapshotId: "incomplete-fixture", acknowledged: body.userCount }
      : path.endsWith("/complete")
        ? { ok: true, snapshotId: "incomplete-fixture", verifiedStored: false, users: 1, logs: 0 }
        : { ok: true, snapshotId: "incomplete-fixture", acknowledged: 0, storedOrRefreshed: 0 };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  await assert.rejects(
    sendSnapshot({
      endpoint: "https://nzdweipzckfszczzqtuw.supabase.co/functions/v1/x904-lan-prod/api",
      serial: "TDBD234200545",
      ingestKey: "fixture-ingest-key-with-more-than-thirty-two-characters",
      users,
      logs,
      fetchImpl,
      snapshotId: "incomplete-fixture",
    }),
    /INCOMPLETE_DURABLE_ACK/,
  );
});

test("signed scan reader requires the matching durable LAN snapshot and 90-minute deadline", () => {
  const src = readFileSync(new URL("../artifacts/api-server/src/routes/gymX904Attested.ts", import.meta.url), "utf8");
  assert.match(src, /l\.last_seen_snapshot=s\.last_snapshot_id/);
  assert.match(src, /s\.last_complete_at>now\(\)-interval '90 minutes'/);
  assert.match(src, /X904_LAN_SNAPSHOT_NOT_MATCHED/);
  assert.doesNotMatch(src, /last_seen_snapshot\s*=\s*hb\.last_seen/);
});

test("candidate VMSC runner has no direct physical write or device-control command", () => {
  const src = readFileSync(new URL("./x904-vmsc-prod-sync.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\b(?:setUser|clearAttendance|restartDevice|disableDevice|enableDevice|deleteUser)\s*\(/i);
  assert.doesNotMatch(src, /CMD_(?:DISABLEDEVICE|ENABLEDEVICE|CLEAR_ATTLOG|CLEAR_DATA|RESTART)/);
});

async function markerFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "x904-vmsc-marker-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, markerPath: join(directory, "vmsc-auto-prod.json") };
}

const markerValue = (users = 110, logs = 15768, ack = new Date(now).toISOString()) => ({
  users,
  logs,
  last_ack_utc: ack,
});

test("missing and corrupt markers recover to a full authenticated refresh", async t => {
  const { markerPath } = await markerFixture(t);
  const missing = await readVmscMarker(markerPath);
  assert.deepEqual(missing, { previous: null, recovered: false, reason: "missing" });
  await writeFile(markerPath, "{partial-json", "utf8");
  const corrupt = await readVmscMarker(markerPath);
  assert.deepEqual(corrupt, { previous: null, recovered: true, reason: "invalid_json" });
  assert.equal(shouldUpload(corrupt.previous, 110, 15768, now), true);
});

test("invalid ACK timestamp preserves valid counts but forces a full refresh", async t => {
  const { markerPath } = await markerFixture(t);
  await writeFile(markerPath, JSON.stringify({ users: 110, logs: 15768, last_ack_utc: "not-a-date" }), "utf8");
  const state = await readVmscMarker(markerPath);
  assert.deepEqual(state, {
    previous: { users: 110, logs: 15768, last_ack_utc: null },
    recovered: true,
    reason: "invalid_ack",
  });
  assert.equal(shouldUpload(state.previous, 110, 15768, now), true);
});

test("legacy Windows PowerShell 5.1 UTF-16LE marker remains readable during cutover", async t => {
  const { markerPath } = await markerFixture(t);
  const legacy = markerValue(110, 15768, "2026-12-10T10:00:00.0000000+00:00");
  const encoded = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(legacy), "utf16le")]);
  await writeFile(markerPath, encoded);
  const state = await readVmscMarker(markerPath);
  assert.deepEqual(state, { previous: legacy, recovered: false, reason: "ok" });
});

test("future ACK timestamp is preserved for the freshness helper to fail closed", async t => {
  const { markerPath } = await markerFixture(t);
  const future = new Date(now + 60000).toISOString();
  await writeFile(markerPath, JSON.stringify(markerValue(110, 15768, future)), "utf8");
  const state = await readVmscMarker(markerPath);
  assert.equal(state.previous.last_ack_utc, future);
  assert.equal(shouldUpload(state.previous, 110, 15768, now), true);
});

test("atomic marker write creates and replaces complete JSON without temporary leftovers", async t => {
  const { directory, markerPath } = await markerFixture(t);
  const first = markerValue(110, 15768);
  const second = markerValue(111, 15769, new Date(now + 1000).toISOString());
  await writeVmscMarkerAtomic(markerPath, first);
  assert.deepEqual(JSON.parse(await readFile(markerPath, "utf8")), first);
  await writeVmscMarkerAtomic(markerPath, second);
  assert.deepEqual(JSON.parse(await readFile(markerPath, "utf8")), second);
  assert.deepEqual(await readdir(directory), ["vmsc-auto-prod.json"]);
});

test("failed atomic replacement preserves the destination and removes its temporary file", async t => {
  const { directory, markerPath } = await markerFixture(t);
  await mkdir(markerPath);
  await assert.rejects(writeVmscMarkerAtomic(markerPath, markerValue()), /MARKER_WRITE_FAILED/);
  assert.deepEqual(await readdir(directory), ["vmsc-auto-prod.json"]);
  assert.deepEqual(await readdir(markerPath), []);
});

test("marker CLI entry detection handles relative paths and Windows case-insensitive paths", () => {
  const markerModuleUrl = new URL("./x904-vmsc-marker.mjs", import.meta.url).href;
  const modulePath = fileURLToPath(new URL("./x904-vmsc-marker.mjs", import.meta.url));
  assert.equal(isVmscMarkerCliEntry(markerModuleUrl, modulePath, process.platform), true);
  assert.equal(isVmscMarkerCliEntry(markerModuleUrl, modulePath.toUpperCase(), "win32"), true);
  assert.equal(isVmscMarkerCliEntry(markerModuleUrl, modulePath + ".other", process.platform), false);
});

test("marker CLI works when invoked using a relative path", async t => {
  const { markerPath } = await markerFixture(t);
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const written = spawnSync(process.execPath, ["scripts/x904-vmsc-marker.mjs", "write", markerPath], {
    cwd: repoRoot,
    input: JSON.stringify(markerValue(112, 15770)),
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, /MARKER_WRITE_OK/);
  const read = spawnSync(process.execPath, ["scripts/x904-vmsc-marker.mjs", "read", markerPath], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).previous, markerValue(112, 15770));
});

test("PowerShell 5.1 validates structured sync results and rejects mismatched durable ACK counts", {
  skip: process.platform !== "win32",
}, () => {
  const modulePath = fileURLToPath(new URL("./x904-vmsc-result-contract.psm1", import.meta.url)).replace(/'/g, "''");
  const script = [
    "$ErrorActionPreference='Stop'",
    "Import-Module '" + modulePath + "' -Force",
    "$acked='{\"schemaVersion\":1,\"status\":\"ACKED\",\"readAuthenticated\":true,\"deviceUserCount\":110,\"deviceLogCount\":15768,\"durableDatabaseAck\":true,\"storedUsers\":110,\"storedLogs\":15768,\"snapshotId\":\"fixture-1\"}'",
    "$a=ConvertFrom-X904VmscSyncResult -Json $acked",
    "if($a.status -ne 'ACKED' -or $a.storedLogs -ne 15768){throw 'ACKED_RESULT_NOT_ACCEPTED'}",
    "$dryRun='{\"schemaVersion\":1,\"status\":\"DRY_RUN\",\"readAuthenticated\":true,\"deviceUserCount\":110,\"deviceLogCount\":15768,\"durableDatabaseAck\":false,\"storedUsers\":null,\"storedLogs\":null,\"snapshotId\":null}'",
    "$d=ConvertFrom-X904VmscSyncResult -Json $dryRun",
    "if($d.status -ne 'DRY_RUN'){throw 'DRY_RUN_RESULT_NOT_ACCEPTED'}",
    "$badDryRun='{\"schemaVersion\":1,\"status\":\"DRY_RUN\",\"readAuthenticated\":true,\"deviceUserCount\":110,\"deviceLogCount\":15768,\"durableDatabaseAck\":false,\"storedUsers\":110,\"storedLogs\":null,\"snapshotId\":null}'",
    "try { ConvertFrom-X904VmscSyncResult -Json $badDryRun | Out-Null; throw 'DRY_RUN_RECEIPT_WAS_ACCEPTED' } catch { if($_.Exception.Message -ne 'SYNC_RESULT_DRY_RUN_HAS_STORED_RECEIPT'){throw} }",
    "$fresh='{\"schemaVersion\":1,\"status\":\"UP_TO_DATE\",\"readAuthenticated\":true,\"deviceUserCount\":110,\"deviceLogCount\":15768,\"durableDatabaseAck\":false,\"storedUsers\":null,\"storedLogs\":null,\"snapshotId\":null}'",
    "$f=ConvertFrom-X904VmscSyncResult -Json $fresh",
    "if($f.status -ne 'UP_TO_DATE'){throw 'UP_TO_DATE_RESULT_NOT_ACCEPTED'}",
    "$missingFresh='{\"schemaVersion\":1,\"status\":\"UP_TO_DATE\",\"readAuthenticated\":true,\"deviceUserCount\":110,\"deviceLogCount\":15768,\"durableDatabaseAck\":false}'",
    "try { ConvertFrom-X904VmscSyncResult -Json $missingFresh | Out-Null; throw 'UP_TO_DATE_MISSING_FIELDS_WERE_ACCEPTED' } catch { if($_.Exception.Message -ne 'SYNC_RESULT_UP_TO_DATE_RECEIPT_FIELDS_MISSING'){throw} }",
    "$failure='{\"schemaVersion\":1,\"status\":\"ERROR\",\"stage\":\"logs\",\"code\":\"LOG_TRANSFER_INCOMPLETE\"}'",
    "$e=ConvertFrom-X904VmscSyncResult -Json $failure",
    "if($e.status -ne 'ERROR' -or $e.code -ne 'LOG_TRANSFER_INCOMPLETE'){throw 'ERROR_RESULT_NOT_ACCEPTED'}",
    "$bad='{\"schemaVersion\":1,\"status\":\"ACKED\",\"readAuthenticated\":true,\"deviceUserCount\":110,\"deviceLogCount\":15768,\"durableDatabaseAck\":true,\"storedUsers\":110,\"storedLogs\":15767,\"snapshotId\":\"fixture-1\"}'",
    "try { ConvertFrom-X904VmscSyncResult -Json $bad | Out-Null; throw 'MISMATCH_WAS_ACCEPTED' } catch { if($_.Exception.Message -ne 'SYNC_RESULT_ACK_COUNT_MISMATCH'){throw} }",
    "Write-Output 'POWERSHELL_STRUCTURED_RESULT_CONTRACT_PASS'",
  ].join("\r\n");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /POWERSHELL_STRUCTURED_RESULT_CONTRACT_PASS/);
});

test("PowerShell wrapper executes a mocked uploader, retries structured errors and advances only a durable ACK", {
  skip: process.platform !== "win32",
}, async t => {
  async function makeFixture(scenario) {
    const root = await mkdtemp(join(tmpdir(), "x904-vmsc-wrapper-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const migration = join(root, "migration");
    await mkdir(migration, { recursive: true });
    await mkdir(join(root, "logs"), { recursive: true });
    await mkdir(join(root, "state"), { recursive: true });
    await writeFile(join(root, ".x904-vmsc-fixture"), "X904_VMSC_FIXTURE_ONLY\n", "utf8");
    await writeFile(join(root, ".env"), [
      "X904_SEND_ENABLED=false",
      "X904_DEVICE_IP=127.0.0.1",
      "X904_DEVICE_COMM_KEY=1",
    ].join("\n") + "\n", "utf8");
    await writeFile(join(migration, "vmsc-lan-ingest-user.key"),
      "fixture-ingest-key-with-more-than-thirty-two-characters", "utf8");
    await writeFile(
      join(migration, "x904-vmsc-marker.mjs"),
      await readFile(new URL("./x904-vmsc-marker.mjs", import.meta.url)),
    );
    await writeFile(
      join(migration, "x904-vmsc-result-contract.psm1"),
      await readFile(new URL("./x904-vmsc-result-contract.psm1", import.meta.url)),
    );

    const fakeUploader = [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
      'let input = "";',
      'for await (const chunk of process.stdin) input += chunk;',
      'const config = JSON.parse(input.trim());',
      'const valid = config.target === "PROD" && config.deviceIp === "127.0.0.1" &&',
      '  typeof config.commKey === "string" && config.ingestKey.length >= 32 &&',
      '  process.argv.includes("--auto") && process.argv.includes("--json");',
      'const emit = value => process.stdout.write(JSON.stringify({ schemaVersion: 1, ...value }) + "\\n");',
      'if (!valid) { emit({ status: "ERROR", stage: "configuration", code: "INVALID_FIXTURE_CONFIG" }); process.exitCode = 1; }',
      'else {',
      '  const scenario = process.env.X904_FIXTURE_SCENARIO;',
      '  let count = 0;',
      '  if (process.env.X904_FIXTURE_COUNTER) {',
      '    const file = process.env.X904_FIXTURE_COUNTER;',
      '    count = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;',
      '    count += 1;',
      '    writeFileSync(file, String(count));',
      '  }',
      '  if (scenario === "stderr_diagnostic") {',
      '    console.error("FIXTURE_STDERR_DIAGNOSTIC=present");',
      '    emit({ status: "ACKED", readAuthenticated: true, deviceUserCount: 110, deviceLogCount: 15768, durableDatabaseAck: true, storedUsers: 110, storedLogs: 15768, snapshotId: "fixture-snapshot-1" });',
      '  } else if (scenario === "stale_ack_empty" || scenario === "stale_ack_multiple") {',
      '    if (count === 1) {',
      '      emit({ status: "ACKED", readAuthenticated: true, deviceUserCount: 110, deviceLogCount: 15768, durableDatabaseAck: true, storedUsers: 110, storedLogs: 15768, snapshotId: "fixture-stale-ack" });',
      '      process.exitCode = 1;',
      '    } else if (scenario === "stale_ack_multiple") {',
      '      console.log("unexpected stdout");',
      '      console.log("another unexpected line");',
      '    }',
      '  } else if (scenario === "retry" && count === 1) {',
      '    emit({ status: "ERROR", stage: "logs", code: "DEVICE_READ_TIMEOUT" });',
      '    process.exitCode = 1;',
      '  } else if (scenario === "up_to_date") {',
      '    emit({ status: "UP_TO_DATE", readAuthenticated: true, deviceUserCount: 110, deviceLogCount: 15768, durableDatabaseAck: false, storedUsers: null, storedLogs: null, snapshotId: null });',
      '  } else {',
      '    emit({ status: "ACKED", readAuthenticated: true, deviceUserCount: 110, deviceLogCount: 15768, durableDatabaseAck: true, storedUsers: 110, storedLogs: scenario === "bad_ack" ? 15767 : 15768, snapshotId: "fixture-snapshot-1" });',
      '  }',
      '}',
    ].join("\n");
    await writeFile(join(migration, "x904-almano-prod-sync.mjs"), fakeUploader, "utf8");
    return root;
  }

  const wrapper = fileURLToPath(new URL("./run-vmsc-auto-prod.ps1", import.meta.url));
  const run = (root, scenario, counterPath) => spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-File", wrapper,
    "-GatewayRoot", root,
    "-FixtureMode",
    "-FixtureNodeExecutable", process.execPath,
  ], {
    encoding: "utf8",
    timeout: 20000,
    env: {
      ...process.env,
      X904_FIXTURE_SCENARIO: scenario,
      X904_FIXTURE_COUNTER: counterPath || "",
    },
  });

  const retryRoot = await makeFixture("retry");
  const retryCounter = join(retryRoot, "retry-count.txt");
  const retry = run(retryRoot, "retry", retryCounter);
  assert.equal(retry.status, 0, retry.stderr || retry.stdout);
  assert.equal(await readFile(retryCounter, "utf8"), "2");
  const ackedMarker = await readVmscMarker(join(retryRoot, "state", "vmsc-auto-prod.json"));
  assert.equal(ackedMarker.previous.users, 110);
  assert.equal(ackedMarker.previous.logs, 15768);
  assert.ok(ackedMarker.previous.last_ack_utc);
  const retryLog = await readFile(join(retryRoot, "logs", "vmsc-auto-prod.log"), "utf8");
  assert.match(retryLog, /DEVICE_RETRY attempt=1 code=DEVICE_READ_TIMEOUT/);
  assert.match(retryLog, /DURABLE_ACK_PASS users=110 logs=15768/);

  const diagnosticRoot = await makeFixture("stderr_diagnostic");
  const diagnostic = run(diagnosticRoot, "stderr_diagnostic", join(diagnosticRoot, "diagnostic-count.txt"));
  assert.equal(diagnostic.status, 0, diagnostic.stderr || diagnostic.stdout);
  assert.doesNotMatch(diagnostic.stdout, /FIXTURE_STDERR_DIAGNOSTIC/);
  const diagnosticMarker = await readVmscMarker(join(diagnosticRoot, "state", "vmsc-auto-prod.json"));
  assert.equal(diagnosticMarker.previous.users, 110);
  assert.equal(diagnosticMarker.previous.logs, 15768);
  assert.ok(diagnosticMarker.previous.last_ack_utc);

  for (const scenario of ["stale_ack_empty", "stale_ack_multiple"]) {
    const staleRoot = await makeFixture(scenario);
    const staleMarker = join(staleRoot, "state", "vmsc-auto-prod.json");
    const staleCounter = join(staleRoot, "counter.txt");
    await writeVmscMarkerAtomic(staleMarker, markerValue(110, 15768));
    const staleBefore = await readFile(staleMarker);
    const stale = run(staleRoot, scenario, staleCounter);
    assert.notEqual(stale.status, 0, "an ACK from a failed attempt must not be reused: " + scenario);
    assert.equal(await readFile(staleCounter, "utf8"), "3");
    assert.deepEqual(await readFile(staleMarker), staleBefore);
    const staleLog = await readFile(join(staleRoot, "logs", "vmsc-auto-prod.log"), "utf8");
    assert.match(staleLog, /FAILED reason=SYNC_RESULT_INVALID/);
    assert.doesNotMatch(staleLog, /DURABLE_ACK_PASS/);
  }

  const currentRoot = await makeFixture("up_to_date");
  const currentMarkerPath = join(currentRoot, "state", "vmsc-auto-prod.json");
  await writeVmscMarkerAtomic(currentMarkerPath, markerValue(110, 15768));
  const markerBefore = await readFile(currentMarkerPath);
  const current = run(currentRoot, "up_to_date", join(currentRoot, "counter.txt"));
  assert.equal(current.status, 0, current.stderr || current.stdout);
  assert.deepEqual(await readFile(currentMarkerPath), markerBefore);
  assert.match(await readFile(join(currentRoot, "logs", "vmsc-auto-prod.log"), "utf8"), /UP_TO_DATE users=110 logs=15768/);

  const badRoot = await makeFixture("bad_ack");
  const badMarkerPath = join(badRoot, "state", "vmsc-auto-prod.json");
  await writeVmscMarkerAtomic(badMarkerPath, markerValue(110, 15768));
  const badBefore = await readFile(badMarkerPath);
  const bad = run(badRoot, "bad_ack", join(badRoot, "counter.txt"));
  assert.notEqual(bad.status, 0);
  assert.deepEqual(await readFile(badMarkerPath), badBefore);
  assert.match(await readFile(join(badRoot, "logs", "vmsc-auto-prod.log"), "utf8"), /FAILED reason=SYNC_RESULT_INVALID/);

  const guardRoot = await makeFixture("up_to_date");
  await writeFile(join(guardRoot, ".env"), "X904_SEND_ENABLED=false\nX904_DEVICE_IP=192.168.100.185\nX904_DEVICE_COMM_KEY=1\n", "utf8");
  const guard = run(guardRoot, "up_to_date", join(guardRoot, "guard-count.txt"));
  assert.notEqual(guard.status, 0);
  assert.match(await readFile(join(guardRoot, "logs", "vmsc-auto-prod.log"), "utf8"), /FAILED reason=FIXTURE_DEVICE_IP_MUST_BE_LOOPBACK/);
});

test("release preflight validates a read-only fixture by file hashes and helper absence", {
  skip: process.platform !== "win32",
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "x904-vmsc-preflight-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const migration = join(root, "migration");
  await mkdir(migration, { recursive: true });
  const uploader = "fixture-uploader-baseline-v1\n";
  const wrapper = "fixture-wrapper-baseline-v1\n";
  await writeFile(join(migration, "x904-almano-prod-sync.mjs"), uploader, "utf8");
  await writeFile(join(migration, "run-vmsc-auto-prod.ps1"), wrapper, "utf8");
  await writeFile(join(root, ".env"), "X904_SEND_ENABLED=false\n", "utf8");
  const uploaderHash = createHash("sha256").update(uploader).digest("hex").toUpperCase();
  const wrapperHash = createHash("sha256").update(wrapper).digest("hex").toUpperCase();
  const preflight = fileURLToPath(new URL("./check-x904-vmsc-release-preflight.ps1", import.meta.url));
  const args = [
    "-NoProfile",
    "-NonInteractive",
    "-File",
    preflight,
    "-GatewayRoot",
    root,
    "-ExpectedUploaderSha256",
    uploaderHash,
    "-ExpectedWrapperSha256",
    wrapperHash,
    "-FixtureMode",
  ];
  const pass = spawnSync("powershell.exe", args, { encoding: "utf8", timeout: 15000 });
  assert.equal(pass.status, 0, pass.stderr || pass.stdout);
  assert.equal(JSON.parse(pass.stdout).release_preflight, "PASS_BASELINE_ONLY");

  await writeFile(join(migration, "x904-vmsc-result-contract.psm1"), "unexpected staged helper\n", "utf8");
  const noGo = spawnSync("powershell.exe", args, { encoding: "utf8", timeout: 15000 });
  assert.equal(noGo.status, 2, noGo.stderr || noGo.stdout);
  const result = JSON.parse(noGo.stdout);
  assert.equal(result.release_preflight, "NO_GO");
  assert.equal(result.checks.result_contract_helper_absent, false);
  await rm(join(migration, "x904-vmsc-result-contract.psm1"), { force: true });
  await writeFile(join(migration, "x904-vmsc-device-auth.mjs"), "unexpected staged helper\n", "utf8");
  const authNoGo = spawnSync("powershell.exe", args, { encoding: "utf8", timeout: 15000 });
  assert.equal(authNoGo.status, 2, authNoGo.stderr || authNoGo.stdout);
  assert.equal(JSON.parse(authNoGo.stdout).checks.device_auth_helper_absent, false);
});
