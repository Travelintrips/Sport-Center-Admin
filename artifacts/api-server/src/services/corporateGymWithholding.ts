import {sql} from "drizzle-orm";
import {financeExec,financeOne} from "./corporateGymFinanceReadiness";
import {createHash} from "node:crypto";
import {corporateGymReviewHash,businessConflict,assertOpenIssuePeriod,type IssueTx} from "./corporateGymInvoiceIssuance";
import {validDay} from "./corporateGymDraftPolicy";
type Row=Record<string,unknown>;
const one=async(tx:IssueTx,q:Parameters<IssueTx["execute"]>[0],message:string):Promise<Row>=>{const r=await tx.execute(q);if(r.rows.length!==1)businessConflict(message);return r.rows[0]!;};
const id=(v:unknown)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<=0)businessConflict("Identitas/nominal PPh tidak valid");return n;};
const coa=(r:Row)=>({id:id(r.id),code:String(r.code),name:String(r.name)});
async function invoice(tx:IssueTx,contractId:number,requestId:number){
 return one(tx,sql`SELECT i.id,i.invoice_number,i.pph_amount::text,i.invoice_status,b.issued_on::text,
 (now() AT TIME ZONE 'Asia/Jakarta')::date::text AS today FROM sport_center.corporate_gym_finance_requests f
 JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id JOIN sport_center.company_invoices i ON i.id=b.invoice_id
 WHERE f.id=${requestId} AND f.contract_id=${contractId}`,"Invoice corporate tidak ditemukan");
}
export async function readCorporateWithholding(tx:IssueTx,contractId:number,requestId:number){
 const i=await invoice(tx,contractId,requestId);
 const r=await tx.execute(sql`SELECT d.id,d.tax_type,d.certificate_reference,d.certificate_date::text,d.withheld_amount::text,d.document_sha256,d.created_at,
 r.reviewed_at,a.public_entry_id FROM sport_center.corporate_gym_withholding_documents d
 LEFT JOIN sport_center.corporate_gym_withholding_reviews r ON r.document_id=d.id LEFT JOIN sport_center.corporate_gym_withholding_allocations a ON a.document_id=d.id WHERE d.finance_request_id=${requestId}`);
 const d=r.rows[0];
 if(!d)return null;
 const fields={documentId:id(d.id),invoiceId:id(i.id),invoiceNumber:String(i.invoice_number),taxType:String(d.tax_type),
 certificateReference:String(d.certificate_reference),certificateDate:String(d.certificate_date),amount:id(d.withheld_amount),sha256:String(d.document_sha256)};
 return {...fields,reviewRevision:corporateGymReviewHash(fields),reviewed:d.reviewed_at!=null,allocated:d.public_entry_id!=null};
}
export async function saveCorporateWithholding(tx:IssueTx,contractId:number,requestId:number,input:Row,actor:number){
 const i=await invoice(tx,contractId,requestId);
 if(i.invoice_status==="paid"||id(i.pph_amount)!==id(input.amount))businessConflict("Nominal sertifikat harus sama dengan PPh invoice terbuka");
 const type=String(input.taxType??""),ref=String(input.certificateReference??"").trim().toUpperCase(),day=String(input.certificateDate??"");
 if(!["pph22","pph23"].includes(type)||!/^[-A-Z0-9./]{5,100}$/.test(ref)||!validDay(day)||day<String(i.issued_on)||day>String(i.today))
   businessConflict("Pilih jenis pajak sesuai dokumen, isi nomor dan tanggal bukti yang valid");
 const encoded=String(input.pdfBase64??"");
 if(encoded.length>699052||! /^[A-Za-z0-9+/]+={0,2}$/.test(encoded))businessConflict("Dokumen PDF maksimal 512 KB");
 const bytes=Buffer.from(encoded,"base64");
 if(bytes.length<20||bytes.length>524288||bytes.toString("base64")!==encoded||bytes.subarray(0,5).toString()!=="%PDF-"||!bytes.subarray(-1024).includes(Buffer.from("%%EOF")))
   businessConflict("Format dokumen PDF tidak valid");
 const hash=createHash("sha256").update(bytes).digest("hex");
 const old=await readCorporateWithholding(tx,contractId,requestId);
 if(old){if(old.sha256===hash&&old.taxType===type&&old.certificateReference===ref&&old.certificateDate===day)return old;businessConflict("Bukti potong invoice sudah terkunci; review koreksi resmi diperlukan");}
 await tx.execute(sql`INSERT INTO sport_center.corporate_gym_withholding_documents(finance_request_id,tax_type,certificate_reference,certificate_date,withheld_amount,document_sha256,document_pdf,uploaded_by)
 VALUES(${requestId},${type},${ref},${day}::date,${id(input.amount)},${hash},${bytes},${actor})`);
 return readCorporateWithholding(tx,contractId,requestId);
}
export async function confirmCorporateWithholding(tx:IssueTx,contractId:number,requestId:number,input:Row,actor:number){
 const proof=await readCorporateWithholding(tx,contractId,requestId);
 if(!proof||input.reviewRevision!==proof.reviewRevision||input.confirmOriginal!==true)businessConflict("Owner harus memeriksa dokumen asli dan mengonfirmasi revisi bukti yang tepat");
 if(!proof.reviewed)await tx.execute(sql`INSERT INTO sport_center.corporate_gym_withholding_reviews(document_id,review_revision,reviewed_by) VALUES(${proof.documentId},${proof.reviewRevision},${actor})`);
 return readCorporateWithholding(tx,contractId,requestId);
}
export async function readCorporateWithholdingFile(tx:IssueTx,contractId:number,requestId:number){
 await invoice(tx,contractId,requestId);
 const d=await one(tx,sql`SELECT document_pdf,document_sha256 FROM sport_center.corporate_gym_withholding_documents WHERE finance_request_id=${requestId}`,"Bukti potong tidak ditemukan");
 if(!Buffer.isBuffer(d.document_pdf)||createHash("sha256").update(d.document_pdf).digest("hex")!==d.document_sha256)businessConflict("Integritas dokumen bukti potong tidak valid");
 return d.document_pdf;
}
export async function withholdingAllocationReview(tx:IssueTx,contractId:number,requestId:number,amount:number){
 const p=await readCorporateWithholding(tx,contractId,requestId);
 if(!p||!p.reviewed||p.allocated||p.amount!==amount)businessConflict("Pelunasan terakhir memerlukan bukti potong customer yang telah diperiksa Owner");
 await readCorporateWithholdingFile(tx,contractId,requestId);
 const account=await financeOne(tx,sql`SELECT id,code,name FROM public.chart_of_accounts WHERE company_id=1 AND code=${p.taxType==="pph22"?"1-1074-CST":"1-1075-CST"} AND type::text='asset' AND is_active AND is_postable`,"COA kredit pajak sesuai jenis bukti tidak ditemukan");
 const j=await financeOne(tx,sql`SELECT id FROM public.accounting_journals WHERE company_id=1 AND code='GEN-CST' AND type::text='general' AND is_active`,"Jurnal umum CST tidak aktif");
 await assertOpenIssuePeriod(tx,p.certificateDate);
 return {...p,taxCoa:coa(account),journalId:id(j.id)};
}
export type WithholdingReview=Awaited<ReturnType<typeof withholdingAllocationReview>>;
export async function postCorporateWithholding(tx:IssueTx,r:WithholdingReview,requestId:number,ar:{id:number;code:string;name:string},actor:number){
 const memo="Alokasi bukti potong corporate GYM "+r.invoiceNumber,number="SC-CG-PPh/"+r.certificateDate.slice(0,4)+"/"+String(r.documentId).padStart(6,"0"),who="sport_center.user:"+actor;
 const e=id((await financeOne(tx,sql`INSERT INTO public.accounting_entries(entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,total_debit,total_credit,company_id,correlation_id,created_by_id,governance_flags,source_schema,source_module,source_table,ledger_source_type,ledger_source_id)
 VALUES(${number},${r.journalId},${r.certificateDate}::date,${r.invoiceNumber},${memo},'draft','DRAFT','sport_center_corporate_withholding',${r.documentId},${r.amount},${r.amount},1,${"sc_cg_pph_"+r.documentId},${who},
 ${JSON.stringify({corporateGym:true,invoiceId:r.invoiceId,financeRequestId:requestId,proofHash:r.sha256})}::jsonb,'sport_center','corporate_gym','corporate_gym_withholding_documents','sport_center_corporate_withholding',${String(r.documentId)}) RETURNING id`,"Jurnal PPh gagal")).id);
 for(const l of [{c:r.taxCoa,d:r.amount,k:0},{c:ar,d:0,k:r.amount}]){
  await financeExec(tx,sql`INSERT INTO public.accounting_entry_lines(entry_id,account_id,description,debit,credit,company_id,source_module,source_table,source_id)
   VALUES(${e},${l.c.id},${memo},${l.d},${l.k},1,'corporate_gym','corporate_gym_withholding_documents',${r.documentId})`);
 }
 const actual=await financeExec(tx,sql`SELECT account_id,debit::text,credit::text FROM public.accounting_entry_lines WHERE entry_id=${e}`);
 const projected=await financeExec(tx,sql`SELECT account_id,debit::text,credit::text,ledger_date::text,source_ref FROM public.fleet_ledger_entries WHERE company_id=1 AND source_type='sport_center_corporate_withholding' AND source_id=${r.documentId}`);
 const expected=[[r.taxCoa.id,r.amount,0],[ar.id,0,r.amount]].map(x=>JSON.stringify(x)).sort();
 const convert=(rows:Row[])=>rows.map(x=>JSON.stringify([Number(x.account_id),Number(x.debit),Number(x.credit)])).sort();
 if(JSON.stringify(convert(actual.rows))!==JSON.stringify(expected)||JSON.stringify(convert(projected.rows))!==JSON.stringify(expected)||projected.rows.some(x=>x.ledger_date!==r.certificateDate||x.source_ref!==number))businessConflict("Proyeksi AR PPh tidak lengkap");
 const local=id((await one(tx,sql`INSERT INTO sport_center.accounting_journals(company_id,order_number,journal_type,status,debit_account,debit_amount,credit_revenue_account,credit_revenue_amount,credit_ppn_amount,gross_amount,dpp_amount,tax_amount,pph_rate,pph_amount,net_amount,journal_date,notes)
 VALUES(1,${r.invoiceNumber},'corporate_gym_withholding','posted',${r.taxCoa.name},${r.amount},${ar.name},${r.amount},0,${r.amount},0,0,0,${r.amount},0,${r.certificateDate},${memo}) RETURNING id`,"Jurnal lokal PPh gagal")).id);
 await tx.execute(sql`INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount,description)
 VALUES(${local},'debit',${r.taxCoa.code},${r.taxCoa.name},${r.amount},${memo}),(${local},'credit',${ar.code},${ar.name},${r.amount},${memo})`);
 await financeOne(tx,sql`UPDATE public.accounting_entries SET status='posted',entry_status='POSTED',posted_at=now() WHERE id=${e} AND status='draft' RETURNING id`,"Posting PPh gagal");
 await tx.execute(sql`INSERT INTO sport_center.corporate_gym_withholding_allocations(finance_request_id,document_id,amount,public_entry_id,local_journal_id,allocated_by)
 VALUES(${requestId},${r.documentId},${r.amount},${e},${local},${actor})`);
 return e;
}
