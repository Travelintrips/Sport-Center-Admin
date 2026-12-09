import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { isIPv4 } from "node:net";

function privateIPv4(address) {
  if (!isIPv4(address)) return false;
  const [a,b] = address.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
function containerServerAddresses(document, { containerId, publishedPort, githubActions }) {
  assert.equal(githubActions, "true", "Container mode requires GITHUB_ACTIONS=true");
  assert.match(containerId, /^[a-f0-9]{64}$/, "Use the exact full GitHub Actions service container ID");
  assert(Array.isArray(document) && document.length === 1, "Inspect exactly one service container");
  const inspected = document[0];
  assert.equal(inspected?.Id, containerId, "Docker returned a different container");
  assert.equal(inspected?.State?.Running, true, "PostgreSQL service container must be running");
  assert.equal(inspected?.Config?.Image, "postgres:16-alpine", "Unexpected CI PostgreSQL service image");
  const bindings = inspected?.NetworkSettings?.Ports?.["5432/tcp"];
  assert(Array.isArray(bindings) && bindings.length > 0, "PostgreSQL container port 5432 must be published");
  const localBindings = new Set(["127.0.0.1", "0.0.0.0", "::1", "::"]);
  for (const binding of bindings) {
    assert.equal(binding?.HostPort, String(Number(publishedPort)), "Published service port differs from the forced client port");
    assert(localBindings.has(binding?.HostIp), "Service port binding must be loopback or wildcard");
  }
  assert(bindings.some(b => b.HostIp === "127.0.0.1" || b.HostIp === "0.0.0.0"),
    "The forced IPv4 loopback client needs an IPv4 service port binding");
  const networks = inspected?.NetworkSettings?.Networks;
  assert(networks && typeof networks === "object" && !Array.isArray(networks),
    "Docker must supply the service container network metadata");
  const addresses = Object.values(networks).map(network => network?.IPAddress);
  assert(addresses.length > 0 && addresses.every(address => typeof address === "string" && privateIPv4(address)),
    "Every service network must report a private IPv4 address; public and link-local addresses are rejected");
  // A private address alone is insufficient: only addresses of this inspected
  // service container may match the database server's reported address.
  return new Set(addresses);
}
function testContainerMetadataGuard() {
  const id = "a".repeat(64);
  const input = {
    containerId:id, publishedPort:"55492", githubActions:"true",
  };
  const valid = [{
    Id:id, State:{Running:true}, Config:{Image:"postgres:16-alpine"},
    NetworkSettings:{
      Ports:{"5432/tcp":[{HostIp:"0.0.0.0",HostPort:"55492"},{HostIp:"::",HostPort:"55492"}]},
      Networks:{isolated:{IPAddress:"172.18.0.2"}},
    },
  }];
  assert.deepEqual([...containerServerAddresses(valid,input)],["172.18.0.2"]);
  assert.equal(containerServerAddresses(valid,input).has("172.18.0.3"),false);
  assert.throws(()=>containerServerAddresses(valid,{...input,githubActions:undefined}));
  assert.throws(()=>containerServerAddresses(valid,{...input,containerId:id.slice(0,12)}));
  function rejects(mutate) {
    const changed=structuredClone(valid);
    mutate(changed[0]);
    assert.throws(()=>containerServerAddresses(changed,input));
  }
  rejects(v=>{v.Id="b".repeat(64)});
  rejects(v=>{v.State.Running=false});
  rejects(v=>{v.Config.Image="postgres:17-alpine"});
  rejects(v=>{v.NetworkSettings.Ports["5432/tcp"][0].HostPort="5432"});
  rejects(v=>{v.NetworkSettings.Ports["5432/tcp"][0].HostIp="192.168.1.20"});
  rejects(v=>{v.NetworkSettings.Networks.isolated.IPAddress="8.8.8.8"});
  rejects(v=>{v.NetworkSettings.Networks.isolated.IPAddress="169.254.169.254"});
}
testContainerMetadataGuard();
if (process.argv.includes("--guard-self-test")) {
  console.log("PASS exact-container isolation guard: valid metadata and rejection cases");
  process.exit(0);
}

// This runner always connects through loopback to one disposable, named database.
// CI can attest the exact local service container instead of assuming that its
// internal PostgreSQL address equals the host-side loopback connection address.
// It never creates roles, loads production data, or contacts a physical device.
const psql = process.env.X904_TEST_PSQL;
assert(psql, "Set X904_TEST_PSQL to the isolated PostgreSQL client");
const port = process.env.X904_TEST_PORT || "55492";
assert.match(port, /^[0-9]{1,5}$/);
assert(Number(port) > 0 && Number(port) <= 65535);
const database = "x904_stage_reenrollment_isolated";
const args = ["-X", "-w", "-h", "127.0.0.1", "-p", port, "-U", "postgres",
  "-d", database, "-v", "ON_ERROR_STOP=1", "-Atq"];
const childEnv = { ...process.env, PGHOSTADDR: "127.0.0.1", PGCONNECT_TIMEOUT: "5",
  PGAPPNAME: "x904-stage-isolated-test" };
for (const key of ["PGSERVICE", "PGSERVICEFILE", "PGOPTIONS", "PGTARGETSESSIONATTRS"]) delete childEnv[key];
function run(sql, ok = true) {
  const r = spawnSync(psql, args, {
    input: sql, encoding: "utf8", timeout: 20000, windowsHide: true, env: childEnv,
  });
  if (ok) assert.equal(r.status, 0, r.stderr || String(r.error));
  return r;
}
function scalar(sql) { return run(sql).stdout.trim(); }
function literal(value) { return "'" + String(value).replaceAll("'", "''") + "'"; }
let expectedAddresses = new Set(["127.0.0.1"]);
let expectedServerPort = String(Number(port));
const containerId = process.env.X904_TEST_CONTAINER_ID;
if (containerId !== undefined) {
  assert.equal(process.env.GITHUB_ACTIONS, "true", "Container mode requires GITHUB_ACTIONS=true");
  assert.equal(process.platform, "linux", "CI service inspection requires the local Linux Docker socket");
  assert.match(containerId, /^[a-f0-9]{64}$/, "Use the exact full GitHub Actions service container ID");
  // Never let an inherited Docker context or remote DOCKER_HOST attest a
  // different machine. GitHub's Linux service container is on this local socket.
  const dockerEnv = {...process.env,DOCKER_HOST:"unix:///var/run/docker.sock"};
  for (const key of ["DOCKER_CONTEXT","DOCKER_TLS_VERIFY","DOCKER_CERT_PATH"]) delete dockerEnv[key];
  const inspected = JSON.parse(execFileSync("docker",["inspect",containerId],{
    encoding:"utf8",timeout:5000,maxBuffer:1024*1024,env:dockerEnv,
  }));
  expectedAddresses = containerServerAddresses(inspected,{
    containerId,publishedPort:port,githubActions:process.env.GITHUB_ACTIONS,
  });
  expectedServerPort = "5432";
}
const identity = scalar("SELECT current_database()||'|'||host(inet_server_addr())||'|'||inet_server_port()||'|'||current_setting('server_version_num')");
const identityParts = identity.split("|");
assert.equal(identityParts.length,4,"Unexpected PostgreSQL server identity");
assert.equal(identityParts[0],database,"Only the disposable test database is allowed");
assert(expectedAddresses.has(identityParts[1]),"PostgreSQL server address must match loopback or the exact inspected CI container");
assert.equal(identityParts[2],expectedServerPort,"Unexpected PostgreSQL server port");
assert.match(identityParts[3],/^(16|17)\d{4}$/,"Only PostgreSQL 16/17 are supported for this isolated suite");
assert.equal(scalar("SELECT count(*) FROM pg_namespace WHERE nspname='sport_center'"), "0",
  "Use a fresh isolated test database; this runner never replaces an existing schema");
assert.equal(scalar("SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_center_app','x904_stage_untrusted_test')"), "2",
  "Provision the two NOLOGIN test roles before running this isolated suite");
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationDir = resolve(repo, "artifacts/api-server/migrations");
const matches = readdirSync(migrationDir).filter(n => n.endsWith("_x904_auto_reenrollment_stage.sql"));
assert(process.env.X904_TEST_MIGRATION || matches.length === 1, "Provide one replacement migration, or X904_TEST_MIGRATION");
const replacementPath = process.env.X904_TEST_MIGRATION
  ? resolve(process.env.X904_TEST_MIGRATION) : resolve(migrationDir, matches[0]);
const original = readFileSync(resolve(migrationDir, "20261110_x904_stage_new_nonmember_candidate_fn.sql"), "utf8");
const replacement = readFileSync(replacementPath, "utf8");
const DEVICE = "TDBD234200545"; // Function-scoped device key; every row below is synthetic.
const COMMAND = "11111111-1111-4111-8111-111111111111";
const OTHER_COMMAND = "33333333-3333-4333-8333-333333333333";
const LAN = "22222222-2222-4222-8222-222222222222";
const LEASE = "44444444-4444-4444-8444-444444444444";
const target = "device_serial=" + literal(DEVICE) + " AND user_pin='501'";
const commandTarget = "command_id=" + literal(COMMAND) + "::uuid";
const action = "x904_nonmember_identity_reenrolled";
const registry = "sport_center.x904_verified_nonmember_identities";
const commandTable = "sport_center.x904_user_commands";
const snapshots = "sport_center.gym_x904_access_snapshots";
const inventory = "sport_center.gym_x904_lan_users";
const functionName = "sport_center.x904_stage_new_nonmember_candidate(uuid)";
const callSql = "SET SESSION AUTHORIZATION sport_center_app; SELECT sport_center.x904_stage_new_nonmember_candidate(" + literal(COMMAND) + "::uuid);";
function call(expected = "t") { assert.equal(run(callSql).stdout.trim(), expected); }

run([
  "CREATE SCHEMA sport_center;",
  "GRANT USAGE ON SCHEMA sport_center TO sport_center_app,x904_stage_untrusted_test;",
  "CREATE TABLE sport_center.users(id integer PRIMARY KEY,name text,registration_source text,account_status text,email text,password_hash text,role text);",
  "CREATE TABLE " + registry + "(",
  " device_serial text NOT NULL,user_pin text NOT NULL,device_uid integer NOT NULL CHECK(device_uid>0),",
  " display_name text NOT NULL CHECK(length(btrim(display_name))>0),verification_state text NOT NULL DEFAULT 'review_required'",
  " CHECK(verification_state IN ('review_required','verified','revoked')),verified_by text,verified_at timestamptz,revoked_at timestamptz,",
  " created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(device_serial,user_pin),",
  " CHECK(verification_state<>'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)));",
  "CREATE TABLE sport_center.audit_logs(id serial PRIMARY KEY,user_id integer REFERENCES sport_center.users(id),user_name text,user_role text,",
  " action text NOT NULL,entity text,entity_id integer,\"before\" jsonb,\"after\" jsonb,ip_address text,user_agent text,created_at timestamptz NOT NULL DEFAULT now());",
  "CREATE TABLE " + snapshots + "(snapshot_id bigint PRIMARY KEY,device_serial text NOT NULL,observed_at timestamptz NOT NULL,user_count integer NOT NULL,users jsonb NOT NULL);",
  "CREATE TABLE " + inventory + "(device_serial text NOT NULL,user_pin text NOT NULL,device_uid integer NOT NULL,display_name text NOT NULL,",
  " device_role integer NOT NULL,last_seen_snapshot uuid NOT NULL,last_seen_at timestamptz NOT NULL,PRIMARY KEY(device_serial,user_pin));",
  "CREATE TABLE sport_center.gym_x904_lan_state(device_serial text PRIMARY KEY,last_snapshot_id uuid NOT NULL,user_count integer NOT NULL,",
  " device_log_count integer NOT NULL DEFAULT 0,stored_log_count integer NOT NULL DEFAULT 0,last_complete_at timestamptz NOT NULL,last_authenticated_at timestamptz NOT NULL);",
  "CREATE TABLE sport_center.gym_x904_member_mapping(device_serial text NOT NULL,user_pin text NOT NULL,membership_id integer,status text DEFAULT 'review_required',PRIMARY KEY(device_serial,user_pin));",
  "CREATE TABLE sport_center.sport_memberships(id integer PRIMARY KEY,name text,status text);",
  "CREATE TABLE sport_center.x904_nonmember_daily_access(access_id bigint PRIMARY KEY,device_serial text NOT NULL,user_pin text NOT NULL,",
  " device_uid integer NOT NULL,identity_type text NOT NULL DEFAULT 'pin',identity_label text,verified_name text,booking_id integer,payment_id integer,",
  " verification_state text NOT NULL DEFAULT 'verified',access_state text NOT NULL,created_at timestamptz DEFAULT now(),confirmed_at timestamptz,activated_at timestamptz,expires_at timestamptz);",
  "CREATE TABLE " + commandTable + "(command_id uuid PRIMARY KEY,device_serial text NOT NULL,user_pin text NOT NULL,command_type text NOT NULL,state text NOT NULL,",
  " payload jsonb NOT NULL,result jsonb,created_at timestamptz NOT NULL,completed_at timestamptz,lease_token uuid,leased_until timestamptz,attempts integer NOT NULL,",
  " requested_by bigint NOT NULL,idempotency_key text NOT NULL UNIQUE,batch_id uuid,batch_order integer);",
  "CREATE TABLE sport_center.preserved_history(id integer PRIMARY KEY,event jsonb NOT NULL);",
  "INSERT INTO sport_center.preserved_history VALUES(1,'{\"kind\":\"machine_log\",\"pin\":\"401\",\"uid\":101}'),",
  " (2,'{\"kind\":\"unrelated_payment\",\"amount\":12345}'),(3,'{\"kind\":\"unrelated_booking\",\"name\":\"ALPHA\"}');",
].join("\n"));
run(original);
const metadataSql = "SELECT jsonb_build_object('acl',proacl,'owner',pg_get_userbyid(proowner),'definer',prosecdef,'config',proconfig) FROM pg_proc WHERE oid=" + literal(functionName) + "::regprocedure";
const originalMetadata = scalar(metadataSql);
run(replacement);
assert.equal(scalar(metadataSql), originalMetadata, "Replacement must preserve owner, ACL, SECURITY DEFINER and search_path");
assert.equal(scalar("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='sport_center'"), "1",
  "Only the existing staging function may be installed");
assert.equal(scalar("SELECT has_function_privilege('sport_center_app'," + literal(functionName) + ",'EXECUTE')::text"), "true");
assert.equal(scalar("SELECT has_function_privilege('x904_stage_untrusted_test'," + literal(functionName) + ",'EXECUTE')::text"), "false");

const preserved = scalar("SELECT jsonb_agg(t ORDER BY id) FROM sport_center.preserved_history t");
function minutesAgo(n) { return "date_trunc('milliseconds',now())-interval '" + n + " minutes'"; }
function person(pin, name, group, uidRole = 0) { return {pin, name, role:uidRole, group, enabled:true}; }
const control = person("601", "ALPHA", 2);
function seed(firstAge = 14) {
  const oldTime = minutesAgo(firstAge + 45);
  const rows = [
    [1, firstAge + 9, [person("501","ALPHA",2),control]],
    [2, firstAge + 6, [control]],
    [3, firstAge + 3, [control]],
    [4, firstAge, [person("501","BETA",1),control]],
  ];
  for (let age=firstAge-3, id=5; age>=1; age-=3,id++) rows.push([id,age,[person("501","BETA",2),control]]);
  const values = rows.map(([id,age,users]) =>
    "(" + [id,literal(DEVICE),minutesAgo(age),users.length,literal(JSON.stringify(users))+"::jsonb"].join(",") + ")").join(",\n");
  run([
    "BEGIN;",
    "TRUNCATE sport_center.audit_logs," + registry + "," + snapshots + "," + inventory + ",sport_center.gym_x904_lan_state,",
    " sport_center.gym_x904_member_mapping,sport_center.x904_nonmember_daily_access," + commandTable + ",sport_center.sport_memberships;",
    "DELETE FROM sport_center.users;",
    "INSERT INTO sport_center.users VALUES(9001,'X904 AUTOMATION SERVICE','system_x904_automation','inactive',NULL,NULL,'system');",
    "INSERT INTO " + registry + "(device_serial,user_pin,device_uid,display_name,verification_state,verified_by,verified_at,created_at,updated_at) VALUES",
    " (" + literal(DEVICE) + ",'501',101,'ALPHA','verified','synthetic-old-operator'," + oldTime + "," + minutesAgo(firstAge+50) + "," + oldTime + "),",
    " (" + literal(DEVICE) + ",'601',303,'ALPHA','verified','synthetic-control'," + oldTime + "," + oldTime + "," + oldTime + ");",
    "INSERT INTO " + commandTable + "(command_id,device_serial,user_pin,command_type,state,payload,result,created_at,completed_at,lease_token,attempts,requested_by,idempotency_key) VALUES(",
    [literal(COMMAND),literal(DEVICE),"'501'","'SUSPEND_USER'","'completed'"].join(",") + ",",
    " jsonb_build_object('source','AUTO_NEW_ORDINARY_USER_DEFAULT_SUSPEND','expectedUid',202,'expectedName','BETA','expectedRole',0,",
    " 'previousSnapshotId',3,'observedSnapshotId',4,'firstObservedAt',to_char((" + minutesAgo(firstAge) + ") AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),",
    " 'suspendDeadlineAt'," + minutesAgo(firstAge-30) + ",'attempt',1),",
    " '{\"deviceUid\":202,\"readBackConfirmed\":true,\"beforeGroup\":1,\"afterGroup\":2,\"beforeCount\":2,\"afterCount\":2,\"errorCode\":null}',",
    minutesAgo(firstAge-1) + "," + minutesAgo(firstAge-2) + "," + literal(LEASE) + ",1,9001,'synthetic-enrollment-501');",
    "INSERT INTO " + inventory + " VALUES(" + literal(DEVICE) + ",'501',202,'BETA',0," + literal(LAN) + "," + minutesAgo(1) + "),",
    " (" + literal(DEVICE) + ",'601',303,'ALPHA',0," + literal(LAN) + "," + minutesAgo(1) + ");",
    "INSERT INTO sport_center.gym_x904_lan_state VALUES(" + literal(DEVICE) + "," + literal(LAN) + ",2,0,0," + minutesAgo(1) + "," + minutesAgo(1) + ");",
    "INSERT INTO " + snapshots + " VALUES " + values + ";",
    "COMMIT;",
  ].join("\n"));
}
const targetRowSql = "SELECT to_jsonb(t) FROM " + registry + " t WHERE " + target;
const stateSql = "SELECT jsonb_build_object(" + [
  ["registry",registry,"user_pin"],["audit","sport_center.audit_logs","id"],
  ["snapshots",snapshots,"snapshot_id"],["inventory",inventory,"user_pin"],
  ["lan_state","sport_center.gym_x904_lan_state","device_serial"],
  ["commands",commandTable,"command_id"],["grants","sport_center.x904_nonmember_daily_access","access_id"],
  ["mapping","sport_center.gym_x904_member_mapping","user_pin"],["actor","sport_center.users","id"],
  ["history","sport_center.preserved_history","id"],
].map(([key,table,order]) => literal(key)+",(SELECT coalesce(jsonb_agg(t ORDER BY "+order+"),'[]'::jsonb) FROM "+table+" t)").join(",") + ")";
let passed = 0;
function pass(name) { passed++; console.log("PASS " + name); }
function invariant() {
  assert.equal(scalar("SELECT jsonb_agg(t ORDER BY id) FROM sport_center.preserved_history t"),preserved);
  assert.equal(scalar("SELECT count(*) FROM sport_center.x904_nonmember_daily_access"),"0");
  assert.equal(scalar("SELECT count(*) FROM " + commandTable),"1");
}
function setJson(table,column,key,value,where) {
  return "UPDATE "+table+" SET "+column+"=jsonb_set("+column+","+literal("{"+key+"}")+","+literal(JSON.stringify(value))+"::jsonb) WHERE "+where+";";
}
function payload(key,value) { return setJson(commandTable,"payload",key,value,commandTarget); }
function result(key,value) { return setJson(commandTable,"result",key,value,commandTarget); }
function latest(key,value) { return setJson(snapshots,"users","0,"+key,value,"snapshot_id=(SELECT max(snapshot_id) FROM "+snapshots+")"); }
function reject(name, mutation, firstAge=14) {
  seed(firstAge);
  if (mutation) run(mutation);
  const before = scalar(stateSql);
  call("f");
  assert.equal(scalar(stateSql),before,name+" must not change any registry, audit, command, grant, or evidence row");
  assert.equal(scalar("SELECT jsonb_agg(t ORDER BY id) FROM sport_center.preserved_history t"),preserved);
  pass(name);
}
function assertCorrected(old, expectedName="BETA") {
  const current = JSON.parse(scalar(targetRowSql));
  assert.equal(current.device_uid,202);
  assert.equal(current.display_name,expectedName);
  assert.equal(current.verification_state,"verified");
  assert.equal(current.revoked_at,null);
  assert.equal(current.created_at,old.created_at);
  assert(new Date(current.verified_at)>new Date(old.verified_at),"New owner needs new verification time");
  assert.notEqual(current.verified_by,old.verified_by);
  const rows = JSON.parse(scalar("SELECT jsonb_agg(t ORDER BY id) FROM sport_center.audit_logs t"));
  assert.equal(rows.length,1);
  assert.equal(rows[0].action,action);
  assert.deepEqual(rows[0].before,old,"Audit must preserve the complete old identity");
  assert.deepEqual(rows[0].after.identity,current,"Audit must preserve the actual new identity");
  invariant();
}

seed();
const old = JSON.parse(scalar(targetRowSql));
call();
assertCorrected(old);
pass("reused PIN gets new UID/name verification and atomic full old/new audit without device/grant writes");
const corrected = scalar(stateSql);
call();
assert.equal(scalar(stateSql),corrected);
pass("replaying completed enrollment is idempotent including audit and timestamps");

seed();
run([
  "UPDATE "+registry+" SET display_name='BETA' WHERE user_pin='601';",
  "UPDATE "+inventory+" SET display_name=CASE WHEN user_pin='501' THEN 'ALPHA' ELSE 'BETA' END;",
  "UPDATE "+snapshots+" SET users=(SELECT jsonb_agg(CASE WHEN v->>'pin'='601' THEN jsonb_set(v,'{name}','\"BETA\"')",
  " WHEN snapshot_id>=4 AND v->>'pin'='501' THEN jsonb_set(v,'{name}','\"ALPHA\"') ELSE v END ORDER BY ord)",
  " FROM jsonb_array_elements(users) WITH ORDINALITY x(v,ord));",
  payload("expectedName","ALPHA"),
].join("\n"));
const sameNameOld=JSON.parse(scalar(targetRowSql));
call(); assertCorrected(sameNameOld,"ALPHA");
pass("same name with changed UID is a new enrollment only after proven absence");

seed();
run("DELETE FROM "+registry+" WHERE "+target);
call();
assert.equal(scalar("SELECT device_uid||'|'||display_name||'|'||verification_state FROM "+registry+" WHERE "+target),"202|BETA|verified");
assert.equal(scalar("SELECT count(*) FROM sport_center.audit_logs"),"0");
invariant(); pass("legacy brand-new identity staging remains supported");

seed();
run("UPDATE "+registry+" SET device_uid=202,display_name='BETA',verification_state='review_required',verified_by=NULL,verified_at=NULL WHERE "+target);
call();
assert.equal(scalar("SELECT verification_state FROM "+registry+" WHERE "+target),"verified");
assert.equal(scalar("SELECT count(*) FROM sport_center.audit_logs"),"0");
invariant();pass("legacy matching review_required promotion remains supported");

seed();
run("UPDATE "+registry+" SET device_uid=202,display_name='BETA' WHERE "+target);
const alreadyVerified=scalar(stateSql);
call();assert.equal(scalar(stateSql),alreadyVerified);
pass("legacy matching verified identity remains an unchanged success");

const negativeCases = [
  ["manual source remains rejected",payload("source",null)],
  ["arbitrary source remains rejected",payload("source","MANUAL_OPERATOR")],
  ["missing source remains rejected","UPDATE "+commandTable+" SET payload=payload-'source' WHERE "+commandTarget],
  ["non-object payload remains rejected","UPDATE "+commandTable+" SET payload='[]' WHERE "+commandTarget],
  ["mismatched review_required identity is not promoted","UPDATE "+registry+" SET verification_state='review_required',verified_by=NULL,verified_at=NULL WHERE "+target],
  ["revoked prior registry is not reinstated","UPDATE "+registry+" SET verification_state='revoked',revoked_at=now() WHERE "+target],
  ["prior name-only drift is not a reenrollment","UPDATE "+registry+" SET device_uid=202 WHERE "+target],
  ["automatic actor must exist","UPDATE "+commandTable+" SET requested_by=9002 WHERE "+commandTarget],
  ["automatic actor name is attested","UPDATE sport_center.users SET name='ALPHA'"],
  ["automatic actor registration source is attested","UPDATE sport_center.users SET registration_source='manual'"],
  ["active login-capable actor is rejected","UPDATE sport_center.users SET account_status='active'"],
  ["automatic actor email must be absent","UPDATE sport_center.users SET email='synthetic@example.invalid'"],
  ["automatic actor password must be absent","UPDATE sport_center.users SET password_hash='synthetic-not-a-password'"],
  ["expected role must be ordinary",payload("expectedRole",14)],
  ["missing expected UID is rejected","UPDATE "+commandTable+" SET payload=payload-'expectedUid' WHERE "+commandTarget],
  ["malformed expected UID is rejected",payload("expectedUid","not-an-integer")],
  ["missing expected name is rejected","UPDATE "+commandTable+" SET payload=payload-'expectedName' WHERE "+commandTarget],
  ["wrong expected name is rejected",payload("expectedName","ALPHA")],
  ["ACK UID must match enrollment",result("deviceUid",999)],
  ["ACK must confirm readback",result("readBackConfirmed",false)],
  ["ACK must be Group 2",result("afterGroup",1)],
  ["ACK must preserve user count",result("afterCount",3)],
  ["ACK count must be valid",result("beforeCount",null)],
  ["ACK error code is rejected",result("errorCode","SYNTHETIC_FAILURE")],
  ["ACK must have completion time","UPDATE "+commandTable+" SET completed_at=NULL WHERE "+commandTarget],
  ["ACK must have lease provenance","UPDATE "+commandTable+" SET lease_token=NULL WHERE "+commandTarget],
  ["ACK must have a claimed attempt","UPDATE "+commandTable+" SET attempts=0 WHERE "+commandTarget],
  ["failed command is rejected","UPDATE "+commandTable+" SET state='failed' WHERE "+commandTarget],
  ["activation command is rejected","UPDATE "+commandTable+" SET command_type='ACTIVATE_USER' WHERE "+commandTarget],
  ["non-object ACK is rejected","UPDATE "+commandTable+" SET result='[]' WHERE "+commandTarget],
  ["inventory UID must match ACK","UPDATE "+inventory+" SET device_uid=999 WHERE "+target],
  ["inventory role must be ordinary","UPDATE "+inventory+" SET device_role=14 WHERE "+target],
  ["inventory name must match new enrollment","UPDATE "+inventory+" SET display_name='ALPHA' WHERE "+target],
  ["inventory must belong to completed LAN roster","UPDATE sport_center.gym_x904_lan_state SET last_snapshot_id='55555555-5555-4555-8555-555555555555'"],
  ["latest snapshot must be fresh",[
    "UPDATE "+snapshots+" SET observed_at=observed_at-interval '6 minutes';",
    "UPDATE "+commandTable+" SET created_at=created_at-interval '6 minutes',completed_at=completed_at-interval '6 minutes',",
    " payload=jsonb_set(payload,'{firstObservedAt}',to_jsonb((SELECT to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') FROM "+snapshots+" WHERE snapshot_id=4))) WHERE "+commandTarget,
  ].join("\n")],
  ["future latest snapshot is rejected","UPDATE "+snapshots+" SET observed_at=now()+interval '1 minute' WHERE snapshot_id=8"],
  ["latest snapshot must be complete","UPDATE "+snapshots+" SET user_count=3 WHERE snapshot_id=8"],
  ["latest snapshot must be an array","UPDATE "+snapshots+" SET users='{}' WHERE snapshot_id=8"],
  ["latest snapshot must show Group 2",latest("group",1)],
  ["latest snapshot must show enabled identity",latest("enabled",false)],
  ["latest snapshot must show ordinary role",latest("role",14)],
  ["latest snapshot must show correct name",latest("name","ALPHA")],
  ["latest snapshot cannot duplicate the PIN","UPDATE "+snapshots+" SET users=users||jsonb_build_array(users->0),user_count=user_count+1 WHERE snapshot_id=8"],
  ["previous snapshot pointer must be immediate",payload("previousSnapshotId",2)],
  ["observed snapshot pointer must exist",payload("observedSnapshotId",999)],
  ["firstObservedAt must bind actual observation",payload("firstObservedAt","2000-01-01T00:00:00.000Z")],
  ["firstObservedAt must parse safely",payload("firstObservedAt","invalid-timestamp")],
  ["old verification must precede reappearance","UPDATE "+registry+" SET verified_at=now()-interval '1 minute' WHERE "+target],
  ["command creation must follow first appearance","UPDATE "+commandTable+" SET created_at=now()-interval '15 minutes' WHERE "+commandTarget],
  ["latest snapshot must follow ACK","UPDATE "+commandTable+" SET completed_at=now() WHERE "+commandTarget],
  ["old presence must exist","DELETE FROM "+snapshots+" WHERE snapshot_id=1"],
  ["old presence must match old registry name","UPDATE "+snapshots+" SET users=jsonb_set(users,'{0,name}','\"BETA\"') WHERE snapshot_id=1"],
  ["old presence must be ordinary role","UPDATE "+snapshots+" SET users=jsonb_set(users,'{0,role}','14') WHERE snapshot_id=1"],
  ["two absence snapshots are mandatory","DELETE FROM "+snapshots+" WHERE snapshot_id=2"],
  ["absence snapshots must be complete","UPDATE "+snapshots+" SET user_count=2 WHERE snapshot_id=2"],
  ["absence snapshots cannot be non-array","UPDATE "+snapshots+" SET users='{}' WHERE snapshot_id=2"],
  ["absence cannot contain old owner","UPDATE "+snapshots+" SET users=users||jsonb_build_array(jsonb_build_object('pin','501','name','ALPHA','role',0,'group',2,'enabled',true)),user_count=2 WHERE snapshot_id=2"],
  ["absence cannot contain another enrollment","UPDATE "+snapshots+" SET users=users||jsonb_build_array(jsonb_build_object('pin','501','name','BETA','role',0,'group',2,'enabled',true)),user_count=2 WHERE snapshot_id=3"],
  ["new identity cannot disappear later","UPDATE "+snapshots+" SET users=jsonb_build_array(users->1),user_count=1 WHERE snapshot_id=6"],
  ["new identity cannot change names later","UPDATE "+snapshots+" SET users=jsonb_set(users,'{0,name}','\"ALPHA\"') WHERE snapshot_id=6"],
  ["continuity snapshots must be complete","UPDATE "+snapshots+" SET user_count=3 WHERE snapshot_id=6"],
  ["member mapping blocks reenrollment","INSERT INTO sport_center.gym_x904_member_mapping(device_serial,user_pin,membership_id) VALUES("+literal(DEVICE)+",'501',123)"],
  ["duplicate current UID blocks reenrollment","UPDATE "+inventory+" SET device_uid=202 WHERE user_pin='601'"],
  ["duplicate current name blocks reenrollment","UPDATE "+inventory+" SET display_name='BETA' WHERE user_pin='601'"],
  ["duplicate registry UID blocks reenrollment","UPDATE "+registry+" SET device_uid=202 WHERE user_pin='601'"],
  ["duplicate registry name blocks reenrollment","UPDATE "+registry+" SET display_name='BETA' WHERE user_pin='601'"],
];
for (const [name,mutation] of negativeCases) reject(name,mutation);
reject("expired command cannot be newly staged","",81);
reject("absence gap shorter than six minutes is rejected",[
  "UPDATE "+snapshots+" SET observed_at=(SELECT observed_at-interval '5 minutes' FROM "+snapshots+" WHERE snapshot_id=4) WHERE snapshot_id=1;",
  "UPDATE "+snapshots+" SET observed_at=(SELECT observed_at-interval '4 minutes' FROM "+snapshots+" WHERE snapshot_id=4) WHERE snapshot_id=2;",
  "UPDATE "+snapshots+" SET observed_at=(SELECT observed_at-interval '2 minutes' FROM "+snapshots+" WHERE snapshot_id=4) WHERE snapshot_id=3;",
].join("\n"));
reject("history gap over ten minutes is rejected","DELETE FROM "+snapshots+" WHERE snapshot_id BETWEEN 5 AND 7");
for (const state of ["pending","active","review_required","expired"]) {
  reject("any "+state+" grant blocks prior-identity reassignment",
    "INSERT INTO sport_center.x904_nonmember_daily_access(access_id,device_serial,user_pin,device_uid,booking_id,access_state) VALUES(1,"+literal(DEVICE)+",'501',101,44,"+literal(state)+")");
}
for (const state of ["queued","claimed","completed","failed"]) {
  reject("other later "+state+" command blocks reassignment",[
    "INSERT INTO "+commandTable+"(command_id,device_serial,user_pin,command_type,state,payload,result,created_at,completed_at,lease_token,attempts,requested_by,idempotency_key)",
    " SELECT "+literal(OTHER_COMMAND)+",device_serial,user_pin,command_type,"+literal(state)+",payload,result,now(),now(),lease_token,attempts,requested_by,'synthetic-later' FROM "+commandTable,
  ].join("\n"));
}
for (const pin of ["237","79","12","78","90","13","17","11","15"]) {
  seed();
  run([
    "UPDATE "+registry+" SET user_pin="+literal(pin)+" WHERE user_pin='501';",
    "UPDATE "+inventory+" SET user_pin="+literal(pin)+" WHERE user_pin='501';",
    "UPDATE "+commandTable+" SET user_pin="+literal(pin)+" WHERE "+commandTarget+";",
    "UPDATE "+snapshots+" SET users=(SELECT jsonb_agg(CASE WHEN v->>'pin'='501' THEN jsonb_set(v,'{pin}',"+literal(JSON.stringify(pin))+"::jsonb) ELSE v END ORDER BY ord) FROM jsonb_array_elements(users) WITH ORDINALITY x(v,ord));",
  ].join("\n"));
  const before=scalar(stateSql);
  call("f"); assert.equal(scalar(stateSql),before);
  pass("protected PIN "+pin+" remains excluded");
}


for (const level of ["REPEATABLE READ","SERIALIZABLE"]) {
  seed();
  const before=scalar(stateSql);
  const r=run("BEGIN ISOLATION LEVEL "+level+"; "+callSql+" COMMIT;");
  assert.equal(r.stdout.trim(),"f");
  assert.equal(scalar(stateSql),before);
  pass("frozen "+level+" transaction cannot reconcile stale identity");
}
for (const state of ["queued","claimed"]) {
  reject("older "+state+" command still blocks reassignment",[
    "INSERT INTO "+commandTable+"(command_id,device_serial,user_pin,command_type,state,payload,result,created_at,completed_at,lease_token,attempts,requested_by,idempotency_key)",
    " SELECT "+literal(OTHER_COMMAND)+",device_serial,user_pin,command_type,"+literal(state)+",payload,result,now()-interval '100 minutes',NULL,lease_token,attempts,requested_by,'synthetic-older-pending' FROM "+commandTable,
  ].join("\n"));
}

seed();
const unauthorizedBefore=scalar(stateSql);
const unauthorized=run("SET SESSION AUTHORIZATION x904_stage_untrusted_test; SELECT sport_center.x904_stage_new_nonmember_candidate("+literal(COMMAND)+"::uuid);",false);
assert.notEqual(unauthorized.status,0);
assert.match(unauthorized.stderr,/permission denied/i);
assert.equal(scalar(stateSql),unauthorizedBefore);
pass("untrusted caller cannot execute the function");

seed();
run("ALTER TABLE sport_center.audit_logs ADD CONSTRAINT test_reject_reenrollment_audit CHECK(action<>"+literal(action)+")");
const auditBefore=scalar(stateSql);
const auditFailure=run(callSql,false);
assert.notEqual(auditFailure.status,0);
assert.match(auditFailure.stderr,/test_reject_reenrollment_audit/);
assert.equal(scalar(stateSql),auditBefore,"Audit failure must roll back registry changes");
run("ALTER TABLE sport_center.audit_logs DROP CONSTRAINT test_reject_reenrollment_audit");
pass("audit failure rolls back the identity update atomically");

function asyncRun(sql, onOutput) {
  const child=spawn(psql,args,{windowsHide:true,env:childEnv});
  let stdout="",stderr="";
  const timer=setTimeout(()=>child.kill(),15000);
  child.stdout.on("data",b=>{stdout+=b;onOutput?.(stdout)});
  child.stderr.on("data",b=>{stderr+=b});
  const completed=new Promise((resolve,reject)=>{
    child.on("error",e=>{clearTimeout(timer);reject(e)});
    child.on("close",status=>{clearTimeout(timer);resolve({status,stdout:stdout.trim(),stderr})});
  });
  child.stdin.end(sql);
  return {child,completed};
}
seed();
const concurrent=await Promise.all([asyncRun(callSql).completed,asyncRun(callSql).completed]);
for(const r of concurrent) { assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/^[tf]$/); }
assert(concurrent.some(r=>r.stdout==="t"));
assert.equal(scalar("SELECT count(*) FROM sport_center.audit_logs"),"1");
assert.equal(scalar("SELECT device_uid FROM "+registry+" WHERE "+target),"202");
invariant();pass("concurrent staging results in one identity update and one audit");

async function withWriterLock(sql, fn) {
  let readyResolve;
  const ready=new Promise(resolve=>{readyResolve=resolve});
  let committed=false;
  const writer=asyncRun("BEGIN;\n"+sql+"\n\\echo LOCK_READY\nSELECT pg_sleep(2);\nCOMMIT;\n\\echo LOCK_RELEASED\n",
    output=>{if(output.includes("LOCK_READY"))readyResolve();if(output.includes("LOCK_RELEASED"))committed=true;});
  const early=await Promise.race([ready.then(()=>true),writer.completed.then(()=>false)]);
  assert(early,"Writer must acquire its lock before test call");
  try { await fn(()=>committed); }
  finally { const r=await writer.completed;assert.equal(r.status,0,r.stderr); }
}
seed();
await withWriterLock("INSERT INTO sport_center.x904_nonmember_daily_access(access_id,device_serial,user_pin,device_uid,booking_id,access_state) VALUES(1,"+literal(DEVICE)+",'501',101,44,'pending');",
 async isCommitted=>{
   const start=performance.now();
   const r=await asyncRun(callSql).completed;
   assert.equal(r.status,0,r.stderr);assert.equal(r.stdout,"f");
   assert.equal(isCommitted(),false,"Reenrollment must reject without waiting for the conflicting writer");
   assert(performance.now()-start<1800,"Conflicting writer must not cause a table-lock wait");
 });
assert.equal(scalar("SELECT device_uid FROM "+registry+" WHERE "+target),"101");
assert.equal(scalar("SELECT count(*) FROM sport_center.audit_logs"),"0");
pass("concurrent grant writer causes immediate safe refusal");

seed();
run("DELETE FROM "+registry+" WHERE "+target);
await withWriterLock("LOCK TABLE sport_center.audit_logs IN EXCLUSIVE MODE;",
 async isCommitted=>{
   const r=await asyncRun(callSql).completed;
   assert.equal(r.status,0,r.stderr);assert.equal(r.stdout,"t");
   assert.equal(isCommitted(),false,"Legacy new-identity path must not take reenrollment audit-table locks");
 });
assert.equal(scalar("SELECT device_uid FROM "+registry+" WHERE "+target),"202");
assert.equal(scalar("SELECT count(*) FROM sport_center.audit_logs"),"0");
invariant();pass("legacy new-identity path avoids the new mismatch-only lock scope");

assert.equal(scalar(metadataSql),originalMetadata);
console.log(JSON.stringify({passed,failed:0,database:identity,migration:replacementPath,
  scope:"Actual PostgreSQL function tests with synthetic fixtures; no production or physical-device calls"}));
