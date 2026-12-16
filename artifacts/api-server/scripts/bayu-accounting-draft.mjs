// Deterministic, no-I/O financial draft for the exact Bayu #80 scope.
// No date selection, authorization, cash movement or write API.
const scKeys=['id','journal_id','line_type','account_code','account_name','amount'];
const pubKeys=['line_id','entry_id','account_id','debit','credit','status','is_reversed','voided'];
const stKeys=['id','reference_id','reference_type','reference_number','transaction_date','status','transaction_type','tax_code','tax_rate','dpp','tax_amount','dpp_nilai_lain','grand_total','reversal_of_id'];
const ptKeys=['id','accounting_entry_id','company_id','tax_type','rate','base_amount','tax_amount','direction','period','entity_type','entity_id','is_reported','reported_at'];
const copy=(r,keys)=>Object.fromEntries(keys.map(k=>[k,r?.[k]??null]));
const allKeys=(r,keys)=>r!==null&&typeof r==='object'&&keys.every(k=>Object.hasOwn(r,k));
const rows=(value,keys,id)=>Array.isArray(value)?value.map(r=>({...copy(r,keys),fieldsComplete:allKeys(r,keys)})).sort((a,b)=>Number(a[id])-Number(b[id])):[];
export function canonicalBayuAccountingDraftEvidence(e) {
 return {
  internalLines:rows(e?.internalLines,scKeys,'id'),
  publicLines:rows(e?.publicLines,pubKeys,'line_id'),
  internalTax:rows(e?.internalTax,stKeys,'id'),
  publicTax:rows(e?.publicTax,ptKeys,'id'),
  existingPublicOffsets:e?.existingPublicOffsets??null,
  existingPublicTaxOffsets:e?.existingPublicTaxOffsets??null,
 };
}
function cents(value) {
 if(typeof value!=='string'||!/^\d+(?:\.\d{1,2})?$/.test(value))return null;
 const [w,f='']=value.split('.');return BigInt(w)*100n+BigInt(f.padEnd(2,'0'));
}
function money(n) {const a=n<0n?-n:n;return (n<0n?'-':'')+String(a/100n)+'.'+String(a%100n).padStart(2,'0')}
const equalAmount=(a,b)=>cents(a)!==null&&cents(a)===cents(b);
const scSpec=[
 [3391,'debit','1-1024-CST','300000.00'],
 [3392,'credit','4-1017-CST','270270.27'],
 [3393,'credit','2-1020-CST','29729.73'],
];
const pubSpec=[33443,33462].flatMap((entry,i)=>[
 [i?17658:17612,entry,75590,'300000','0'],
 [i?17659:17613,entry,72354,'0','270270'],
 [i?17660:17614,entry,49109,'0','29730'],
]);
export function buildBayuAccountingDraft(evidence) {
 const e=canonicalBayuAccountingDraftEvidence(evidence);
 const sc=e.internalLines.length===3&&e.internalLines.every((r,i)=>{
  const [id,direction,code,amount]=scSpec[i];
  return r.fieldsComplete&&r.id===id&&r.journal_id===1128&&r.line_type===direction&&r.account_code===code&&
   typeof r.account_name==='string'&&r.account_name.trim().length>0&&equalAmount(r.amount,amount);
 });
 const pub=e.publicLines.length===6&&e.publicLines.every((r,i)=>{
  const [line,entry,account,debit,credit]=pubSpec[i];
  return r.fieldsComplete&&r.line_id===line&&r.entry_id===entry&&r.account_id===account&&r.status==='posted'&&
   r.is_reversed===false&&r.voided===false&&equalAmount(r.debit,debit)&&equalAmount(r.credit,credit);
 });
 const st=e.internalTax.length===2&&e.internalTax.every((r,i)=>r.fieldsComplete&&r.id===[5392,5421][i]&&
  r.reference_id===[530,540][i]&&r.reference_type==='sport_center_payment'&&r.reference_number==='SCPAY-SC-'+r.reference_id&&
  r.transaction_date==='2026-09-08'&&r.status==='posted'&&r.transaction_type==='original'&&r.tax_code==='PPN_OUT_11'&&
  r.reversal_of_id===null&&equalAmount(r.tax_rate,'11')&&equalAmount(r.dpp,'270270')&&equalAmount(r.tax_amount,'29730')&&
  equalAmount(r.dpp_nilai_lain,'247747.50')&&equalAmount(r.grand_total,'300000'));
 const pt=e.publicTax.length===2&&e.publicTax.every((r,i)=>r.fieldsComplete&&r.id===[3972,3982][i]&&
  r.accounting_entry_id===[33443,33462][i]&&r.company_id===1&&r.tax_type==='PPN_OUT'&&r.direction==='out'&&
  r.period==='2026-09'&&r.entity_type==='sport_center_payment'&&r.entity_id===String([530,540][i])&&
  equalAmount(r.rate,'11')&&equalAmount(r.base_amount,'270270')&&equalAmount(r.tax_amount,'29730')&&
  r.is_reported===false&&r.reported_at===null);
 const offsets=e.existingPublicOffsets===0&&e.existingPublicTaxOffsets===0;
 const exact=sc&&pub&&st&&pt&&offsets;
 const status=!offsets?'ACCOUNTING_OFFSET_EVIDENCE_REVIEW_REQUIRED':!sc||!pub?'ACCOUNTING_LINE_SOURCE_DRIFT':
  !st||!pt?'TAX_SOURCE_OR_REPORTING_REVIEW_REQUIRED':'EXACT_DRAFT_FINANCE_REVIEW_REQUIRED';
 // The original ledger's own rounding is preserved. Tax record fields and
 // each COA line use source cents; do not round all ledgers to one amount.
 const draft=exact?{
  scJournalId:1128,publicEntryId:33462,protectedPublicEntryId:33443,
  internalLines:e.internalLines.map(r=>({sourceLineId:r.id,accountCode:r.account_code,direction:r.line_type==='debit'?'credit':'debit',amount:money(cents(r.amount))})),
  publicLines:e.publicLines.filter(r=>r.entry_id===33462).map(r=>({sourceLineId:r.line_id,accountId:r.account_id,debit:money(cents(r.credit)),credit:money(cents(r.debit))})),
  internalTax:{sourceTaxId:5421,dpp:money(-cents(e.internalTax[1].dpp)),tax:money(-cents(e.internalTax[1].tax_amount)),dppNilaiLain:money(-cents(e.internalTax[1].dpp_nilai_lain)),gross:money(-cents(e.internalTax[1].grand_total))},
  publicTax:{sourceTaxId:3982,base:money(-cents(e.publicTax[1].base_amount)),tax:money(-cents(e.publicTax[1].tax_amount))},
  roundingDifference:money(cents(e.publicTax[1].tax_amount)-cents(e.internalLines[2].amount)),
  cashOutflow:false,bankReceiptCreation:false,
 }:null;
 return {status,readOnly:true,executable:false,postingDate:null,financeTaxReviewRequired:true,sourceExact:exact,draft};
}
