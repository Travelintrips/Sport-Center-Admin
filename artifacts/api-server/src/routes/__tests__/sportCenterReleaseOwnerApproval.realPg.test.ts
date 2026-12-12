import { jest, beforeAll, beforeEach, afterAll, test, expect } from "@jest/globals";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";

const url = process.env.RELEASE_APPROVAL_TEST_DATABASE_URL;
if (!url || !/^postgres(?:ql)?:\/\/[^@/]+@127\.0\.0\.1:\d+\/release_approval_ci$/.test(url)) {
  throw new Error("RELEASE_APPROVAL_ISOLATED_POSTGRES_REQUIRED");
}
if (process.env.NODE_ENV !== "test" || process.env.APP_ENV !== "development") {
  throw new Error("RELEASE_APPROVAL_TEST_ENV_REQUIRED");
}
process.env.SPORT_CENTER_RELEASE_OWNER_OTP_DEV_ENABLED = "true";
process.env.SESSION_SECRET = "isolated-release-approval-test-session-secret-000000000000000000";
process.env.SMTP_FROM = "sport-center-test@example.invalid";
process.env.SMTP_USER = "isolated-test";
process.env.SMTP_PASS = "isolated-test-only";
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "2525";
process.env.SUPABASE_DATABASE_URL = "";

const mailByRecipient = new Map<string, any>();
let failMail = false;
const mockTransport = {
  sendMail: async (message: any) => {
    if (failMail) throw new Error("SMTP_TEST_FAILURE");
    mailByRecipient.set(String(message.to).trim().toLowerCase(), message);
    return { accepted: [message.to] };
  },
  close: () => undefined,
};
jest.unstable_mockModule("nodemailer", () => ({
  default: { createTransport: () => mockTransport },
  createTransport: () => mockTransport,
}));

const pool = new Pool({ connectionString: url, max: 2 });
const session = (userId: number, role: string) => {
  const data = JSON.stringify({ userId, role, tenantId: null, exp: Date.now() + 60_000 });
  return Buffer.from(data).toString("base64") + "." +
    createHmac("sha256", process.env.SESSION_SECRET!).update(data).digest("hex");
};
const otpFromMail = (email: string): string => {
  const message = mailByRecipient.get(email.toLowerCase());
  const match = String(message?.text ?? "").match(/Kode OTP:\s*(\d{6})/);
  if (!match) throw new Error("MOCK_EMAIL_OTP_MISSING");
  return match[1];
};

let request: any;
let owner = "";
let admin = "";
let owner2 = "";
let normalizeReleaseDevDsn: (raw: string) => string;

beforeAll(async () => {
  await pool.query("CREATE SCHEMA sport_center");
  await pool.query("CREATE TABLE sport_center.users(id integer PRIMARY KEY,email text NOT NULL,role text NOT NULL,account_status text NOT NULL)");
  await pool.query("INSERT INTO sport_center.users VALUES(1,'owner-test@example.invalid','owner','active'),(2,'admin-test@example.invalid','admin','active'),(3,'owner2-test@example.invalid','owner','active')");
  await pool.query("CREATE TABLE public.bizportal_email_otp_codes(id bigserial PRIMARY KEY,email text NOT NULL,request_ip text,purpose text NOT NULL,code_hash text,attempts integer NOT NULL DEFAULT 0,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),verified_at timestamptz)");
  await pool.query("CREATE TABLE public.approval_requests(id bigserial PRIMARY KEY,company_id integer NOT NULL,module text NOT NULL,doc_type text NOT NULL,doc_id integer NOT NULL,doc_number text NOT NULL,requested_by text NOT NULL,status text NOT NULL,approved_by text NOT NULL,approved_at timestamptz NOT NULL,approver_role text NOT NULL,approval_type text NOT NULL,metadata jsonb NOT NULL,decided_by text NOT NULL,decided_at timestamptz NOT NULL)");
  owner = session(1, "owner");
  admin = session(2, "admin");
  owner2 = session(3, "owner");
  const require = createRequire(import.meta.url);
  const express = require("express");
  const supertest = require("supertest");
  const { default: router, normalizeReleaseDevDsn: normalize } = await import("../sportCenterReleaseOwnerApproval.js");
  normalizeReleaseDevDsn = normalize;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.log = { error: () => undefined }; next(); });
  app.use(router);
  request = supertest(app);
}, 30_000);

beforeEach(async () => {
  await pool.query("TRUNCATE TABLE public.approval_requests, public.bizportal_email_otp_codes RESTART IDENTITY");
  mailByRecipient.clear();
  failMail = false;
});

afterAll(async () => {
  await pool.query("DROP SCHEMA IF EXISTS sport_center CASCADE");
  await pool.query("DROP TABLE IF EXISTS public.approval_requests CASCADE");
  await pool.query("DROP TABLE IF EXISTS public.bizportal_email_otp_codes CASCADE");
  await pool.end();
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
});

test("Owner OTP route emails code and commits SHA-bound receipt in isolated PostgreSQL", async () => {
  expect((await request.get("/admin/release-approval/target").set("Host", "sc.travelintrips.co.id").set("Authorization", "Bearer " + owner)).status).toBe(404);
  expect((await request.get("/admin/release-approval/target")).status).toBe(401);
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
  expect(verified.body.target.pullRequest).toBe(915);
  expect(verified.body.target.headSha).toBe("ffc291c072556209f07e1d5bfaa1d572a213c769");
  const otp = await pool.query("SELECT code_hash,attempts,verified_at FROM public.bizportal_email_otp_codes");
  expect(otp.rows).toHaveLength(1);
  expect(otp.rows[0].code_hash).toBeNull();
  expect(Number(otp.rows[0].attempts)).toBe(1);
  expect(otp.rows[0].verified_at).not.toBeNull();
  const receipt = await pool.query("SELECT status,approver_role,approval_type,metadata FROM public.approval_requests");
  expect(receipt.rows).toHaveLength(1);
  expect(receipt.rows[0].status).toBe("approved");
  expect(receipt.rows[0].approver_role).toBe("owner");
  expect(receipt.rows[0].approval_type).toBe("signed_email_otp");
  expect(receipt.rows[0].metadata.repository).toBe("Travelintrips/Sport-Center-Admin");
  expect(receipt.rows[0].metadata.head_sha).toBe("ffc291c072556209f07e1d5bfaa1d572a213c769");
  expect(Date.parse(receipt.rows[0].metadata.expires_at_utc)).toBeGreaterThan(Date.now());
  expect((await request.post("/admin/release-approval/execute").set("Authorization", "Bearer " + owner).send({})).status).toBe(404);
});

test("concurrent approvals from two active Owners create exactly one receipt", async () => {
  const first = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  const second = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner2).send({});
  expect(first.status).toBe(202);
  expect(second.status).toBe(202);
  const firstCode = otpFromMail("owner-test@example.invalid");
  const secondCode = otpFromMail("owner2-test@example.invalid");
  const results = await Promise.all([
    request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: firstCode }),
    request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner2).send({ code: secondCode }),
  ]);
  expect(results.map((result: any) => result.status).sort((a: number, b: number) => a - b)).toEqual([200, 409]);
  const receipts = await pool.query("SELECT id FROM public.approval_requests");
  expect(receipts.rows).toHaveLength(1);
  const codes = await pool.query("SELECT code_hash,verified_at FROM public.bizportal_email_otp_codes ORDER BY id");
  expect(codes.rows).toHaveLength(2);
  expect(codes.rows.every((row: any) => row.code_hash === null && row.verified_at !== null)).toBe(true);
});

test("SMTP failure persists only an inactive attempt; resend invalidates the previous code", async () => {
  failMail = true;
  const failed = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(failed.status).toBe(503);
  const inactive = await pool.query("SELECT code_hash,expires_at FROM public.bizportal_email_otp_codes");
  expect(inactive.rows).toHaveLength(1);
  expect(inactive.rows[0].code_hash).toBeNull();
  expect(Date.parse(inactive.rows[0].expires_at)).toBeLessThanOrEqual(Date.now());

  failMail = false;
  const first = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(first.status).toBe(202);
  const oldCode = otpFromMail("owner-test@example.invalid");
  const second = await request.post("/admin/release-approval/otp/request").set("Authorization", "Bearer " + owner).send({});
  expect(second.status).toBe(202);
  const currentCode = otpFromMail("owner-test@example.invalid");
  expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: oldCode })).status).toBe(401);
  expect((await request.post("/admin/release-approval/otp/verify").set("Authorization", "Bearer " + owner).send({ code: currentCode })).status).toBe(200);
  const rows = await pool.query("SELECT code_hash,verified_at FROM public.bizportal_email_otp_codes ORDER BY id");
  expect(rows.rows[0].code_hash).toBeNull();
  expect(rows.rows[1].code_hash).toBeNull();
  expect(rows.rows[2].code_hash).toBeNull();
  expect(rows.rows[2].verified_at).not.toBeNull();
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
  const row = await pool.query("SELECT code_hash,attempts,expires_at FROM public.bizportal_email_otp_codes");
  expect(row.rows[0].code_hash).toBeNull();
  expect(Number(row.rows[0].attempts)).toBe(5);
  expect(Date.parse(row.rows[0].expires_at)).toBeLessThanOrEqual(Date.now());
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