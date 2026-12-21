import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { allocateCorporateInvoiceNumber } from "../lib/corporateInvoiceNumber";
import { calculateWithholdingTax } from "../lib/tax";
import { addDays, validDay, CorporateGymInputError } from "./corporateGymDraftPolicy";
import { buildCorporateGymLedgerProposal } from "./corporateGymCreditPolicy";
import {syncCorporateGymAR} from "./corporateGymAR";
import {assertCorporateFinanceReady,financeExec,financeOne} from "./corporateGymFinanceReadiness";

export type IssueTx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const CST=1;
export function businessConflict(message:string):never { throw new CorporateGymInputError(message); }
export function corporateGymReviewHash(snapshot:unknown) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}
export function calculateCorporateGymTax(input:{subtotal:number;ppnEnabled:boolean;taxRate:number;taxCode:string;withholdingEnabled:boolean;withholdingRate:number}) {
  const {subtotal,ppnEnabled,taxRate,taxCode,withholdingEnabled,withholdingRate}=input;
  if(!Number.isSafeInteger(subtotal)||subtotal<=0||subtotal>999999999999) businessConflict("Subtotal di luar batas invoice");
  // Existing effective Sport Center PPN snapshot uses 11% (DPP Nilai Lain presentation).
  // Reject any unreviewed config rather than silently converting 12% or compounding tax.
  if(ppnEnabled&&(taxRate!==11||!taxCode)) businessConflict("Konfigurasi PPN corporate perlu verifikasi Finance");
  if(withholdingEnabled&&(!Number.isFinite(withholdingRate)||withholdingRate<=0||withholdingRate>100)) businessConflict("Konfigurasi PPh tidak valid");
  const ppn=ppnEnabled?Math.round(subtotal*11/100):0;
  const gross=subtotal+ppn;
  if(!Number.isSafeInteger(gross)||gross>999999999999) businessConflict("Nilai bruto di luar batas invoice");
  const withholding=calculateWithholdingTax(gross,subtotal,withholdingEnabled,withholdingRate);
  if(withholding.netAmount<=0) businessConflict("Nilai kas tagihan tidak valid");
  return {dpp:subtotal,dppNilaiLain:ppnEnabled?Math.round(subtotal*11/12):0,ppnRate:ppnEnabled?11:0,ppn,
    taxCode:ppnEnabled?taxCode:"",gross,pphRate:withholding.rate,pph:withholding.amount,net:withholding.netAmount};
}
export type IssueTax=ReturnType<typeof calculateCorporateGymTax>;
export type IssueReview={requestId:number;contractId:number;companyId:number;periodKey:string;periodStart:string;periodEnd:string;
  issueDate:string;dueDate:string;seatCount:number;rosterRevision:string;reservedGross:number;tax:IssueTax;reviewRevision:string};
type Row=Record<string,unknown>;
async function one(tx:IssueTx,query:Parameters<IssueTx["execute"]>[0],reason:string):Promise<Row> {
  const r=await tx.execute(query);if(r.rows.length!==1) businessConflict(reason);return r.rows[0]!;
}
function idOf(row:Row) {
  const id=Number(row.id);if(!Number.isSafeInteger(id)||id<=0) businessConflict("Identitas jurnal/invoice tidak valid");return id;
}
export async function configuredTaxForIssue(tx:IssueTx,companyId:number,subtotal:number,issueDate:string) {
  const company=await one(tx,sql`SELECT ppn_enabled,withholding_tax_enabled,withholding_tax_rate::text
    FROM sport_center.users WHERE id=${companyId} AND account_type='company' AND account_status='active'`,"Perusahaan tidak aktif");
  if(typeof company.ppn_enabled!=="boolean"||typeof company.withholding_tax_enabled!=="boolean") businessConflict("Pengaturan pajak perusahaan tidak lengkap");
  let taxRate=0,taxCode="";
  if(company.ppn_enabled){
    const tax=await one(tx,sql`SELECT tax_rate::text,tax_code FROM sport_center.tax_settings
      WHERE applies_to='sport_booking' AND is_active AND tax_type='output_vat' AND (effective_date IS NULL OR effective_date<=${issueDate})`,"Konfigurasi PPN efektif tidak unik");
    taxRate=Number(tax.tax_rate);taxCode=String(tax.tax_code??"");
  }
  return calculateCorporateGymTax({subtotal,ppnEnabled:company.ppn_enabled,taxRate,taxCode,
    withholdingEnabled:company.withholding_tax_enabled,withholdingRate:Number(company.withholding_tax_rate)});
}
export async function assertOpenIssuePeriod(tx:IssueTx,date:string) {
  // Same database as existing Sport Center and public Finance; protect absence
  // and presence of close rows against concurrent financial period closing.
  await financeExec(tx,sql`LOCK TABLE public.financial_periods,public.accounting_period_locks,public.financial_closings IN SHARE MODE NOWAIT`);
  await tx.execute(sql`LOCK TABLE sport_center.accounting_period_locks IN SHARE MODE NOWAIT`);
  const result=await financeExec(tx,sql`SELECT
    (SELECT count(*)::int FROM public.financial_periods WHERE company_id=1 AND year=EXTRACT(YEAR FROM ${date}::date) AND month=EXTRACT(MONTH FROM ${date}::date) AND NOT is_closed) AS open_count,
    EXISTS(SELECT 1 FROM public.financial_periods WHERE company_id=1 AND year=EXTRACT(YEAR FROM ${date}::date) AND month=EXTRACT(MONTH FROM ${date}::date) AND is_closed)
    OR EXISTS(SELECT 1 FROM public.accounting_period_locks WHERE company_id IN(0,1) AND year=EXTRACT(YEAR FROM ${date}::date) AND month=EXTRACT(MONTH FROM ${date}::date) AND lower(status)='locked')
    OR EXISTS(SELECT 1 FROM public.financial_closings WHERE company_id=1 AND period=to_char(${date}::date,'YYYY-MM') AND upper(status)='CLOSED')
    OR EXISTS(SELECT 1 FROM sport_center.accounting_period_locks WHERE is_locked AND ${date}::date BETWEEN period_start AND period_end) AS locked`);
  if(result.rows[0]?.locked!==false||Number(result.rows[0]?.open_count)!==1) businessConflict("Periode Accounting CST belum terbuka atau terkunci");
}
export async function issueCorporateGymInvoice(tx:IssueTx,review:IssueReview,actorId:number) {
  await assertCorporateFinanceReady(tx,"issue");
  const {tax,issueDate,periodStart,periodEnd}=review;
  if(!validDay(issueDate)||!validDay(periodStart)||!validDay(periodEnd)||issueDate<periodStart)
    businessConflict("Invoice pendapatan tidak boleh diterbitkan sebelum periode layanan mulai");
  const invoiceMonth=periodStart.slice(0,7);
  await assertOpenIssuePeriod(tx,issueDate);
  const journal=await financeOne(tx,sql`SELECT id FROM public.accounting_journals WHERE company_id=1 AND code='SAL-CST' AND type::text='sales' AND is_active`,"Jurnal Penjualan CST tidak aktif atau tidak unik");
  const getCoa=async(code:string,type:string)=>financeOne(tx,sql`SELECT id,code,name,type::text FROM public.chart_of_accounts
    WHERE company_id=1 AND code=${code} AND is_active AND is_postable AND
    (type::text=${type} OR (${type}='revenue' AND type::text='income'))`,"COA "+code+" belum valid");
  const ar=await getCoa("1-1030-CST","asset");
  const revenue=await getCoa("4-1017-CST","revenue");
  const vat=tax.ppn>0?await getCoa("2-1020-CST","liability"):null;
  const result=await tx.execute(sql`SELECT count(*)::int AS count FROM sport_center.company_invoices
    WHERE company_customer_id=${review.companyId} AND period_month=${invoiceMonth}`);
  if(Number(result.rows[0]?.count)>=2) businessConflict("Batas maksimal dua invoice perusahaan pada periode telah tercapai");
  const marker="GYM Corporate Membership "+periodStart+" – "+periodEnd;
  const newInvoice=await one(tx,sql`INSERT INTO sport_center.company_invoices
    (invoice_number,company_customer_id,period_month,total_amount,dpp_nilai_lain,ppn_amount,grand_total,ppn_rate,ppn_treatment,
     ppn_collected_by_customer,pph_rate,pph_amount,net_amount,paid_amount,remaining_amount,invoice_status,status,notes)
    VALUES(${"PENDING-"+randomUUID()},${review.companyId},${invoiceMonth},${tax.gross},${tax.dppNilaiLain},${tax.ppn},${tax.gross},${tax.ppnRate},
      ${tax.ppn?"normal":"none"},false,${tax.pphRate},${tax.pph},${tax.net},0,${tax.net},'unpaid','unpaid',${marker}) RETURNING id`,"Invoice gagal dibuat");
  const invoiceId=idOf(newInvoice);
  const allocation=await allocateCorporateInvoiceNumber("monthly",String(invoiceId),query=>tx.execute(query));
  if(allocation.issuedOn!==issueDate) businessConflict("Tanggal penerbitan berubah; tinjau ulang invoice");
  const invoiceNumber=allocation.invoiceNumber;
  await one(tx,sql`UPDATE sport_center.company_invoices SET invoice_number=${invoiceNumber} WHERE id=${invoiceId} RETURNING id`,"Nomor invoice gagal disimpan");
  // One service line, not fake booking/hour records. Exact roster appendix is
  // the immutable finance request snapshot. Total amount follows existing inclusive invoice shape.
  await one(tx,sql`INSERT INTO sport_center.company_invoice_items
    (invoice_id,booking_id,company_id,facility_name,customer_name,subtotal,tax_amount,ppn_rate,ppn_treatment,ppn_collected_by_customer,pph_amount,total_amount,order_number)
    VALUES(${invoiceId},NULL,${review.companyId},${marker},${String(review.seatCount)+" karyawan (lampiran roster)"},${tax.gross},${tax.ppn},${tax.ppnRate},
    ${tax.ppn?"normal":"none"},false,${tax.pph},${tax.gross},${invoiceNumber}) RETURNING id`,"Item invoice gagal disimpan");
  await tx.execute(sql`INSERT INTO sport_center.corporate_gym_invoice_bindings
    (finance_request_id,invoice_id,issued_by,issued_on,due_on,review_revision,gross_amount)
    VALUES(${review.requestId},${invoiceId},${actorId},${issueDate}::date,${review.dueDate}::date,${review.reviewRevision},${tax.gross})`);
  const plan=buildCorporateGymLedgerProposal({dpp:tax.dpp,ppn:tax.ppn,gross:tax.gross,customerWithheldPph:tax.pph,reconciledBankAmount:null});
  const resolve=(purpose:string)=>purpose==="corporate_receivable"?ar:purpose==="gym_revenue"?revenue:vat;
  const lines=plan.issue.map(line=>{const coa=resolve(line.purpose);if(!coa)businessConflict("COA jurnal belum ditemukan");return {...line,accountId:idOf(coa),code:String(coa.code),name:String(coa.name)};});
  const entryNumber="SC-AR/"+issueDate.slice(0,4)+"/"+String(allocation.serialNo).padStart(6,"0");
  const entry=await financeOne(tx,sql`INSERT INTO public.accounting_entries
    (entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,total_debit,total_credit,company_id,correlation_id,
     created_by_id,governance_flags,source_schema,source_module,source_table,ledger_source_type,ledger_source_id)
    VALUES(${entryNumber},${idOf(journal)},${issueDate}::date,${invoiceNumber},${marker},'draft','DRAFT','sport_center_invoice',${invoiceId},
     ${tax.gross},${tax.gross},1,${"sc_gym_corporate_issue_"+invoiceId},${"sport_center.user:"+actorId},
     ${JSON.stringify({corporateGym:true,financeRequestId:review.requestId})}::jsonb,'sport_center','corporate_gym','company_invoices','sport_center_invoice',${String(invoiceId)})
    RETURNING id`,"Entry AR gagal dibuat");
  const entryId=idOf(entry);
  for(const line of lines) await financeExec(tx,sql`INSERT INTO public.accounting_entry_lines
    (entry_id,account_id,description,debit,credit,company_id,source_module,source_table,source_id)
    VALUES(${entryId},${line.accountId},${marker},${line.debit},${line.credit},1,'corporate_gym','company_invoices',${invoiceId})`);
  const actual=await financeExec(tx,sql`SELECT account_id,debit::text,credit::text FROM public.accounting_entry_lines WHERE entry_id=${entryId}`);
  const projected=await financeExec(tx,sql`SELECT account_id,account_code,debit::text,credit::text,ledger_date::text,period,source_ref
    FROM public.fleet_ledger_entries WHERE company_id=1 AND source_type='sport_center_invoice' AND source_id=${invoiceId}`);
  const expected=lines.map(l=>JSON.stringify([l.accountId,l.debit,l.credit])).sort();
  const compare=(rows:Row[])=>rows.map(l=>JSON.stringify([Number(l.account_id),Number(l.debit),Number(l.credit)])).sort();
  if(JSON.stringify(expected)!==JSON.stringify(compare(actual.rows))||JSON.stringify(expected)!==JSON.stringify(compare(projected.rows))||
    projected.rows.some(l=>l.ledger_date!==issueDate||l.period!==issueDate.slice(0,7)||l.source_ref!==entryNumber||
      String(l.account_code)!==lines.find(x=>x.accountId===Number(l.account_id))?.code)) businessConflict("Proyeksi GL tidak lengkap; seluruh invoice dibatalkan");
  const local=await one(tx,sql`INSERT INTO sport_center.accounting_journals
    (company_id,order_number,journal_type,status,debit_account,debit_amount,credit_revenue_account,credit_revenue_amount,
     credit_ppn_account,credit_ppn_amount,gross_amount,dpp_amount,tax_amount,pph_rate,pph_amount,net_amount,journal_date,notes)
    VALUES(1,${invoiceNumber},'corporate_gym_invoice_issued','posted',${String(ar.name)},${tax.gross},${String(revenue.name)},${tax.dpp},
    ${vat?String(vat.name):""},${tax.ppn},${tax.gross},${tax.dpp},${tax.ppn},${tax.pphRate},${tax.pph},${tax.net},${issueDate},${marker}) RETURNING id`,"Jurnal lokal gagal dibuat");
  const localId=idOf(local);
  for(const line of lines) await tx.execute(sql`INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount,description)
    VALUES(${localId},${line.debit>0?"debit":"credit"},${line.code},${line.name},${line.debit||line.credit},${marker})`);
  const localRows=await tx.execute(sql`SELECT line_type,account_code,amount::text FROM sport_center.accounting_journal_lines WHERE journal_id=${localId}`);
  const expectedLocal=lines.map(l=>JSON.stringify([l.debit>0?"debit":"credit",l.code,l.debit||l.credit])).sort();
  if(JSON.stringify(expectedLocal)!==JSON.stringify(localRows.rows.map(l=>JSON.stringify([l.line_type,l.account_code,Number(l.amount)])).sort()))
    businessConflict("Jurnal lokal tidak lengkap; seluruh invoice dibatalkan");
  if(tax.ppn>0) {
    await one(tx,sql`INSERT INTO sport_center.tax_transactions(reference_type,reference_id,reference_number,tax_code,tax_rate,dpp,dpp_nilai_lain,grand_total,tax_amount,transaction_date,status,transaction_type)
      VALUES('sport_center_invoice',${invoiceId},${invoiceNumber},${tax.taxCode},${tax.ppnRate},${tax.dpp},${tax.dppNilaiLain},${tax.gross},${tax.ppn},${issueDate.slice(0,7)},'posted','original') RETURNING id`,"PPN lokal gagal dicatat");
    await financeOne(tx,sql`INSERT INTO public.gl_tax_lines(company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,direction,period,entity_type,entity_id,is_reported)
      VALUES(1,${entryId},'PPN_OUT',${tax.ppnRate},${tax.dpp},${tax.ppn},'out',${issueDate.slice(0,7)},'company_invoice',${invoiceNumber},false) RETURNING id`,"PPN GL gagal dicatat");
  }
  await financeOne(tx,sql`UPDATE public.accounting_entries SET status='posted',entry_status='POSTED',posted_at=NOW()
    WHERE id=${entryId} AND status='draft' RETURNING id`,"Posting AR gagal");
  await tx.execute(sql`INSERT INTO sport_center.corporate_gym_invoice_postings(finance_request_id,public_entry_id,local_journal_id)
    VALUES(${review.requestId},${entryId},${localId})`);
  await syncCorporateGymAR(tx,invoiceId);
  return {invoiceId,invoiceNumber,entryId,localId,issueDate,dueDate:review.dueDate,gross:tax.gross,net:tax.net,paymentStatus:"unpaid",accessStatus:"not_authorized",reused:false};
}
