import { readFileSync } from "node:fs";
import { Router, type Request, type Response, type NextFunction } from "express";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import * as nodemailer from "nodemailer";
import { Pool, type Pool as PgPool, type PoolClient } from "pg";
import { getPasswordResetEmailConfig } from "../lib/passwordResetEmail.js";
import { parseReleaseApprovalTestDsn } from "../lib/releaseApprovalTestDsn.js";

const router = Router();

const TARGET = Object.freeze({
  repository: "Travelintrips/Sport-Center-Admin",
  pullRequest: 938,
  headSha: "8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81",
  environment: "production",
  purpose: "sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81",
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

async function assertReleaseApprovalSchema(): Promise<void> {
  const result = await queryReleasePool(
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
        subject:"OTP Owner - Persetujuan Release Sport Center PR #"+TARGET.pullRequest,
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
export default router;
