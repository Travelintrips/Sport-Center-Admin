import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { LAN_REFRESH_INTERVAL_MS, shouldUploadAuthenticatedSnapshot as shouldUpload } from "./x904-vmsc-lan-freshness.mjs";
import { mkdtemp, readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readVmscMarker, writeVmscMarkerAtomic } from "./x904-vmsc-marker.mjs";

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
  assert.match(src,/\$markerHelper read \$marker/);
  assert.match(src,/\$markerHelper write \$marker/);
  assert.match(src,/MARKER_RECOVERED/);
  assert.match(src,/MARKER_WRITE_FAILED/);
  assert.match(src,/SKIPPED_MUTEX/);
  assert.match(src,/markerReadOutput/);
  assert.match(src,/markerWriteOutput/);
  assert.match(src,/MARKER_WRITE_OK/);
  assert.doesNotMatch(src,/Set-Content\s+\$marker/);
  assert.doesNotMatch(src,/clearAttendance|setUser|restartDevice|CMD_DISABLEDEVICE/i);
});
test("release preflight is read-only, pins task/file hashes, and rejects unsafe state",()=>{
  const src=readFileSync(new URL("./check-x904-vmsc-release-preflight.ps1",import.meta.url),"utf8");
  assert.match(src,/Get-FileHash/);
  assert.match(src,/Get-ScheduledTask/);
  assert.match(src,/X904_SEND_ENABLED=false/);
  assert.match(src,/helper_absent/);
  assert.match(src,/marker_helper_absent/);
  assert.match(src,/task_action_pinned/);
  assert.match(src,/PASS_BASELINE_ONLY/);
  assert.match(src,/NO_GO/);
  assert.doesNotMatch(src,/\b(?:Set-ScheduledTask|Start-ScheduledTask|Stop-ScheduledTask|Set-Content|Remove-Item|Copy-Item|Restart-Service|Set-ItemProperty)\b/i);
});
async function markerFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "x904-vmsc-marker-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, markerPath: join(directory, "vmsc-auto-prod.json") };
}
const markerValue = (users=110,logs=15768,ack=new Date(now).toISOString()) =>
  ({users,logs,last_ack_utc:ack});

test("missing or corrupt marker recovers to a full authenticated refresh",async(t)=>{
  const {markerPath}=await markerFixture(t);
  const missing=await readVmscMarker(markerPath);
  assert.deepEqual(missing,{previous:null,recovered:false,reason:"missing"});
  await writeFile(markerPath,"{partial-json", "utf8");
  const corrupt=await readVmscMarker(markerPath);
  assert.deepEqual(corrupt,{previous:null,recovered:true,reason:"invalid_json"});
  assert.equal(shouldUpload(corrupt.previous,110,15768,now),true);
});

test("invalid ACK timestamp preserves valid counts but forces a full refresh",async(t)=>{
  const {markerPath}=await markerFixture(t);
  await writeFile(markerPath,JSON.stringify({users:110,logs:15768,last_ack_utc:"not-a-date"}),"utf8");
  const state=await readVmscMarker(markerPath);
  assert.deepEqual(state,{previous:{users:110,logs:15768,last_ack_utc:null},recovered:true,reason:"invalid_ack"});
  assert.equal(shouldUpload(state.previous,110,15768,now),true);
});

test("legacy Windows PowerShell 5.1 UTF-16LE marker remains readable during cutover",async(t)=>{
  const {markerPath}=await markerFixture(t);
  const legacy=markerValue(110,15768,"2026-12-10T10:00:00.0000000+00:00");
  const encoded=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(JSON.stringify(legacy),"utf16le")]);
  await writeFile(markerPath,encoded);
  const state=await readVmscMarker(markerPath);
  assert.deepEqual(state,{previous:legacy,recovered:false,reason:"ok"});
});
test("future ACK timestamp is preserved for the freshness helper to fail closed",async(t)=>{
  const {markerPath}=await markerFixture(t);
  const future=new Date(now+60000).toISOString();
  await writeFile(markerPath,JSON.stringify(markerValue(110,15768,future)),"utf8");
  const state=await readVmscMarker(markerPath);
  assert.equal(state.previous.last_ack_utc,future);
  assert.equal(shouldUpload(state.previous,110,15768,now),true);
});

test("atomic marker write creates and replaces a complete JSON file without temp leftovers",async(t)=>{
  const {directory,markerPath}=await markerFixture(t);
  const first=markerValue(110,15768);
  const second=markerValue(111,15769,new Date(now+1000).toISOString());
  await writeVmscMarkerAtomic(markerPath,first);
  assert.deepEqual(JSON.parse(await readFile(markerPath,"utf8")),first);
  await writeVmscMarkerAtomic(markerPath,second);
  assert.deepEqual(JSON.parse(await readFile(markerPath,"utf8")),second);
  assert.deepEqual(await readdir(directory),["vmsc-auto-prod.json"]);
});

test("failed atomic replacement preserves the destination and cleans its temporary file",async(t)=>{
  const {directory,markerPath}=await markerFixture(t);
  await mkdir(markerPath);
  await assert.rejects(
    writeVmscMarkerAtomic(markerPath,markerValue()),
    /MARKER_WRITE_FAILED/,
  );
  assert.deepEqual(await readdir(directory),["vmsc-auto-prod.json"]);
  assert.deepEqual(await readdir(markerPath),[]);
});

test("marker CLI exposes the exact read/write contract used by the PowerShell wrapper",async(t)=>{
  const {markerPath}=await markerFixture(t);
  const modulePath=fileURLToPath(new URL("./x904-vmsc-marker.mjs",import.meta.url));
  const missing=spawnSync(process.execPath,[modulePath,"read",markerPath],{encoding:"utf8"});
  assert.equal(missing.status,0,missing.stderr);
  assert.deepEqual(JSON.parse(missing.stdout),{previous:null,recovered:false,reason:"missing"});
  const value=markerValue(112,15770);
  const written=spawnSync(process.execPath,[modulePath,"write",markerPath],{
    input:JSON.stringify(value),encoding:"utf8",
  });
  assert.equal(written.status,0,written.stderr);
  assert.match(written.stdout,/MARKER_WRITE_OK/);
  const read=spawnSync(process.execPath,[modulePath,"read",markerPath],{encoding:"utf8"});
  assert.equal(read.status,0,read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).previous,value);
  const invalidWrite=spawnSync(process.execPath,[modulePath,"write",markerPath],{
    input:"{broken-json",encoding:"utf8",
  });
  assert.notEqual(invalidWrite.status,0);
  assert.match(invalidWrite.stderr,/MARKER_WRITE_FAILED:INVALID_JSON/);  const utf16Value=markerValue(114,15772,new Date(now+2000).toISOString());
  for(const input of [
    Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(JSON.stringify(utf16Value),"utf16le")]),
    Buffer.from(JSON.stringify(utf16Value),"utf16le"),
  ]){
    const utf16Write=spawnSync(process.execPath,[modulePath,"write",markerPath],{input,encoding:"utf8"});
    assert.equal(utf16Write.status,0,utf16Write.stderr);
    const utf16Read=spawnSync(process.execPath,[modulePath,"read",markerPath],{encoding:"utf8"});
    assert.equal(utf16Read.status,0,utf16Read.stderr);
    assert.deepEqual(JSON.parse(utf16Read.stdout).previous,utf16Value);
  }
});
test("legacy Windows PowerShell 5.1 UTF-16LE future ACK remains fail-closed",async(t)=>{
  const {markerPath}=await markerFixture(t);
  const future=new Date(now+60000).toISOString();
  const legacy=markerValue(110,15768,future);
  const encoded=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(JSON.stringify(legacy),"utf16le")]);
  await writeFile(markerPath,encoded);
  const state=await readVmscMarker(markerPath);
  assert.equal(state.previous.last_ack_utc,future);
  assert.equal(shouldUpload(state.previous,110,15768,now),true);
});

test("marker helper read/write contract works through Windows PowerShell 5.1 pipelines",{
  skip:process.platform!=="win32",
},async(t)=>{
  const {markerPath}=await markerFixture(t);
  const modulePath=fileURLToPath(new URL("./x904-vmsc-marker.mjs",import.meta.url)).replace(/'/g,"''");
  const nodePath=process.execPath.replace(/'/g,"''");
  const target=markerPath.replace(/'/g,"''");
  const script=[
    "$ErrorActionPreference='Continue'",
    "$helper='"+modulePath+"'",
    "$node='"+nodePath+"'",
    "$marker='"+target+"'",
    "$payload=@{users=113;logs=15771;last_ack_utc='2026-12-12T12:00:00.000Z'}|ConvertTo-Json -Compress",
    "$written=@($payload | & $node $helper write $marker 2>&1)",
    "$writeExit=$LASTEXITCODE",
    "if($writeExit -ne 0 -or $written.Count -ne 1 -or [string]$written[0] -cne 'MARKER_WRITE_OK'){throw ('PS_WRITE_CONTRACT_FAILED exit='+$writeExit+' output='+($written -join '|'))}",
    "$read=@(& $node $helper read $marker 2>&1)",
    "if($LASTEXITCODE -ne 0 -or $read.Count -ne 1){throw 'PS_READ_CONTRACT_FAILED'}",
    "$state=[string]$read[0]|ConvertFrom-Json -ErrorAction Stop",
    "if($state.previous.users -ne 113 -or $state.previous.logs -ne 15771 -or $state.recovered){throw 'PS_READBACK_MISMATCH'}",
    "Write-Output 'POWERSHELL_MARKER_CONTRACT_PASS'",
  ].join("\r\n");
  const result=spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],{
    encoding:"utf8",timeout:15000,
  });
  assert.equal(result.status,0,result.stderr||result.stdout);
  assert.match(result.stdout,/POWERSHELL_MARKER_CONTRACT_PASS/);
});
