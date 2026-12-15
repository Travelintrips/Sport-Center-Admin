import { readFileSync } from "node:fs";
import { Router, type Request, type Response, type NextFunction } from "express";
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import * as nodemailer from "nodemailer";
import { Pool, type Pool as PgPool, type PoolClient } from "pg";
import { getPasswordResetEmailConfig } from "../lib/passwordResetEmail.js";
import { parseReleaseApprovalTestDsn } from "../lib/releaseApprovalTestDsn.js";
import { bayuDelegationProof } from "../lib/bayuFinanceDelegationProof.js";
import { normalizeBayuDelegationDevDsn } from "../lib/bayuDelegationDevDsn.js";

const router = Router();

const TARGET = Object.freeze({
  repository: "Travelintrips/Sport-Center-Admin",
  pullRequest: 915,
  headSha: "a1ff588f06c78cd87ed3f0d045f9b4533c695809",
  environment: "production",
  purpose: "sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809",
});
let devPool: PgPool | null = null;

function enabled(): boolean {
  return process.env.APP_ENV === "development" &&
    process.env.RELEASE_APPROVAL_DEPLOYMENT_TIER === "dev" &&
    process.env.SPORT_CENTER_RELEASE_OWNER_OTP_DEV_ENABLED === "true" &&
    (process.env.NODE_ENV !== "test" || Boolean(process.env.RELEASE_APPROVAL_TEST_DATABASE_URL));
}
function smtpReady(): boolean {
  try { getPasswordResetEmailConfig(); return true; }
  catch { return false; }
}
function isApprovedDevHost(req: Request): boolean {
  const host = String(req.headers.host ?? "").trim().toLowerCase();
  return host === "dev.cstlogistic.co.id:8443" ||
    host === "localhost" || /^localhost:\d+$/.test(host) ||
    host === "127.0.0.1" || /^127\.0\.0\.1:\d+$/.test(host);
}
export function normalizeReleaseDevDsn(raw: string): string {
  if (/[\u0000-\u001F\u007F]/.test(raw)) throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  let uri: URL;
  try { uri = new URL(raw); } catch { throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH"); }
  const projectRef = "xssrfshdrtdfupgqwfdw";
  const sharedHost = "aws-1-ap-southeast-2.pooler.supabase.com";
  const username = decodeURIComponent(uri.username);
  const password = decodeURIComponent(uri.password);
  const hasControlCharacter = /[\u0000-\u001F\u007F]/;
  if (!username || !password || hasControlCharacter.test(username) || hasControlCharacter.test(password) ||
      /YOUR[-_ ]?(?:DATABASE[-_ ]?)?PASSWORD|YOUR_PASSWORD|\[.*PASSWORD.*\]/i.test(password)) {
    throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  }
  const queryEntries = [...uri.searchParams.entries()];
  if (queryEntries.length > 1 || queryEntries.some(([key]) => key !== "sslmode") ||
      (queryEntries.length === 1 && queryEntries[0][1].toLowerCase() !== "require")) {
    throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  }
  const shared = uri.hostname === sharedHost && username === `postgres.${projectRef}` && ["5432","6543"].includes(uri.port);
  const dedicated = uri.hostname === `db.${projectRef}.supabase.co` && username === "postgres" && uri.port === "6543";
  const sportCenterScoped = uri.hostname === `db.${projectRef}.supabase.co` && username === "sc_booking_dev_737" && uri.port === "5432";
  if (!["postgres:","postgresql:"].includes(uri.protocol) || !uri.password || uri.pathname !== "/postgres" || !(shared || dedicated || sportCenterScoped) || uri.hash) throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  if (sportCenterScoped) return uri.toString();
  uri.hostname = sharedHost;
  uri.username = `postgres.${projectRef}`;
  uri.port = "6543";
  uri.search = "";
  return uri.toString();
}

const REQUIRED_SCHEMA_COLUMNS = [
  "sport_center.users.id", "sport_center.users.email", "sport_center.users.role", "sport_center.users.account_status",
  "public.users.id", "public.users.email", "public.users.role", "public.users.system_role", "public.users.is_active", "public.users.status", "public.users.company_id",
  "public.bizportal_email_otp_codes.id", "public.bizportal_email_otp_codes.email", "public.bizportal_email_otp_codes.request_ip",
  "public.bizportal_email_otp_codes.purpose", "public.bizportal_email_otp_codes.code_hash", "public.bizportal_email_otp_codes.attempts",
  "public.bizportal_email_otp_codes.expires_at", "public.bizportal_email_otp_codes.created_at", "public.bizportal_email_otp_codes.verified_at",
  "public.approval_requests.id", "public.approval_requests.company_id", "public.approval_requests.module", "public.approval_requests.doc_type",
  "public.approval_requests.doc_id", "public.approval_requests.doc_number", "public.approval_requests.requested_by", "public.approval_requests.status",
  "public.approval_requests.approved_by", "public.approval_requests.approved_at", "public.approval_requests.approver_role", "public.approval_requests.approval_type",
  "public.approval_requests.metadata", "public.approval_requests.decided_by", "public.approval_requests.decided_at",
] as const;

async function assertReleaseApprovalSchema(query:typeof queryReleasePool=queryReleasePool): Promise<void> {
  const result = await query(
    "SELECT table_schema,table_name,column_name,is_nullable,data_type,datetime_precision FROM information_schema.columns WHERE (table_schema='sport_center' AND table_name='users') OR (table_schema='public' AND table_name IN ('users','bizportal_email_otp_codes','approval_requests'))",
  );
  const actual = new Map(result.rows.map((row: any) => [`${row.table_schema}.${row.table_name}.${row.column_name}`, row]));
  if (!REQUIRED_SCHEMA_COLUMNS.every((column) => actual.has(column))) {
    throw new Error("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  }
  const nullableColumns = ["public.bizportal_email_otp_codes.code_hash", "public.bizportal_email_otp_codes.verified_at"];
  if (nullableColumns.some((column) => actual.get(column)?.is_nullable !== "YES")) {
    throw new Error("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  }
  const metadataType = actual.get("public.approval_requests.metadata")?.data_type;
  const attemptsType = actual.get("public.bizportal_email_otp_codes.attempts")?.data_type;
  const timestamptzColumns = [
    "public.bizportal_email_otp_codes.expires_at",
    "public.bizportal_email_otp_codes.created_at",
    "public.bizportal_email_otp_codes.verified_at",
    "public.approval_requests.approved_at",
    "public.approval_requests.decided_at",
  ];
  if (!(["json", "jsonb"].includes(metadataType)) || !(["integer", "smallint", "bigint"].includes(attemptsType)) ||
      timestamptzColumns.some((column) => actual.get(column)?.data_type !== "timestamp with time zone" || actual.get(column)?.datetime_precision !== 6)) {
    throw new Error("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  }
}

async function rollbackAndDiscard(client: PoolClient): Promise<boolean> {
  try {
    await client.query("ROLLBACK");
    return false;
  } catch {
    return true;
  }
}

function pool(): PgPool {
  if (process.env.SUPABASE_DATABASE_URL) throw new Error("RELEASE_APPROVAL_PROD_DATABASE_FORBIDDEN");
  if (process.env.NODE_ENV === "test") {
    const testUrl = process.env.RELEASE_APPROVAL_TEST_DATABASE_URL;
    if (!testUrl) throw new Error("RELEASE_APPROVAL_TEST_DATABASE_UNAVAILABLE");
    const testConfig = parseReleaseApprovalTestDsn(testUrl);
    devPool ??= new Pool({
      ...testConfig,
      max: 2,
      allowExitOnIdle: true,
      options: "-c default_transaction_isolation=repeatable\\ read -c TimeZone=Pacific/Honolulu -c DateStyle=SQL,DMY",
    });
    return devPool;
  }
  const raw = process.env.SUPABASE_DATABASE_URL_DEV;
  if (!raw) throw new Error("RELEASE_APPROVAL_DEV_DATABASE_UNAVAILABLE");
  let connectionString: string;
  try {
    connectionString = normalizeReleaseDevDsn(raw);
  } catch {
    throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  }
  // Use the existing scoped CST-DEV login through the verified session pooler.
  // Never fall back to a postgres/admin login for this release service.
  const scoped = new URL(connectionString);
  const projectRef = "xssrfshdrtdfupgqwfdw";
  if (scoped.hostname !== `db.${projectRef}.supabase.co` || decodeURIComponent(scoped.username) !== "sc_booking_dev_737" || scoped.port !== "5432" || scoped.pathname !== "/postgres") {
    throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  }
  scoped.hostname = "aws-1-ap-southeast-2.pooler.supabase.com";
  scoped.username = `sc_booking_dev_737.${projectRef}`;
  scoped.port = "5432";
  scoped.search = "";
  devPool ??= new Pool({ connectionString: scoped.toString(), ssl: { ca: readFileSync("/etc/gpt02-dev/supabase-root-ca-2021.crt", "utf8"), rejectUnauthorized: true }, max: 2, connectionTimeoutMillis: 8_000, keepAlive: true, application_name: "sc-release-approval-dev" });
  return devPool;
}
async function connectReleasePool(): Promise<PoolClient> {
  const client = await pool().connect();
  if (process.env.NODE_ENV === "test") return client;
  try {
    // Supavisor session mode does not apply the startup role option reliably.
    // Rebind and verify on every checkout before any application SQL.
    await client.query("SET ROLE sc_release_approval_dev");
    const { rows } = await client.query("SELECT current_user AS effective_role, session_user AS login_role");
    if (rows[0]?.effective_role !== "sc_release_approval_dev" || rows[0]?.login_role !== "sc_booking_dev_737") {
      throw new Error("RELEASE_APPROVAL_DATABASE_ROLE_MISMATCH");
    }
    await client.query("SET default_transaction_read_only = off");
    return client;
  } catch (error) {
    client.release(true);
    throw error;
  }
}
async function queryReleasePool(sql: string, params: unknown[] = []) {
  const client = await connectReleasePool();
  try { return await client.query(sql, params); }
  finally { client.release(); }
}
export async function readReleaseApprovalTestPoolSettings(): Promise<Record<string,string>> {
  if (process.env.NODE_ENV !== "test") throw new Error("RELEASE_APPROVAL_TEST_ONLY");
  const client = await connectReleasePool();
  try {
    const result = await client.query(
      "SELECT current_setting('default_transaction_isolation') AS default_transaction_isolation,current_setting('transaction_isolation') AS transaction_isolation,current_setting('TimeZone') AS timezone,current_setting('DateStyle') AS datestyle",
    );
    return result.rows[0] ?? {};
  } finally {
    client.release();
  }
}

export async function readReleaseApprovalRuntimeReadiness(): Promise<Record<string,unknown>> {
  await assertReleaseApprovalSchema();
  const client = await connectReleasePool();
  try {
    const result = await client.query(
      "SELECT current_user AS effective_role, (SELECT count(*)::int FROM sport_center.users s JOIN public.users p ON lower(btrim(p.email))=lower(btrim(s.email)) WHERE s.role::text IN ('owner','admin') AND lower(coalesce(s.account_status,''))='active' AND p.role='super_admin' AND p.system_role='super_admin' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL) AS linked_owner_count, has_column_privilege(current_user,'sport_center.users','updated_at','UPDATE') AS sc_owner_lock, has_column_privilege(current_user,'public.users','updated_at','UPDATE') AS global_owner_lock, has_table_privilege(current_user,'public.bizportal_email_otp_codes','SELECT') AS otp_select, has_table_privilege(current_user,'public.bizportal_email_otp_codes','INSERT') AS otp_insert, has_column_privilege(current_user,'public.bizportal_email_otp_codes','code_hash','UPDATE') AS otp_hash_update, has_column_privilege(current_user,'public.bizportal_email_otp_codes','verified_at','UPDATE') AS otp_verified_update, has_table_privilege(current_user,'public.approval_requests','INSERT') AS receipt_insert",
    );
    const row = result.rows[0] ?? {};
    return {
      database: row.effective_role === "sc_release_approval_dev" ? "ok" : "wrong_role",
      linkedOwnerCount: row.linked_owner_count,
      ownerRowLocks: row.sc_owner_lock === true && row.global_owner_lock === true,
      otpAccess: row.otp_select === true && row.otp_insert === true && row.otp_hash_update === true && row.otp_verified_update === true,
      receiptInsert: row.receipt_insert === true,
      smtpConfigured: smtpReady(),
    };
  } finally {
    client.release();
  }
}

function purposeHash(email: string, code: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("RELEASE_APPROVAL_OTP_KEY_UNAVAILABLE");
  return createHmac("sha256", secret).update([email, TARGET.purpose, code].join("\0")).digest("hex");
}
function matches(saved: string, expected: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(saved) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(expected, "hex"));
}
function sessionUserId(req: Request): number {
  const userId = Number((req as any).user?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error("RELEASE_APPROVAL_OWNER_SESSION_REQUIRED");
  }
  return userId;
}
async function lockCurrentOwner(client: PoolClient, req: Request): Promise<{email:string;role:string}> {
  const result = await client.query(
    "SELECT s.email,s.role::text AS session_role,s.account_status FROM sport_center.users s JOIN public.users p ON lower(btrim(p.email))=lower(btrim(s.email)) WHERE s.id=$1 AND s.role::text IN ('owner','admin') AND lower(coalesce(s.account_status,''))='active' AND p.role='super_admin' AND p.system_role='super_admin' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL LIMIT 2 FOR UPDATE OF s,p",
    [sessionUserId(req)],
  );
  const sessionExpiresAt = Number((req as any).user?.exp);
  if (!Number.isSafeInteger(sessionExpiresAt) || sessionExpiresAt <= Date.now()) {
    throw new Error("RELEASE_APPROVAL_SESSION_INVALID");
  }
  const user = result.rows.length === 1 ? result.rows[0] : null;
  const email = String(user?.email ?? "").trim().toLowerCase();
  const role = String(user?.session_role ?? "").toLowerCase();
  const tokenRole = String((req as any).user?.role ?? "").toLowerCase();
  if (!user || !["owner","admin"].includes(role) || tokenRole !== role ||
      String(user?.account_status ?? "").toLowerCase() !== "active" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("RELEASE_APPROVAL_OWNER_REQUIRED");
  }
  return {email,role:"owner"};
}
function verifyReleaseSession(token: string | null): {userId:number;role:string;exp:number} | null {
  const secret = process.env.SESSION_SECRET;
  if (!token || !secret || secret.length < 32) return null;
  try {
    const [dataB64, signature, extra] = token.split(".");
    if (!dataB64 || !signature || extra !== undefined || !/^[a-f0-9]{64}$/.test(signature)) return null;
    const data = Buffer.from(dataB64, "base64").toString("utf8");
    const expected = createHmac("sha256", secret).update(data).digest();
    const actual = Buffer.from(signature, "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const payload = JSON.parse(data);
    if (!Number.isSafeInteger(payload.userId) || payload.userId <= 0 ||
        typeof payload.role !== "string" || !Number.isSafeInteger(payload.exp) || payload.exp <= Date.now()) return null;
    return {userId:payload.userId,role:payload.role,exp:payload.exp};
  } catch { return null; }
}
function ownerOnly(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  const rawToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const payload = verifyReleaseSession(rawToken);
  if (!payload) { res.status(401).json({code:"RELEASE_APPROVAL_SESSION_INVALID"}); return; }
  let client: PoolClient | null = null;
  void (async () => {
    try {
      client = await connectReleasePool();
      const result = await client.query(
        "SELECT s.role::text AS role,s.account_status FROM sport_center.users s JOIN public.users p ON lower(btrim(p.email))=lower(btrim(s.email)) WHERE s.id=$1 AND s.role::text IN ('owner','admin') AND lower(coalesce(s.account_status,''))='active' AND p.role='super_admin' AND p.system_role='super_admin' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL LIMIT 2",
        [payload.userId],
      );
      const account = result.rows.length === 1 ? result.rows[0] : null;
      const accountRole = String(account?.role ?? "").toLowerCase();
      if (!account || !["owner","admin"].includes(accountRole) ||
          String(account.account_status ?? "").toLowerCase() !== "active" ||
          String(payload.role ?? "").toLowerCase() !== accountRole) {
        res.status(403).json({code:"RELEASE_APPROVAL_OWNER_REQUIRED"}); return;
      }
      (req as any).user = payload;
      next();
    } catch (err) {
      req.log?.error?.({code:err instanceof Error && err.message.startsWith("RELEASE_APPROVAL_")?err.message:"DATABASE_UNAVAILABLE"},"Owner release DEV authentication failed");
      res.status(503).json({code:"RELEASE_APPROVAL_DEV_AUTH_UNAVAILABLE"});
    } finally { client?.release(); }
  })();
}
function fail(req:Request,res:any,err:unknown):void {
  const code = err instanceof Error ? err.message : "";
  req.log?.error?.({code:code.startsWith("RELEASE_APPROVAL_")?code:"UNEXPECTED"}, "Owner release approval failed");
  if (code.startsWith("RELEASE_APPROVAL_")) {
    const unauthorized = code.endsWith("_SESSION_INVALID");
    const forbidden = code.endsWith("_REQUIRED") || code.endsWith("_FORBIDDEN");
    const unavailable = code.includes("_EMAIL_") || code.endsWith("_UNAVAILABLE") || code.endsWith("_ACTIVATION_FAILED") || code.endsWith("_PERSIST_FAILED");
    res.status(unauthorized?401:forbidden?403:unavailable?503:409).json({code});
  } else res.status(503).json({code:"RELEASE_APPROVAL_UNAVAILABLE"});
}
router.get("/admin/release-approval/session-check", async (req,res) => {
  res.setHeader("Cache-Control","no-store");
  if (!enabled() || !isApprovedDevHost(req)) {
    res.status(404).json({code:"RELEASE_APPROVAL_DEV_HOST_REQUIRED"}); return;
  }
  const authHeader = req.headers.authorization;
  const rawToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const payload = verifyReleaseSession(rawToken);
  if (!payload) { res.status(401).json({code:"RELEASE_APPROVAL_SESSION_INVALID"}); return; }
  let client:PoolClient|null=null;
  try {
    client=await connectReleasePool();
    const result=await client.query(
      "SELECT s.role::text AS account_role,s.account_status,COUNT(p.id) FILTER (WHERE p.role='super_admin' AND p.system_role='super_admin' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL)::int AS linked_global_owner_count FROM sport_center.users s LEFT JOIN public.users p ON lower(btrim(p.email))=lower(btrim(s.email)) WHERE s.id=$1 GROUP BY s.id,s.role,s.account_status LIMIT 2",
      [payload.userId],
    );
    const account=result.rows.length===1?result.rows[0]:null;
    const accountRole=String(account?.account_role??"").toLowerCase();
    const tokenRole=String(payload.role??"").toLowerCase();
    const accountActive=String(account?.account_status??"").toLowerCase()==="active";
    const linkedGlobalSuperAdmin=Number(account?.linked_global_owner_count??0)===1;
    const roleMatches=tokenRole===accountRole && ["owner","admin"].includes(accountRole);
    const eligible=Boolean(account && accountActive && linkedGlobalSuperAdmin && roleMatches);
    res.json({
      sessionValid:true,
      tokenRole,
      accountFound:Boolean(account),
      accountRole:account?accountRole:null,
      accountActive,
      linkedGlobalSuperAdmin,
      roleMatches,
      eligible,
      target:TARGET
    });
  } catch(err) {
    req.log?.error?.({code:err instanceof Error && err.message.startsWith("RELEASE_APPROVAL_")?err.message:"DATABASE_UNAVAILABLE"},"Owner release session diagnostic failed");
    res.status(503).json({code:"RELEASE_APPROVAL_DEV_AUTH_UNAVAILABLE"});
  } finally { client?.release(); }
});

router.use("/admin/release-approval",
  (req,res,next) => {
    if (!enabled()) { res.status(404).json({code:"RELEASE_APPROVAL_DEV_DISABLED"}); return; }
    if (!isApprovedDevHost(req)) { res.status(404).json({code:"RELEASE_APPROVAL_DEV_HOST_REQUIRED"}); return; }
    next();
  },
  ownerOnly,
  async (req,res,next) => {
    try {
      await assertReleaseApprovalSchema();
      await clearExpiredReleaseOtpHashes();
      next();
    } catch (err) {
      req.log?.error?.({code:err instanceof Error && err.message.startsWith("RELEASE_APPROVAL_")?err.message:"SCHEMA_UNAVAILABLE"},"Owner release approval schema preflight failed");
      res.status(503).json({code:"RELEASE_APPROVAL_SCHEMA_UNAVAILABLE"});
    }
  },
);

router.get("/admin/release-approval/target", (_req,res) => {
  res.setHeader("Cache-Control","no-store");
  res.json({status:"ready",target:TARGET,otpEnabled:smtpReady()});
});

async function expireOtpReservation(id: string, email: string): Promise<void> {
  const client = await connectReleasePool();
  let committed = false;
  let discardClient = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [email + ":" + TARGET.purpose]);
    await client.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp() WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL",
      [id,email,TARGET.purpose],
    );
    await client.query("COMMIT");
    committed = true;
  } catch (err) {
    if (!committed) discardClient = await rollbackAndDiscard(client);
    throw err;
  } finally {
    client.release(discardClient);
  }
}

async function clearExpiredReleaseOtpHashes(): Promise<void> {
  await queryReleasePool(
    "WITH expired AS (SELECT id FROM public.bizportal_email_otp_codes WHERE purpose=$1 AND verified_at IS NULL AND code_hash IS NOT NULL AND expires_at<=clock_timestamp() ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED) UPDATE public.bizportal_email_otp_codes AS otp SET code_hash=NULL FROM expired WHERE otp.id=expired.id",
    [TARGET.purpose],
  );
}

router.post("/admin/release-approval/otp/request", async (req,res) => {
  if (!smtpReady()) { res.status(503).json({code:"RELEASE_APPROVAL_EMAIL_NOT_CONFIGURED"}); return; }
  let reservationClient:PoolClient|null=null;
  let reservationCommitted=false;
  let reservationDiscardClient=false;
  let email="";
  let code="";
  let otpId="";
  try {
    reservationClient=await connectReleasePool();
    await reservationClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const owner=await lockCurrentOwner(reservationClient,req);
    email=owner.email;
    await reservationClient.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+TARGET.purpose]);
    const rate=await reservationClient.query(
      "SELECT count(*)::int AS n FROM public.bizportal_email_otp_codes WHERE email=$1 AND purpose=$2 AND created_at>clock_timestamp()-interval '10 minutes'",
      [email,TARGET.purpose],
    );
    if(Number(rate.rows[0]?.n??0)>=3) throw new Error("RELEASE_APPROVAL_OTP_RATE_LIMIT");
    await reservationClient.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp() WHERE email=$1 AND purpose=$2 AND verified_at IS NULL",
      [email,TARGET.purpose],
    );
    code=String(randomInt(0,1_000_000)).padStart(6,"0");
    const inserted=await reservationClient.query(
      "INSERT INTO public.bizportal_email_otp_codes(email,request_ip,purpose,code_hash,attempts,expires_at,created_at) VALUES($1,$2,$3,NULL,0,clock_timestamp()+interval '5 minutes',clock_timestamp()) RETURNING id::text AS id",
      [email,String(req.ip??"unknown").slice(0,255),TARGET.purpose],
    );
    otpId=String(inserted.rows[0]?.id??"");
    if(!/^\d+$/.test(otpId)) throw new Error("RELEASE_APPROVAL_OTP_PERSIST_FAILED");
    await reservationClient.query("COMMIT");
    reservationCommitted=true;
  } catch(err) {
    if(reservationClient&&!reservationCommitted) reservationDiscardClient=await rollbackAndDiscard(reservationClient);
    fail(req,res,err);
    return;
  } finally {
    reservationClient?.release(reservationDiscardClient);
  }

  try {
    const mail=getPasswordResetEmailConfig();
    const transporter=nodemailer.createTransport(mail.options);
    try {
      const sent=await transporter.sendMail({
        from:mail.from,to:email,
        subject:"OTP Owner - Persetujuan Release Sport Center PR #915",
        text:[
          "Kode OTP: " + code,
          "Persetujuan release Sport Center.",
          "Repository: "+TARGET.repository,
          "Pull Request: #"+TARGET.pullRequest,
          "Commit SHA: "+TARGET.headSha,
          "Target: "+TARGET.environment,
          "Berlaku 5 menit. Maksimal 5 percobaan. Jangan bagikan kode ini.",
          "OTP login dan OTP koreksi settlement tidak dapat digunakan untuk persetujuan ini.",
          "Jika Anda tidak meminta persetujuan ini, abaikan email.",
        ].join("\n"),
      });
      const accepted=Array.isArray(sent.accepted)&&sent.accepted.some((recipient:any)=>String(typeof recipient === "string" ? recipient : recipient?.address ?? "").trim().toLowerCase()===email);
      if(!accepted) throw new Error("RELEASE_APPROVAL_EMAIL_DELIVERY_FAILED");
    } finally {
      transporter.close();
    }
  } catch(err) {
    try { await expireOtpReservation(otpId,email); }
    catch(cleanupError) {
      req.log?.error?.({code:"RELEASE_APPROVAL_OTP_RESERVATION_CLEANUP_FAILED"},"Owner release OTP reservation cleanup failed");
    }
    fail(req,res,new Error("RELEASE_APPROVAL_EMAIL_DELIVERY_FAILED"));
    return;
  }

  let activationClient:PoolClient|null=null;
  let activationCommitted=false;
  let activationDiscardClient=false;
  try {
    activationClient=await connectReleasePool();
    await activationClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await activationClient.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+TARGET.purpose]);
    const activated=await activationClient.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=$1,expires_at=clock_timestamp()+interval '5 minutes' WHERE id=$2 AND email=$3 AND purpose=$4 AND code_hash IS NULL AND verified_at IS NULL AND expires_at>clock_timestamp() RETURNING id::text AS id",
      [purposeHash(email,code),otpId,email,TARGET.purpose],
    );
    if(activated.rows.length!==1) throw new Error("RELEASE_APPROVAL_OTP_SUPERSEDED");
    await activationClient.query("COMMIT");
    activationCommitted=true;
    res.status(202).json({status:"otp_sent",expiresInSeconds:300,target:TARGET});
  } catch(err) {
    if(activationClient&&!activationCommitted) activationDiscardClient=await rollbackAndDiscard(activationClient);
    fail(req,res,err);
  } finally {
    activationClient?.release(activationDiscardClient);
  }
});

router.post("/admin/release-approval/otp/verify", async (req,res) => {
  let client:PoolClient|null=null;
  let committed=false;
  let discardClient=false;
  try {
    const code=req.body?.code;
    if(typeof code!=="string"||! /^\d{6}$/.test(code)){res.status(400).json({code:"RELEASE_APPROVAL_OTP_INVALID"});return;}
    client=await connectReleasePool();
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const {email,role}=await lockCurrentOwner(client,req);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+TARGET.purpose]);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      ["release-target:"+TARGET.repository+":"+TARGET.pullRequest+":"+TARGET.headSha],
    );
    await client.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL WHERE email=$1 AND purpose=$2 AND verified_at IS NULL AND code_hash IS NOT NULL AND expires_at<=clock_timestamp()",
      [email,TARGET.purpose],
    );
    const found=await client.query(
      "SELECT id::text AS id,code_hash,attempts FROM public.bizportal_email_otp_codes WHERE email=$1 AND purpose=$2 AND verified_at IS NULL AND attempts<5 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",
      [email,TARGET.purpose],
    );
    const otp=found.rows[0];
    // All approval locks are held before taking one full-precision database decision instant.
    const decision=await client.query(
      "WITH decision AS MATERIALIZED (SELECT clock_timestamp() AS decided_at) SELECT to_char(decided_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS decided_at,floor(extract(epoch FROM decided_at)*1000)::bigint AS decision_epoch_ms FROM decision",
    );
    const decisionAt=String(decision.rows[0]?.decided_at??"");
    const decisionEpochMs=Number(decision.rows[0]?.decision_epoch_ms);
    if(!decisionAt||!Number.isSafeInteger(decisionEpochMs)) throw new Error("RELEASE_APPROVAL_DECISION_TIME_INVALID");
    const sessionExpiresAt=Number((req as any).user?.exp);
    if(!Number.isSafeInteger(sessionExpiresAt)||sessionExpiresAt<=decisionEpochMs) throw new Error("RELEASE_APPROVAL_SESSION_INVALID");
    const expectedHash=purposeHash(email,code);
    if(!otp||!matches(String(otp.code_hash??""),expectedHash)){
      if(otp){
        const attemptUpdate=await client.query(
          "UPDATE public.bizportal_email_otp_codes SET attempts=LEAST(attempts+1,5),code_hash=CASE WHEN attempts+1>=5 THEN NULL ELSE code_hash END,expires_at=CASE WHEN attempts+1>=5 THEN $4::timestamptz ELSE expires_at END WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL AND attempts<5 AND expires_at>$4::timestamptz AND code_hash IS NOT NULL",
          [otp.id,email,TARGET.purpose,decisionAt],
        );
        if(attemptUpdate.rowCount===0){
          await client.query(
            "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=$4::timestamptz WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL AND code_hash IS NOT NULL AND expires_at<=$4::timestamptz",
            [otp.id,email,TARGET.purpose,decisionAt],
          );
        }
      }
      await client.query("COMMIT"); committed=true;
      res.status(401).json({code:"RELEASE_APPROVAL_OTP_INVALID"});return;
    }
    const consumed=await client.query(
      "UPDATE public.bizportal_email_otp_codes SET verified_at=$5::timestamptz,code_hash=NULL WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL AND attempts<5 AND expires_at>$5::timestamptz AND code_hash=$4 RETURNING id::text AS id,verified_at::text AS verified_at,to_char((verified_at+interval '30 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS receipt_expires_at",
      [otp.id,email,TARGET.purpose,expectedHash,decisionAt],
    );
    if(consumed.rows.length!==1){
      await client.query(
        "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=$4::timestamptz WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL AND expires_at<=$4::timestamptz",
        [otp.id,email,TARGET.purpose,decisionAt],
      );
      await client.query("COMMIT"); committed=true;
      res.status(401).json({code:"RELEASE_APPROVAL_OTP_INVALID"});return;
    }
    const expiresAt=String(consumed.rows[0].receipt_expires_at??"");
    if(!expiresAt) throw new Error("RELEASE_APPROVAL_DECISION_TIME_INVALID");
    const duplicate=await client.query(
      "SELECT id FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type='release_approval' AND doc_id=$1 AND status='approved' AND metadata->>'repository'=$2 AND metadata->>'head_sha'=$3 AND (metadata->>'expires_at_utc')::timestamptz>$4::timestamptz LIMIT 1",
      [TARGET.pullRequest,TARGET.repository,TARGET.headSha,decisionAt],
    );
    if(duplicate.rows.length){
      await client.query("UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp() WHERE email=$1 AND purpose=$2 AND id<>$3 AND verified_at IS NULL",[email,TARGET.purpose,otp.id]);
      await client.query("COMMIT"); committed=true;
      res.status(409).json({code:"RELEASE_APPROVAL_ALREADY_EXISTS"});return;
    }
    await client.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp() WHERE email=$1 AND purpose=$2 AND id<>$3 AND verified_at IS NULL",
      [email,TARGET.purpose,otp.id],
    );
    const metadata={
      purpose:"sport_center_release_approval_v1",
      repository:TARGET.repository,
      pullRequest:TARGET.pullRequest,
      head_sha:TARGET.headSha,
      target_environment:TARGET.environment,
      otpEvidenceId:String(otp.id),
      expires_at_utc:expiresAt,
    };
    const saved=await client.query(
      "INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approved_by,approved_at,approver_role,approval_type,metadata,decided_by,decided_at) VALUES(1,'sport_center','release_approval',$1,$2,$3,'approved',$3,$5,$4,'signed_email_otp',$6::jsonb,$3,$5) RETURNING id::text AS id",
      [TARGET.pullRequest,"SC-RELEASE-PR"+TARGET.pullRequest+"-"+TARGET.headSha.slice(0,8),email,role,decisionAt,JSON.stringify(metadata)],
    );
    const approvalId=String(saved.rows[0]?.id??"");
    if(!/^\d+$/.test(approvalId)) throw new Error("RELEASE_APPROVAL_RECEIPT_PERSIST_FAILED");
    await client.query("COMMIT"); committed=true;
    res.json({status:"approved",approvalId,releaseReference:"approval_requests:"+approvalId,target:TARGET,expiresInSeconds:1800});
  } catch(err) {
    if(client&&!committed) discardClient=await rollbackAndDiscard(client);
    fail(req,res,err);
  } finally { client?.release(discardClient); }
});
// Separate case-only DEV delegation workflow; the existing release target
// and its OTP purpose are unchanged. No financial posting endpoint is added.
function delegationEnabled(): boolean {
  return process.env.APP_ENV==="development" && process.env.RELEASE_APPROVAL_DEPLOYMENT_TIER==="dev" &&
    process.env.BAYU_FINANCE_DELEGATION_OTP_DEV_ENABLED==="true" &&
    (process.env.NODE_ENV!=="test" || Boolean(process.env.RELEASE_APPROVAL_TEST_DATABASE_URL));
}
let delegationOtpPool:PgPool|null=null;
async function connectDelegationOtpPool():Promise<PoolClient> {
  // The only exception is the existing guarded, localhost disposable test pool.
  if(process.env.NODE_ENV==="test")return connectReleasePool();
  if(process.env.SUPABASE_DATABASE_URL||!delegationEnabled())throw new Error("BAYU_DELEGATION_DATABASE_SCOPE_DENIED");
  const connectionString=normalizeBayuDelegationDevDsn(process.env.BAYU_DELEGATION_OTP_DATABASE_URL_DEV??"");
  delegationOtpPool??=new Pool({connectionString,ssl:{ca:readFileSync("/etc/gpt02-dev/supabase-root-ca-2021.crt","utf8"),rejectUnauthorized:true},
    max:2,connectionTimeoutMillis:8000,keepAlive:true,application_name:"sc-bayu-delegation-otp-dev"});
  const client=await delegationOtpPool.connect();
  try {
    await client.query("SET ROLE sc_bayu_delegation_otp_dev");
    const {rows}=await client.query("SELECT current_user AS effective_role,session_user AS login_role");
    if(rows[0]?.effective_role!=="sc_bayu_delegation_otp_dev"||rows[0]?.login_role!=="sc_bayu_otp_login_dev")
      throw new Error("BAYU_DELEGATION_DATABASE_ROLE_MISMATCH");
    return client;
  }catch(err){client.release(true);throw err}
}
async function queryDelegationOtpPool(statement:string,params:unknown[]=[]){
  const client=await connectDelegationOtpPool();
  try{return await client.query(statement,params)}finally{client.release()}
}
// This case-only role has read-only identity privileges; the separate existing
// release-approval row-lock path remains unchanged. Recheck at issue,
// post-delivery activation, verification and again when the grant is used.
async function readCurrentDelegationOwner(client:PoolClient,req:Request):Promise<{email:string}> {
  const result=await client.query(
    "SELECT s.email,s.role::text AS session_role,s.account_status FROM sport_center.users s JOIN public.users p ON lower(btrim(p.email))=lower(btrim(s.email)) WHERE s.id=$1 AND s.role::text IN ('owner','admin') AND lower(coalesce(s.account_status,''))='active' AND p.role='super_admin' AND p.system_role='super_admin' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL LIMIT 2",
    [sessionUserId(req)]);
  const expires=Number((req as any).user?.exp);const row=result.rows[0];
  const email=String(row?.email??"").trim().toLowerCase();
  if(!Number.isSafeInteger(expires)||expires<=Date.now()||result.rows.length!==1||
     String(row?.session_role)!==String((req as any).user?.role)||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
     throw new Error("RELEASE_APPROVAL_DELEGATION_OWNER_REQUIRED");
  return {email};
}
function delegationOwnerOnly(req:Request,res:Response,next:NextFunction):void {
  const auth=req.headers.authorization;
  const payload=verifyReleaseSession(auth?.startsWith("Bearer ")?auth.slice(7):null);
  if(!payload){res.status(401).json({code:"BAYU_DELEGATION_SESSION_INVALID"});return}
  (req as any).user=payload;
  void(async()=>{
    let client:PoolClient|null=null;
    try{client=await connectDelegationOtpPool();await readCurrentDelegationOwner(client,req);next()}
    catch(err){const denied=err instanceof Error&&err.message==="RELEASE_APPROVAL_DELEGATION_OWNER_REQUIRED";
      res.status(denied?403:503).json({code:denied?"BAYU_DELEGATION_OWNER_REQUIRED":"BAYU_DELEGATION_AUTH_UNAVAILABLE"})}
    finally{client?.release()}
  })();
}
const delegationRoot="/admin/bayu-finance-delegation";
router.use(delegationRoot,(req,res,next)=>{
  if(!delegationEnabled() || !isApprovedDevHost(req)){res.status(404).json({code:"BAYU_DELEGATION_OTP_DISABLED"});return}
  next();
},delegationOwnerOnly,async(req,res,next)=>{
  try {await assertReleaseApprovalSchema(queryDelegationOtpPool);next()}
  catch(err){req.log?.error?.({code:"BAYU_DELEGATION_SCHEMA_UNAVAILABLE"},"Delegation schema preflight failed");
    res.status(503).json({code:"BAYU_DELEGATION_SCHEMA_UNAVAILABLE"})}
});
function delegationHash(email:string,purpose:string,code:string):string {
  const secret=process.env.SESSION_SECRET;
  if(!secret || secret.length<32)throw new Error("RELEASE_APPROVAL_OTP_KEY_UNAVAILABLE");
  return createHmac("sha256",secret).update([email,purpose,code].join("\0")).digest("hex");
}
async function readDelegationTarget(client:PoolClient,req:Request,proposalId:string) {
  const owner=await readCurrentDelegationOwner(client,req);
  const revision=process.env.SC_DEV_REVISION??"";
  const email=(process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV??"").trim().toLowerCase();
  if(!/^[a-f0-9]{40}$/.test(revision)||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email===owner.email)
    throw new Error("RELEASE_APPROVAL_DELEGATION_TARGET_REQUIRED");
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["bayu-finance-delegation:"+proposalId]);
  const rows=await client.query(
    "SELECT id::text,requested_by,status,approver_role,approval_type,metadata,approved_by,approved_at,decided_by,decided_at FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type='bayu_historical_finance_delegation_proposal' AND doc_id=80 AND id::text=$1 LIMIT 2",[proposalId]);
  const proposal=rows.rows[0];const m=proposal?.metadata;
  if(rows.rows.length!==1||proposal.requested_by.trim().toLowerCase()!==owner.email||proposal.status!=="pending"||
    proposal.approver_role!=="owner"||proposal.approval_type!=="historical_finance_delegation_proposal"||
    proposal.approved_by!==null||proposal.approved_at!==null||proposal.decided_by!==null||proposal.decided_at!==null||
    m?.purpose!=="sc-bayu-80-finance-delegation-v1"||m?.proposalOnly!==true||m?.grantActive!==false||
    m?.revision!==revision||m?.scope!=="DEV_CASE_80_ONLY"||m?.permission!=="ACCOUNTING_DRAFT_ASSESSMENT_ONLY"||
    m?.maxGrantSeconds!==1800||m?.ownerOtpVerified!==false||m?.financePostingAllowed!==false||m?.executionAllowed!==false||
    typeof m?.requestId!=="string"||! /^[1-9][0-9]{0,18}$/.test(m.requestId)||
    typeof m?.snapshotDigest!=="string"||! /^[a-f0-9]{64}$/.test(m.snapshotDigest))
      throw new Error("RELEASE_APPROVAL_DELEGATION_PROPOSAL_REQUIRED");
  const requests=await client.query(
    "SELECT requested_by,status,approver_role,approval_type,metadata,approved_by,approved_at,decided_by,decided_at FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type='bayu_historical_duplicate_review' AND doc_id=80 AND id::text=$1 LIMIT 2",[m.requestId]);
  const r=requests.rows[0];const rm=r?.metadata;
  if(requests.rows.length!==1||r.requested_by.trim().toLowerCase()!==owner.email||r.status!=="pending"||
    r.approver_role!=="finance_approver"||r.approval_type!=="historical_duplicate_review_request"||
    r.approved_by!==null||r.approved_at!==null||r.decided_by!==null||r.decided_at!==null||
    rm?.purpose!=="sc-bayu-80-historical-duplicate-finance-review-v1"||rm?.requestOnly!==true||
    rm?.executionAllowed!==false||rm?.snapshotDigest!==m.snapshotDigest||rm?.snapshotVersion!=="v9"||
    rm?.membershipId!==80||rm?.duplicateMembershipPaymentId!==51||rm?.octoberMembershipPaymentId!==75||
    rm?.originalSportCenterJournalId!==1128||rm?.duplicatePublicEntryId!==33462||rm?.preservePublicEntryId!==33443||
    rm?.draftPostingDate!=="2026-09-08"||rm?.cashOutflowAllowed!==false||rm?.novemberReceiptCreationAllowed!==false)
    throw new Error("RELEASE_APPROVAL_DELEGATION_REVIEW_REQUIRED");
  const delegates=await client.query(
    "SELECT s.id::text AS sc_id,p.id::text AS global_id FROM sport_center.users s JOIN public.users p ON lower(btrim(s.email))=lower(btrim(p.email)) WHERE lower(btrim(s.email))=$1 AND s.role::text='admin' AND lower(coalesce(s.account_status,''))='active' AND p.role='admin' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL AND p.system_role IS NULL LIMIT 2",
    [email]);
  const d=delegates.rows[0];
  if(delegates.rows.length!==1||d.sc_id!==m.delegateSportCenterId||d.global_id!==m.delegateGlobalId)
    throw new Error("RELEASE_APPROVAL_DELEGATION_TARGET_REQUIRED");
  const digest=createHash("sha256").update(JSON.stringify([
    "sc-bayu-80-finance-delegation-v1",revision,m.requestId,m.snapshotDigest,owner.email,d.sc_id,d.global_id,email,
    "ACCOUNTING_DRAFT_ASSESSMENT_ONLY",1800,
  ])).digest("hex");
  const purpose="sc-bayu-80-finance-delegation-v1:"+digest;
  if(m.contextDigest!==digest||m.ownerOtpPurpose!==purpose)throw new Error("RELEASE_APPROVAL_DELEGATION_CONTEXT_REQUIRED");
  const grants=await client.query(
    "SELECT id FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type='bayu_historical_finance_delegation_grant' AND doc_id=80 AND metadata->>'proposalId'=$1 LIMIT 1",[proposalId]);
  if(grants.rows.length)throw new Error("RELEASE_APPROVAL_DELEGATION_ALREADY_EXISTS");
  return {email:owner.email,delegateEmail:email,proposalId,purpose,contextDigest:digest,revision,requestId:m.requestId as string,
    snapshotDigest:m.snapshotDigest as string,delegateSportCenterId:d.sc_id as string,delegateGlobalId:d.global_id as string};
}
async function delegationTx<T>(fn:(client:PoolClient)=>Promise<T>):Promise<T> {
  const client=await connectDelegationOtpPool();let committed=false;let discard=false;
  try {await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");const ret=await fn(client);
    await client.query("COMMIT");committed=true;return ret}
  catch(err){if(!committed)discard=await rollbackAndDiscard(client);throw err}
  finally{client.release(discard)}
}
const validProposalId=(v:unknown):v is string=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v);
router.post(delegationRoot+"/otp/request",async(req,res)=>{
  const proposalId=req.body?.proposalId;
  if(!validProposalId(proposalId)||Object.keys(req.body??{}).length!==1){res.status(400).json({code:"BAYU_DELEGATION_OTP_INVALID"});return}
  if(!smtpReady()){res.status(503).json({code:"BAYU_DELEGATION_EMAIL_NOT_CONFIGURED"});return}
  try {
    const code=String(randomInt(0,1_000_000)).padStart(6,"0");
    const reservation=await delegationTx(async client=>{
      const target=await readDelegationTarget(client,req,proposalId);
      const rate=await client.query("SELECT count(*)::int AS n FROM public.bizportal_email_otp_codes WHERE email=$1 AND purpose=$2 AND created_at>clock_timestamp()-interval '10 minutes'",[target.email,target.purpose]);
      if(Number(rate.rows[0]?.n??0)>=3)throw new Error("RELEASE_APPROVAL_OTP_RATE_LIMIT");
      await client.query("UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp() WHERE email=$1 AND purpose=$2 AND verified_at IS NULL",[target.email,target.purpose]);
      const inserted=await client.query("INSERT INTO public.bizportal_email_otp_codes(email,request_ip,purpose,code_hash,attempts,expires_at,created_at) VALUES($1,$2,$3,NULL,0,clock_timestamp()+interval '5 minutes',clock_timestamp()) RETURNING id::text AS id",[target.email,String(req.ip??"unknown").slice(0,255),target.purpose]);
      const id=String(inserted.rows[0]?.id??"");
      if(!validProposalId(id))throw new Error("RELEASE_APPROVAL_OTP_PERSIST_FAILED");
      return {target,id};
    });
    try {
      const mail=getPasswordResetEmailConfig();
      const transporter=nodemailer.createTransport(mail.options);
      try{
        const sent=await transporter.sendMail({from:mail.from,to:reservation.target.email,
          subject:"OTP Owner - Delegasi Finance Sport Center DEV",
          text:["Kode OTP: "+code,"Delegasi review draft akuntansi khusus kasus Bayu di DEV.",
            "Akun reviewer: "+reservation.target.delegateEmail,"Maksimal 30 menit; tidak memberi izin posting, refund, atau perubahan role.",
            "OTP berlaku 5 menit, maksimal 5 percobaan. Jangan bagikan kode ini."].join("\n")});
        if(!Array.isArray(sent.accepted)||!sent.accepted.some((v:any)=>String(typeof v==="string"?v:v?.address??"").trim().toLowerCase()===reservation.target.email))
          throw new Error("RELEASE_APPROVAL_EMAIL_DELIVERY_FAILED");
      }finally{transporter.close()}
    }catch(err){
      // Reservation deliberately has no usable code hash if delivery fails.
      await delegationTx(async client=>{await client.query("UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp() WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL",
        [reservation.id,reservation.target.email,reservation.target.purpose])});
      throw new Error("RELEASE_APPROVAL_EMAIL_DELIVERY_FAILED");
    }
    await delegationTx(async client=>{
      const target=await readDelegationTarget(client,req,proposalId);
      if(target.contextDigest!==reservation.target.contextDigest)throw new Error("RELEASE_APPROVAL_DELEGATION_CONTEXT_REQUIRED");
      const activated=await client.query("UPDATE public.bizportal_email_otp_codes SET code_hash=$1,expires_at=clock_timestamp()+interval '5 minutes' WHERE id=$2 AND email=$3 AND purpose=$4 AND code_hash IS NULL AND verified_at IS NULL AND expires_at>clock_timestamp() RETURNING id",
        [delegationHash(target.email,target.purpose,code),reservation.id,target.email,target.purpose]);
      if(activated.rowCount!==1)throw new Error("RELEASE_APPROVAL_OTP_SUPERSEDED");
    });
    res.status(202).json({status:"otp_sent",proposalId,expiresInSeconds:300,executionAllowed:false});
  }catch(err){fail(req,res,err)}
});

router.post(delegationRoot+"/otp/verify",async(req,res)=>{
  const proposalId=req.body?.proposalId;const code=req.body?.code;
  if(!validProposalId(proposalId)||typeof code!=="string"||! /^\d{6}$/.test(code)||Object.keys(req.body??{}).length!==2){
    res.status(400).json({code:"BAYU_DELEGATION_OTP_INVALID"});return}
  try {
    const receipt=await delegationTx(async client=>{
      const t=await readDelegationTarget(client,req,proposalId);
      const found=await client.query("SELECT id::text,code_hash FROM public.bizportal_email_otp_codes WHERE email=$1 AND purpose=$2 AND verified_at IS NULL AND attempts<5 AND expires_at>clock_timestamp() ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",[t.email,t.purpose]);
      const otp=found.rows[0];const expected=delegationHash(t.email,t.purpose,code);
      if(!otp||!matches(String(otp.code_hash??""),expected)){
        if(otp)await client.query("UPDATE public.bizportal_email_otp_codes SET attempts=LEAST(attempts+1,5),code_hash=CASE WHEN attempts+1>=5 THEN NULL ELSE code_hash END WHERE id=$1 AND verified_at IS NULL AND attempts<5 AND expires_at>clock_timestamp() AND code_hash IS NOT NULL",[otp.id]);
        return null;
      }
      const consumed=await client.query("WITH decision AS MATERIALIZED (SELECT clock_timestamp() AS at) UPDATE public.bizportal_email_otp_codes SET verified_at=decision.at,code_hash=NULL FROM decision WHERE id=$1 AND email=$2 AND purpose=$3 AND verified_at IS NULL AND code_hash=$4 AND attempts<5 AND expires_at>decision.at RETURNING to_char(verified_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS verified_at,to_char((verified_at+interval '30 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS expires_at",
        [otp.id,t.email,t.purpose,expected]);
      if(consumed.rowCount!==1)return null;
      const at=consumed.rows[0].verified_at;const expiresAt=consumed.rows[0].expires_at;
      if(!at||!expiresAt||Number((req as any).user?.exp)<=Date.parse(at))throw new Error("RELEASE_APPROVAL_SESSION_INVALID");
      const metadata={purpose:"sc-bayu-80-finance-delegation-grant-v1",proposalId,requestId:t.requestId,
        contextDigest:t.contextDigest,snapshotDigest:t.snapshotDigest,revision:t.revision,
        delegateSportCenterId:t.delegateSportCenterId,delegateGlobalId:t.delegateGlobalId,
        scope:"DEV_CASE_80_ONLY",permission:"ACCOUNTING_DRAFT_ASSESSMENT_ONLY",otpEvidenceId:String(otp.id),
        otpPurpose:t.purpose,verifiedAt:at,expiresAt,grantActive:true,ownerOtpVerified:true,
        financePostingAllowed:false,executionAllowed:false};
      const inserted=await client.query("INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approved_by,approved_at,approver_role,approval_type,metadata,decided_by,decided_at) VALUES(1,'sport_center','bayu_historical_finance_delegation_grant',80,'SC-BAYU-80-20261214',$1,'approved',$1,$2::timestamptz,'owner','signed_email_otp',$3::jsonb,$1,$2::timestamptz) RETURNING id::text AS id",[t.email,at,JSON.stringify({...metadata,proofSignature:bayuDelegationProof(metadata,t.email)})]);
      const grantId=String(inserted.rows[0]?.id??"");
      if(!validProposalId(grantId))throw new Error("RELEASE_APPROVAL_RECEIPT_PERSIST_FAILED");
      return {grantId,expiresAt};
    });
    if(!receipt){res.status(401).json({code:"BAYU_DELEGATION_OTP_INVALID"});return}
    res.json({status:"delegation_receipt_recorded",proposalId,...receipt,expiresInSeconds:1800,
      permission:"ACCOUNTING_DRAFT_ASSESSMENT_ONLY",assessmentAccessEnabled:false,executionAllowed:false,financePostingAllowed:false});
  } catch(err){fail(req,res,err)}
});

export default router;
