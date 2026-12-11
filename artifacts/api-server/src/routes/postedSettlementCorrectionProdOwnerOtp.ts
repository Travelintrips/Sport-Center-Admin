import { Router, type Request } from "express";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import pg from "pg";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { roleMiddleware } from "../lib/auth";
import { getPasswordResetEmailConfig } from "../lib/passwordResetEmail";
// @ts-ignore The PROD-only executor is an intentionally unexposed ESM module outside the API package.
import { executeApprovedProdCorrection } from "../../../../scripts/qa/execute-approved-prod-settlement-correction-886.mjs";

/**
 * Issue #886: narrow PROD-only, exact-ID Owner OTP issuance and atomic correction.
 *
 * No endpoint exists unless APP_ENV explicitly equals 'production' and PROD gate enabled.
 * The caller cannot choose an approver address, company or OTP purpose.
 * An already signed-in current Owner/Super Admin requests a separate,
 * purpose-bound OTP at their saved email, verifies it, then explicitly
 * invokes the PROD-only executor using the resulting approval ID.
 */
const router = Router();
const onlyOwner = roleMiddleware("owner", "super_admin");
const REF = "nzdweipzckfszczzqtuw";
let prodPool: pg.Pool | null = null;

function approvalEnabled(): boolean {
  return process.env.APP_ENV === "production"
    && process.env.POSTED_CORRECTION_PROD_APPROVAL_ENABLED === "true";
}

function pool(): pg.Pool {
  const raw = process.env.SUPABASE_DATABASE_URL;
  if (!raw) throw new Error("POSTED_CORRECTION_PROD_DATABASE_UNAVAILABLE");
  const parsed = new URL(raw);
  // Reject DEV, unknown, or ambiguous DSNs before initiating any PROD correction.
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("POSTED_CORRECTION_UNEXPECTED_DATABASE_PROTOCOL");
  }
  const directHost = parsed.hostname === "db." + REF + ".supabase.co";
  const poolerHost = parsed.hostname.endsWith(".pooler.supabase.com")
    && decodeURIComponent(parsed.username).endsWith("." + REF);
  if (!(directHost || poolerHost) || parsed.pathname !== "/postgres") {
    throw new Error("POSTED_CORRECTION_DATABASE_PROJECT_MISMATCH");
  }
  prodPool ??= new pg.Pool({
    connectionString: raw, ssl: { rejectUnauthorized: false }, max: 2,
  });
  return prodPool;
}

function scope(value: unknown): { sourceBatchId: number; sourcePaymentId: number; bankMutationId: number; purpose: string } {
  const obj = value && typeof value === "object" ? value as Record<string, unknown> : {};
  function positiveInt(x: unknown): number {
    if (typeof x !== "number" || !Number.isSafeInteger(x) || x <= 0) {
      throw new Error("POSTED_CORRECTION_SCOPE_INVALID");
    }
    return x;
  }
  const sourceBatchId = positiveInt(obj.sourceBatchId);
  const sourcePaymentId = positiveInt(obj.sourcePaymentId);
  const bankMutationId = positiveInt(obj.bankMutationId);
  if (sourceBatchId !== 5738 || sourcePaymentId !== 856 || bankMutationId !== 434462) {
    throw new Error("POSTED_CORRECTION_PROD_EXACT_SCOPE_REQUIRED");
  }
  return {
    sourceBatchId, sourcePaymentId, bankMutationId,
    purpose: ["posted-qris-date-compensation-prod", 1, sourceBatchId, sourcePaymentId, bankMutationId].join(":"),
  };
}

async function ownerEmail(req: Request): Promise<string> {
  const userId = Number((req as any).user?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("POSTED_CORRECTION_OWNER_SESSION_REQUIRED");
  const [user] = await db.select({ email: usersTable.email, role: usersTable.role, accountStatus: usersTable.accountStatus })
    .from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  const role = String(user?.role ?? "").toLowerCase();
  const email = String(user?.email ?? "").trim().toLowerCase();
  if (!["owner", "super_admin"].includes(role) || String(user?.accountStatus ?? "").toLowerCase() !== "active" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("POSTED_CORRECTION_OWNER_EMAIL_UNAVAILABLE");
  }
  return email;
}

function otpHash(email: string, purpose: string, code: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("POSTED_CORRECTION_OTP_KEY_UNAVAILABLE");
  return crypto.createHmac("sha256", secret)
    .update([email, purpose, code].join("\0"), "utf8").digest("hex");
}

function matchesOtp(saved: string, expected: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(saved) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return crypto.timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(expected, "hex"));
}

function sendError(req: Request, res: any, err: unknown, action: string): void {
  req.log?.error?.({ err }, "PROD settlement correction " + action + " failed");
  const message = err instanceof Error ? err.message : "";
  if (message.startsWith("POSTED_CORRECTION_")) {
    res.status(message.endsWith("_REQUIRED") ? 403 : 409).json({ code: message });
    return;
  }
  res.status(503).json({ code: "POSTED_CORRECTION_SERVICE_UNAVAILABLE" });
}

const readGuard = (_req: Request, res: any, next: any) => {
  if (!approvalEnabled()) {
    res.status(404).json({ code: "POSTED_CORRECTION_PROD_APPROVAL_DISABLED" });
    return;
  }
  next();
};

// All three actions require current, signed, live Owner/Super Admin sessions.
router.use("/admin/settlement-corrections/prod", readGuard, onlyOwner);

router.post("/admin/settlement-corrections/prod/otp/request", async (req, res) => {
  let client: pg.PoolClient | null = null;
  let committed = false;
  let otpLedgerId: number | null = null;
  let stage = "REQUEST_VALIDATION";
  try {
    const target = scope(req.body);
    stage = "OWNER_SESSION_LOOKUP";
    const email = await ownerEmail(req);
    // Validate exact original source in PROD before sending mail.
    stage = "PROD_DATABASE_CONNECT";
    client = await pool().connect();
    stage = "PROD_DATABASE_BEGIN";
    await client.query("BEGIN");
    stage = "PROD_ADVISORY_LOCK";
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [email + ":" + target.purpose]);
    stage = "SOURCE_PREFLIGHT";
    const check = await client.query([
      "SELECT b.id FROM sport_center.payment_settlement_batches b",
      "JOIN sport_center.payment_settlement_items i ON i.settlement_id=b.id",
      "JOIN sport_center.sport_payments p ON p.id=i.payment_id",
      "JOIN public.bank_mutations bm ON bm.id=$3",
      "WHERE b.id=$1 AND b.company_id=1 AND b.status='posted'",
      "AND i.payment_id=$2 AND i.item_status='active'",
      "AND p.company_id=1 AND p.settlement_status='unsettled'",
      "AND p.expected_settlement_date<>b.settlement_date::text",
      "AND bm.company_id=1 AND bm.status='unmatched'",
      "AND bm.transaction_date::text=p.expected_settlement_date",
      "AND b.bank_mutation_id IS NULL AND b.canonical_bank_mutation_id IS NULL",
      "LIMIT 1",
    ].join(" "), [target.sourceBatchId, target.sourcePaymentId, target.bankMutationId]);
    if (check.rows.length !== 1) {
      // Diagnose the same production connection without exposing source values.
      // This distinguishes RLS/visibility from a genuine failed source predicate.
      stage = "SOURCE_DIAGNOSTIC";
      const diagnostic = await client.query([
        "SELECT current_database() AS database_name, current_user AS database_role,",
        "EXISTS(SELECT 1 FROM sport_center.payment_settlement_batches b WHERE b.id=$1) AS batch_visible,",
        "EXISTS(SELECT 1 FROM sport_center.payment_settlement_batches b WHERE b.id=$1 AND b.company_id=1 AND b.status='posted') AS batch_ready,",
        "EXISTS(SELECT 1 FROM sport_center.payment_settlement_items i WHERE i.settlement_id=$1 AND i.payment_id=$2 AND i.item_status='active') AS item_ready,",
        "EXISTS(SELECT 1 FROM sport_center.sport_payments p WHERE p.id=$2 AND p.company_id=1 AND p.settlement_status='unsettled') AS payment_ready,",
        "EXISTS(SELECT 1 FROM sport_center.sport_payments p JOIN sport_center.payment_settlement_batches b ON b.id=$1 WHERE p.id=$2 AND p.expected_settlement_date<>b.settlement_date::text) AS date_diff_ready,",
        "EXISTS(SELECT 1 FROM public.bank_mutations bm WHERE bm.id=$3) AS mutation_visible,",
        "EXISTS(SELECT 1 FROM public.bank_mutations bm WHERE bm.id=$3 AND bm.status='unmatched') AS mutation_status_ready,",
        "EXISTS(SELECT 1 FROM public.bank_mutations bm WHERE bm.id=$3 AND bm.company_id=1) AS mutation_company_ready,",
        "EXISTS(SELECT 1 FROM public.bank_mutations bm JOIN sport_center.sport_payments p ON p.id=$2 WHERE bm.id=$3 AND bm.transaction_date::text=p.expected_settlement_date) AS mutation_date_ready,",
        "EXISTS(SELECT 1 FROM sport_center.payment_settlement_batches b WHERE b.id=$1 AND b.bank_mutation_id IS NULL AND b.canonical_bank_mutation_id IS NULL) AS batch_unlinked",
      ].join(" "), [target.sourceBatchId,target.sourcePaymentId,target.bankMutationId]);
      const d = diagnostic.rows[0] ?? {};
      const failed = !d.batch_visible ? "BATCH_NOT_VISIBLE"
        : !d.batch_ready ? "BATCH_STATUS_OR_COMPANY"
        : !d.item_ready ? "ACTIVE_ITEM_NOT_VISIBLE"
        : !d.payment_ready ? "PAYMENT_STATUS_OR_COMPANY"
        : !d.date_diff_ready ? "EXPECTED_DATE_NOT_DIFFERENT"
        : !d.mutation_visible ? "MUTATION_NOT_VISIBLE"
        : !d.mutation_status_ready ? "MUTATION_STATUS_NOT_UNMATCHED"
        : !d.mutation_company_ready ? "MUTATION_COMPANY_NOT_CST"
        : !d.mutation_date_ready ? "MUTATION_DATE_MISMATCH"
        : !d.batch_unlinked ? "BATCH_ALREADY_LINKED"
        : "COMBINED_SOURCE_PREDICATE_MISMATCH";
      req.log?.warn?.({
        event: "posted_settlement_correction_prod_source_not_ready",
        reason: failed,
        databaseRole: String(d.database_role ?? "unknown"),
        databaseName: String(d.database_name ?? "unknown"),
      }, "PROD correction source preflight rejected");
      throw new Error("POSTED_CORRECTION_PROD_SOURCE_NOT_READY_" + failed);
    }
    stage = "OTP_RATE_LIMIT_CHECK";
    const rate = await client.query([
      "SELECT count(*)::int AS n FROM public.bizportal_email_otp_codes",
      "WHERE email=$1 AND purpose=$2 AND created_at>now()-interval '10 minutes'",
    ].join(" "), [email, target.purpose]);
    if (Number(rate.rows[0]?.n ?? 0) >= 3) {
      throw new Error("POSTED_CORRECTION_OTP_RATE_LIMIT");
    }
    stage = "OTP_LEDGER_INSERT";
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const insertedOtp = await client.query<{id:number}>([
      "INSERT INTO public.bizportal_email_otp_codes",
      "(email,request_ip,purpose,code_hash,attempts,expires_at)",
      "VALUES($1,$2,$3,$4,0,now()+interval '5 minutes') RETURNING id",
    ].join(" "),[
      email, String(req.ip ?? "unknown").slice(0, 255), target.purpose,
      otpHash(email, target.purpose, code),
    ]);
    otpLedgerId = Number(insertedOtp.rows[0]?.id ?? 0) || null;
    stage = "OTP_LEDGER_COMMIT";
    await client.query("COMMIT");
    committed = true;
    stage = "OTP_EMAIL_CONFIGURATION";
    const mail = getPasswordResetEmailConfig();
    stage = "OTP_EMAIL_TRANSPORT";
    const transporter = nodemailer.createTransport(mail.options);
    stage = "OTP_EMAIL_SEND";
    try {
      const result = await transporter.sendMail({
        from: mail.from,
        to: email,
        subject: "OTP Owner — Koreksi Settlement Sport Center PROD",
        text: [
          "Kode OTP khusus koreksi settlement PROD: " + code,
          "Batch: " + target.sourceBatchId,
          "Payment: " + target.sourcePaymentId,
          "Mutasi bank: " + target.bankMutationId,
          "Berlaku 5 menit. Jangan bagikan kode ini.",
          "Kode login biasa tidak dapat digunakan untuk persetujuan ini.",
          "Jika tidak meminta koreksi ini, abaikan email.",
        ].join("\n"),
      });
      if (!result.accepted?.length) throw new Error("POSTED_CORRECTION_OTP_DELIVERY_FAILED");
    } finally { transporter.close(); }
    res.status(202).json({ status: "otp_sent", expiresInSeconds: 300 });
  } catch (err) {
    if (client && !committed) await client.query("ROLLBACK").catch(() => undefined);
    let invalidatedUndeliveredOtp = false;
    if (client && committed && otpLedgerId && stage.startsWith("OTP_EMAIL_")) {
      const cleanup = await client.query(
        "UPDATE public.bizportal_email_otp_codes SET code_hash=NULL,expires_at=now() WHERE id=$1 AND purpose=$2 AND verified_at IS NULL RETURNING id",
        [otpLedgerId, "posted-qris-date-compensation-prod:1:5738:856:434462"],
      ).catch(() => ({rows:[] as Array<{id:number}>}));
      invalidatedUndeliveredOtp = cleanup.rows.length === 1;
    }
    const pgCode = err && typeof err === "object" && "code" in err
      ? String((err as {code?: unknown}).code ?? "").slice(0, 8) : "none";
    const smtpCode = err && typeof err === "object" && "code" in err
      ? String((err as {code?: unknown}).code ?? "").replace(/[^A-Za-z0-9_-]/g,"").slice(0, 32) : "none";
    const smtpResponseCode = err && typeof err === "object" && "responseCode" in err
      ? Number((err as {responseCode?: unknown}).responseCode) || 0 : 0;
    req.log?.error?.({
      event: "posted_settlement_correction_prod_otp_stage_failed",
      stage,
      pgCode,
      smtpCode,
      smtpResponseCode,
      committed,
      invalidatedUndeliveredOtp,
    }, "PROD settlement correction OTP stage failed");
    const message = err instanceof Error ? err.message : "";
    if (message.startsWith("POSTED_CORRECTION_")) {
      sendError(req, res, err, "otp request");
    } else {
      res.status(503).json({code: "POSTED_CORRECTION_SERVICE_UNAVAILABLE", stage, diagnosticCode: smtpCode, diagnosticResponseCode: smtpResponseCode});
    }
  } finally { client?.release(); }
});

router.post("/admin/settlement-corrections/prod/otp/verify", async (req, res) => {
  let client: pg.PoolClient | null = null;
  let committed = false;
  try {
    const target = scope(req.body);
    const code = req.body?.code;
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
      res.status(400).json({ code: "POSTED_CORRECTION_OTP_INVALID" });
      return;
    }
    const email = await ownerEmail(req);
    const role = String((req as any).user?.role ?? "").toLowerCase();
    client = await pool().connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [email + ":" + target.purpose]);
    const found = await client.query([
      "SELECT id,code_hash,attempts FROM public.bizportal_email_otp_codes",
      "WHERE email=$1 AND purpose=$2 AND verified_at IS NULL",
      "AND expires_at>now() AND attempts<5",
      "ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",
    ].join(" "), [email,target.purpose]);
    const otp = found.rows[0];
    if (!otp || !matchesOtp(String(otp.code_hash ?? ""), otpHash(email,target.purpose,code))) {
      if (otp) await client.query("UPDATE public.bizportal_email_otp_codes SET attempts=attempts+1 WHERE id=$1",[otp.id]);
      await client.query("COMMIT");
      committed = true;
      res.status(401).json({ code: "POSTED_CORRECTION_OTP_INVALID" });
      return;
    }
    const prior = await client.query([
      "SELECT id FROM public.approval_requests",
      "WHERE company_id=1 AND module='sport_center'",
      "AND doc_type='posted_settlement_correction' AND doc_id=$1",
      "AND approved_at>now()-interval '30 minutes'",
      "AND metadata->>'payment_id'=$2 AND metadata->>'bank_mutation_id'=$3",
      "AND status='approved' LIMIT 1",
    ].join(" "),[
      target.sourceBatchId,String(target.sourcePaymentId),String(target.bankMutationId),
    ]);
    if (prior.rows.length > 0) throw new Error("POSTED_CORRECTION_DUPLICATE_APPROVAL");
    await client.query(
      "UPDATE public.bizportal_email_otp_codes SET verified_at=now(),code_hash=NULL WHERE id=$1",
      [otp.id],
    );
    const metadata = {
      payment_id: target.sourcePaymentId,
      bank_mutation_id: target.bankMutationId,
      purpose: "posted_qris_date_compensation_v1",
      otpEvidenceId: String(otp.id),
    };
    const saved = await client.query([
      "INSERT INTO public.approval_requests",
      "(company_id,module,doc_type,doc_id,doc_number,requested_by,",
      "status,approved_by,approved_at,approver_role,approval_type,metadata,",
      "decided_by,decided_at)",
      "VALUES(1,'sport_center','posted_settlement_correction',$1,$2,$3,",
      "'approved',$3,now(),$4,'signed_email_otp',$5::jsonb,$3,now()) RETURNING id",
    ].join(" "),[
      target.sourceBatchId,
      ["SC-QRIS-CORRECTION",target.sourceBatchId,target.sourcePaymentId].join("-"),
      email,role,JSON.stringify(metadata),
    ]);
    await client.query("COMMIT");
    committed = true;
    res.json({ status: "approved", approvalId: saved.rows[0].id, expiresInSeconds: 1800 });
  } catch (err) {
    if (client && !committed) await client.query("ROLLBACK").catch(() => undefined);
    sendError(req, res, err, "otp verification");
  } finally { client?.release(); }
});

router.post("/admin/settlement-corrections/prod/execute", async (req, res) => {
  let client: pg.PoolClient | null = null;
  try {
    if (process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED !== "true") {
      res.status(423).json({ code: "POSTED_CORRECTION_PROD_WRITE_GATE_CLOSED" });
      return;
    }
    const target = scope(req.body);
    const approvalRequestId = req.body?.approvalRequestId;
    if (!Number.isSafeInteger(approvalRequestId) || approvalRequestId <= 0) {
      res.status(400).json({ code: "POSTED_CORRECTION_APPROVAL_ID_INVALID" });
      return;
    }
    const email = await ownerEmail(req);
    client = await pool().connect();
    const identity = await client.query([
      "SELECT id FROM public.approval_requests WHERE id=$1 AND company_id=1",
      "AND lower(approved_by)=lower($2) AND approved_at>now()-interval '30 minutes'",
      "AND approval_type='signed_email_otp' AND status='approved'",
      "AND doc_id=$3 AND metadata->>'payment_id'=$4",
      "AND metadata->>'bank_mutation_id'=$5",
    ].join(" "),[approvalRequestId,email,target.sourceBatchId,
      String(target.sourcePaymentId),String(target.bankMutationId),
    ]);
    if (identity.rows.length !== 1) throw new Error("POSTED_CORRECTION_OWNER_APPROVAL_REQUIRED");
    const result = await executeApprovedProdCorrection(client, {
      approvalRequestId,
      sourceBatchId: target.sourceBatchId,
      sourcePaymentId: target.sourcePaymentId,
      bankMutationId: target.bankMutationId,
    });
    res.json({ status: result.status, correctionId: result.id ?? null });
  } catch (err) {
    sendError(req,res,err,"execution");
  } finally { client?.release(); }
});

export default router;
