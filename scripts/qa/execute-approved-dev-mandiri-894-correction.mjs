import { planMandiriQrisCorrection894 } from "./qris-mandiri-894-correction-plan.mjs";

/**
 * Issue #894: deliberately unmounted DEV-only source correction writer.
 * Caller supplies a dedicated transaction client, never a global shared pool.
 * Requires a fresh Owner purpose-bound OTP approval with report digest.
 * No PROD API/CLI entrypoint exists. A genuine scoped DEV E2E is a release gate.
 */
export async function executeApprovedDevMandiri894Correction(db, { approvalRequestId }) {
  if (process.env.APP_ENV !== "development" || process.env.QRIS894_DEV_WRITE_ENABLED !== "true" ||
      !String(process.env.QRIS894_FINANCE_DATABASE_URL_DEV ?? "").includes("xssrfshdrtdfupgqwfdw")) {
    throw new Error("QRIS894_DEV_WRITE_DISABLED");
  }
  // The trusted caller must pass a DB client actually bound to the dedicated DEV
  // project, not a PROD connection with an arbitrary DEV env string beside it.
  const cp = db?.connectionParameters ?? {};
  const realDev = String(cp.user ?? "").split(".")[0] === "sc_qris894_dev_finance" &&
    (String(cp.host ?? "").includes("xssrfshdrtdfupgqwfdw") ||
     String(cp.user ?? "").includes("xssrfshdrtdfupgqwfdw"));
  const disposableFixture = process.env.QRIS894_DISPOSABLE_TEST === "true" &&
    (cp.host === "127.0.0.1" || cp.host === "localhost") &&
    cp.database === "qris894_ci";
  if (!realDev && !disposableFixture) throw new Error("QRIS894_DATABASE_PROJECT_MISMATCH");
  if (!Number.isSafeInteger(approvalRequestId) || approvalRequestId <= 0) throw new Error("QRIS894_APPROVAL_ID_INVALID");
  await db.query("BEGIN");
  let committed = false;
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["qris-mdr:1:434494:2026-11-14"]);
    const approvals = await db.query([
      "SELECT a.id,a.status,a.approver_role,a.approval_type,a.approved_by,a.approved_at,a.metadata,",
      "o.email otp_email,o.verified_at otp_verified_at",
      "FROM public.approval_requests a JOIN sport_center.qris894_owner_otp o",
      "ON o.id::text=a.metadata->>'otpEvidenceId'",
      "AND o.purpose='qris-mdr-source-correction:1:434494:2026-11-14'",
      "AND lower(o.email)=lower(a.approved_by)",
      "AND o.attempts<5 AND o.verified_at IS NOT NULL",
      "AND o.verified_at BETWEEN o.created_at AND o.expires_at",
      "AND o.verified_at<=a.approved_at AND a.approved_at-o.verified_at<=interval '10 minutes'",
      "WHERE a.id=$1 AND a.company_id=1 AND lower(a.module)='sport_center'",
      "AND a.doc_type='qris_mdr_source_correction' AND a.doc_id=434494 FOR UPDATE OF a"
    ].join(" "), [approvalRequestId]);
    const a = approvals.rows[0];
    if (!a) throw new Error("QRIS894_OWNER_REPORT_OTP_REQUIRED");
    const md = a.metadata ?? {};
    const reportDigest = String(process.env.QRIS894_REPORT_SHA256_DEV ?? "").toLowerCase();
    const approvedScreenshotSha256 = "87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb";
    if (reportDigest !== approvedScreenshotSha256 ||
        String(md.report_sha256 ?? "").toLowerCase() !== reportDigest ||
        md.report_source_type !== "user_attested_screenshot") {
      throw new Error("QRIS894_TRUSTED_REPORT_DIGEST_MISMATCH");
    }
    if (!a || a.status!=="approved" ||
      !["owner","super_admin"].includes(String(a.approver_role ?? "").toLowerCase()) ||
      a.approval_type!=="signed_email_otp" || !a.otp_verified_at ||
      !a.approved_by || new Date(a.approved_at).getTime() > Date.now() ||
      Date.now()-new Date(a.approved_at).getTime()>10*60*1000 ||
      String(md.purpose)!=="qris_mdr_source_correction_894" ||
      !/^[0-9a-f]{64}$/i.test(String(md.report_sha256??"")) ||
      String(md.report_date)!=="2026-11-14" ||
      Number(md.report_gross)!==510000 || Number(md.report_discount)!==3150 ||
      Number(md.report_net)!==506850) {
      throw new Error("QRIS894_OWNER_REPORT_OTP_REQUIRED");
    }
    const correctionKey = "mandiri:1:434494:2026-11-14";
    const prior = await db.query(
      "SELECT id FROM sport_center.qris_mdr_source_correction_audit WHERE correction_key=$1",
      [correctionKey]);
    if (prior.rows.length) {
      await db.query("COMMIT");committed=true;
      return {status:"already_corrected",auditId:prior.rows[0].id};
    }

    const b = await db.query([
      "SELECT id,company_id,transaction_date::text transaction_date,amount,status,direction,bank_account_id",
      "FROM public.bank_mutations WHERE id=434494 FOR UPDATE"
    ].join(" "));
    const bank=b.rows[0];
    if (!bank) throw new Error("QRIS894_BANK_MISSING");
    const p = await db.query([
      "SELECT id,company_id,amount,mdr_rate,mdr_amount,net_amount,payment_method,payment_provider::text provider,",
      "status::text status,settlement_status,expected_settlement_date,bank_account_id,settlement_rule_version",
      "FROM sport_center.sport_payments WHERE id=ANY($1::integer[]) ORDER BY id FOR UPDATE"
    ].join(" "), [[894,895,896,897]]);
    const payments = p.rows.map(x=>({
      id:Number(x.id),companyId:Number(x.company_id),amount:Number(x.amount),
      mdrAmount:Number(x.mdr_amount),netAmount:Number(x.net_amount),
      method:String(x.payment_method),provider:String(x.provider),
      status:String(x.status),settlementStatus:String(x.settlement_status),
      expectedSettlementDate:String(x.expected_settlement_date),
      bankAccountId:String(x.bank_account_id),rule:String(x.settlement_rule_version),
      mdrRate:Number(x.mdr_rate),hasActiveSettlement:false,hasBankMatch:false,
      postedConfirmationJournal:false
    }));
    const memberships = await db.query([
      "SELECT i.payment_id FROM sport_center.payment_settlement_items i",
      "JOIN sport_center.payment_settlement_batches b ON b.id=i.settlement_id",
      "WHERE i.payment_id=ANY($1::integer[]) AND i.item_status='active'",
      "AND b.status IN ('draft','calculated','posted','reconciled')"
    ].join(" "), [[894,895,896,897]]);
    if (memberships.rows.length) throw new Error("QRIS894_ACTIVE_SETTLEMENT_EXISTS");
    const matches = await db.query([
      "SELECT id FROM public.bank_reconciliation_matches",
      "WHERE mutation_id=434494 AND lower(coalesce(status::text,'')) IN ('candidate','approved','posted')"
    ].join(" "));
    if (matches.rows.length) throw new Error("QRIS894_BANK_ALREADY_MATCHED");
    const journal = await db.query([
      "SELECT id,payment_id,status,journal_type,company_id,mdr_amount,gross_amount",
      "FROM sport_center.accounting_journals",
      "WHERE payment_id=ANY($1::integer[]) AND journal_type='payment_confirmed'",
      "AND status='posted' ORDER BY payment_id,id FOR SHARE"
    ].join(" "), [[894,895,896,897]]);
    if(journal.rows.length!==4 || new Set(journal.rows.map(x=>Number(x.payment_id))).size!==4) {
      throw new Error("QRIS894_POSTED_JOURNAL_SCOPE_INVALID");
    }
    for(const payment of payments){
      const j=journal.rows.find(x=>Number(x.payment_id)===payment.id);
      if(Number(j.company_id)!==1 || Number(j.gross_amount)!==payment.amount ||
         Number(j.mdr_amount)!==payment.mdrAmount) throw new Error("QRIS894_JOURNAL_SOURCE_DRIFT");
      payment.postedConfirmationJournal=true;
    }
    const bankAccount=payments[0]?.bankAccountId;
    if (!bankAccount || bankAccount!=="1640006707220" ||
        payments.some(x=>x.bankAccountId!==bankAccount) ||
        !/^\d+$/.test(String(bank.bank_account_id)) ||
        payments.some(x=>x.rule!=="PROD-MANDIRI-SC-20260831-v1")) {
      throw new Error("QRIS894_PROVIDER_ACCOUNT_OR_RULE_MISMATCH");
    }
    // The same Mandiri account number is represented by different internal
    // IDs in CST-DEV and PROD. Require an active company-owned registry row
    // whose ID matches THIS bank mutation, not a hard-coded environment ID.
    const accountMapping = await db.query([
      "SELECT id FROM public.company_bank_accounts",
      "WHERE id::text=$1 AND company_id=1 AND is_active=true",
      "AND lower(bank_name) LIKE '%mandiri%'",
      "AND account_number=$2 LIMIT 1"
    ].join(" "),[String(bank.bank_account_id),bankAccount]);
    if (accountMapping.rows.length!==1) {
      throw new Error("QRIS894_REGISTERED_BANK_ACCOUNT_MISMATCH");
    }
    const proposal=planMandiriQrisCorrection894({
      report:{date:"2026-11-14",accountEnding:"7220",gross:510000,discount:3150,net:506850},
      bankMutation:{id:Number(bank.id),companyId:Number(bank.company_id),transactionDate:String(bank.transaction_date),
        amount:Number(bank.amount),status:String(bank.status),direction:String(bank.direction)},
      payments,settlementDate:"2026-11-14",providerMdrRate:0.007
    });
    if(proposal.proposedChanges[0]?.paymentId!==895 || proposal.proposedChanges[1]?.paymentId!==896 ||
      proposal.currentCalculatedNet!==507550 || proposal.reportNet!==506850) throw new Error("QRIS894_PROPOSAL_DRIFT");

    // The existing DB triggers explicitly require BOTH transaction-local flags
    // to synchronize posted confirmation-journal MDR *metadata* only. They still
    // reject changes to journal debit/credit/posted status and line amounts.
    await db.query("SELECT set_config('sport_center.allow_posted_payment_metadata_correction','on',true)");
    await db.query("SELECT set_config('sport_center.allow_posted_accounting_metadata_correction','on',true)");
    await db.query([
      "UPDATE sport_center.sport_payments SET mdr_rate=0.007,mdr_amount=700",
      "WHERE id=895 AND company_id=1 AND amount=100000 AND mdr_amount=0",
      "AND mdr_rate=0 AND settlement_status='unsettled' RETURNING id"
    ].join(" ")).then(r=>{if(r.rows.length!==1)throw new Error("QRIS894_MDR_WRITE_NOT_EXACT")});
    // net_amount cannot be updated in the same statement as MDR: the narrow
    // posted-journal sync trigger forbids non-metadata changes in its scope.
    const net=await db.query([
      "UPDATE sport_center.sport_payments SET net_amount=CASE id",
      "WHEN 895 THEN 99300 WHEN 896 THEN 30000 END",
      "WHERE id IN (895,896) AND company_id=1 AND settlement_status='unsettled'",
      "AND ((id=895 AND net_amount=100000) OR (id=896 AND net_amount=0)) RETURNING id"
    ].join(" "));
    if(net.rows.length!==2)throw new Error("QRIS894_NET_WRITE_NOT_EXACT");

    const check=await db.query([
      "SELECT sum(amount)::numeric gross,sum(mdr_amount)::numeric mdr",
      "FROM sport_center.sport_payments WHERE id=ANY($1::integer[])"
    ].join(" "),[[894,895,896,897]]);
    if(Number(check.rows[0]?.gross)!==510000 || Number(check.rows[0]?.mdr)!==3150) {
      throw new Error("QRIS894_READBACK_FAILED");
    }
    const correctedJournal=await db.query(
      "SELECT mdr_amount,status,gross_amount FROM sport_center.accounting_journals WHERE id=$1",
      [journal.rows.find(x=>Number(x.payment_id)===895).id]);
    if(correctedJournal.rows.length!==1 || correctedJournal.rows[0].status!=="posted" ||
      Number(correctedJournal.rows[0].mdr_amount)!==700 ||
      Number(correctedJournal.rows[0].gross_amount)!==100000) throw new Error("QRIS894_JOURNAL_METADATA_READBACK_FAILED");

    const audit=await db.query([
      "INSERT INTO sport_center.qris_mdr_source_correction_audit",
      "(correction_key,bank_mutation_id,company_id,settlement_date,report_gross,report_discount,report_net,",
      "before_values,after_values,owner_approval_id)",
      "VALUES($1,434494,1,'2026-11-14',510000,3150,506850,$2::jsonb,$3::jsonb,$4) RETURNING id"
    ].join(" "),[correctionKey,JSON.stringify({payments,originalJournals:journal.rows,reportSha256:md.report_sha256,reportSourceType:md.report_source_type}),
      JSON.stringify({correctedPayments:proposal.proposedChanges,bankAmount:506850}),approvalRequestId]);
    await db.query("COMMIT");committed=true;
    return {status:"recorded_dev",auditId:audit.rows[0].id,reportedNet:506850};
  } catch(error) {
    if(!committed)await db.query("ROLLBACK");
    throw error;
  }
}
