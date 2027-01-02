import test from "node:test";
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import pg from "pg";
import { createCstDevTransactionPoolerClientConfig, normalizeCstDevTransactionPooler, CST_DEV_PROJECT_REF, CST_DEV_SHARED_POOLER_HOST } from "./cst-dev-connection.mjs";

const secret = "EXAMPLE_QA_PASSWORD_NOT_REAL";
const dedicated = `postgresql://postgres:${secret}@db.${CST_DEV_PROJECT_REF}.supabase.co:6543/postgres`;
const shared = `postgresql://postgres.${CST_DEV_PROJECT_REF}:${secret}@${CST_DEV_SHARED_POOLER_HOST}:5432/postgres`;
test("dedicated CST-DEV URI maps to existing shared transaction pooler", () => {
  const r=normalizeCstDevTransactionPooler(dedicated);
  assert.equal(r.source,"dedicated");
  const u=new URL(r.connectionString);
  assert.equal(u.hostname,CST_DEV_SHARED_POOLER_HOST);
  assert.equal(u.username,`postgres.${CST_DEV_PROJECT_REF}`);
  assert.equal(u.port,"6543");
  assert.equal(u.password,secret);
});
test("shared CST-DEV session mode is normalized to transaction port 6543", () => {
  const r=normalizeCstDevTransactionPooler(shared);
  assert.equal(r.source,"shared");
  assert.equal(new URL(r.connectionString).port,"6543");
});
test("wrong projects, arbitrary pooler clusters and empty credentials are rejected", () => {
  const invalid=[
    dedicated.replace(CST_DEV_PROJECT_REF,"nzdweipzckfszczzqtuw"),
    shared.replace(CST_DEV_PROJECT_REF,"nzdweipzckfszczzqtuw"),
    shared.replace("aws-1-ap-southeast-2","aws-0-ap-southeast-2"),
    dedicated.replace(`:${secret}@`,":@"),
    "postgresql://postgres:secret@localhost:6543/postgres",
    dedicated.replace(":6543/postgres",":5432/postgres"),
  ];
  for(const u of invalid) assert.throws(()=>normalizeCstDevTransactionPooler(u));
});
test("normalization is pure and preserves URL-encoded password bytes", () => {
  const value=dedicated.replace(secret,"PAS%40S%3AWORD");
  assert.equal(new URL(normalizeCstDevTransactionPooler(value).connectionString).password,"PAS%40S%3AWORD");
  assert.ok(value.includes("db."));
});

test("Supabase password placeholders are not usable database passwords", () => {
  for (const placeholder of ["[YOUR-DATABASE-PASSWORD]", "[YOUR-PASSWORD]", "YOUR_PASSWORD"]) {
    const v=dedicated.replace(secret,encodeURIComponent(placeholder));
    assert.throws(()=>normalizeCstDevTransactionPooler(v),/CST_DEV_PASSWORD_PLACEHOLDER_NOT_REPLACED/);
  }
});

test("strict CST-DEV TLS uses the verified CA without URI options overriding pg SSL", () => {
  for (const suffix of ["", "?sslmode=require", "?sslmode=verify-full"]) {
    const config=createCstDevTransactionPoolerClientConfig(shared+suffix);
    assert.equal(new URL(config.connectionString).search,"");
    assert.equal(config.ssl.rejectUnauthorized,true);
    assert.equal(new X509Certificate(config.ssl.ca).fingerprint256,
      "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
    const client=new pg.Client(config);
    assert.equal(client.connectionParameters.ssl.rejectUnauthorized,true);
    assert.equal(client.connectionParameters.ssl.ca,config.ssl.ca);
    assert.equal(client.connectionParameters.host,CST_DEV_SHARED_POOLER_HOST);
    assert.equal(client.connectionParameters.port,6543);
  }
});
test("TLS downgrades, duplicate parameters and libpq destination overrides are rejected", () => {
  for (const suffix of ["?sslmode=disable","?sslmode=no-verify","?sslmode=prefer",
    "?sslmode=require&sslmode=disable","?sslrootcert=bad.pem","?ssl=false",
    "?host=localhost","?user=wrong","?dbname=other","?sslmode=require&host=localhost"]) {
    assert.throws(()=>createCstDevTransactionPoolerClientConfig(shared+suffix),/CST_DEV_DSN_OPTIONS_DENIED/);
  }
});
test("raw and encoded control characters in credentials fail before network access", () => {
  for (const bad of ["\t","\r","\n","%00","%0A","%7F"]) {
    assert.throws(()=>normalizeCstDevTransactionPooler(shared.replace(secret,"a"+bad+"b")),/CST_DEV_DSN_INVALID/);
  }
});

test("explicit CI-only mode retains the exact least-privilege role and rejects postgres", () => {
  const ci = shared.replace("postgres.", "sport_center_ci_login_1005.");
  const config = createCstDevTransactionPoolerClientConfig(ci, {ciRoleOnly:true});
  assert.equal(new URL(config.connectionString).username, "sport_center_ci_login_1005."+CST_DEV_PROJECT_REF);
  assert.equal(new URL(config.connectionString).port, "6543");
  assert.equal(config.ssl.rejectUnauthorized,true);
  assert.throws(()=>normalizeCstDevTransactionPooler(ci), /SCOPE_OR_FORMAT_DENIED/);
  for(const invalid of [shared,dedicated,ci.replace("sport_center_ci_login_1005","sport_center_app"),ci.replace(CST_DEV_PROJECT_REF,"nzdweipzckfszczzqtuw")]) {
    assert.throws(()=>normalizeCstDevTransactionPooler(invalid,{ciRoleOnly:true}),/SCOPE_OR_FORMAT_DENIED/);
  }
  assert.throws(()=>normalizeCstDevTransactionPooler(ci+"?user=postgres",{ciRoleOnly:true}),/OPTIONS_DENIED/);
});
