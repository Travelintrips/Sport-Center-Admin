import { Router, type Request } from "express";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import pg from "pg";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { roleMiddleware } from "../lib/auth";
import { getPasswordResetEmailConfig } from "../lib/passwordResetEmail";
// @ts-ignore The gated DEV-only correction executor lives outside the API package.
import { executeApprovedDevMandiri894Correction } from "../../../../scripts/qa/execute-approved-dev-mandiri-894-correction.mjs";

/**
 * #894: dedicated purpose-bound Owner OTP for one fixed Mandiri evidence cohort.
 * PROD and default DEV both 404. No client-supplied fee, account, company,
 * report digest or payment IDs. No posting without a second explicit action.
 */
const router = Router();
const ONLY_OWNER = roleMiddleware("owner", "super_admin");
const PURPOSE = "qris-mdr-source-correction:1:434494:2026-11-14";
const DEV_REF = "xssrfshdrtdfupgqwfdw";
const APPROVED_SCREENSHOT_SHA256 = "87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb";
let correctionPool: pg.Pool | null = null;

function enabled() {
  return process.env.APP_ENV === "development"
    && process.env.QRIS894_DEV_APPROVAL_ENABLED === "true";
}
function trustedDigest() {
  const digest = String(process.env.QRIS894_REPORT_SHA256_DEV ?? "").toLowerCase();
  // User-accepted WebP screenshot, not an original PDF/bank email attachment.
  // Require exact content fingerprint rather than an arbitrary 64-hex value.
  if (digest !== APPROVED_SCREENSHOT_SHA256) throw new Error("QRIS894_TRUSTED_REPORT_UNAVAILABLE");
  return digest;
}
function getPool() {
  // Finance OTP and bank reconciliation MUST NOT reuse the booking runtime
  // database identity sc_booking_dev_737. An explicitly provisioned separate
  // LOGIN identity is required; the staged DB role remains NOLOGIN by default.
  const raw = process.env.QRIS894_FINANCE_DATABASE_URL_DEV;
  if (!raw) throw new Error("QRIS894_FINANCE_ROLE_NOT_PROVISIONED");
  const url = new URL(raw);
  const login = decodeURIComponent(url.username);
  if (!["postgres:","postgresql:"].includes(url.protocol) ||
      login.split(".")[0] !== "sc_qris894_dev_finance" ||
      (!url.hostname.includes(DEV_REF) && !login.includes(DEV_REF))) {
    throw new Error("QRIS894_DEV_DATABASE_REF_MISMATCH");
  }
  correctionPool ??= new pg.Pool({
    connectionString: raw,
    // CST-DEV's configured Supavisor certificate chain is not trusted by the
    // VPS Node CA bundle. Match the existing canonical Sport Center DEV pool's
    // encrypted TLS compatibility behavior; never allow this path without
    // the exact CST-DEV project-ref DSN and the APP_ENV=development gate.
    ssl: {rejectUnauthorized: false},
    max: 2,
  });
  return correctionPool;
}
async function currentOwnerEmail(req: Request) {
  const userId = Number((req as any).user?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("QRIS894_OWNER_SESSION_REQUIRED");
  const [user] = await db.select({email:usersTable.email,role:usersTable.role})
    .from(usersTable).where(eq(usersTable.id,userId)).limit(1);
  if (!["owner","super_admin"].includes(String(user?.role ?? "").toLowerCase())) {
    throw new Error("QRIS894_OWNER_SESSION_REQUIRED");
  }
  const email = String(user?.email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("QRIS894_OWNER_EMAIL_INVALID");
  return {email,role:String(user!.role).toLowerCase()};
}
function digestOtp(email: string, code: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("QRIS894_OTP_SIGNING_UNAVAILABLE");
  return crypto.createHmac("sha256", secret).update([email,PURPOSE,code].join("\0")).digest("hex");
}
function safeCompare(a: string,b: string) {
  if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
}
function responseError(req: Request,res:any,error:unknown,action:string) {
  req.log?.error?.({err:error}, "QRIS894 DEV Owner OTP "+action);
  const code = error instanceof Error ? error.message : "";
  const safe = code.startsWith("QRIS894_") ? code : "QRIS894_SERVICE_UNAVAILABLE";
  res.status(safe.endsWith("_REQUIRED") ? 403 : safe==="QRIS894_SERVICE_UNAVAILABLE" ? 503 : 409)
    .json({code:safe});
}
const guard = (_req:Request,res:any,next:any) => {
  if (!enabled()) return res.status(404).json({code:"QRIS894_DEV_DISABLED"});
  next();
};
router.use("/admin/qris-mdr-corrections/dev",guard,ONLY_OWNER);

// The report is a batch-level financial proof. Never pretend it establishes the
// MDR of each payment; a separately verified provider policy is also required.
async function sourcePreflight(client:pg.PoolClient) {
  const bank = await client.query(
    "SELECT id FROM public.bank_mutations WHERE id=434494 AND company_id=1 AND transaction_date='2026-11-14' AND amount=506850 AND status='unmatched' AND direction='IN' LIMIT 1"
  );
  if (bank.rows.length!==1) throw new Error("QRIS894_BANK_SCOPE_CHANGED");
  const payments = await client.query([
    "SELECT id FROM sport_center.sport_payments",
    "WHERE id=ANY($1::int[]) AND company_id=1 AND status::text='confirmed'",
    "AND payment_method='QRIS' AND payment_provider::text='mandiri_direct'",
    "AND expected_settlement_date='2026-11-14' AND settlement_status='unsettled'",
  ].join(" "),[[894,895,896,897]]);
  if (payments.rows.length!==4) throw new Error("QRIS894_PAYMENT_SCOPE_CHANGED");
}
// Read-only preflight prevents issuing OTP for historical IDs that do not
// exist in the isolated CST-DEV database. No report digest or secrets returned.
router.get("/admin/qris-mdr-corrections/dev/readiness",async(req,res)=>{
  let client:pg.PoolClient|null=null;
  try {
    await currentOwnerEmail(req);
    const reportConfigured=String(process.env.QRIS894_REPORT_SHA256_DEV??"").toLowerCase()===APPROVED_SCREENSHOT_SHA256;
    client=await getPool().connect();
    const bank=await client.query(
      "SELECT count(*)::int AS n FROM public.bank_mutations WHERE id=434494 AND company_id=1 AND transaction_date='2026-11-14' AND amount=506850 AND status='unmatched' AND direction='IN'"
    );
    const payments=await client.query([
      "SELECT count(*)::int AS n FROM sport_center.sport_payments",
      "WHERE id=ANY($1::integer[]) AND company_id=1 AND status::text='confirmed'",
      "AND payment_method='QRIS' AND payment_provider::text='mandiri_direct'",
      "AND expected_settlement_date='2026-11-14' AND settlement_status='unsettled'"
    ].join(" "),[[894,895,896,897]]);
    const audit=await client.query(
      "SELECT count(*)::int AS n FROM sport_center.qris_mdr_source_correction_audit WHERE correction_key=$1",
      ["mandiri:1:434494:2026-11-14"]
    );
    const reasons:string[]=[];
    if(Number(bank.rows[0]?.n)!==1) reasons.push("BANK_MUTATION_NOT_IN_DEV");
    if(Number(payments.rows[0]?.n)!==4) reasons.push("PAYMENT_COHORT_NOT_IN_DEV");
    if(!reportConfigured) reasons.push("TRUSTED_REPORT_NOT_CONFIGURED");
    if(Number(audit.rows[0]?.n)!==0) reasons.push("CORRECTION_ALREADY_RECORDED");
    res.json({
      status:reasons.length===0?"source_present":"blocked",
      readyForOtp:reasons.length===0,
      readyForExecution:false,
      reasons,
      environment:"CST-DEV",
      financialPostingPerformed:false
    });
  }catch(err){responseError(req,res,err,"readiness");}
  finally{client?.release();}
});

router.post("/admin/qris-mdr-corrections/dev/otp/request",async (req,res)=>{
  let client:pg.PoolClient|null=null, committed=false;
  try {
    if (Object.keys(req.body ?? {}).length!==0) throw new Error("QRIS894_REQUEST_FIELDS_FORBIDDEN");
    const {email}=await currentOwnerEmail(req);
    const reportSha256=trustedDigest();
    client=await getPool().connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+PURPOSE]);
    await sourcePreflight(client);
    const count=await client.query([
      "SELECT count(*)::int n FROM sport_center.qris894_owner_otp",
      "WHERE email=$1 AND purpose=$2 AND created_at>now()-interval '10 minutes'",
    ].join(" "),[email,PURPOSE]);
    if(Number(count.rows[0]?.n??0)>=3)throw new Error("QRIS894_OTP_RATE_LIMIT");
    const code=String(crypto.randomInt(0,1000000)).padStart(6,"0");
    await client.query([
      "INSERT INTO sport_center.qris894_owner_otp",
      "(email,request_ip,purpose,code_hash,attempts,expires_at)",
      "VALUES($1,$2,$3,$4,0,now()+interval '5 minutes')"
    ].join(" "),[email,String(req.ip??"unknown").slice(0,255),PURPOSE,digestOtp(email,code)]);
    await client.query("COMMIT");committed=true;
    const mail=getPasswordResetEmailConfig();
    const transport=nodemailer.createTransport(mail.options);
    try {
      const receipt=await transport.sendMail({
        from:mail.from,to:email,
        subject:"OTP Owner — Rekonsiliasi MDR Mandiri 14 November (DEV)",
        text:[
          "Kode OTP khusus koreksi QRIS CST-DEV: "+code,
          "Mutasi bank 434494, 14 November 2026, netto Rp506.850",
          "Report SHA256: "+reportSha256,
          "Berlaku 5 menit. Kode login biasa tidak berlaku.",
          "Verifikasi OTP tidak langsung mengeksekusi koreksi."
        ].join("\n")
      });
      if (!receipt.accepted?.length)throw new Error("QRIS894_OTP_DELIVERY_FAILED");
    }finally {transport.close();}
    res.status(202).json({status:"otp_sent",expiresInSeconds:300});
  }catch(err){
    if(client&&!committed)await client.query("ROLLBACK").catch(()=>undefined);
    responseError(req,res,err,"request");
  }finally{client?.release();}
});
router.post("/admin/qris-mdr-corrections/dev/otp/verify",async(req,res)=>{
  let client:pg.PoolClient|null=null, committed=false;
  try {
    const code=req.body?.code;
    if(typeof code!=="string" || !/^\d{6}$/.test(code) || Object.keys(req.body??{}).sort().join(",")!=="code") {
      res.status(400).json({code:"QRIS894_OTP_INVALID"}); return;
    }
    const {email,role}=await currentOwnerEmail(req);
    const reportSha256=trustedDigest();
    client=await getPool().connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email+":"+PURPOSE]);
    await sourcePreflight(client);
    const result=await client.query([
      "SELECT id,code_hash FROM sport_center.qris894_owner_otp",
      "WHERE email=$1 AND purpose=$2 AND verified_at IS NULL",
      "AND expires_at>now() AND attempts<5 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",
    ].join(" "),[email,PURPOSE]);
    const otp=result.rows[0];
    if(!otp || !safeCompare(String(otp.code_hash??""),digestOtp(email,code))) {
      if(otp)await client.query("UPDATE sport_center.qris894_owner_otp SET attempts=attempts+1 WHERE id=$1",[otp.id]);
      await client.query("COMMIT");committed=true;
      res.status(401).json({code:"QRIS894_OTP_INVALID"}); return;
    }
    await client.query(
      "UPDATE sport_center.qris894_owner_otp SET verified_at=now(),code_hash=NULL WHERE id=$1",
      [otp.id]);
    const metadata={
      purpose:"qris_mdr_source_correction_894",
      report_sha256:reportSha256,report_source_type:"user_attested_screenshot",report_date:"2026-11-14",
      report_gross:510000,report_discount:3150,report_net:506850,
      bank_mutation_id:434494,otpEvidenceId:String(otp.id)
    };
    const saved=await client.query([
      "INSERT INTO public.approval_requests",
      "(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approved_by,approved_at,",
      "approver_role,approval_type,metadata,decided_by,decided_at)",
      "VALUES(1,'sport_center','qris_mdr_source_correction',434494,$1,$2,'approved',$2,now(),",
      "$3,'signed_email_otp',$4::jsonb,$2,now()) RETURNING id"
    ].join(" "),["SC-QRIS-MDR-434494",email,role,JSON.stringify(metadata)]);
    await client.query("COMMIT");committed=true;
    res.json({status:"approved",approvalId:saved.rows[0].id});
  }catch(err){
    if(client&&!committed)await client.query("ROLLBACK").catch(()=>undefined);
    responseError(req,res,err,"verify");
  }finally{client?.release();}
});
router.post("/admin/qris-mdr-corrections/dev/execute",async(req,res)=>{
  let client:pg.PoolClient|null=null;
  try{
    if(process.env.QRIS894_DEV_WRITE_ENABLED!=="true"){
      res.status(423).json({code:"QRIS894_DEV_WRITE_DISABLED"}); return;
    }
    const approvalId=req.body?.approvalRequestId;
    if(Object.keys(req.body??{}).sort().join(",")!=="approvalRequestId" ||
      !Number.isSafeInteger(approvalId) || approvalId<=0) {
      res.status(400).json({code:"QRIS894_APPROVAL_ID_INVALID"}); return;
    }
    const {email}=await currentOwnerEmail(req);
    client=await getPool().connect();
    const identity=await client.query([
      "SELECT id FROM public.approval_requests WHERE id=$1 AND company_id=1",
      "AND lower(approved_by)=lower($2) AND approval_type='signed_email_otp'",
      "AND status='approved' AND doc_type='qris_mdr_source_correction'",
      "AND doc_id=434494 AND approved_at>now()-interval '10 minutes'"
    ].join(" "),[approvalId,email]);
    if(identity.rows.length!==1) throw new Error("QRIS894_OWNER_APPROVAL_REQUIRED");
    const result=await executeApprovedDevMandiri894Correction(client,{approvalRequestId:approvalId});
    res.json({status:result.status,auditId:result.auditId??null});
  }catch(err){responseError(req,res,err,"execute");}
  finally{client?.release();}
});
export default router;
