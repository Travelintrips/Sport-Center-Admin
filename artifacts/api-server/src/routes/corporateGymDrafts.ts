import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { superAdminMiddleware } from "../lib/auth";
import { getUserFromReq } from "../lib/auditLog";
import { CorporateGymInputError, integer, parseAgreement, parseEmployee, previewAgreement, validDay, addDays } from "../services/corporateGymDraftPolicy";

import { parseCreditTerms, creditBillingPreview, validateCreditExposure } from "../services/corporateGymCreditPolicy";

import { configuredTaxForIssue,corporateGymReviewHash,issueCorporateGymInvoice,type IssueReview } from "../services/corporateGymInvoiceIssuance";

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
    // Until an official settlement exists, corporate receivable remains gross.
    openInvoiceExposure+=Math.ceil(i.corporate_gross!=null&&remaining>0?Number(i.corporate_gross):remaining);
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
        b.invoice_id,i.invoice_number,b.issued_on::text,b.due_on::text,i.grand_total::text,i.net_amount::text,p.public_entry_id
        FROM sport_center.corporate_gym_finance_requests f LEFT JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
        LEFT JOIN sport_center.company_invoices i ON i.id=b.invoice_id LEFT JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=f.id
        WHERE f.contract_id=${id} ORDER BY f.id`);
      const replacements=await tx.execute(sql`SELECT id,old_roster_id,new_employee_code,new_employee_name,
        new_membership_id,desired_effective_date::text,'pending_access_review' AS status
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
      if(input.rosterRevision!==rev||approval.roster_revision!==rev) throw new DraftError(409,"Revisi roster/kontrak tidak sesuai");
      const issueDate=nowWib();
      if(issueDate>agreement.endDate) throw new DraftError(409,"Kontrak sudah berakhir");
      const terms=parseCreditTerms({graceDays:Number(approval.grace_days),proration:approval.proration});
      const preview=creditBillingPreview(agreement,terms,issueDate,String(input.periodMonth??""),roster.length);
      const exists=await tx.execute(sql`SELECT f.id,f.reserved_gross::text,f.roster_revision,b.invoice_id FROM sport_center.corporate_gym_finance_requests f
        LEFT JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
        WHERE f.contract_id=${id} AND f.period_key=${preview.periodKey}`);
      if(exists.rows.length) {
        const r=exists.rows[0]!;
        if(Number(r.reserved_gross)!==gross||r.roster_revision!==rev) throw new DraftError(409,"Permintaan periode sudah terkunci dengan nilai berbeda");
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
      if(input.rosterRevision!==rev||approval.roster_revision!==rev) throw new DraftError(409,"Revisi roster tidak sesuai");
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
  if(approval.roster_revision!==rev||f.roster_revision!==rev||Number(f.company_id)!==agreement.companyId||roster.length!==agreement.seatCount||
    !Array.isArray(f.roster_snapshot)||f.roster_snapshot.length!==roster.length||
    f.roster_snapshot.some((x:Record<string,unknown>,i:number)=>Number(x.id)!==roster[i]?.id||x.employeeCode!==roster[i]?.employeeCode||
      x.employeeName!==roster[i]?.employeeName||x.membershipId!==roster[i]?.membershipId))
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

export default router;
