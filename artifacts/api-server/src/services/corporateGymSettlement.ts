import {sql} from "drizzle-orm";
import {createHash} from "node:crypto";
import {assertOpenIssuePeriod,businessConflict,corporateGymReviewHash,type IssueTx} from "./corporateGymInvoiceIssuance";
import {validDay} from "./corporateGymDraftPolicy";
import {syncCorporateGymAR} from "./corporateGymAR";
import {assertCorporateFinanceReady,financeExec,financeOne} from "./corporateGymFinanceReadiness";
import {withholdingAllocationReview,postCorporateWithholding} from "./corporateGymWithholding";
import {corporateReceivingBankMatches} from "./corporateGymReceivingBank";

type Row=Record<string,unknown>;
const one=async(tx:IssueTx,q:Parameters<IssueTx["execute"]>[0],message:string):Promise<Row>=>{
 const r=await tx.execute(q);if(r.rows.length!==1)businessConflict(message);return r.rows[0]!;
};
const id=(x:unknown)=>{const n=Number(x);if(!Number.isSafeInteger(n)||n<=0)businessConflict("Identitas rekonsiliasi tidak valid");return n;};
export async function readCorporateSettlement(tx:IssueTx,contractId:number,requestId:number,mutationId:number){
 const r=await tx.execute(sql`SELECT s.mutation_id,s.public_entry_id,s.local_journal_id,s.bank_date::text,s.settled_amount::text,s.review_revision,b.invoice_id,i.invoice_number,i.invoice_status AS payment_status,i.remaining_amount::text
 FROM sport_center.corporate_gym_settlements s JOIN sport_center.corporate_gym_finance_requests f ON f.id=s.finance_request_id
 JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=s.finance_request_id
 JOIN sport_center.company_invoices i ON i.id=b.invoice_id WHERE f.contract_id=${contractId} AND s.finance_request_id=${requestId} AND s.mutation_id=${mutationId}`);
 return r.rows[0]??null;
}
export async function reviewCorporateSettlement(tx:IssueTx,contractId:number,requestId:number,mutationId:number,write:boolean){
 await assertCorporateFinanceReady(tx,"settlement");
 const i=await one(tx,sql`SELECT i.id,i.invoice_number,i.net_amount::text,i.grand_total::text,i.pph_amount::text,i.paid_amount::text,
  i.remaining_amount::text,i.invoice_status::text,i.status,b.issued_on::text,p.public_entry_id
 FROM sport_center.corporate_gym_finance_requests f JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
 JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=f.id
 JOIN sport_center.company_invoices i ON i.id=b.invoice_id
 WHERE f.contract_id=${contractId} AND f.id=${requestId}${write?sql` FOR UPDATE OF i`:sql``}`,"Invoice corporate belum diterbitkan");
 const net=id(i.net_amount),gross=id(i.grand_total),paid=Number(i.paid_amount),remaining=id(i.remaining_amount),pph=Number(i.pph_amount);
 if(!Number.isSafeInteger(paid)||paid<0||!Number.isSafeInteger(pph)||pph<0||net+pph!==gross||paid+remaining!==net||
    !["unpaid","partial_paid"].includes(String(i.invoice_status))||i.status!==i.invoice_status||
    (i.invoice_status==="unpaid")!==(paid===0))
   businessConflict("Saldo piutang corporate tidak konsisten atau sudah lunas");
 const invoiceId=id(i.id),issuedEntry=id(i.public_entry_id);
 const applied=await one(tx,sql`SELECT COALESCE(sum(settled_amount),0)::text AS amount FROM sport_center.corporate_gym_settlements WHERE finance_request_id=${requestId}`,"Histori alokasi tidak tersedia");
 if(Number(applied.amount)!==paid)businessConflict("Saldo invoice tidak cocok dengan alokasi bank yang sah");
 const orig=await financeOne(tx,sql`SELECT id FROM public.accounting_entries WHERE id=${issuedEntry} AND company_id=1 AND status::text='posted'
   AND source::text='sport_center_invoice' AND source_id=${invoiceId} AND total_debit=${gross} AND total_credit=${gross}`,"Jurnal AR penerbitan belum valid");
 void orig;
 if(write){
   // Protect absence of competing journal/match/import allocation and the
   // canonical bank row across both existing reconciliation paths.
   await financeExec(tx,sql`LOCK TABLE public.bank_mutations,public.bank_reconciliation_matches,public.bank_mutation_imports,
     public.accounting_entries IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
   await tx.execute(sql`LOCK TABLE sport_center.bank_mutations IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
   await financeExec(tx,sql`LOCK TABLE public.bank_sheet_configs IN SHARE MODE NOWAIT`);
 }
 const m=await financeOne(tx,sql`SELECT id,company_id,bank_account_id,transaction_date::text,description,mutation_key,amount::text,credit_amount::text,
  debit_amount::text,direction,status,source,import_batch_id,import_row_id,journal_entry_id,accounting_posted,
  linked_transaction_type,linked_transaction_id,suspected_duplicate,canonical_key,matched_payment_id,matched_order_id,
  sheet_config_id,source_classification,reconciliation_status
  FROM public.bank_mutations WHERE id=${mutationId}${write?sql` FOR UPDATE`:sql``}`,"Mutasi bank canonical tidak ditemukan");
 // A shared COA does not establish the identity of an approved receiving account.
 if(!corporateReceivingBankMatches(process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID,m.bank_account_id))
   businessConflict("Rekening penerimaan corporate DEV belum disetujui atau tidak cocok dengan mutasi");
 const amount=id(m.amount),day=String(m.transaction_date),key=String(m.mutation_key??"");
 if(amount>remaining)businessConflict("Nominal mutasi melebihi sisa tagihan");
 // Owner-reviewed customer certificate and distinct AR allocation are required
 // for the final cash receipt. Never recognize withheld tax as bank cash.
 const withholding=pph>0&&amount===remaining?await withholdingAllocationReview(tx,contractId,requestId,pph):null;
 const now=String((await one(tx,sql`SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day`,"Tanggal bank tidak tersedia")).day);
 if(Number(m.company_id)!==1||!["bank_import","google_sheet"].includes(String(m.source))||m.direction!=="IN"||m.status!=="unmatched"||m.accounting_posted!==false||
   (m.reconciliation_status!=null&&!["new","unmatched"].includes(String(m.reconciliation_status)))||m.journal_entry_id!=null||m.linked_transaction_type!=null||m.linked_transaction_id!=null||m.matched_payment_id!=null||m.matched_order_id!=null||
   m.suspected_duplicate!==false||!key||typeof m.canonical_key!=="string"||!String(m.canonical_key).trim()||
   Number(m.amount)!==amount||Number(m.credit_amount)!==amount||Number(m.debit_amount)!==0||
   !validDay(day)||day<String(i.issued_on)||day>now)
   businessConflict("Mutasi harus IN, bank import CST, unik, belum diposting, tanggal dan nominal dan provenance valid");
 // Reuse the two existing canonical ingestion sources. Never produce a new
 // bank mutation or backfill identity on an unmatched legacy row.
 const bankSource=m.source==="bank_import"?"bank_import":"google_sheet";
 let batch:number|null=null,importRow:number|null=null,sheetConfigId:number|null=null,manualProofId:string|null=null;
 if(bankSource==="bank_import"){
   batch=id(m.import_batch_id);importRow=id(m.import_row_id);
   if(m.sheet_config_id!=null)businessConflict("Sumber mutasi ambigu");
   await financeOne(tx,sql`SELECT id FROM public.bank_mutation_imports WHERE id=${importRow} AND import_batch_id=${batch} AND unique_key=${key}
    AND company_id=1 AND (bank_account_id IS NULL OR bank_account_id=${id(m.bank_account_id)})
    AND transaction_date::date=${day}::date AND credit=${amount} AND COALESCE(debit,0)=0 AND journal_entry_id IS NULL
    AND status NOT IN('REJECTED','DUPLICATE','POSTED')`,"Provenance baris rekening koran belum terbukti");
 }else{
   if(m.import_batch_id!=null||m.import_row_id!=null||m.source_classification!=="actual_bank_mutation")businessConflict("Provenance sync Google Sheet bukan mutasi bank aktual");
   sheetConfigId=id(m.sheet_config_id);
   // Identity contract matches BizPortal develop bank-sheet-sync.ts:
   // company|bank account|date|debit cents|credit cents|normalized description.
   const normalized=String(m.description??"").toUpperCase().replace(/\s+/g," ").replace(/[^A-Z0-9 ]/g,"").trim();
   const canonical=createHash("sha256").update([1,id(m.bank_account_id),day,0,Math.round(amount*100),normalized].join("|"),"utf8").digest("hex");
   if(canonical!==m.canonical_key)businessConflict("Canonical key Google Sheet tidak cocok; sinkronisasi official diperlukan");
   const cfg=await financeOne(tx,sql`SELECT id,is_active,last_sync_status,last_synced_at FROM public.bank_sheet_configs WHERE id=${sheetConfigId} AND company_id=1 AND bank_account_id=${id(m.bank_account_id)}
    AND lower(btrim(tab_name))='mutasidev'`,"Konfigurasi sync bank DEV tidak cocok");
   if(cfg.is_active===true){
    if(!["ok","success"].includes(String(cfg.last_sync_status))||cfg.last_synced_at==null)businessConflict("Sinkronisasi bank DEV belum berhasil");
   }else{
    const proof=await financeOne(tx,sql`SELECT id::text FROM sport_center.cg_dev_bank_sync_proofs WHERE mutation_id=${mutationId} AND config_id=${sheetConfigId} AND canonical_key=${canonical} AND bank_account_id=${id(m.bank_account_id)}`,"Konfigurasi nonaktif dan belum memiliki bukti pemulihan bank DEV manual");
    if(!/^[1-9]\d*$/.test(String(proof.id)))businessConflict("Identitas bukti sinkronisasi manual tidak valid");
    manualProofId=String(proof.id);
   }
 }
 const conflicts=await financeOne(tx,sql`SELECT sport_center.cg_bank_identity_conflict(${mutationId}) AS used`,"Status alokasi bank tidak dapat dibaca");
 if(conflicts.used!==false)businessConflict("Mutasi sudah digunakan atau memiliki identitas yang tumpang tindih");
 const coa=await financeOne(tx,sql`SELECT c.id,c.code,c.name FROM public.company_bank_accounts b JOIN public.chart_of_accounts c ON c.id=b.coa_id
   WHERE b.id=${id(m.bank_account_id)} AND b.company_id=1 AND b.is_active AND c.company_id=1 AND c.type::text='asset' AND c.is_active AND c.is_postable`,"COA rekening bank CST tidak valid");
 const ar=await financeOne(tx,sql`SELECT c.id,c.code,c.name FROM public.chart_of_accounts c JOIN public.accounting_entry_lines l ON l.account_id=c.id
   WHERE c.company_id=1 AND c.code='1-1030-CST' AND c.type::text='asset' AND c.is_active AND c.is_postable
   AND l.entry_id=${issuedEntry} AND l.debit=${gross} AND l.credit=0`,"Akun piutang asli tidak terbukti");
 const journal=await financeOne(tx,sql`SELECT j.id FROM public.accounting_settings s JOIN public.accounting_journals j ON j.id=s.bank_journal_id
    WHERE s.company_id=1 AND j.company_id=1 AND j.is_active AND j.type::text IN('bank','cash')`,"Jurnal bank CST belum dikonfigurasi");
 if(Number(coa.id)===Number(ar.id))businessConflict("COA bank dan AR tidak boleh sama");
 await assertOpenIssuePeriod(tx,day);
 const review={contractId,requestId,invoiceId,invoiceNumber:String(i.invoice_number),mutationId,mutationKey:key,
    canonicalKey:String(m.canonical_key),bankSource,sheetConfigId,manualProofId,bankDate:day,bankAccountId:id(m.bank_account_id),importBatchId:batch,importRowId:importRow,
    description:String(m.description),amount,paidBefore:paid,remainingBefore:remaining,remainingAfter:remaining-amount,pph,withholding,bankCoa:{id:id(coa.id),code:String(coa.code),name:String(coa.name)},
    arCoa:{id:id(ar.id),code:String(ar.code),name:String(ar.name)},journalId:id(journal.id),issuedEntry};
 return {...review,reviewRevision:corporateGymReviewHash(review)};
}
export type SettlementReview=Awaited<ReturnType<typeof reviewCorporateSettlement>>;
export async function postCorporateSettlement(tx:IssueTx,r:SettlementReview,actor:number){
 if(!corporateReceivingBankMatches(process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID,r.bankAccountId))
   businessConflict("Rekening penerimaan corporate DEV berubah atau tidak disetujui");
 const number="SC-CG-BANK/"+r.bankDate.slice(0,4)+"/"+String(r.mutationId).padStart(6,"0");
 const memo=(r.remainingAfter===0?"Pelunasan":"Pembayaran sebagian")+" corporate GYM "+r.invoiceNumber;
 const who="sport_center.user:"+actor;
 // The source-qualified match is visible to the existing reconciliation list.
 // It is inserted before GL so the scoped projection policy can verify source.
 await financeExec(tx,sql`INSERT INTO public.bank_reconciliation_matches(mutation_id,candidate_type,candidate_id,candidate_source,match_score,
  match_reason,amount_match,date_match,status) VALUES(${r.mutationId},'invoice',${String(r.invoiceId)},'sport_center.company_invoices',100,${memo},true,true,'approved')`);
 const entry=id((await financeOne(tx,sql`INSERT INTO public.accounting_entries
   (entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,total_debit,total_credit,company_id,correlation_id,
     created_by_id,governance_flags,source_schema,source_module,source_table,ledger_source_type,ledger_source_id)
    VALUES(${number},${r.journalId},${r.bankDate}::date,${number},${memo},'draft','DRAFT','bank_reconciliation',${r.mutationId},
     ${r.amount},${r.amount},1,${"sc_corporate_gym_bank_"+r.mutationId},${who},
     ${JSON.stringify({corporateGym:true,invoiceId:r.invoiceId,financeRequestId:r.requestId})}::jsonb,
     'public','corporate_gym','bank_mutations','bank_reconciliation',${String(r.mutationId)}) RETURNING id`,"Jurnal pelunasan gagal")).id);
 for(const l of [{coa:r.bankCoa,debit:r.amount,credit:0},{coa:r.arCoa,debit:0,credit:r.amount}]){
   await financeExec(tx,sql`INSERT INTO public.accounting_entry_lines(entry_id,account_id,description,debit,credit,company_id,source_module,source_table,source_id)
    VALUES(${entry},${l.coa.id},${memo},${l.debit},${l.credit},1,'corporate_gym','bank_mutations',${r.mutationId})`);
 }
 const actual=await financeExec(tx,sql`SELECT account_id,debit::text,credit::text FROM public.accounting_entry_lines WHERE entry_id=${entry}`);
 const projected=await financeExec(tx,sql`SELECT account_id,account_code,debit::text,credit::text,ledger_date::text,period,source_ref FROM public.fleet_ledger_entries
   WHERE company_id=1 AND source_type='bank_reconciliation' AND source_id=${r.mutationId}`);
 const expected=[[r.bankCoa.id,r.amount,0],[r.arCoa.id,0,r.amount]].map(x=>JSON.stringify(x)).sort();
 const convert=(rows:Row[])=>rows.map(x=>JSON.stringify([Number(x.account_id),Number(x.debit),Number(x.credit)])).sort();
 if(JSON.stringify(convert(actual.rows))!==JSON.stringify(expected)||JSON.stringify(convert(projected.rows))!==JSON.stringify(expected)||
   projected.rows.some(x=>x.ledger_date!==r.bankDate||x.period!==r.bankDate.slice(0,7)||x.source_ref!==number||
      (x.account_code!==r.bankCoa.code&&x.account_code!==r.arCoa.code)))businessConflict("Proyeksi pelunasan AR tidak lengkap");
 const local=id((await one(tx,sql`INSERT INTO sport_center.accounting_journals(company_id,order_number,journal_type,status,debit_account,debit_amount,
   credit_revenue_account,credit_revenue_amount,credit_ppn_amount,gross_amount,dpp_amount,tax_amount,pph_rate,pph_amount,net_amount,journal_date,notes)
   VALUES(1,${r.invoiceNumber},'corporate_gym_invoice_settled','posted',${r.bankCoa.name},${r.amount},${r.arCoa.name},${r.amount},0,${r.amount},0,0,0,0,${r.amount},${r.bankDate},${memo}) RETURNING id`,"Jurnal rekonsiliasi lokal gagal")).id);
 await tx.execute(sql`INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount,description)
 VALUES(${local},'debit',${r.bankCoa.code},${r.bankCoa.name},${r.amount},${memo}),(${local},'credit',${r.arCoa.code},${r.arCoa.name},${r.amount},${memo})`);
 await financeOne(tx,sql`UPDATE public.accounting_entries SET status='posted',entry_status='POSTED',posted_at=now() WHERE id=${entry} AND status='draft' RETURNING id`,"Posting pelunasan gagal");
 await financeOne(tx,sql`UPDATE public.bank_mutations SET status='posted',accounting_posted=true,journal_entry_id=${entry},linked_transaction_type='sport_center_invoice',
   linked_transaction_id=${r.invoiceId},reconciliation_status='reconciled',approved_by=${who},approved_at=now(),posted_by=${who},posted_at=now(),updated_at=now()
   WHERE id=${r.mutationId} AND status='unmatched' AND journal_entry_id IS NULL RETURNING id`,"Mutasi telah berubah");
 if(r.bankSource==="bank_import") await financeOne(tx,sql`UPDATE public.bank_mutation_imports SET journal_entry_id=${entry},reconciliation_status='RECONCILED',linked_transaction_type='sport_center_invoice',
   linked_transaction_id=${r.invoiceId} WHERE id=${r.importRowId} AND import_batch_id=${r.importBatchId} AND journal_entry_id IS NULL RETURNING id`,"Baris import telah digunakan");
 await tx.execute(sql`INSERT INTO sport_center.corporate_gym_settlements(finance_request_id,mutation_id,mutation_key,bank_date,settled_amount,public_entry_id,
   local_journal_id,review_revision,settled_by,bank_source,canonical_key,import_batch_id,import_row_id,sheet_config_id,manual_sync_proof_id) VALUES(${r.requestId},${r.mutationId},${r.mutationKey},${r.bankDate}::date,${r.amount},${entry},${local},${r.reviewRevision},${actor},${r.bankSource},${r.canonicalKey},${r.importBatchId},${r.importRowId},${r.sheetConfigId},${r.manualProofId}::bigint)`);
 await financeExec(tx,sql`INSERT INTO public.bank_reconciliation_audit(mutation_id,action,actor,meta) VALUES(${r.mutationId},'CANONICAL_POSTED',${who},${JSON.stringify({source_module:"corporate_gym",contract:"bank-reconciliation-canonical-v1",invoice_id:r.invoiceId,journal_entry_id:entry,canonical_key:r.canonicalKey,bank_source:r.bankSource,manual_sync_proof_id:r.manualProofId})}::jsonb)`);
 const withholdingEntryId=r.withholding?await postCorporateWithholding(tx,r.withholding,r.requestId,r.arCoa,actor):null;
 const paymentStatus=r.remainingAfter===0?"paid":"partial_paid";
 await one(tx,sql`UPDATE sport_center.company_invoices SET invoice_status=${paymentStatus},status=${paymentStatus},
   paid_amount=${r.paidBefore+r.amount},remaining_amount=${r.remainingAfter}
   WHERE id=${r.invoiceId} AND invoice_status IN('unpaid','partial_paid') AND paid_amount=${r.paidBefore} AND remaining_amount=${r.remainingBefore} RETURNING id`,"Status invoice telah berubah");
 await syncCorporateGymAR(tx,r.invoiceId);
 return {invoiceId:r.invoiceId,invoiceNumber:r.invoiceNumber,mutationId:r.mutationId,entryId:entry,localId:local,bankDate:r.bankDate,
   amount:r.amount,paymentStatus,remainingAmount:r.remainingAfter,withholdingEntryId,reused:false};
}
