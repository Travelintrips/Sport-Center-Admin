import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { LAN_REFRESH_INTERVAL_MS, shouldUploadAuthenticatedSnapshot as shouldUpload } from "./x904-vmsc-lan-freshness.mjs";

const now = Date.parse("2026-12-10T10:00:00.000Z");
const previous = (mins,users=110,logs=15768) => ({users,logs,last_ack_utc:new Date(now-mins*60000).toISOString()});
test("refresh in one hour, below the 90-minute attested scan LAN TTL",()=>{
  assert.equal(LAN_REFRESH_INTERVAL_MS,3600000);
  assert.equal(shouldUpload(previous(59),110,15768,now),false);
  assert.equal(shouldUpload(previous(60),110,15768,now),true);
  assert.equal(shouldUpload(previous(90),110,15768,now),true);
  assert.equal(shouldUpload(previous(1440),110,15768,now),true);
});
test("avoid duplicate full uploads every minute when data are unchanged",()=>{
  for(let minute=0;minute<60;minute++) assert.equal(shouldUpload(previous(minute),110,15768,now),false);
});
test("new attendance or changed inventory forces immediate durable snapshot",()=>{
  assert.equal(shouldUpload(previous(1),110,15769,now),true);
  assert.equal(shouldUpload(previous(1),111,15768,now),true);
});
test("no persisted ACK, invalid ACK, or future clock must fail closed and upload",()=>{
  for(const marker of [null,undefined,{}, {users:110,logs:15768,last_ack_utc:"bad"},previous(-1)]) {
    assert.equal(shouldUpload(marker,110,15768,now),true);
  }
});
test("invalid device data are not accepted",()=>{
  for(const args of [[-1,15768],[110,-1],[110,NaN],[2.3,15768]]) {
    assert.throws(()=>shouldUpload(previous(1),...args,now),/INVALID_DEVICE_COUNTS_OR_CLOCK/);
  }
});
test("deployed VMSC source uses a durable ACK gate, never weak heartbeat-as-proof",()=>{
  const script=readFileSync(new URL("./x904-vmsc-prod-sync.mjs",import.meta.url),"utf8");
  assert.match(script,/shouldUploadAuthenticatedSnapshot/);
  assert.match(script,/read_authenticated=true/);
  assert.match(script,/durable_database_ack=/);
  assert.match(script,/sendSnapshot/);
  assert.doesNotMatch(script,/86400000|last_ack_utc\)\s*<\s*86400000/);
  assert.doesNotMatch(script,/setUser|clearAttendance|restartDevice|CMD_DISABLEDEVICE/);
});
test("existing wrapper requires complete durable receipt before advancing ACK marker",()=>{
  const script=readFileSync(new URL("./x904-almano-prod-autosync.ps1",import.meta.url),"utf8");
  assert.match(script,/durable_database_ack=true/);
  assert.match(script,/DURABLE_ACK_PASS/);
  assert.match(script,/\$age\s+-lt\s+1\b/);
  assert.doesNotMatch(script,/\$age\s+-lt\s+24\b/);
});

test("signed scan reader enforces matching durable LAN snapshot and 90m deadline",()=>{
  const src=readFileSync(new URL("../artifacts/api-server/src/routes/gymX904Attested.ts",import.meta.url),"utf8");
  assert.match(src,/l\.last_seen_snapshot=s\.last_snapshot_id/);
  assert.match(src,/s\.last_complete_at>now\(\)-interval '90 minutes'/);
  assert.match(src,/X904_LAN_SNAPSHOT_NOT_MATCHED/);
  assert.doesNotMatch(src,/last_seen_snapshot\s*=\s*hb\.last_seen/);
});
test("production VMSC wrapper advances marker only on real completed ACK and matching user/log counts",()=>{
  const src=readFileSync(new URL("./run-vmsc-auto-prod.ps1",import.meta.url),"utf8");
  assert.match(src,/durable_database_ack=true/);
  assert.match(src,/stored_users=/);
  assert.match(src,/stored_logs=/);
  assert.match(src,/UP_TO_DATE/);
  assert.match(src,/DURABLE_ACK_PASS/);
  assert.match(src,/SAFETY_FLAG_NOT_FALSE/);
  assert.match(src,/Global\\X904_VMSC_PRIMARY_SYNC/);
  assert.doesNotMatch(src,/clearAttendance|setUser|restartDevice|CMD_DISABLEDEVICE/i);
});
test("release preflight is read-only, pins task/file hashes, and rejects unsafe state",()=>{
  const src=readFileSync(new URL("./check-x904-vmsc-release-preflight.ps1",import.meta.url),"utf8");
  assert.match(src,/Get-FileHash/);
  assert.match(src,/Get-ScheduledTask/);
  assert.match(src,/X904_SEND_ENABLED=false/);
  assert.match(src,/helper_absent/);
  assert.match(src,/task_action_pinned/);
  assert.match(src,/PASS_BASELINE_ONLY/);
  assert.match(src,/NO_GO/);
  assert.doesNotMatch(src,/\b(?:Set-ScheduledTask|Start-ScheduledTask|Stop-ScheduledTask|Set-Content|Remove-Item|Copy-Item|Restart-Service|Set-ItemProperty)\b/i);
});