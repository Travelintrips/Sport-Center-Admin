import { Router, type Request, type Response, type NextFunction } from "express";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import * as nodemailer from "nodemailer";
import { Pool, type Pool as PgPool, type PoolClient } from "pg";
import { getPasswordResetEmailConfig } from "../lib/passwordResetEmail";

const router = Router();

const TARGET = Object.freeze({
  repository: "Travelintrips/Sport-Center-Admin",
  pullRequest: 915,
  headSha: "ffc291c072556209f07e1d5bfaa1d572a213c769",
  environment: "production",
  purpose: "sport-center-release:Travelintrips/Sport-Center-Admin:915:ffc291c072556209f07e1d5bfaa1d572a213c769",
});
let devPool: PgPool | null = null;

function enabled(): boolean {
  return process.env.APP_ENV === "development" &&
    process.env.SPORT_CENTER_RELEASE_OWNER_OTP_DEV_ENABLED === "true" &&
    (process.env.NODE_ENV !== "test" || Boolean(process.env.RELEASE_APPROVAL_TEST_DATABASE_URL));
}
export function normalizeReleaseDevDsn(raw: string): string {
  let uri: URL;
  try { uri = new URL(raw); } catch { throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH"); }
  const projectRef = "xssrfshdrtdfupgqwfdw";
  const sharedHost = "aws-1-ap-southeast-2.pooler.supabase.com";
  const password = decodeURIComponent(uri.password);
  if (/YOUR[-_ ]?(?:DATABASE[-_ ]?)?PASSWORD|YOUR_PASSWORD|\[.*PASSWORD.*\]/i.test(password)) throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  const queryEntries = [...uri.searchParams.entries()];
  if (queryEntries.length > 1 || queryEntries.some(([key]) => key !== "sslmode") ||
      (queryEntries.length === 1 && queryEntries[0][1].toLowerCase() !== "require")) {
    throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  }
  const shared = uri.hostname === sharedHost && decodeURIComponent(uri.username) === `postgres.${projectRef}` && ["5432","6543"].includes(uri.port);
  const dedicated = uri.hostname === `db.${projectRef}.supabase.co` && decodeURIComponent(uri.username) === "postgres" && uri.port === "6543";
  if (!["postgres:","postgresql:"].includes(uri.protocol) || !uri.password || uri.pathname !== "/postgres" || !(shared || dedicated) || uri.hash) throw new Error("RELEASE_APPROVAL_DATABASE_PROJECT_MISMATCH");
  uri.hostname = sharedHost;
  uri.username = `postgres.${projectRef}`;
  uri.port = "6543";
  uri.search = "";
  return uri.toString();
}

const REQUIRED_SCHEMA_COLUMNS = [
  "sport_center.users.id", "sport_center.users.email", "sport_center.users.role", "sport_center.users.account_status",
  "public.bizportal_email_otp_codes.id", "public.bizportal_email_otp_codes.email", "public.bizportal_email_otp_codes.request_ip",
  "public.bizportal_email_otp_codes.purpose", "public.bizportal_email_otp_codes.code_hash", "public.bizportal_email_otp_codes.attempts",
  "public.bizportal_email_otp_codes.expires_at", "public.bizportal_email_otp_codes.created_at", "public.bizportal_email_otp_codes.verified_at",
  "public.approval_requests.id", "public.approval_requests.company_id", "public.approval_requests.module", "public.approval_requests.doc_type",
  "public.approval_requests.doc_id", "public.approval_requests.doc_number", "public.approval_requests.requested_by", "public.approval_requests.status",
  "public.approval_requests.approved_by", "public.approval_requests.approved_at", "public.approval_requests.approver_role", "public.approval_requests.approval_type",
  "public.approval_requests.metadata", "public.approval_requests.decided_by", "public.approval_requests.decided_at",
] as const;

async function assertReleaseApprovalSchema(): Promise<void> {
  const result = await pool().query(
    "SELECT table_schema,table_name,column_name,is_nullable,data_type FROM information_schema.columns WHERE (table_schema='sport_center' AND table_name='users') OR (table_schema='public' AND table_name IN ('bizportal_email_otp_codes','approval_requests'))",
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
  const timestampTypes = ["timestamp with time zone", "timestamp without time zone"];
  if (!(["json", "jsonb"].includes(metadataType)) || !(["integer", "smallint", "bigint"].includes(attemptsType)) ||
      !timestampTypes.includes(actual.get("public.bizportal_email_otp_codes.expires_at")?.data_type) ||
      !timestampTypes.includes(actual.get("public.bizportal_email_otp_codes.created_at")?.data_type)) {
    throw new Error("RELEASE_APPROVAL_SCHEMA_UNAVAILABLE");
  }
}

function pool(): PgPool {
  if (process.env.SUPABASE_DATABASE_URL) throw new Error("RELEASE_APPROVAL_PROD_DATABASE_FORBIDDEN");
  if (process.env.NODE_ENV === "test") {
    const testUrl = process.env.RELEASE_APPROVAL_TEST_DATABASE_URL;
    if (!testUrl) throw new Error("RELEASE_APPROVAL_TEST_DATABASE_UNAVAILABLE");
    let parsed: URL;
    try { parsed = new URL(testUrl); } catch { throw new Error("RELEASE_APPROVAL_TEST_DATABASE_INVALID"); }
    if (!["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.pathname !== "/release_approval_ci" || !parsed.port || parsed.search !== "" || parsed.hash !== "" || !["postgres:", "postgresql:"].includes(parsed.protocol)) throw new Error("RELEASE_APPROVAL_TEST_DATABASE_SCOPE_DENIED");
    devPool ??= new Pool({ connectionString: testUrl, max: 2, allowExitOnIdle: true });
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
  devPool ??= new Pool({ connectionString, ssl: { rejectUnauthorized: true }, max: 2 });
  return devPool;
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
async function currentOwnerEmail(req: Request): Promise<{email:string;role:string}> {
  const userId = Number((req as any).user?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("RELEASE_APPROVAL_OWNER_SESSION_REQUIRED");
  const client = await pool().connect();
  try {
    const result = await client.query("SELECT email,role::text AS role,account_status FROM sport_center.users WHERE id=$1 LIMIT 1",[userId]);
    const user = result.rows[0];
    const email = String(user?.email ?? "").trim().toLowerCase();
    const role = String(user?.role ?? "").toLowerCase();
    if (role !== "owner" || String(user?.account_status ?? "").toLowerCase() !== "active" ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("RELEASE_APPROVAL_OWNER_REQUIRED");
    }
    return {email,role};
  } finally { client.release(); }
}
function verifyReleaseSession(token: string | null): {userId:number;role:string} | null {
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
        typeof payload.role !== "string" || !Number.isFinite(payload.exp) || payload.exp < Date.now()) return null;
    return {userId:payload.userId,role:payload.role};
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
      client = await pool().connect();
      const result = await client.query(
        "SELECT role::text AS role,account_status FROM sport_center.users WHERE id=$1 LIMIT 1",
        [payload.userId],
      );
      const account = result.rows[0];
      if (!account || String(account.role ?? "").toLowerCase() !== "owner" ||
          String(account.account_status ?? "").toLowerCase() !== "active" ||
          String(payload.role ?? "").toLowerCase() !== "owner") {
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
    const forbidden = code.endsWith("_REQUIRED") || code.endsWith("_FORBIDDEN");
    const unavailable = code.includes("_EMAIL_") || code.endsWith("_UNAVAILABLE") || code.endsWith("_ACTIVATION_FAILED") || code.endsWith("_PERSIST_FAILED");
    res.status(forbidden?403:unavailable?503:409).json({code});
  } else res.status(503).json({code:"RELEASE_APPROVAL_UNAVAILABLE"});
}
router.use("/admin/release-approval",
  (req,res,next) => {
    if (!enabled()) { res.status(404).json({code:"RELEASE_APPROVAL_DEV_DISABLED"}); return; }
    const hostname=String(req.hostname??"").toLowerCase();
    if (!["localhost","127.0.0.1","dev.cstlogistic.co.id"].includes(hostname)) { res.status(404).json({code:"RELEASE_APPROVAL_DEV_HOST_REQUIRED"}); return; }
    next();
  },
  ownerOnly,
  async (req,res,next) => {
    try {
      await assertReleaseApprovalSchema();
      next();
    } catch (err) {
      req.log?.error?.({code:err instanceof Error && err.message.startsWith("RELEASE_APPROVAL_")?err.message:"SCHEMA_UNAVAILABLE"},"Owner release approval schema preflight failed");
      res.status(503).json({code:"RELEASE_APPROVAL_SCHEMA_UNAVAILABLE"});
    }
  },
);

router.get("/admin/release-approval/target", (_req,res) => {
  res.json({status:"ready",target:TARGET,otpEnabled:true});
});

router.post("/admin/release-approval/otp/request", async (req,res) => {
  let client:PoolClient|null=null;
  let committed=false;
  let attemptRowCreated=false;
  let otpActivated=false;
  try {
    const {email}=await currentOwnerEmail(req);
    client=await pool().connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+TARGET.purpose]);
    const rate=await client.query(
      "SELECT count(*)::int AS n FROM public.bizportal_email_otp_codes WHERE email=$1 AND purpose=$2 AND created_at>now()-interval '10 minutes'",
      [email,TARGET.purpose],
    );
    if(Number(rate.rows[0]?.n??0)>=3) throw new Error("RELEASE_APPROVAL_OTP_RATE_LIMIT");
    await client.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=now() WHERE email=$1 AND purpose=$2 AND verified_at IS NULL AND expires_at>now()",
      [email,TARGET.purpose],
    );
    const code=String(randomInt(0,1_000_000)).padStart(6,"0");
    const inserted=await client.query(
      "INSERT INTO public.bizportal_email_otp_codes(email,request_ip,purpose,code_hash,attempts,expires_at) VALUES($1,$2,$3,NULL,0,now()) RETURNING id",
      [email,String(req.ip??"unknown").slice(0,255),TARGET.purpose],
    );
    const otpId=Number(inserted.rows[0]?.id??0)||null;
    if(!otpId) throw new Error("RELEASE_APPROVAL_OTP_PERSIST_FAILED");
    attemptRowCreated=true;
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
    } finally { transporter.close(); }
    const activated=await client.query(
      "UPDATE public.bizportal_email_otp_codes SET code_hash=$1,expires_at=now()+interval '5 minutes' WHERE id=$2 AND email=$3 AND purpose=$4 AND code_hash IS NULL AND verified_at IS NULL RETURNING id",
      [purposeHash(email,code),otpId,email,TARGET.purpose],
    );
    if(activated.rows.length!==1) throw new Error("RELEASE_APPROVAL_OTP_ACTIVATION_FAILED");
    otpActivated=true;
    await client.query("COMMIT"); committed=true;
    res.status(202).json({status:"otp_sent",expiresInSeconds:300,target:TARGET});
  } catch(err) {
    if(client&&!committed){
      if(attemptRowCreated&&!otpActivated){
        try { await client.query("COMMIT"); committed=true; }
        catch { await client.query("ROLLBACK").catch(()=>undefined); committed=true; }
      } else {
        await client.query("ROLLBACK").catch(()=>undefined);
        committed=true;
      }
    }
    fail(req,res,err);
  } finally { client?.release(); }
});

router.post("/admin/release-approval/otp/verify", async (req,res) => {
  let client:PoolClient|null=null;
  let committed=false;
  try {
    const code=req.body?.code;
    if(typeof code!=="string"||!/^\d{6}$/.test(code)){res.status(400).json({code:"RELEASE_APPROVAL_OTP_INVALID"});return;}
    const {email,role}=await currentOwnerEmail(req);
    client=await pool().connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+TARGET.purpose]);
    const found=await client.query(
      "SELECT id,code_hash,attempts FROM public.bizportal_email_otp_codes WHERE email=$1 AND purpose=$2 AND verified_at IS NULL AND expires_at>now() AND attempts<5 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",
      [email,TARGET.purpose],
    );
    const otp=found.rows[0];
    if(!otp||!matches(String(otp.code_hash??""),purposeHash(email,code))){
      if(otp){
        const nextAttempts=Number(otp.attempts??0)+1;
        if(nextAttempts>=5){
          await client.query("UPDATE public.bizportal_email_otp_codes SET attempts=5,code_hash=NULL,expires_at=now() WHERE id=$1",[otp.id]);
        }else{
          await client.query("UPDATE public.bizportal_email_otp_codes SET attempts=attempts+1 WHERE id=$1",[otp.id]);
        }
      }
      await client.query("COMMIT"); committed=true;
      res.status(401).json({code:"RELEASE_APPROVAL_OTP_INVALID"});return;
    }
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      ["release-target:"+TARGET.repository+":"+TARGET.pullRequest+":"+TARGET.headSha],
    );
    const duplicate=await client.query(
      "SELECT id FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type='release_approval' AND doc_id=$1 AND status='approved' AND metadata->>'repository'=$2 AND metadata->>'head_sha'=$3 AND (metadata->>'expires_at_utc')::timestamptz>now() LIMIT 1",
      [TARGET.pullRequest,TARGET.repository,TARGET.headSha],
    );
    if(duplicate.rows.length){
      await client.query("UPDATE public.bizportal_email_otp_codes SET verified_at=now(),code_hash=NULL,expires_at=now() WHERE id=$1",[otp.id]);
      await client.query("UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=now() WHERE email=$1 AND purpose=$2 AND id<>$3 AND verified_at IS NULL",[email,TARGET.purpose,otp.id]);
      await client.query("COMMIT"); committed=true;
      res.status(409).json({code:"RELEASE_APPROVAL_ALREADY_EXISTS"});return;
    }
    await client.query("UPDATE public.bizportal_email_otp_codes SET verified_at=now(),code_hash=NULL WHERE id=$1",[otp.id]);
    await client.query("UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=now() WHERE email=$1 AND purpose=$2 AND id<>$3 AND verified_at IS NULL",[email,TARGET.purpose,otp.id]);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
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
      "INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approved_by,approved_at,approver_role,approval_type,metadata,decided_by,decided_at) VALUES(1,'sport_center','release_approval',$1,$2,$3,'approved',$3,now(),$4,'signed_email_otp',$5::jsonb,$3,now()) RETURNING id",
      [TARGET.pullRequest,"SC-RELEASE-PR"+TARGET.pullRequest+"-"+TARGET.headSha.slice(0,8),email,role,JSON.stringify(metadata)],
    );
    await client.query("COMMIT"); committed=true;
    res.json({status:"approved",approvalId:saved.rows[0].id,releaseReference:"approval_requests:"+saved.rows[0].id,target:TARGET,expiresInSeconds:1800});
  } catch(err) {
    if(client&&!committed) await client.query("ROLLBACK").catch(()=>undefined);
    fail(req,res,err);
  } finally { client?.release(); }
});
export default router;