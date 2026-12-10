import { planPostedSettlementCorrection } from "./posted-settlement-correction-plan.mjs";
import { planQrisDateCompensation } from "./qris-posted-compensation-ledger-886.mjs";

/**
 * PROD-only tightly scoped financial correction executor for Issue #886.
 *
 * Requires a real, fresh, scoped, approved OWNER approval_requests row.
 * No CLI entrypoint, no hosted route, no bypass of posted settlement guards.
 * Production defaults OFF and requires a signed, purpose-bound Owner OTP for exact Issue 886 IDs.
 */
export async function executeApprovedProdCorrection(db, {
  approvalRequestId,
  sourceBatchId,
  sourcePaymentId,
  bankMutationId,
}) {
  if (process.env.APP_ENV !== "production" ||
      process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED !== "true") {
    throw new Error("POSTED_CORRECTION_PROD_WRITE_GATE_CLOSED");
  }
  for (const x of [approvalRequestId,sourceBatchId,sourcePaymentId,bankMutationId]) {
    if (!Number.isSafeInteger(x) || x <= 0) throw new Error("POSTED_CORRECTION_INVALID_ID");
  }
  if (sourceBatchId!==5738 || sourcePaymentId!==856 || bankMutationId!==434462) {
    throw new Error("POSTED_CORRECTION_PROD_EXACT_SCOPE_REQUIRED");
  }
  const correctionKey = "posted-qris:" + sourceBatchId + ":" + sourcePaymentId;
  await db.query("BEGIN");
  let done=false;
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[correctionKey]);

    // The ordinary admin-login OTP is never a financial posting permit.
    // A verified, purpose-separated email OTP must bind all three immutable
    // source identifiers to the same Owner approval and email address.
    const otpPurpose = [
      "posted-qris-date-compensation-prod", "1", sourceBatchId,
      sourcePaymentId, bankMutationId,
    ].join(":");
    const approved = await db.query([
      "SELECT a.id,a.company_id,a.doc_id,a.approved_by,a.approved_at,",
      "a.status,a.approver_role,a.approval_type,a.metadata,",
      "o.email AS otp_email,o.verified_at AS otp_verified_at,",
      "o.expires_at AS otp_expires_at,o.created_at AS otp_created_at",
      "FROM public.approval_requests a",
      "JOIN public.bizportal_email_otp_codes o",
      "ON o.id::text=a.metadata->>'otpEvidenceId'",
      "AND o.purpose=$3",
      "AND lower(o.email)=lower(a.approved_by)",
      "AND o.attempts<5 AND o.verified_at IS NOT NULL",
      "AND o.verified_at>=o.created_at AND o.verified_at<=o.expires_at",
      "AND o.verified_at<=a.approved_at",
      "AND a.approved_at-o.verified_at<=interval '10 minutes'",
      "WHERE a.id=$1 AND a.company_id=1",
      "AND lower(a.module)='sport_center'",
      "AND a.doc_type='posted_settlement_correction' AND a.doc_id=$2",
      "FOR UPDATE OF a",
    ].join(" "),[approvalRequestId,sourceBatchId,otpPurpose]);
    const auth=approved.rows[0];
    if (!auth || auth.status !== "approved" ||
        !["owner","super_admin"].includes(String(auth.approver_role||"").toLowerCase()) ||
        auth.approval_type!=="signed_email_otp" ||
        !auth.approved_by || !auth.approved_at || !auth.otp_verified_at ||
        !auth.otp_email || String(auth.otp_email).toLowerCase()!==String(auth.approved_by).toLowerCase() ||
        Date.now()-new Date(auth.approved_at).getTime() > 30*60*1000 ||
        Date.now()-new Date(auth.approved_at).getTime() < 0 ||
        Number(auth.metadata?.payment_id)!==sourcePaymentId ||
        Number(auth.metadata?.bank_mutation_id)!==bankMutationId ||
        String(auth.metadata?.purpose||"")!=="posted_qris_date_compensation_v1") {
      throw new Error("POSTED_CORRECTION_OWNER_APPROVAL_REQUIRED");
    }

    const prior=await db.query(
      "SELECT id,correction_key,bank_mutation_id,reverse_journal_id,restate_journal_id FROM sport_center.posted_settlement_correction_ledger WHERE payment_id=$1",
      [sourcePaymentId],
    );
    if (prior.rows.length) {
      if (prior.rows[0].correction_key !== correctionKey || Number(prior.rows[0].bank_mutation_id) !== bankMutationId) {
        throw new Error("POSTED_CORRECTION_PAYMENT_ALREADY_CORRECTED");
      }
      await db.query("COMMIT");done=true;
      return {status:"already_corrected",...prior.rows[0]};
    }

    const evidence=await db.query([
      "SELECT b.id batch_id,b.status batch_status,b.company_id,b.provider_code,b.bank_account_id,",
      "b.settlement_date::text source_date,b.settlement_journal_id,",
      "b.gross_amount batch_gross,b.mdr_amount batch_mdr,b.net_amount batch_net,",
      "b.bank_mutation_id,b.canonical_bank_mutation_id,",
      "j.journal_type original_journal_type,j.company_id original_journal_company_id,",
      "j.settlement_batch_id original_journal_batch_id,j.journal_date original_journal_date,",
      "j.status journal_status,j.is_reversal original_is_reversal,",
      "p.id payment_id,p.amount,p.mdr_amount,p.net_amount,p.status::text payment_status,",
      "p.settlement_status,p.expected_settlement_date,p.payment_provider::text payment_provider,",
      "p.bank_account_id payment_bank_account_id,sb.order_number,",
      "bm.transaction_date::text bank_date,bm.amount bank_amount,bm.company_id bank_company_id,",
      "bm.status bank_status,bm.direction,bm.bank_account_id public_bank_account_id,bm.journal_entry_id",
      "FROM sport_center.payment_settlement_batches b",
      "JOIN sport_center.accounting_journals j ON j.id=b.settlement_journal_id",
      "JOIN sport_center.payment_settlement_items psi ON psi.settlement_id=b.id AND psi.payment_id=$2 AND psi.item_status='active'",
      "JOIN sport_center.sport_payments p ON p.id=psi.payment_id",
      "JOIN sport_center.sport_bookings sb ON sb.id=p.booking_id",
      "JOIN public.bank_mutations bm ON bm.id=$3",
      "WHERE b.id=$1 FOR UPDATE OF b,j,psi,p,bm",
    ].join(" "),[sourceBatchId,sourcePaymentId,bankMutationId]);
    const source=evidence.rows[0];
    if (!source || source.company_id!==1 || source.bank_company_id!==1 ||
        source.batch_status!=="posted" || source.journal_status!=="posted" ||
        source.original_journal_type!=="settlement" ||
        Number(source.original_journal_company_id)!==1 ||
        Number(source.original_journal_batch_id)!==sourceBatchId ||
        source.original_journal_date!==source.source_date ||
        source.original_is_reversal!==false || source.bank_mutation_id!=null ||
        source.canonical_bank_mutation_id!=null ||
        source.payment_status!=="confirmed" || source.settlement_status!=="unsettled" ||
        source.payment_bank_account_id!==source.bank_account_id ||
        String(source.payment_provider).toLowerCase()!==String(source.provider_code).toLowerCase() ||
        source.bank_status!=="unmatched" || source.journal_entry_id!=null ||
        !["in","credit","incoming","cr"].includes(String(source.direction).toLowerCase()) ||
        source.bank_date!==source.expected_settlement_date ||
        source.source_date===source.expected_settlement_date) {
      throw new Error("POSTED_CORRECTION_SOURCE_PRECHECK_FAILED");
    }
    const account=await db.query([
      "SELECT id FROM public.company_bank_accounts",
      "WHERE company_id=1 AND is_active=true AND id=$1",
      "AND account_number::text=$2",
    ].join(" "),[source.public_bank_account_id,source.bank_account_id]);
    if(account.rows.length!==1) throw new Error("POSTED_CORRECTION_BANK_ACCOUNT_MISMATCH");

    const priorReversal=await db.query([
      "SELECT (SELECT count(*) FROM sport_center.accounting_journals WHERE reversal_of_id=$1)::int jr,",
      "(SELECT count(*) FROM sport_center.payment_settlement_batches WHERE reversal_of_id=$2)::int br",
    ].join(" "),[source.settlement_journal_id,sourceBatchId]);
    if(Number(priorReversal.rows[0]?.jr)!==0||Number(priorReversal.rows[0]?.br)!==0) {
      throw new Error("POSTED_CORRECTION_PRIOR_REVERSAL_CONFLICT");
    }

    const rows=await db.query([
      "SELECT i.payment_id,p.company_id,i.item_status,p.settlement_status,",
      "p.expected_settlement_date,p.amount gross,p.mdr_amount mdr,p.net_amount net",
      "FROM sport_center.payment_settlement_items i",
      "JOIN sport_center.sport_payments p ON p.id=i.payment_id",
      "WHERE i.settlement_id=$1 AND i.item_status='active' ORDER BY p.id FOR SHARE OF i,p",
    ].join(" "),[sourceBatchId]);
    const items=rows.rows.map(r=>({
      paymentId:Number(r.payment_id),companyId:Number(r.company_id),itemStatus:r.item_status,
      settlementStatus:r.settlement_status,expectedSettlementDate:r.expected_settlement_date,
      gross:Number(r.gross),mdr:Number(r.mdr),net:Number(r.net),
    }));
    if(items.filter(i=>i.paymentId===sourcePaymentId).length!==1) {
      throw new Error("POSTED_CORRECTION_SOURCE_ITEM_AMBIGUOUS");
    }
    const other=await db.query([
      "SELECT COALESCE(SUM(p.amount-COALESCE(p.mdr_amount,0)),0) net",
      "FROM sport_center.sport_payments p",
      "WHERE p.company_id=1 AND lower(p.payment_method)='qris' AND p.status::text='confirmed'",
      "AND lower(p.payment_provider::text)=lower($1) AND p.bank_account_id=$2",
      "AND p.expected_settlement_date=$3 AND p.id<>$4",
      "AND NOT EXISTS (SELECT 1 FROM sport_center.payment_settlement_items i",
      "JOIN sport_center.payment_settlement_batches b ON b.id=i.settlement_id",
      "WHERE i.payment_id=p.id AND i.item_status='active'",
      "AND b.status IN ('draft','calculated','posted','reconciled'))",
    ].join(" "),[source.provider_code,source.bank_account_id,source.bank_date,sourcePaymentId]);
    const parsed=planPostedSettlementCorrection({
      batch:{id:Number(source.batch_id),status:source.batch_status,companyId:1,
        settlementDate:source.source_date,settlementJournalId:Number(source.settlement_journal_id),
        bankMutationId:source.bank_mutation_id,canonicalBankMutationId:source.canonical_bank_mutation_id,
        reversalCount:0,gross:Number(source.batch_gross),mdr:Number(source.batch_mdr),net:Number(source.batch_net)},
      journal:{id:Number(source.settlement_journal_id),status:source.journal_status,reversalCount:0},
      items, bankMutation:{companyId:1,status:source.bank_status,date:source.bank_date,
        amount:Number(source.bank_amount)},otherSameDateNet:Number(other.rows[0]?.net),
    });
    if(parsed.affectedPaymentId!==sourcePaymentId) throw Error("POSTED_CORRECTION_PAYMENT_SCOPE_MISMATCH");

    const ledgerLines=await db.query([
      "SELECT line_type,account_code,amount FROM sport_center.accounting_journal_lines",
      "WHERE journal_id=$1 ORDER BY id",
    ].join(" "),[source.settlement_journal_id]);
    const bankCode="1-1023-CST",mdrCode="5-3050-CST",clearingCode="1-1024-CST";
    const projection=planQrisDateCompensation({
      correctionPlan:parsed,bankAccountCode:bankCode,mdrAccountCode:mdrCode,
      clearingAccountCode:clearingCode,
      journalLines:ledgerLines.rows.map(r=>({
        lineType:r.line_type,accountCode:r.account_code,amount:Number(r.amount)
      })),
    });
    if(projection.permittedToWrite!==false || projection.entries.length!==2) {
      throw Error("POSTED_CORRECTION_LEDGER_PREVIEW_FAILED");
    }

    const written=[];
    for(const entry of projection.entries){
      const isReverse=entry.kind==="reverse_wrong_day_component";
      const idSuffix=isReverse?"reverse":"restate";
      const hdr=await db.query([
        "INSERT INTO sport_center.accounting_journals",
        "(booking_id,payment_id,company_id,order_number,journal_type,status,",
        "debit_account,debit_amount,credit_revenue_account,credit_revenue_amount,credit_ppn_amount,",
        "journal_date,is_reversal,notes,gross_amount,mdr_amount,net_amount,",
        "source_schema,source_table,source_id,created_by,approved_by,approved_at)",
        "VALUES ((SELECT booking_id FROM sport_center.sport_payments WHERE id=$1),",
        "$1,1,$2,'settlement_date_reclassification','draft',$3,$4,$5,$4,0,",
        "$6,false,$7,$4,$8,$9,'sport_center','posted_settlement_correction_ledger',$10,$11,$11,now()) RETURNING id",
      ].join(" "),[sourcePaymentId,source.order_number,
        isReverse?clearingCode:bankCode,Number(source.amount),
        isReverse?bankCode:clearingCode,entry.date,
        "Owner-approved correction of wrong-day posted settlement "+sourceBatchId,
        Number(source.mdr_amount),Number(source.net_amount),
        correctionKey+":"+idSuffix,auth.approved_by]);
      const journalId=hdr.rows[0].id;
      for(const line of entry.lines){
        await db.query([
          "INSERT INTO sport_center.accounting_journal_lines",
          "(journal_id,line_type,account_code,account_name,amount,description)",
          "VALUES($1,$2,$3,$3,$4,$5)",
        ].join(" "),[journalId,line.lineType,line.accountCode,line.amount,
          "Issue 886 "+entry.kind+" payment "+sourcePaymentId]);
      }
      const posted=await db.query([
        "UPDATE sport_center.accounting_journals",
        "SET status='posted',posted_by=$2,posted_at=now()",
        "WHERE id=$1 AND status='draft' RETURNING id",
      ].join(" "),[journalId,auth.approved_by]);
      if(posted.rows.length!==1)throw Error("POSTED_CORRECTION_JOURNAL_POST_FAILED");
      written.push(Number(journalId));
    }
    const record=await db.query([
      "INSERT INTO sport_center.posted_settlement_correction_ledger",
      "(correction_key,company_id,source_settlement_id,source_journal_id,payment_id,bank_mutation_id,",
      "source_date,target_date,gross_amount,mdr_amount,net_amount,reverse_journal_id,restate_journal_id,",
      "owner_actor,owner_approval_reference)",
      "VALUES($1,1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14) RETURNING id",
    ].join(" "),[correctionKey,sourceBatchId,source.settlement_journal_id,sourcePaymentId,
      bankMutationId,source.source_date,source.bank_date,Number(source.amount),
      Number(source.mdr_amount),Number(source.net_amount),
      written[0],written[1],auth.approved_by,"approval_requests:"+approvalRequestId+":sc886"]);
    await db.query("COMMIT");done=true;
    return {status:"recorded",id:record.rows[0].id,
      correctionKey,reverseJournalId:written[0],restateJournalId:written[1]};
  }catch(err){if(!done)await db.query("ROLLBACK");throw err;}
}
