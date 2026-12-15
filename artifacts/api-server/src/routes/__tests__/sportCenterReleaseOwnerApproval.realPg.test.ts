import { jest, beforeAll, beforeEach, afterAll, test, expect } from "@jest/globals";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";
import { parseReleaseApprovalTestDsn } from "../../lib/releaseApprovalTestDsn.js";

const fixtureConfig = parseReleaseApprovalTestDsn(process.env.RELEASE_APPROVAL_TEST_DATABASE_URL ?? "");
if (process.env.NODE_ENV !== "test" || process.env.APP_ENV !== "development") {
  throw new Error("RELEASE_APPROVAL_TEST_ENV_REQUIRED");
}
process.env.SPORT_CENTER_RELEASE_OWNER_OTP_DEV_ENABLED = "true";
process.env.RELEASE_APPROVAL_DEPLOYMENT_TIER = "dev";
process.env.SESSION_SECRET = "isolated-release-approval-test-session-secret-000000000000000000";
process.env.SMTP_FROM = "sport-center-test@example.invalid";
process.env.SMTP_USER = "isolated-test";
process.env.SMTP_PASS = "isolated-test-only";
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "2525";
process.env.SUPABASE_DATABASE_URL = "";

const mailByRecipient = new Map<string, any>();
let failMail = false;
let nextMailGate: {started:() => void; wait:Promise<void>} | null = null;
const mockTransport = {
  sendMail: async (message: any) => {
    if (failMail) throw new Error("SMTP_TEST_FAILURE");
    const recipient = String(message.to).trim().toLowerCase();
    const gate = nextMailGate;
    if (gate) {
      nextMailGate = null;
      mailByRecipient.set(recipient, message);
      gate.started();
      await gate.wait;
    } else {
      mailByRecipient.set(recipient, message);
    }
    return { accepted: [message.to] };
  },
  close: () => undefined,
};
jest.unstable_mockModule("nodemailer", () => ({
  default: { createTransport: () => mockTransport },
  createTransport: () => mockTransport,
}));
jest.unstable_mockModule("@workspace/db", () => ({
  db: {},
  usersTable: {},
}));

let pool: Pool;
let createIssuedToken: ((userId: number, role: string, tenantId?: number | null) => string) | undefined;
const session = (userId: number, role: string, expiresInMs?: number) => {
  if (expiresInMs === undefined && createIssuedToken) return createIssuedToken(userId, role);
  const data = JSON.stringify({ userId, role, tenantId: null, exp: Date.now() + (expiresInMs ?? 60_000) });
  return Buffer.from(data).toString("base64") + "." +
    createHmac("sha256", process.env.SESSION_SECRET!).update(data).digest("hex");
};
const otpFromMail = (email: string): string => {
  const message = mailByRecipient.get(email.toLowerCase());
  const match = String(message?.text ?? "").match(/Kode OTP:\s*(\d{6})/);
  if (!match) throw new Error("MOCK_EMAIL_OTP_MISSING");
  return match[1];
};
async function waitForBlockedQuery(pattern: string, blockerPid: number, timeoutMs = 3_000, expectedCount = 1): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const blocked = await pool.query(
      "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query ILIKE $1 AND $2::int=ANY(pg_blocking_pids(pid))",
      [pattern,blockerPid],
    );
    if (Number(blocked.rows[0]?.count ?? 0) >= expectedCount) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("EXPECTED_DATABASE_LOCK_WAIT_NOT_OBSERVED");
}

let request: any;
let owner = "";
let admin = "";
let owner2 = "";
let normalizeReleaseDevDsn: (raw: string) => string;

let ownsSportCenterSchema = false;
let ownsUsersTable = false;
let ownsGlobalUsersTable = false;
let ownsOtpTable = false;
let ownsApprovalTable = false;

beforeAll(async () => {
  pool = new Pool({ ...fixtureConfig, max: 2 });
  // Docker publishes a loopback port on the runner, but PostgreSQL sees its bridge address.
  // Verify the actual job service before creating anything in the disposable database.
  if (process.env.GITHUB_ACTIONS === "true") {
    const expected = process.env.SC939_CI_CLUSTER ?? "";
    if (!/^[0-9]{1,20}$/.test(expected)) throw new Error("SC939_CI_CLUSTER_REQUIRED");
    const actual = await pool.query("SELECT system_identifier::text AS id FROM pg_catalog.pg_control_system()");
    if (actual.rows[0]?.id !== expected) throw new Error("SC939_CI_CLUSTER_MISMATCH");
  }
  const existing = await pool.query(
    "SELECT to_regnamespace('sport_center') IS NOT NULL AS sport_center_schema,to_regclass('public.users') IS NOT NULL AS global_users_table,to_regclass('public.bizportal_email_otp_codes') IS NOT NULL AS otp_table,to_regclass('public.approval_requests') IS NOT NULL AS approval_table",
  );
  if (existing.rows[0]?.sport_center_schema || existing.rows[0]?.global_users_table || existing.rows[0]?.otp_table || existing.rows[0]?.approval_table) {
    throw new Error("RELEASE_APPROVAL_FIXTURE_DATABASE_NOT_EMPTY");
  }
  await pool.query("CREATE SCHEMA sport_center");
  ownsSportCenterSchema = true;
  await pool.query("CREATE TABLE sport_center.users(id integer PRIMARY KEY,email text NOT NULL,role text NOT NULL,account_status text NOT NULL)");
  ownsUsersTable = true;
  await pool.query("INSERT INTO sport_center.users VALUES(1,'owner-test@example.invalid','owner','active'),(2,'admin-test@example.invalid','admin','active'),(3,'owner2-test@example.invalid','owner','active')");
  await pool.query("CREATE TABLE public.users(id integer PRIMARY KEY,email text NOT NULL,role text NOT NULL,system_role text NOT NULL,is_active boolean NOT NULL,status text NOT NULL,company_id integer)");
  ownsGlobalUsersTable = true;
  // Two synthetic global principals deliberately exercise the cross-owner contention fixture.
  await pool.query("INSERT INTO public.users VALUES(1,'owner-test@example.invalid','super_admin','super_admin',true,'active',NULL),(2,'admin-test@example.invalid','admin','admin',true,'active',1),(3,'owner2-test@example.invalid','super_admin','super_admin',true,'active',NULL)");
  await pool.query("CREATE TABLE public.bizportal_email_otp_codes(id bigserial PRIMARY KEY,email text NOT NULL,request_ip text,purpose text NOT NULL,code_hash text,attempts integer NOT NULL DEFAULT 0,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),verified_at timestamptz)");
  ownsOtpTable = true;
  await pool.query("CREATE TABLE public.approval_requests(id bigserial PRIMARY KEY,company_id integer NOT NULL,module text NOT NULL,doc_type text NOT NULL,doc_id integer NOT NULL,doc_number text NOT NULL,requested_by text NOT NULL,status text NOT NULL,approved_by text NOT NULL,approved_at timestamptz NOT NULL,approver_role text NOT NULL,approval_type text NOT NULL,metadata jsonb NOT NULL,decided_by text NOT NULL,decided_at timestamptz NOT NULL)");
  ownsApprovalTable = true;

  const { createToken } = await import("../../lib/auth.js");
  createIssuedToken = createToken;
  const require = createRequire(import.meta.url);
  const express = require("express");
  const supertest = require("supertest");
  const {
    default: router,
    normalizeReleaseDevDsn: normalize,
    readReleaseApprovalTestPoolSettings,
  } = await import("../sportCenterReleaseOwnerApproval.js");
  normalizeReleaseDevDsn = normalize;
  const writerSettings = await readReleaseApprovalTestPoolSettings();
  expect(writerSettings.default_transaction_isolation).toBe("repeatable read");
  expect(writerSettings.transaction_isolation).toBe("repeatable read");
  expect(writerSettings.timezone).toBe("Pacific/Honolulu");
  expect(writerSettings.datestyle).toBe("SQL, DMY");
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.log = { error: () => undefined }; next(); });
  app.use(router);
  request = supertest(app);
}, 30_000);

beforeEach(async () => {
  owner = session(1, "owner");
  admin = session(2, "admin");
  owner2 = session(3, "owner");
  await pool.query("TRUNCATE TABLE public.approval_requests, public.bizportal_email_otp_codes RESTART IDENTITY");
  mailByRecipient.clear();
  failMail = false;
  nextMailGate = null;
});

afterAll(async () => {
  const cleanupErrors: unknown[] = [];
  const cleanup = async (owned: boolean, sql: string) => {
    if (!owned) return;
    try { await pool.query(sql); } catch (err) { cleanupErrors.push(err); }
  };
  try {
    await cleanup(ownsApprovalTable, "DROP TABLE public.approval_requests RESTRICT");
    await cleanup(ownsOtpTable, "DROP TABLE public.bizportal_email_otp_codes RESTRICT");
    await cleanup(ownsGlobalUsersTable, "DROP TABLE public.users RESTRICT");
    await cleanup(ownsUsersTable, "DROP TABLE sport_center.users RESTRICT");
    await cleanup(ownsSportCenterSchema, "DROP SCHEMA sport_center RESTRICT");
  } finally {
    await pool.end();
  }
  if (cleanupErrors.length) throw new Error("RELEASE_APPROVAL_FIXTURE_CLEANUP_FAILED: " + cleanupErrors.length);
});





test("standard Owner test sessions are issued by the production auth createToken function", async () => {
  expect(createIssuedToken).toBeDefined();
  const response = await request.get("/admin/release-approval/target")
    .set("Authorization", "Bearer " + createIssuedToken!(1,"owner"));
  expect(response.status).toBe(200);
  expect(response.body.target.pullRequest).toBe(938);
});

test("linked global Super Admin is required even for a Sport Center Owner or admin session", async () => {
  const check = (token: string) => request.get("/admin/release-approval/session-check").set("Authorization", "Bearer " + token);
  const target = (token: string) => request.get("/admin/release-approval/target").set("Authorization", "Bearer " + token);
  expect((await check(owner)).body.eligible).toBe(true);
  expect((await check(admin)).body.eligible).toBe(false);
  expect((await target(admin)).status).toBe(403);
  expect((await check(session(1,"admin"))).body.eligible).toBe(false);
  try {
    await pool.query("UPDATE public.users SET is_active=false WHERE id=1");
    expect((await check(owner)).body.eligible).toBe(false);
    expect((await target(owner)).status).toBe(403);
    expect((await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({})).status).toBe(403);
    await pool.query("UPDATE public.users SET is_active=true WHERE id=1");
    await pool.query("UPDATE sport_center.users SET role='admin' WHERE id=1");
    const linkedAdmin = session(1,"admin");
    expect((await check(linkedAdmin)).body.eligible).toBe(true);
    expect((await target(linkedAdmin)).status).toBe(200);
    expect((await target(owner)).status).toBe(403);
    await pool.query("INSERT INTO public.users VALUES(4,'owner-test@example.invalid','super_admin','super_admin',true,'active',NULL)");
    expect((await check(linkedAdmin)).body.eligible).toBe(false);
    expect((await target(linkedAdmin)).status).toBe(403);
  } finally {
    await pool.query("DELETE FROM public.users WHERE id=4");
    await pool.query("UPDATE public.users SET is_active=true WHERE id=1");
    await pool.query("UPDATE sport_center.users SET role='owner' WHERE id=1");
  }
  expect((await pool.query("SELECT id FROM public.approval_requests")).rows).toHaveLength(0);
  expect((await pool.query("SELECT id FROM public.bizportal_email_otp_codes")).rows).toHaveLength(0);
});

test("DEV DSN parser pins the actual project and rejects libpq query overrides", () => {
  const raw = "postgresql://postgres:fixture-only@db.xssrfshdrtdfupgqwfdw.supabase.co:6543/postgres?sslmode=require";
  const normalized = normalizeReleaseDevDsn(raw);
  const parsed = new URL(normalized);
  expect(parsed.hostname).toBe("aws-1-ap-southeast-2.pooler.supabase.com");
  expect(parsed.username).toBe("postgres.xssrfshdrtdfupgqwfdw");
  expect(parsed.port).toBe("6543");
  expect(parsed.pathname).toBe("/postgres");
  expect(parsed.search).toBe("");
  expect(() => normalizeReleaseDevDsn(raw + "&host=attacker.example")).toThrow("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  expect(() => normalizeReleaseDevDsn(raw + "&user=attacker")).toThrow("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  expect(() => normalizeReleaseDevDsn(raw.replace("sslmode=require", "sslmode=disable"))).toThrow("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  for (const control of ["\u0000", "\n", "\r", "\t", "\u007f"]) {
    const encoded = encodeURIComponent(control);
    for (const candidate of [
      raw.replace("fixture-only", "fixture" + control + "only"),
      raw.replace("://postgres:", "://postgres" + control + "admin:"),
      raw.replace("fixture-only", "fixture" + encoded + "only"),
      raw.replace("://postgres:", "://postgres" + encoded + "admin:"),
    ]) {
      expect(() => normalizeReleaseDevDsn(candidate)).toThrow("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
    }
  }
});

test("SC939 rehearses five policy changes with a non-owner role, then rolls back all DDL", async () => {
  const {readFileSync} = await import("node:fs");
  const fixture = readFileSync(new URL("../../../../../scripts/sc939-approval-fixture.sql",import.meta.url),"utf8");
  const candidate = readFileSync(new URL("../../../../../scripts/sc939-approval-rehearsal.sql",import.meta.url),"utf8");
  const actor = "owner-test@example.invalid";
  const purpose = "sport-center-release:Travelintrips/Sport-Center-Admin:939:02e233285c0727c0793ef6c7d2164a9ee37d7da4";
  const previous = "sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809";
  const db = await pool.connect();
  const denied = async (q: string, params: unknown[]) => {
    await db.query("SAVEPOINT rejection");
    try { await expect(db.query(q,params)).rejects.toMatchObject({code:"42501"}); }
    finally { await db.query("ROLLBACK TO SAVEPOINT rejection"); }
  };
  try {
    await db.query("BEGIN");
    if (process.env.GITHUB_ACTIONS === "true") {
      await db.query("SELECT set_config('sc939.ci_cluster', $1, true)", [process.env.SC939_CI_CLUSTER]);
    }
    await db.query(fixture);
    const issue = "INSERT INTO public.bizportal_email_otp_codes(email,purpose,attempts,expires_at) VALUES($1,$2,0,now()+interval '5 minutes') RETURNING id";
    const historical = await db.query(issue,[actor,previous]);
    const oldId = historical.rows[0].id;
    await db.query("UPDATE public.bizportal_email_otp_codes SET verified_at=now() WHERE id=$1",[oldId]);
    const record = `INSERT INTO public.approval_requests
      (company_id,module,doc_type,doc_id,doc_number,requested_by,status,approved_by,approved_at,approver_role,approval_type,metadata,decided_by,decided_at)
      VALUES(1,'sport_center','release_approval',$1,'fixture',$2,'approved',$2,now(),'owner','signed_email_otp',$3::jsonb,$2,now()) RETURNING id`;
    const metadata = (evidence: string, head = "02e233285c0727c0793ef6c7d2164a9ee37d7da4") => JSON.stringify({
      purpose:"sport_center_release_approval_v1",repository:"Travelintrips/Sport-Center-Admin",
      head_sha:head,target_environment:"production",otpEvidenceId:evidence,
    });
    const history = await db.query(record,[915,actor,metadata(oldId,"a1ff588f06c78cd87ed3f0d045f9b4533c695809")]);
    await db.query("SET LOCAL ROLE sc_release_approval_dev");
    await denied(issue,[actor,purpose]);
    await db.query("RESET ROLE");
    await db.query(candidate);
    await db.query("SET LOCAL ROLE sc_release_approval_dev");
    await denied(issue,[actor,previous]);
    await denied(issue,["admin-test@example.invalid",purpose]);
    await denied(issue,[actor,purpose.slice(0,-1)+"0"]);
    expect((await db.query("SELECT doc_id FROM public.approval_requests")).rows).toEqual([]);
    expect((await db.query("SELECT id FROM public.bizportal_email_otp_codes")).rows).toEqual([]);
    const otpId = (await db.query(issue,[actor,purpose])).rows[0].id;
    await denied(record,[939,actor,metadata(otpId)]);
    await denied(record,[939,actor,metadata(oldId)]);
    const verified = await db.query("UPDATE public.bizportal_email_otp_codes SET verified_at=now() WHERE id=$1 AND purpose=$2",[otpId,purpose]);
    expect(verified.rowCount).toBe(1);
    await denied(record,[939,actor,metadata(otpId,"a1ff588f06c78cd87ed3f0d045f9b4533c695809")]);
    await denied(record,[915,actor,metadata(otpId)]);
    await db.query(record,[939,actor,metadata(otpId)]);
    expect((await db.query("SELECT doc_id FROM public.approval_requests")).rows).toEqual([{doc_id:939}]);
    await db.query("RESET ROLE");
    expect((await db.query("SELECT id FROM public.approval_requests WHERE doc_id=915")).rows).toEqual(history.rows);
    // Keep the original #915 -> #939 rehearsal and then verify #939 -> #938
    // inside this same disposable transaction. No live database use.
    const before938 = (await db.query("SELECT id FROM public.approval_requests WHERE doc_id IN (915,939) ORDER BY id")).rows;
    expect(before938).toHaveLength(2);
    const nextCandidate = readFileSync(new URL("../../../../../scripts/sc938-approval-rehearsal.sql",import.meta.url),"utf8");
    const nextPurpose = "sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81";
    const operational = readFileSync(new URL("../../../../../scripts/sc938-approval-cst-dev.sql",import.meta.url),"utf8");
    const policyStatements = (sql: string) => (sql.match(/ALTER POLICY[\s\S]*?;/g) ?? []).map((statement) => statement.replace(/\s+/g," ").trim());
    expect(policyStatements(operational)).toEqual(policyStatements(nextCandidate));
    expect(policyStatements(operational)).toHaveLength(5);
    // The real operational script must refuse this fixture database without any side effects.
    await db.query("SAVEPOINT operational_target_guard");
    try {
      await expect(db.query(operational)).rejects.toThrow("SC938_DEV_ROLE_OR_DATABASE_MISMATCH");
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT operational_target_guard");
    }
    const historyContent938 = (await db.query("SELECT to_jsonb(a) AS history FROM public.approval_requests a WHERE doc_id IN (915,939) ORDER BY id")).rows;
    await db.query(nextCandidate);
    const policyFingerprint938 = await db.query("SELECT policyname, md5(coalesce(qual,'') || '|' || coalesce(with_check,'')) AS fingerprint FROM pg_policies WHERE schemaname='public' AND tablename IN ('approval_requests','bizportal_email_otp_codes') AND 'sc_release_approval_dev'=ANY(roles) ORDER BY policyname");
    const expectedOperationalHashes = [{"policyname":"sc_release_approval_otp_insert","fingerprint":"bd4fb6a9cdee5cbb7b0d8e95215be0e8"},{"policyname":"sc_release_approval_otp_select","fingerprint":"fda47850d4bc2f4d72efed577a36b167"},{"policyname":"sc_release_approval_otp_update","fingerprint":"0ba3421424ebf8d6803a69ffe2ef3c78"},{"policyname":"sc_release_approval_receipt_insert","fingerprint":"184c720a082e4f80eb7f3a3302e303df"},{"policyname":"sc_release_approval_receipt_select","fingerprint":"af3b6227415aaa4979046bc50870cc54"}];
    expect(policyFingerprint938.rows).toEqual(expectedOperationalHashes);
    expect(expectedOperationalHashes.every(({fingerprint}) => operational.includes(fingerprint))).toBe(true);
    await db.query("SET LOCAL ROLE sc_release_approval_dev");
    await denied(issue,[actor,purpose]);
    await denied(issue,[actor,previous]);
    await denied(issue,["admin-test@example.invalid",nextPurpose]);
    const nextOtpId = (await db.query(issue,[actor,nextPurpose])).rows[0].id;
    await denied(record,[938,actor,metadata(otpId,"8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81")]);
    await denied(record,[938,actor,metadata(nextOtpId,"8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81")]);
    const verifiedNext = await db.query("UPDATE public.bizportal_email_otp_codes SET verified_at=now() WHERE id=$1 AND purpose=$2",[nextOtpId,nextPurpose]);
    expect(verifiedNext.rowCount).toBe(1);
    await denied(record,[939,actor,metadata(nextOtpId,"8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81")]);
    await denied(record,[938,actor,metadata(nextOtpId,"02e233285c0727c0793ef6c7d2164a9ee37d7da4")]);
    await db.query(record,[938,actor,metadata(nextOtpId,"8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81")]);
    expect((await db.query("SELECT doc_id FROM public.approval_requests")).rows).toEqual([{doc_id:938}]);
    await db.query("RESET ROLE");
    expect((await db.query("SELECT id FROM public.approval_requests WHERE doc_id IN (915,939) ORDER BY id")).rows).toEqual(before938);
    expect((await db.query("SELECT to_jsonb(a) AS history FROM public.approval_requests a WHERE doc_id IN (915,939) ORDER BY id")).rows).toEqual(historyContent938);

  } finally {
    try { await db.query("ROLLBACK"); } finally { db.release(); }
  }
  expect((await pool.query("SELECT count(*)::int AS n FROM public.approval_requests")).rows[0].n).toBe(0);
});

test("SC938 email, session target and receipt stay bound to this commit and preserve SC915 history", async () => {
  const actor = "owner-test@example.invalid";
  const purpose = "sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81";
  const previous = "sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809";
  const history = await pool.query(
    "INSERT INTO public.bizportal_email_otp_codes(email,request_ip,purpose,attempts,expires_at,verified_at) VALUES($1,'fixture',$2,0,now()-interval '1 day',now()-interval '2 days') RETURNING *",
    [actor,previous],
  );
  const sessionCheck = await request.get("/admin/release-approval/session-check").set("Authorization","Bearer " + owner);
  expect(sessionCheck.status).toBe(200);
  expect(sessionCheck.body.target.purpose).toBe(purpose);
  const issue = await request.post("/admin/release-approval/otp/request").set("Authorization","Bearer " + owner).send({});
  expect(issue.status).toBe(202);
  expect(issue.body.target).toEqual(sessionCheck.body.target);
  const mail = mailByRecipient.get(actor);
  expect(mail.subject).toContain("PR #938");
  expect(mail.text).toContain("Commit SHA: 8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81");
  expect(mail.text).not.toContain("#915");
  const result = await request.post("/admin/release-approval/otp/verify").set("Authorization","Bearer " + owner)
    .send({code:otpFromMail(actor)});
  expect(result.status).toBe(200);
  const ledger = await pool.query("SELECT a.doc_id,a.doc_number,a.metadata,otp.purpose FROM public.approval_requests a JOIN public.bizportal_email_otp_codes otp ON otp.id::text=a.metadata->>'otpEvidenceId'");
  expect(ledger.rows).toHaveLength(1);
  expect(ledger.rows[0]).toMatchObject({doc_id:938,doc_number:"SC-RELEASE-PR938-8b5c79b5",purpose,
    metadata:{pullRequest:938,head_sha:"8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81",target_environment:"production"}});
  expect((await pool.query("SELECT * FROM public.bizportal_email_otp_codes WHERE purpose=$1",[previous])).rows).toEqual(history.rows);
});

test("Owner OTP route emails code and commits SHA-bound receipt in isolated PostgreSQL", async () => {
  expect((await request.get("/admin/release-approval/target").set("Host", "sc.travelintrips.co.id").set("Authorization", "Bearer " + owner)).status).toBe(404);
  expect((await request.get("/admin/release-approval/target")).status).toBe(401);
  expect((await request.get("/admin/release-approval/target").set("Host", "dev.cstlogistic.co.id").set("Authorization", "Bearer " + owner)).status).toBe(404);
  expect((await request.get("/admin/release-approval/target").set("Host", "dev.cstlogistic.co.id:443").set("Authorization", "Bearer " + owner)).status).toBe(404);
  expect((await request.get("/admin/release-approval/target").set("Host", "dev.cstlogistic.co.id:8443").set("Authorization", "Bearer " + owner)).status).toBe(200);
  expect((await request.get("/admin/release-approval/target").set("Authorization", "Bearer " + admin)).status).toBe(403);
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const wrongCode = code === "000000" ? "000001" : "000000";
  const wrong = await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: wrongCode });
  expect(wrong.status).toBe(401);
  const verified = await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code });
  expect(verified.status).toBe(200);
  expect(verified.body.status).toBe("approved");
  expect(verified.body.target.pullRequest).toBe(938);
  expect(verified.body.target.headSha).toBe("8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81");
  expect(typeof verified.body.approvalId).toBe("string");
  expect(verified.body.approvalId).toMatch(/^\d+$/);
  expect(verified.body.releaseReference).toBe("approval_requests:" + verified.body.approvalId);
  expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code })).status).toBe(401);
  const otp = await pool.query("SELECT code_hash,attempts,verified_at IS NOT NULL AS is_verified,to_char(verified_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS verified_at_utc FROM public.bizportal_email_otp_codes");
  expect(otp.rows).toHaveLength(1);
  expect(otp.rows[0].code_hash).toBeNull();
  expect(Number(otp.rows[0].attempts)).toBe(1);
  expect(otp.rows[0].is_verified).toBe(true);
  const receipt = await pool.query("SELECT status,approver_role,approval_type,metadata FROM public.approval_requests");
  expect(receipt.rows).toHaveLength(1);
  expect(receipt.rows[0].status).toBe("approved");
  expect(receipt.rows[0].approver_role).toBe("owner");
  expect(receipt.rows[0].approval_type).toBe("signed_email_otp");
  expect(receipt.rows[0].metadata.repository).toBe("Travelintrips/Sport-Center-Admin");
  expect(receipt.rows[0].metadata.head_sha).toBe("8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81");
  expect(Date.parse(receipt.rows[0].metadata.expires_at_utc)).toBeGreaterThan(Date.now());
  expect(Date.parse(receipt.rows[0].metadata.expires_at_utc)-Date.parse(otp.rows[0].verified_at_utc)).toBe(30*60*1000);
  expect((await request.post("/admin/release-approval/execute").set("Authorization", "Bearer " + owner).send({})).status).toBe(404);
});

test("concurrent approvals remain single-receipt under a REPEATABLE READ database default", async () => {
  const first = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  const second = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner2).send({});
  expect(first.status).toBe(202);
  expect(second.status).toBe(202);
  const firstCode = otpFromMail("owner-test@example.invalid");
  const secondCode = otpFromMail("owner2-test@example.invalid");
  const blocker = await pool.connect();
  let pending: Promise<PromiseSettledResult<any>[]> | undefined;
  let discardBlocker = false;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["release-target:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81"]);
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    pending = Promise.allSettled([
      request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: firstCode }),
      request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner2).send({ code: secondCode }),
    ]);
    await waitForBlockedQuery("%pg_advisory_xact_lock(hashtext($1))%", blockerPid, 3_000, 2);
    await blocker.query("COMMIT");
    const outcomes = await pending;
    const results = outcomes.map((outcome) => {
      if (outcome.status === "rejected") throw outcome.reason;
      return outcome.value;
    });
    expect(results.map((result: any) => result.status).sort((a: number, b: number) => a - b)).toEqual([200, 409]);
    const receipts = await pool.query("SELECT id FROM public.approval_requests");
    expect(receipts.rows).toHaveLength(1);
    const codes = await pool.query("SELECT code_hash IS NULL AS hash_cleared,verified_at IS NOT NULL AS is_verified FROM public.bizportal_email_otp_codes ORDER BY id");
    expect(codes.rows).toHaveLength(2);
    expect(codes.rows.every((row: any) => row.hash_cleared === true && row.is_verified === true)).toBe(true);
  } finally {
    try { await blocker.query("ROLLBACK"); } catch { discardBlocker = true; }
    blocker.release(discardBlocker);
    if (pending) await pending;
  }
});

test("SMTP failure persists only an inactive attempt; resend invalidates the previous code", async () => {
  failMail = true;
  const failed = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(failed.status).toBe(503);
  const inactive = await pool.query("SELECT code_hash,expires_at<=clock_timestamp() AS expired FROM public.bizportal_email_otp_codes");
  expect(inactive.rows).toHaveLength(1);
  expect(inactive.rows[0].code_hash).toBeNull();
  expect(inactive.rows[0].expired).toBe(true);

  failMail = false;
  const first = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(first.status).toBe(202);
  const oldCode = otpFromMail("owner-test@example.invalid");
  const second = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(second.status).toBe(202);
  const currentCode = otpFromMail("owner-test@example.invalid");
  if (oldCode !== currentCode) {
    expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: oldCode })).status).toBe(401);
  } else {
    const hashes = await pool.query("SELECT code_hash FROM public.bizportal_email_otp_codes ORDER BY id");
    expect(hashes.rows[1].code_hash).toBeNull();
    expect(hashes.rows[2].code_hash).not.toBeNull();
  }
  expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: currentCode })).status).toBe(200);
  const rows = await pool.query("SELECT code_hash,verified_at IS NOT NULL AS is_verified FROM public.bizportal_email_otp_codes ORDER BY id");
  expect(rows.rows[0].code_hash).toBeNull();
  expect(rows.rows[1].code_hash).toBeNull();
  expect(rows.rows[2].code_hash).toBeNull();
  expect(rows.rows[2].is_verified).toBe(true);
});

test("fifth wrong OTP attempt irreversibly invalidates the code", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const wrongCode = code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) {
    const result = await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: wrongCode });
    expect(result.status).toBe(401);
  }
  expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code })).status).toBe(401);
  const row = await pool.query("SELECT code_hash,attempts,expires_at<=clock_timestamp() AS expired FROM public.bizportal_email_otp_codes");
  expect(row.rows[0].code_hash).toBeNull();
  expect(Number(row.rows[0].attempts)).toBe(5);
  expect(row.rows[0].expired).toBe(true);
});


test("deployment tier must be explicitly DEV even when APP_ENV is development", async () => {
  const previous = process.env.RELEASE_APPROVAL_DEPLOYMENT_TIER;
  try {
    process.env.RELEASE_APPROVAL_DEPLOYMENT_TIER = "production";
    const denied = await request.get("/admin/release-approval/target")
      .set("Host", "dev.cstlogistic.co.id:8443")
      .set("Authorization", "Bearer " + owner);
    expect(denied.status).toBe(404);
    expect(denied.body.code).toBe("RELEASE_APPROVAL_DEV_DISABLED");
  } finally {
    process.env.RELEASE_APPROVAL_DEPLOYMENT_TIER = previous ?? "dev";
  }
});

test("Owner revocation is rechecked under a row lock before approval commits", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const blocker = await pool.connect();
  let pendingVerification: Promise<PromiseSettledResult<any>[]> | undefined;
  let discardBlocker = false;
  try {
    await blocker.query("BEGIN");
    await blocker.query("UPDATE sport_center.users SET account_status='disabled' WHERE id=1");
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    pendingVerification = Promise.allSettled([
      request.post("/admin/release-approval/otp/verify")
        .set("Authorization", "Bearer " + owner).send({ code }).then((response: any) => response),
    ]);
    await waitForBlockedQuery("%sport_center.users%FOR UPDATE%", blockerPid);
    await blocker.query("COMMIT");
    const [outcome] = await pendingVerification;
    if (outcome.status === "rejected") throw outcome.reason;
    const result = outcome.value;
    expect(result.status).toBe(403);
    expect(result.body.code).toBe("RELEASE_APPROVAL_OWNER_REQUIRED");
    expect((await pool.query("SELECT id FROM public.approval_requests")).rows).toHaveLength(0);
  } finally {
    try { await blocker.query("ROLLBACK"); } catch { discardBlocker = true; }
    blocker.release(discardBlocker);
    if (pendingVerification) await pendingVerification;
    await pool.query("UPDATE sport_center.users SET account_status='active' WHERE id=1");
  }
});

test("OTP expiring while verification waits on its row lock cannot approve", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const otp = await pool.query("SELECT id FROM public.bizportal_email_otp_codes WHERE email='owner-test@example.invalid' ORDER BY id DESC LIMIT 1");
  const blocker = await pool.connect();
  let pendingVerification: Promise<PromiseSettledResult<any>[]> | undefined;
  let discardBlocker = false;
  try {
    await blocker.query("BEGIN");
    await blocker.query("UPDATE public.bizportal_email_otp_codes SET expires_at=clock_timestamp()+interval '3 seconds' WHERE id=$1",[otp.rows[0].id]);
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    pendingVerification = Promise.allSettled([
      request.post("/admin/release-approval/otp/verify")
        .set("Authorization", "Bearer " + owner).send({ code }).then((response: any) => response),
    ]);
    await waitForBlockedQuery("%SELECT id::text AS id,code_hash,attempts FROM public.bizportal_email_otp_codes%FOR UPDATE%", blockerPid);
    await blocker.query("SELECT pg_sleep(3.1)");
    await blocker.query("COMMIT");
    const [outcome] = await pendingVerification;
    if (outcome.status === "rejected") throw outcome.reason;
    const result = outcome.value;
    expect(result.status).toBe(401);
    expect(result.body.code).toBe("RELEASE_APPROVAL_OTP_INVALID");
    expect((await pool.query("SELECT id FROM public.approval_requests")).rows).toHaveLength(0);
    expect((await pool.query("SELECT code_hash FROM public.bizportal_email_otp_codes WHERE id=$1",[otp.rows[0].id])).rows[0].code_hash).toBeNull();
  } finally {
    try { await blocker.query("ROLLBACK"); } catch { discardBlocker = true; }
    blocker.release(discardBlocker);
    if (pendingVerification) await pendingVerification;
  }
}, 15_000);

test("SMTP waits outside database transactions and a superseded pending email cannot reactivate", async () => {
  let markStarted!: () => void;
  let releaseMail!: () => void;
  let firstPromise: Promise<PromiseSettledResult<any>[]> | undefined;
  let secondPromise: Promise<PromiseSettledResult<any>[]> | undefined;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let secondTimer: ReturnType<typeof setTimeout> | undefined;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const wait = new Promise<void>((resolve) => { releaseMail = resolve; });
  nextMailGate = {started:markStarted,wait};
  try {
    firstPromise = Promise.allSettled([
      request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({}).then((response: any) => response),
    ]);
    await Promise.race([
      started,
      new Promise<void>((_resolve,reject) => { startTimer=setTimeout(()=>reject(new Error("MOCK_SMTP_START_TIMEOUT")),3_000); }),
    ]);
    const firstCode = otpFromMail("owner-test@example.invalid");
    secondPromise = Promise.allSettled([
      request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({}).then((response: any) => response),
    ]);
    const secondResult = await Promise.race([
      secondPromise.then((outcomes) => ({ completed: true as const, outcomes })),
      new Promise<{completed:false}>((resolve) => {
        secondTimer = setTimeout(() => resolve({completed:false}), 3_000);
      }),
    ]);
    if (!secondResult.completed) throw new Error("SMTP_SECOND_REQUEST_BLOCKED_BY_PENDING_SEND");
    const [secondOutcome] = secondResult.outcomes;
    if (secondOutcome.status === "rejected") throw secondOutcome.reason;
    const second = secondOutcome.value;
    expect(second.status).toBe(202);
    const secondCode = otpFromMail("owner-test@example.invalid");
    releaseMail();
    const [firstOutcome] = await firstPromise;
    if (firstOutcome.status === "rejected") throw firstOutcome.reason;
    const first = firstOutcome.value;
    expect(first.status).toBe(409);
    expect(first.body.code).toBe("RELEASE_APPROVAL_OTP_SUPERSEDED");
    if (firstCode !== secondCode) {
      expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: firstCode })).status).toBe(401);
    } else {
      const hashes = await pool.query("SELECT code_hash FROM public.bizportal_email_otp_codes ORDER BY id");
      expect(hashes.rows[0].code_hash).toBeNull();
      expect(hashes.rows[1].code_hash).not.toBeNull();
    }
    expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: secondCode })).status).toBe(200);
  } finally {
    if(startTimer) clearTimeout(startTimer);
    if(secondTimer) clearTimeout(secondTimer);
    releaseMail();
    if (firstPromise) await firstPromise;
    if (secondPromise) await secondPromise;
  }
}, 15_000);

test("fourth OTP request within ten minutes is rate limited even without a created_at default", async () => {
  await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN created_at DROP DEFAULT");
  try {
    for (let i = 0; i < 3; i++) {
      const result = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
      expect(result.status).toBe(202);
    }
    const denied = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("RELEASE_APPROVAL_OTP_RATE_LIMIT");
    const rows=(await pool.query("SELECT created_at FROM public.bizportal_email_otp_codes")).rows;
    expect(rows).toHaveLength(3);
    expect(rows.every((row: any)=>row.created_at!==null)).toBe(true);
  } finally {
    await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN created_at SET DEFAULT now()");
  }
});

test("expired unverified OTP hashes are cleared by bounded opportunistic cleanup", async () => {
  await pool.query(
    "INSERT INTO public.bizportal_email_otp_codes(email,request_ip,purpose,code_hash,attempts,expires_at) VALUES('owner-test@example.invalid','test','sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81',repeat('a',64),0,clock_timestamp()-interval '1 minute')",
  );
  const before = await pool.query("SELECT code_hash FROM public.bizportal_email_otp_codes");
  expect(before.rows[0].code_hash).not.toBeNull();
  const response = await request.get("/admin/release-approval/target").set("Authorization", "Bearer " + owner);
  expect(response.status).toBe(200);
  const after = await pool.query("SELECT code_hash FROM public.bizportal_email_otp_codes");
  expect(after.rows[0].code_hash).toBeNull();
});

test("receipt insert failure rolls back OTP consumption so verification can safely retry", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  await pool.query("ALTER TABLE public.approval_requests ADD CONSTRAINT reject_release_approval_test CHECK (doc_type <> 'release_approval')");
  try {
    const failed = await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code });
    expect(failed.status).toBe(503);
    expect((await pool.query("SELECT code_hash,verified_at FROM public.bizportal_email_otp_codes")).rows[0].code_hash).not.toBeNull();
    expect((await pool.query("SELECT id FROM public.approval_requests")).rows).toHaveLength(0);
  } finally {
    await pool.query("ALTER TABLE public.approval_requests DROP CONSTRAINT reject_release_approval_test");
  }
  const retry = await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code });
  expect(retry.status).toBe(200);
  expect(typeof retry.body.approvalId).toBe("string");
});


test("session expiry during Owner row lock wait is rejected at decision time", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const expiringOwner = session(1, "owner", 5_000);
  const blocker = await pool.connect();
  let pendingVerification: Promise<PromiseSettledResult<any>[]> | undefined;
  let discardBlocker = false;
  try {
    await blocker.query("BEGIN");
    await blocker.query("UPDATE sport_center.users SET email=email WHERE id=1");
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    pendingVerification = Promise.allSettled([
      request.post("/admin/release-approval/otp/verify")
        .set("Authorization", "Bearer " + expiringOwner).send({ code }).then((response: any) => response),
    ]);
    await waitForBlockedQuery("%sport_center.users%FOR UPDATE%", blockerPid);
    await blocker.query("SELECT pg_sleep(5.1)");
    await blocker.query("COMMIT");
    const [outcome] = await pendingVerification;
    if (outcome.status === "rejected") throw outcome.reason;
    const result = outcome.value;
    expect(result.status).toBe(401);
    expect(result.body.code).toBe("RELEASE_APPROVAL_SESSION_INVALID");
    expect((await pool.query("SELECT id FROM public.approval_requests")).rows).toHaveLength(0);
  } finally {
    try { await blocker.query("ROLLBACK"); } catch { discardBlocker = true; }
    blocker.release(discardBlocker);
    if (pendingVerification) await pendingVerification;
  }
}, 15_000);

test("session validity is enforced at the OTP decision after a database lock wait", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const original = (await pool.query("SELECT id,code_hash,verified_at IS NOT NULL AS is_verified,attempts FROM public.bizportal_email_otp_codes")).rows[0];
  const blocker = await pool.connect();
  let pendingVerification: Promise<PromiseSettledResult<any>[]> | undefined;
  let discardBlocker = false;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM public.bizportal_email_otp_codes WHERE id=$1 FOR UPDATE",[original.id]);
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    const expiringOwner = session(1, "owner", 5_000);
    pendingVerification = Promise.allSettled([
      request.post("/admin/release-approval/otp/verify")
        .set("Authorization", "Bearer " + expiringOwner).send({ code }).then((response: any) => response),
    ]);
    await waitForBlockedQuery("%SELECT id::text AS id,code_hash,attempts FROM public.bizportal_email_otp_codes%FOR UPDATE%", blockerPid);
    await blocker.query("SELECT pg_sleep(5.1)");
    await blocker.query("COMMIT");
    const [outcome] = await pendingVerification;
    if (outcome.status === "rejected") throw outcome.reason;
    const result = outcome.value;
    expect(result.status).toBe(401);
    expect(result.body.code).toBe("RELEASE_APPROVAL_SESSION_INVALID");
    expect((await pool.query("SELECT id FROM public.approval_requests")).rows).toHaveLength(0);
    expect((await pool.query("SELECT id,code_hash,verified_at IS NOT NULL AS is_verified,attempts FROM public.bizportal_email_otp_codes WHERE id=$1",[original.id])).rows[0]).toEqual(original);
  } finally {
    try { await blocker.query("ROLLBACK"); } catch { discardBlocker = true; }
    blocker.release(discardBlocker);
    if (pendingVerification) await pendingVerification;
  }
}, 15_000);


test("receipt expiry remains exact UTC under alternate TimeZone and DateStyle", async () => {
  const sent = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(sent.status).toBe(202);
  const code = otpFromMail("owner-test@example.invalid");
  const reader = await pool.connect();
  let discardReader = false;
  try {
    await reader.query("BEGIN");
    await reader.query("SET LOCAL TIME ZONE 'Pacific/Honolulu'");
    await reader.query("SET LOCAL DateStyle TO 'SQL, DMY'");
    const verified = await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code });
    expect(verified.status).toBe(200);
    const result = await reader.query(
      "SELECT approval.metadata->>'expires_at_utc' AS expires_at_utc,(approval.metadata->>'expires_at_utc')::timestamptz=approval.approved_at+interval '30 minutes' AS expiry_exact,otp.verified_at=approval.approved_at AND approval.approved_at=approval.decided_at AS decision_exact FROM public.approval_requests approval JOIN public.bizportal_email_otp_codes otp ON otp.id=(approval.metadata->>'otpEvidenceId')::bigint",
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].expires_at_utc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(result.rows[0].expiry_exact).toBe(true);
    expect(result.rows[0].decision_exact).toBe(true);
  } finally {
    try { await reader.query("ROLLBACK"); } catch { discardReader = true; }
    reader.release(discardReader);
  }
});

test("schema preflight rejects reduced timestamp precision", async () => {
  await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN verified_at TYPE timestamptz(0) USING verified_at");
  try {
    const denied = await request.get("/admin/release-approval/target").set("Authorization", "Bearer " + owner);
    expect(denied.status).toBe(503);
    expect(denied.body.code).toBe("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  } finally {
    await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN verified_at TYPE timestamptz(6) USING verified_at");
  }
});

test("schema preflight rejects timezone-less verified_at", async () => {
  await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN verified_at TYPE timestamp without time zone USING verified_at AT TIME ZONE 'UTC'");
  try {
    const denied = await request.get("/admin/release-approval/target").set("Authorization", "Bearer " + owner);
    expect(denied.status).toBe(503);
    expect(denied.body.code).toBe("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  } finally {
    await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN verified_at TYPE timestamp with time zone USING verified_at AT TIME ZONE 'UTC'");
  }
});

test("schema preflight fails closed on missing columns and non-null OTP hash schema", async () => {
  await pool.query("ALTER TABLE public.approval_requests DROP COLUMN approver_role");
  try {
    const missingColumn = await request.get("/admin/release-approval/target").set("Authorization", "Bearer " + owner);
    expect(missingColumn.status).toBe(503);
    expect(missingColumn.body.code).toBe("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  } finally {
    await pool.query("ALTER TABLE public.approval_requests ADD COLUMN approver_role text NOT NULL DEFAULT 'owner'");
  }
  await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN code_hash SET NOT NULL");
  try {
    const invalidNullability = await request.get("/admin/release-approval/target").set("Authorization", "Bearer " + owner);
    expect(invalidNullability.status).toBe(503);
    expect(invalidNullability.body.code).toBe("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  } finally {
    await pool.query("ALTER TABLE public.bizportal_email_otp_codes ALTER COLUMN code_hash DROP NOT NULL");
  }
});