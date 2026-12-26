import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { superAdminMiddleware } from "../lib/auth";
import { getUserFromReq } from "../lib/auditLog";
import { CorporateGymInputError, integer, parseAgreement, parseEmployee, previewAgreement, validDay, addDays } from "../services/corporateGymDraftPolicy";
import { financeExec } from "../services/corporateGymFinanceReadiness";

import { parseCreditTerms, creditBillingPreview, validateCreditExposure } from "../services/corporateGymCreditPolicy";

import { configuredTaxForIssue,corporateGymReviewHash,issueCorporateGymInvoice,type IssueReview } from "../services/corporateGymInvoiceIssuance";

import {readCorporateSettlement,reviewCorporateSettlement,postCorporateSettlement} from "../services/corporateGymSettlement";
import {readCorporateWithholding,saveCorporateWithholding,confirmCorporateWithholding,readCorporateWithholdingFile} from "../services/corporateGymWithholding";
import {registerCorporateMappedEmployee,queueCorporateAccess,verifyReplacementSuspension,registerReplacementAssignment,processCorporateGymAccessCycle,corporateX904QueueEnabled,queueCorporateNewEnrollment,confirmCorporateNewEnrollment} from "../services/corporateGymX904";
const router = Router();
const root = "/corporate-gym/drafts";
class DraftError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
    throw new CorporateGymInputError("Input tidak valid");
  return req.body;
}
function actor(req: Request) {
  return integer(Number(getUserFromReq(req).userId), 1, 2147483647, "Admin");
}
function contractId(req: Request) {
  return integer(Number(req.params.id), 1, 2147483647, "Kontrak");
}
function respondError(req: Request, res: Response, err: unknown) {
  if (err instanceof DraftError) { res.status(err.status).json({ error: err.message }); return; }
  if (err instanceof CorporateGymInputError) { res.status(400).json({ error: err.message }); return; }
  const e = err as { code?: string; cause?: { code?: string } };
  if (e?.code === "55P03" || e?.cause?.code === "55P03") { res.status(423).json({error:"Periode atau invoice sedang diproses. Coba kembali."}); return; }
  if (e?.code === "23505" || e?.cause?.code === "23505") {
    res.status(409).json({ error: "Nomor kontrak atau karyawan/member sudah terdaftar" }); return;
  }
  req.log.error({ err }, "Corporate GYM draft failed");
  res.status(500).json({ error: "Draft corporate GYM belum dapat diproses" });
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockContract(tx: Tx, id: number, write: boolean) {
  // All roster changes and previews serialize on a contract-specific lock.
  await tx.execute(sql`SELECT ${write ? sql`pg_advisory_xact_lock(904203, ${id})` : sql`pg_advisory_xact_lock_shared(904203, ${id})`}`);
  const result = await tx.execute(sql`
    SELECT id,company_id,contract_number,start_date::text,end_date::text,seat_count,rate_per_seat::text,top_days,billing_cycle
    FROM sport_center.corporate_gym_contract_drafts WHERE id=${id}
  `);
  if (result.rows.length !== 1) throw new DraftError(404, "Draft kontrak tidak ditemukan");
  return result.rows[0]!;
}
async function readRoster(tx: Tx, id: number) {
  // Existing mapping is an operational reference, not authorization. Do not
  // expose PINs, biometric data, or create device commands from this module.
  const result = await tx.execute(sql`
    SELECT r.id,r.employee_code,r.employee_name,r.membership_id,r.replaced_at,r.replaces_id,
      CASE WHEN r.membership_id IS NULL THEN 'not_linked'
           WHEN (SELECT count(*) FROM sport_center.gym_x904_member_mapping m
                 WHERE m.membership_id=r.membership_id AND m.status='verified' AND m.device_serial='TDBD234200545')=1
           THEN 'mapping_exists' ELSE 'review_required' END AS x904_mapping
    FROM sport_center.corporate_gym_roster_drafts r WHERE r.contract_id=${id}
    ORDER BY r.id
  `);
  return result.rows;
}
router.use(root, superAdminMiddleware, (req, res, next) => {
  // Candidate draft module is opt-in and non-production only.
  if (!["test", "development"].includes(process.env.NODE_ENV ?? "") ||
      process.env.GYM_CORPORATE_DRAFT_ENABLED !== "true" ||
      process.env.APP_ENV !== "development") {
    res.status(404).json({ error: "Modul draft corporate GYM belum diaktifkan" }); return;
  }
  next();
});

router.get(root + "/companies", async (req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT id,COALESCE(NULLIF(company_name,''),name) AS name,payment_terms_days
      FROM sport_center.users WHERE account_type='company' AND account_status='active' ORDER BY name,id
    `);
    res.json(result.rows);
  } catch (err) { respondError(req, res, err); }
});
router.get(root, async (req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT c.id,c.company_id,c.contract_number,c.start_date::text,c.end_date::text,c.seat_count,
        c.rate_per_seat::text,c.top_days,c.billing_cycle,COALESCE(NULLIF(u.company_name,''),u.name) AS company_name,
        (SELECT count(*)::int FROM sport_center.corporate_gym_roster_drafts r WHERE r.contract_id=c.id AND r.replaced_at IS NULL) AS assigned_seats
      FROM sport_center.corporate_gym_contract_drafts c JOIN sport_center.users u ON u.id=c.company_id ORDER BY c.id DESC
    `);
    res.json(result.rows);
  } catch (err) { respondError(req, res, err); }
});
router.post(root, async (req, res) => {
  try {
    const input = parseAgreement(body(req));
    const userId = actor(req);
    const result = await db.transaction(async tx => {
      const company = await tx.execute(sql`SELECT id FROM sport_center.users
        WHERE id=${input.companyId} AND account_type='company' AND account_status='active'`);
      if (company.rows.length !== 1) throw new DraftError(404, "Perusahaan aktif tidak ditemukan");
      const created = await tx.execute(sql`
        INSERT INTO sport_center.corporate_gym_contract_drafts
          (company_id,contract_number,start_date,end_date,seat_count,rate_per_seat,top_days,billing_cycle,created_by)
        VALUES (${input.companyId},${input.contractNumber},${input.startDate}::date,${input.endDate}::date,${input.seatCount},${input.ratePerSeat},${input.topDays},${input.billingCycle},${userId})
        RETURNING id`);
      const id = Number(created.rows[0]?.id);
      await tx.execute(sql`INSERT INTO sport_center.corporate_gym_draft_audit (contract_id,actor_id,action)
        VALUES (${id},${userId},'CREATE_DRAFT')`);
      return { id };
    });
    res.status(201).json(result);
  } catch (err) { respondError(req, res, err); }
});
router.get(root + "/:id/roster", async (req, res) => {
  try {
    const id = contractId(req);
    const result = await db.transaction(async tx => { await lockContract(tx, id, false); return readRoster(tx, id); });
    res.json(result);
  } catch (err) { respondError(req, res, err); }
});
router.post(root + "/:id/roster", async (req, res) => {
  try {
    const id = contractId(req);
    const userId = actor(req);
    const input = body(req);
    const employee = parseEmployee(input);
    const replaces = input.replacesId == null ? null : integer(input.replacesId, 1, 2147483647, "Karyawan lama");
    const result = await db.transaction(async tx => {
      const contract = await lockContract(tx, id, true);
      if ((await getApproval(tx,id)) !== null) throw new DraftError(409, "Kontrak sudah disetujui. Gunakan permintaan penggantian corporate.");
      if (employee.membershipId !== null) {
        const member = await tx.execute(sql`SELECT id FROM sport_center.sport_memberships
          WHERE id=${employee.membershipId} AND upper(btrim(name))=upper(btrim(${employee.employeeName}))`);
        if (member.rows.length !== 1) throw new DraftError(409, "ID dan nama member GYM tidak cocok");
      }
      if (replaces !== null) {
        const existing = await tx.execute(sql`
          SELECT id,employee_code,membership_id FROM sport_center.corporate_gym_roster_drafts
          WHERE id=${replaces} AND contract_id=${id} AND replaced_at IS NULL FOR UPDATE
        `);
        if (existing.rows.length !== 1) throw new DraftError(409, "Karyawan lama sudah diganti atau bukan bagian kontrak");
        if (existing.rows[0]?.employee_code === employee.employeeCode ||
            (employee.membershipId !== null && Number(existing.rows[0]?.membership_id) === employee.membershipId))
          throw new DraftError(409, "Pengganti harus merupakan karyawan berbeda");
        await tx.execute(sql`UPDATE sport_center.corporate_gym_roster_drafts SET replaced_at=now(),replaced_by=${userId} WHERE id=${replaces}`);
      } else {
        const count = await tx.execute(sql`SELECT count(*)::int AS count FROM sport_center.corporate_gym_roster_drafts WHERE contract_id=${id} AND replaced_at IS NULL`);
        if (Number(count.rows[0]?.count) >= Number(contract.seat_count))
          throw new DraftError(409, "Kuota penuh. Gunakan penggantian karyawan.");
      }
      const created = await tx.execute(sql`INSERT INTO sport_center.corporate_gym_roster_drafts
        (contract_id,employee_code,employee_name,membership_id,added_by,replaces_id)
        VALUES (${id},${employee.employeeCode},${employee.employeeName},${employee.membershipId},${userId},${replaces}) RETURNING id`);
      const rosterId = Number(created.rows[0]?.id);
      await tx.execute(sql`INSERT INTO sport_center.corporate_gym_draft_audit (contract_id,actor_id,action,before_roster_id,after_roster_id)
        VALUES (${id},${userId},${replaces === null ? "ADD_EMPLOYEE" : "REPLACE_DRAFT_EMPLOYEE"},${replaces},${rosterId})`);
      return { id: rosterId, accessStatus: "not_authorized" };
    });
    res.status(201).json(result);
  } catch (err) { respondError(req, res, err); }
});
router.post(root + "/:id/invoice-preview", async (req, res) => {
  try {
    const id = contractId(req);
    const input = body(req);
    const result = await db.transaction(async tx => {
      const c = await lockContract(tx, id, false);
      const agreement = parseAgreement({
        companyId: Number(c.company_id), contractNumber: c.contract_number,
        startDate: c.start_date, endDate: c.end_date, seatCount: Number(c.seat_count),
        ratePerSeat: Number(c.rate_per_seat), topDays: Number(c.top_days), billingCycle: c.billing_cycle,
      });
      const roster = (await readRoster(tx, id)).filter(r => r.replaced_at == null);
      const approval=await getApproval(tx,id);
      const preview=approval?creditBillingPreview(agreement,parseCreditTerms({graceDays:Number(approval.grace_days),proration:approval.proration}),String(input.invoiceDate??""),String(input.periodMonth??""),roster.length):previewAgreement(agreement, String(input.invoiceDate ?? ""), String(input.periodMonth ?? ""), roster.length);
      return { ...preview, companyId: agreement.companyId, contractNumber: agreement.contractNumber, roster };
    });
    res.json(result);
  } catch (err) { respondError(req, res, err); }
});

// Read-only contract approval and request evidence. Approval is commercial only.
async function getApproval(tx:Tx,id:number) {
  const result=await tx.execute(sql`SELECT contract_id,approved_by,approved_at,grace_days,proration,roster_revision,
    approved_company_limit::text,approved_top_days FROM sport_center.corporate_gym_credit_approvals WHERE contract_id=${id}`);
  return result.rows[0]??null;
}
function ownerOnly(req:Request) {
  if(!["owner","super_admin"].includes(String(getUserFromReq(req).userRole)))
    throw new DraftError(403,"Persetujuan kredit hanya Owner / Super Admin");
}
function asAgreement(c:Record<string,unknown>) {
  return parseAgreement({companyId:Number(c.company_id),contractNumber:c.contract_number,startDate:c.start_date,
    endDate:c.end_date,seatCount:Number(c.seat_count),ratePerSeat:Number(c.rate_per_seat),topDays:Number(c.top_days),billingCycle:c.billing_cycle});
}
async function approvedRevisions(tx:Tx,id:number,initial:unknown) {
 const history=await tx.execute(sql`SELECT prior_revision,next_revision FROM sport_center.corporate_gym_replacement_completions x JOIN sport_center.corporate_gym_replacement_requests r ON r.id=x.replacement_id WHERE r.contract_id=${id} ORDER BY x.new_roster_id`);
 const chain=[String(initial)]; for(const h of history.rows){if(h.prior_revision!==chain[chain.length-1])throw new DraftError(409,"Histori revisi penggantian tidak konsisten");chain.push(String(h.next_revision));}return chain;
}
function rosterSnapshot(rows:Record<string,unknown>[]) {
  return rows.filter(r=>r.replaced_at==null).map(r=>({id:Number(r.id),employeeCode:String(r.employee_code),
    employeeName:String(r.employee_name),membershipId:r.membership_id==null?null:Number(r.membership_id)}));
}
function revision(agreement:ReturnType<typeof asAgreement>,roster:ReturnType<typeof rosterSnapshot>) {
  return createHash("sha256").update(JSON.stringify({agreement,roster})).digest("hex");
}
function nowWib() {
  return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
}
async function companyCredit(tx:Tx,companyId:number,topDays:number) {
  // Serializes all requests belonging to this module for a company.
  // Canonical Finance must independently recheck cross-module exposure at issue.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(904204,${companyId})`);
  const result=await tx.execute(sql`SELECT allow_monthly_billing,payment_terms_days,monthly_credit_limit::text
    FROM sport_center.users WHERE id=${companyId} AND account_type='company' AND account_status='active'`);
  const row=result.rows[0];
  if(!row || row.allow_monthly_billing!==true || row.payment_terms_days==null || topDays>Number(row.payment_terms_days))
    throw new DraftError(409,"Perusahaan belum memiliki fasilitas kredit/TOP yang sesuai");
  const creditLimit=Math.floor(Number(row.monthly_credit_limit));
  if(!Number.isSafeInteger(creditLimit)||creditLimit<=0) throw new DraftError(409,"Limit kredit perusahaan belum valid");
  return creditLimit;
}
async function creditExposure(tx:Tx,companyId:number) {
  const invoices=await tx.execute(sql`SELECT i.invoice_status::text AS invoice_status,i.status,i.net_amount::text,
    i.paid_amount::text,i.remaining_amount::text,b.gross_amount::text AS corporate_gross FROM sport_center.company_invoices i
    LEFT JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id=i.id WHERE i.company_customer_id=${companyId}`);
  let openInvoiceExposure=0;
  for(const i of invoices.rows) {
    if(i.net_amount==null||i.paid_amount==null||i.remaining_amount==null) throw new DraftError(409,"Data piutang perusahaan belum lengkap");
    const net=Number(i.net_amount),paid=Number(i.paid_amount),remaining=Number(i.remaining_amount);
    if(![net,paid,remaining].every(v=>Number.isFinite(v)&&v>=0)||Math.abs(net-paid-remaining)>0.005 ||
      (i.invoice_status==="paid")!==(i.status==="paid") ||
      (i.invoice_status==="paid" && remaining!==0) || (i.invoice_status!=="paid" && remaining===0))
      throw new DraftError(409,"Rekonsiliasi piutang perusahaan diperlukan");
    // Only reconciled cash reduces the corporate gross exposure; unverified PPh remains AR.
    openInvoiceExposure+=Math.ceil(i.corporate_gross!=null&&remaining>0?Number(i.corporate_gross)-paid:remaining);
  }
  const pending=await tx.execute(sql`SELECT COALESCE(sum(reserved_gross),0)::text AS amount
    FROM sport_center.corporate_gym_finance_requests f WHERE f.company_id=${companyId}
      AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.finance_request_id=f.id)`);
  return {openInvoiceExposure,pendingRequests:Number(pending.rows[0]?.amount)};
}
router.get(root+"/:id/credit",async(req,res)=>{
  try {
    const id=contractId(req);
    const result=await db.transaction(async tx=>{
      const c=await lockContract(tx,id,false);const agreement=asAgreement(c);
      const roster=rosterSnapshot(await readRoster(tx,id));
      const approval=await getApproval(tx,id);
      const requests=await tx.execute(sql`SELECT f.id,f.period_key,f.period_start::text,f.period_end::text,
        f.proposed_issue_date::text,f.proposed_due_date::text,f.subtotal_before_tax::text,f.reserved_gross::text,
        CASE WHEN b.invoice_id IS NULL THEN 'pending_finance_review' ELSE 'issued' END AS status,
        b.invoice_id,i.invoice_number,b.issued_on::text,b.due_on::text,i.grand_total::text,i.net_amount::text,i.pph_amount::text,p.public_entry_id,i.invoice_status::text AS payment_status,i.remaining_amount::text,st.mutation_id AS settlement_mutation_id
        FROM sport_center.corporate_gym_finance_requests f LEFT JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
        LEFT JOIN sport_center.company_invoices i ON i.id=b.invoice_id LEFT JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=f.id
        LEFT JOIN LATERAL (SELECT mutation_id FROM sport_center.corporate_gym_settlements WHERE finance_request_id=i.finance_request_id ORDER BY created_at DESC,mutation_id DESC LIMIT 1) st ON true
        WHERE f.contract_id=${id} ORDER BY f.id`);
      const replacements=await tx.execute(sql`SELECT id,old_roster_id,new_employee_code,new_employee_name,
        new_membership_id,desired_effective_date::text,CASE WHEN EXISTS(SELECT 1 FROM sport_center.corporate_gym_replacement_completions x WHERE x.replacement_id=corporate_gym_replacement_requests.id) THEN 'completed' ELSE 'pending_access_review' END AS status
        FROM sport_center.corporate_gym_replacement_requests WHERE contract_id=${id} ORDER BY id`);
      return {revision:revision(agreement,roster),approval,requests:requests.rows,replacements:replacements.rows,
        accessStatus:"not_authorized"};
    });res.json(result);
  }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/approve-credit",async(req,res)=>{
  try {
    ownerOnly(req);const id=contractId(req),userId=actor(req),input=body(req),terms=parseCreditTerms(input);
    const result=await db.transaction(async tx=>{
      const c=await lockContract(tx,id,true),agreement=asAgreement(c);
      if(await getApproval(tx,id)) throw new DraftError(409,"Kontrak sudah disetujui");
      const roster=rosterSnapshot(await readRoster(tx,id));
      const expected=revision(agreement,roster);
      if(input.rosterRevision!==expected) throw new DraftError(409,"Daftar atau kontrak berubah. Muat ulang sebelum menyetujui.");
      if(roster.length!==agreement.seatCount) throw new DraftError(409,"Lengkapi kuota sebelum persetujuan");
      if(agreement.endDate<nowWib()) throw new DraftError(409,"Kontrak sudah berakhir");
      if(agreement.billingCycle==="contract"&&terms.proration==="daily") throw new DraftError(400,"Prorata harian hanya untuk tagihan bulanan");
      const companyLimit=await companyCredit(tx,agreement.companyId,agreement.topDays);
      const exposure=await creditExposure(tx,agreement.companyId);
      // Approval verifies the agreed minimum charges; gross reservation is checked again per period.
      validateCreditExposure({companyLimit,...exposure,newReservation:agreement.seatCount*agreement.ratePerSeat,
        subtotal:agreement.seatCount*agreement.ratePerSeat});
      await tx.execute(sql`INSERT INTO sport_center.corporate_gym_credit_approvals
        (contract_id,approved_by,grace_days,proration,roster_revision,approved_company_limit,approved_top_days)
        VALUES(${id},${userId},${terms.graceDays},${terms.proration},${expected},${companyLimit},${agreement.topDays})`);
      return {contractId:id,status:"credit_approved",accessStatus:"not_authorized"};
    });res.status(201).json(result);
  }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/finance-request",async(req,res)=>{
  try {
    const id=contractId(req),userId=actor(req),input=body(req);
    const gross=integer(input.grossReservation,1,100000000000000,"Reservasi bruto maksimum");
    const result=await db.transaction(async tx=>{
      const c=await lockContract(tx,id,true),agreement=asAgreement(c);
      const approval=await getApproval(tx,id);
      if(!approval) throw new DraftError(409,"Persetujuan kredit diperlukan");
      const roster=rosterSnapshot(await readRoster(tx,id)),rev=revision(agreement,roster);
      if(input.rosterRevision!==rev||(await approvedRevisions(tx,id,approval.roster_revision)).at(-1)!==rev) throw new DraftError(409,"Revisi roster/kontrak tidak sesuai");
      const issueDate=nowWib();
      if(issueDate>agreement.endDate) throw new DraftError(409,"Kontrak sudah berakhir");
      const terms=parseCreditTerms({graceDays:Number(approval.grace_days),proration:approval.proration});
      const preview=creditBillingPreview(agreement,terms,issueDate,String(input.periodMonth??""),roster.length);
      const exists=await tx.execute(sql`SELECT f.id,f.reserved_gross::text,f.roster_revision,b.invoice_id FROM sport_center.corporate_gym_finance_requests f
        LEFT JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
        WHERE f.contract_id=${id} AND f.period_key=${preview.periodKey}`);
      if(exists.rows.length) {
        const r=exists.rows[0]!;
        if(Number(r.reserved_gross)!==gross||!(await approvedRevisions(tx,id,approval.roster_revision)).includes(String(r.roster_revision))) throw new DraftError(409,"Permintaan periode sudah terkunci dengan nilai berbeda");
        return {id:Number(r.id),reused:true,status:r.invoice_id==null?"pending_finance_review":"issued",accessStatus:"not_authorized"};
      }
      const companyLimit=Math.min(Number(approval.approved_company_limit),await companyCredit(tx,agreement.companyId,agreement.topDays));
      validateCreditExposure({companyLimit,...await creditExposure(tx,agreement.companyId),
        newReservation:gross,subtotal:preview.subtotalBeforeTax});
      const created=await tx.execute(sql`INSERT INTO sport_center.corporate_gym_finance_requests
        (contract_id,period_key,company_id,requested_by,proposed_issue_date,period_start,period_end,proposed_due_date,
         subtotal_before_tax,reserved_gross,roster_snapshot,roster_revision)
        VALUES(${id},${preview.periodKey},${agreement.companyId},${userId},${issueDate}::date,${preview.periodStart}::date,
        ${preview.periodEnd}::date,${preview.proposedDueDate}::date,${preview.subtotalBeforeTax},${gross},${JSON.stringify(roster)}::jsonb,${rev}) RETURNING id`);
      return {id:Number(created.rows[0]?.id),reused:false,status:"pending_finance_review",accessStatus:"not_authorized"};
    });res.status(result.reused?200:201).json(result);
  }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/replacement-request",async(req,res)=>{
  try {
    const id=contractId(req),userId=actor(req),input=body(req),employee=parseEmployee(input);
    const oldId=integer(input.oldRosterId,1,2147483647,"Karyawan yang diganti");
    const effective=input.effectiveDate;
    if(!validDay(effective)) throw new CorporateGymInputError("Tanggal penggantian tidak valid");
    const result=await db.transaction(async tx=>{
      const c=await lockContract(tx,id,true),agreement=asAgreement(c),approval=await getApproval(tx,id);
      if(!approval) throw new DraftError(409,"Kontrak belum disetujui");
      const roster=rosterSnapshot(await readRoster(tx,id)),rev=revision(agreement,roster);
      if(input.rosterRevision!==rev||(await approvedRevisions(tx,id,approval.roster_revision)).at(-1)!==rev) throw new DraftError(409,"Revisi roster tidak sesuai");
      if(effective<agreement.startDate||effective>agreement.endDate||effective<nowWib()) throw new DraftError(409,"Tanggal penggantian di luar periode yang diizinkan");
      if(!roster.some(r=>r.id===oldId)||roster.some(r=>r.employeeCode===employee.employeeCode||
        (employee.membershipId!==null&&r.membershipId===employee.membershipId))) throw new DraftError(409,"Identitas pengganti harus berbeda dan slot lama harus aktif di kontrak");
      if(employee.membershipId!==null) {
        const member=await tx.execute(sql`SELECT id FROM sport_center.sport_memberships
          WHERE id=${employee.membershipId} AND upper(btrim(name))=upper(btrim(${employee.employeeName}))`);
        if(member.rows.length!==1) throw new DraftError(409,"ID dan nama member GYM tidak cocok");
        const other=await tx.execute(sql`SELECT id FROM sport_center.corporate_gym_roster_drafts WHERE membership_id=${employee.membershipId} AND replaced_at IS NULL`);
        if(other.rows.length) throw new DraftError(409,"Member sudah tercatat di roster corporate lain");
      }
      const created=await tx.execute(sql`INSERT INTO sport_center.corporate_gym_replacement_requests
        (contract_id,old_roster_id,new_employee_code,new_employee_name,new_membership_id,requested_by,desired_effective_date)
        VALUES(${id},${oldId},${employee.employeeCode},${employee.employeeName},${employee.membershipId},${userId},${effective}::date) RETURNING id`);
      return {id:Number(created.rows[0]?.id),status:"pending_access_review",accessStatus:"not_authorized"};
    });res.status(201).json(result);
  }catch(err){respondError(req,res,err);}
});


async function issuedReceipt(tx:Tx,id:number,requestId:number) {
  const r=await tx.execute(sql`SELECT b.invoice_id,i.invoice_number,b.issued_on::text AS issue_date,b.due_on::text AS due_date,
    i.grand_total::text,i.net_amount::text,i.invoice_status::text,p.public_entry_id,p.local_journal_id,b.review_revision
    FROM sport_center.corporate_gym_invoice_bindings b JOIN sport_center.corporate_gym_finance_requests f ON f.id=b.finance_request_id
    JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=b.finance_request_id
    JOIN sport_center.company_invoices i ON i.id=b.invoice_id WHERE f.contract_id=${id} AND f.id=${requestId}`);
  const row=r.rows[0];if(!row)return null;
  return {invoiceId:Number(row.invoice_id),invoiceNumber:String(row.invoice_number),entryId:Number(row.public_entry_id),
    localId:Number(row.local_journal_id),issueDate:String(row.issue_date),dueDate:String(row.due_date),gross:Number(row.grand_total),
    net:Number(row.net_amount),paymentStatus:String(row.invoice_status),accessStatus:"not_authorized",reviewRevision:row.review_revision,reused:true};
}
async function buildIssueReview(tx:Tx,id:number,requestId:number,write:boolean):Promise<IssueReview> {
  const c=await lockContract(tx,id,write),agreement=asAgreement(c),approval=await getApproval(tx,id);
  if(!approval)throw new DraftError(409,"Kontrak belum disetujui");
  const rows=await tx.execute(sql`SELECT id,period_key,company_id,period_start::text,period_end::text,subtotal_before_tax::text,
    reserved_gross::text,roster_snapshot,roster_revision FROM sport_center.corporate_gym_finance_requests WHERE contract_id=${id} AND id=${requestId}`);
  const f=rows.rows[0];
  if(!f)throw new DraftError(404,"Permintaan invoice tidak ditemukan");
  const roster=rosterSnapshot(await readRoster(tx,id)),rev=revision(agreement,roster);
  const chain=await approvedRevisions(tx,id,approval.roster_revision);
  if(chain.at(-1)!==rev||!chain.includes(String(f.roster_revision))||Number(f.company_id)!==agreement.companyId||roster.length!==agreement.seatCount||
    !Array.isArray(f.roster_snapshot)||f.roster_snapshot.length!==roster.length||
    revision(agreement,f.roster_snapshot.map((x:Record<string,unknown>)=>({id:Number(x.id),employeeCode:String(x.employeeCode),employeeName:String(x.employeeName),membershipId:x.membershipId==null?null:Number(x.membershipId)})))!==f.roster_revision)
    throw new DraftError(409,"Snapshot roster yang disetujui tidak cocok");
  const day=await tx.execute(sql`SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day`);
  const issueDate=String(day.rows[0]?.day);
  if(issueDate>agreement.endDate||issueDate<String(f.period_start))throw new DraftError(409,"Penerbitan di luar tanggal yang diizinkan; belum dapat mengakui pendapatan layanan");
  const terms=parseCreditTerms({graceDays:Number(approval.grace_days),proration:approval.proration});
  const preview=creditBillingPreview(agreement,terms,issueDate,String(f.period_key),roster.length);
  if(preview.periodKey!==f.period_key||preview.periodStart!==f.period_start||preview.periodEnd!==f.period_end||
    Number(f.subtotal_before_tax)!==preview.subtotalBeforeTax)throw new DraftError(409,"Snapshot periode tidak cocok");
  const companyLimit=Math.min(Number(approval.approved_company_limit),await companyCredit(tx,agreement.companyId,agreement.topDays));
  if(write) {
    // Same legacy monthly-invoice lock + table lock protects cross-month exposure.
    // NOWAIT is a retryable conflict, never a credit override.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${String(agreement.companyId)}),hashtext(${preview.periodStart.slice(0,7)}))`);
    await tx.execute(sql`LOCK TABLE sport_center.company_invoices IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
  }
  const tax=await configuredTaxForIssue(tx,agreement.companyId,preview.subtotalBeforeTax,issueDate);
  const reservedGross=Number(f.reserved_gross);
  if(tax.gross>reservedGross)throw new DraftError(409,"Nilai bruto melebihi reservasi; perlu review Finance");
  const exposure=await creditExposure(tx,agreement.companyId);
  // The pending request is replaced by actual gross exposure, not counted twice.
  validateCreditExposure({companyLimit,openInvoiceExposure:exposure.openInvoiceExposure,pendingRequests:exposure.pendingRequests-reservedGross,
    newReservation:tax.gross,subtotal:tax.dpp});
  const review={requestId,contractId:id,companyId:agreement.companyId,periodKey:preview.periodKey,periodStart:preview.periodStart,
    periodEnd:preview.periodEnd,issueDate,dueDate:addDays(issueDate,agreement.topDays),seatCount:roster.length,rosterRevision:rev,reservedGross,tax};
  return {...review,reviewRevision:corporateGymReviewHash(review)};
}
// Current-day AR Aging, anchored only to source-qualified central AR. No
// historical as-of promise: this is a current snapshot, not a reconstructed ledger.
router.get(root+"/:id/ar-aging",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req);
 const result=await db.transaction(async tx=>{
  await lockContract(tx,id,false);
  const q=await financeExec(tx,sql`WITH clock AS (SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date AS day),
  source AS (SELECT b.invoice_id,i.invoice_number,b.issued_on,b.due_on,i.grand_total,
    a.gross_amount,a.outstanding_amount,a.paid_amount,a.status,a.gl_entry_id,p.public_entry_id,a.sc_corporate_invoice_id,
    COALESCE(cash.amount,0) AS bank_cash,COALESCE(wh.amount,0) AS withheld,clock.day,
    CASE WHEN a.outstanding_amount=0 THEN 'paid' WHEN clock.day<=b.due_on THEN 'not_due'
     WHEN clock.day-b.due_on<=30 THEN '1_30' WHEN clock.day-b.due_on<=60 THEN '31_60'
     WHEN clock.day-b.due_on<=90 THEN '61_90' ELSE 'over_90' END AS bucket
   FROM sport_center.cg_finance_bound_invoices i
   JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id=i.id
   JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=i.finance_request_id
   CROSS JOIN clock
   LEFT JOIN public.ar_subledger a ON a.sc_corporate_invoice_id=b.invoice_id AND a.company_id=1 AND a.notes='sport_center:corporate-gym:v1'
   LEFT JOIN LATERAL(SELECT sum(settled_amount) AS amount FROM sport_center.corporate_gym_settlements WHERE finance_request_id=i.finance_request_id) cash ON true
   LEFT JOIN LATERAL(SELECT sum(amount) AS amount FROM sport_center.corporate_gym_withholding_allocations WHERE finance_request_id=i.finance_request_id) wh ON true
   WHERE i.contract_id=${id})
   SELECT (SELECT day::text FROM clock) AS as_of,
    COALESCE(jsonb_agg(jsonb_build_object('invoiceId',invoice_id,'invoiceNumber',invoice_number,'issueDate',issued_on::text,'dueDate',due_on::text,
      'gross',gross_amount::text,'bankCash',bank_cash::text,'withholding',withheld::text,'outstanding',outstanding_amount::text,'status',status,'bucket',bucket)
     ORDER BY due_on,invoice_id) FILTER(WHERE invoice_id IS NOT NULL),'[]'::jsonb) AS invoices,
    count(*) FILTER(WHERE sc_corporate_invoice_id IS NULL OR gl_entry_id IS DISTINCT FROM public_entry_id OR gross_amount IS DISTINCT FROM grand_total
     OR paid_amount IS DISTINCT FROM bank_cash+withheld OR outstanding_amount IS DISTINCT FROM grand_total-bank_cash-withheld) AS invalid_count,
    jsonb_build_object('gross',COALESCE(sum(gross_amount),0)::text,'bankCash',COALESCE(sum(bank_cash),0)::text,'withholding',COALESCE(sum(withheld),0)::text,
     'outstanding',COALESCE(sum(outstanding_amount),0)::text,'notDue',COALESCE(sum(outstanding_amount) FILTER(WHERE bucket='not_due'),0)::text,
     'days1to30',COALESCE(sum(outstanding_amount) FILTER(WHERE bucket='1_30'),0)::text,'days31to60',COALESCE(sum(outstanding_amount) FILTER(WHERE bucket='31_60'),0)::text,
     'days61to90',COALESCE(sum(outstanding_amount) FILTER(WHERE bucket='61_90'),0)::text,'over90',COALESCE(sum(outstanding_amount) FILTER(WHERE bucket='over_90'),0)::text) AS totals
   FROM source`);
  const row=q.rows[0];if(!row||Number(row.invalid_count)!==0)throw new DraftError(409,"Proyeksi AR tidak lengkap; laporan tidak dapat diterbitkan");
  return {asOf:row.as_of,contractId:id,currency:"IDR",totals:row.totals,invoices:row.invoices};
 });res.json(result);}catch(err){respondError(req,res,err);}
});
router.get(root+"/:id/finance-request/:requestId/review",async(req,res)=>{
  try {
    ownerOnly(req);const id=contractId(req),requestId=integer(Number(req.params.requestId),1,2147483647,"Permintaan");
    const result=await db.transaction(async tx=>{
      await lockContract(tx,id,false);
      const existing=await issuedReceipt(tx,id,requestId);if(existing)return {kind:"issued",...existing};
      return {kind:"review",...await buildIssueReview(tx,id,requestId,false)};
    });res.json(result);
  }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/finance-request/:requestId/issue",async(req,res)=>{
  try {
    ownerOnly(req);const id=contractId(req),requestId=integer(Number(req.params.requestId),1,2147483647,"Permintaan"),userId=actor(req),input=body(req);
    const result=await db.transaction(async tx=>{
      await lockContract(tx,id,true);
      const existing=await issuedReceipt(tx,id,requestId);
      if(existing){if(existing.reviewRevision!==input.reviewRevision)throw new DraftError(409,"Invoice sudah terbit dengan revisi berbeda");return existing;}
      const review=await buildIssueReview(tx,id,requestId,true);
      if(input.reviewRevision!==review.reviewRevision)throw new DraftError(409,"Review invoice berubah. Tinjau ulang sebelum terbit.");
      return issueCorporateGymInvoice(tx,review,userId);
    });res.status(result.reused?200:201).json(result);
  }catch(err){respondError(req,res,err);}
});


router.get(root+"/:id/finance-request/:requestId/withholding-proof",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.requestId),1,2147483647,"Permintaan");
 res.setHeader("Cache-Control","no-store");res.json(await db.transaction(async tx=>{await lockContract(tx,id,false);return readCorporateWithholding(tx,id,rid);}));
 }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/finance-request/:requestId/withholding-proof",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.requestId),1,2147483647,"Permintaan"),input=body(req),userId=actor(req);
 const result=await db.transaction(async tx=>{await lockContract(tx,id,true);return saveCorporateWithholding(tx,id,rid,input,userId);});
 res.setHeader("Cache-Control","no-store");res.status(201).json(result);
 }catch(err){
   // Do not log a driver error with raw PDF parameters or request data.
   if(err instanceof DraftError||err instanceof CorporateGymInputError){respondError(req,res,err);return;}
   const e=err as {code?:string;cause?:{code?:string}};
   if(e?.code==="23505"||e?.cause?.code==="23505"){res.status(409).json({error:"Nomor atau dokumen bukti sudah terdaftar"});return;}
   req.log.error("Corporate withholding proof upload failed");res.status(500).json({error:"Bukti potong belum dapat disimpan"});
 }
});
router.get(root+"/:id/finance-request/:requestId/withholding-proof/file",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.requestId),1,2147483647,"Permintaan");
 const file=await db.transaction(async tx=>{await lockContract(tx,id,false);return readCorporateWithholdingFile(tx,id,rid);});
 res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Content-Disposition",'attachment; filename="bukti-potong.pdf"');res.type("application/pdf").send(file);
 }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/finance-request/:requestId/withholding-proof/confirm",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.requestId),1,2147483647,"Permintaan"),input=body(req),userId=actor(req);
 res.setHeader("Cache-Control","no-store");res.json(await db.transaction(async tx=>{await lockContract(tx,id,true);return confirmCorporateWithholding(tx,id,rid,input,userId);}));
 }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/finance-request/:requestId/settlement-review",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),requestId=integer(Number(req.params.requestId),1,2147483647,"Permintaan"),mutationId=integer(body(req).mutationId,1,2147483647,"Mutasi bank");
 const result=await db.transaction(async tx=>{await lockContract(tx,id,false);const previous=await readCorporateSettlement(tx,id,requestId,mutationId);if(previous)return {kind:"settled",...previous};return {kind:"review",...await reviewCorporateSettlement(tx,id,requestId,mutationId,false)};});
 res.json(result);}catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/finance-request/:requestId/settle",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),requestId=integer(Number(req.params.requestId),1,2147483647,"Permintaan"),input=body(req),userId=actor(req),mutationId=integer(input.mutationId,1,2147483647,"Mutasi bank");
 const result=await db.transaction(async tx=>{await lockContract(tx,id,true);
  const previous=await readCorporateSettlement(tx,id,requestId,mutationId);
  if(previous){if(Number(previous.mutation_id)!==mutationId||previous.review_revision!==input.reviewRevision)throw new DraftError(409,"Mutasi sudah dialokasikan dengan revisi berbeda");return {...previous,reused:true};}
  const review=await reviewCorporateSettlement(tx,id,requestId,mutationId,true);
  if(review.reviewRevision!==input.reviewRevision)throw new DraftError(409,"Review rekonsiliasi berubah; tinjau ulang");
  return postCorporateSettlement(tx,review,userId);});
 res.status(result.reused?200:201).json(result);}catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/roster/:rosterId/register-x904",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.rosterId),1,2147483647,"Roster"),userId=actor(req);
 const result=await db.transaction(async tx=>{const c=await lockContract(tx,id,true),a=await getApproval(tx,id);if(!a)throw new DraftError(409,"Kontrak belum disetujui");
 const rev=revision(asAgreement(c),rosterSnapshot(await readRoster(tx,id)));
 if((await approvedRevisions(tx,id,a.roster_revision)).at(-1)!==rev)throw new DraftError(409,"Roster tidak cocok");
 return registerCorporateMappedEmployee(tx,id,rid,userId);});res.status(result.reused?200:201).json(result);}catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/roster/:rosterId/access-review",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.rosterId),1,2147483647,"Roster"),userId=actor(req);
 const result=await db.transaction(async tx=>{await lockContract(tx,id,true);return queueCorporateAccess(tx,id,rid,userId);});res.json(result);
 }catch(err){respondError(req,res,err);}
});
router.get(root+"/:id/access",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req);const result=await db.transaction(async tx=>{await lockContract(tx,id,false);
 const r=await tx.execute(sql`SELECT r.id AS roster_id,r.employee_code,r.employee_name,r.replaced_at,a.roster_id IS NOT NULL AS registered,
 q.command_id,q.state AS command_state,q.result->>'afterGroup' AS ack_group,act.target_group
 FROM sport_center.corporate_gym_roster_drafts r LEFT JOIN sport_center.corporate_gym_device_assignments a ON a.roster_id=r.id
 LEFT JOIN LATERAL(SELECT x.target_group,x.command_id FROM sport_center.corporate_gym_access_actions x WHERE x.roster_id=r.id ORDER BY id DESC LIMIT 1) act ON true
 LEFT JOIN sport_center.x904_user_commands q ON q.command_id=act.command_id WHERE r.contract_id=${id} ORDER BY r.id`);
 const enrollments=await tx.execute(sql`SELECT e.id,e.roster_id,e.replacement_id,e.user_pin,q.state,q.command_id FROM sport_center.corporate_gym_new_enrollments e JOIN sport_center.x904_user_commands q ON q.command_id=e.command_id WHERE e.contract_id=${id} ORDER BY e.id`);
 return {queueEnabled:corporateX904QueueEnabled(),rows:r.rows,enrollments:enrollments.rows};});res.json(result);}catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/replacement-request/:replacementId/complete",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),rid=integer(Number(req.params.replacementId),1,2147483647,"Penggantian"),userId=actor(req);
 const result=await db.transaction(async tx=>{
 const c=await lockContract(tx,id,true),agreement=asAgreement(c),a=await getApproval(tx,id);
 if(!a)throw new DraftError(409,"Persetujuan kredit belum ada");
 const existing=await tx.execute(sql`SELECT new_roster_id FROM sport_center.corporate_gym_replacement_completions WHERE replacement_id=${rid}`);
 if(existing.rows.length)return {replacementId:rid,newRosterId:existing.rows[0]?.new_roster_id,reused:true};
 const before=rosterSnapshot(await readRoster(tx,id)),prior=revision(agreement,before);
 if((await approvedRevisions(tx,id,a.roster_revision)).at(-1)!==prior||before.length!==agreement.seatCount)throw new DraftError(409,"Roster tidak konsisten");
 const proof=await verifyReplacementSuspension(tx,id,rid);
 if(before.some(r=>r.employeeCode===proof.employeeCode||(proof.incoming.membershipId!==null&&r.membershipId===proof.incoming.membershipId)))throw new DraftError(409,"Identitas pengganti sudah terdaftar");
 const old=await tx.execute(sql`UPDATE sport_center.corporate_gym_roster_drafts SET replaced_at=now(),replaced_by=${userId}
 WHERE id=${proof.oldRosterId} AND contract_id=${id} AND replaced_at IS NULL RETURNING id`);
 if(old.rows.length!==1)throw new DraftError(409,"Slot lama telah berubah");
 const created=await tx.execute(sql`INSERT INTO sport_center.corporate_gym_roster_drafts(contract_id,employee_code,employee_name,membership_id,added_by,replaces_id)
 VALUES(${id},${proof.employeeCode},${proof.employeeName},${proof.incoming.membershipId},${userId},${proof.oldRosterId}) RETURNING id`);
 const newId=Number(created.rows[0]?.id);await registerReplacementAssignment(tx,newId,proof.incoming,userId);
 const nextRows=rosterSnapshot(await readRoster(tx,id));if(nextRows.length!==agreement.seatCount)throw new DraftError(409,"Kuota kontrak berubah");
 const next=revision(agreement,nextRows);
 await tx.execute(sql`INSERT INTO sport_center.corporate_gym_replacement_completions(replacement_id,old_roster_id,new_roster_id,suspension_action_id,prior_revision,next_revision,completed_by)
 VALUES(${rid},${proof.oldRosterId},${newId},${proof.actionId},${prior},${next},${userId})`);
 return {replacementId:rid,newRosterId:newId,status:"replacement_completed",accessStatus:"new_employee_held_group_2",invoiceChanged:false,reused:false};
 });res.status(result.reused?200:201).json(result);}catch(err){respondError(req,res,err);}
});

router.post(root+"/:id/enrollment",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),input=body(req),userId=actor(req);
 const rosterId=input.rosterId==null?null:integer(input.rosterId,1,2147483647,"Roster");
 const replacementId=input.replacementId==null?null:integer(input.replacementId,1,2147483647,"Penggantian");
 const result=await db.transaction(async tx=>{const c=await lockContract(tx,id,true),a=await getApproval(tx,id);
 if(!a||(await approvedRevisions(tx,id,a.roster_revision)).at(-1)!==revision(asAgreement(c),rosterSnapshot(await readRoster(tx,id))))throw new DraftError(409,"Roster belum sesuai persetujuan");
 return queueCorporateNewEnrollment(tx,id,{rosterId,replacementId},String(input.pin??""),userId);});
 res.status(result.reused?200:202).json(result);
 }catch(err){respondError(req,res,err);}
});
router.post(root+"/:id/enrollment/:enrollmentId/confirm",async(req,res)=>{
 try{ownerOnly(req);const id=contractId(req),eid=integer(Number(req.params.enrollmentId),1,2147483647,"Enrollment"),userId=actor(req);
 const result=await db.transaction(async tx=>{await lockContract(tx,id,true);return confirmCorporateNewEnrollment(tx,id,eid,userId);});
 res.json(result);}catch(err){respondError(req,res,err);}
});
// Invoke only on the exact disposable test DB, never through the live worker.
router.post(root+"/qa/access-cycle",async(req,res)=>{
 try{ownerOnly(req);if(!corporateX904QueueEnabled())throw new DraftError(404,"Isolated cycle unavailable");
 res.json(await processCorporateGymAccessCycle(actor(req)));}catch(err){respondError(req,res,err);}
});
export default router;
