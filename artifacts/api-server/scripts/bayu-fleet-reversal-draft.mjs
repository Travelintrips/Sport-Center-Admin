// REVIEW-ONLY plan for the known Bayu historical account divergence.
// No database client, SQL execution, posting, cash movement, or authority.
const cents=v=>{
 if(typeof v!=='string'||!/^\d+(?:\.\d{1,2})?$/.test(v))return null;
 const [whole,fraction='']=v.split('.');return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
};
const money=v=>`${v/100n}.${String(v%100n).padStart(2,'0')}`;
const positiveId=v=>(typeof v==='number'&&Number.isSafeInteger(v)&&v>0)||(typeof v==='string'&&/^[1-9]\d*$/.test(v));
const uniqueIds=rows=>rows.every(r=>positiveId(r?.id))&&new Set(rows.map(r=>String(r.id))).size===rows.length;
const expected=clearing=>new Map([[clearing,[30000000n,0n]],[49109,[0n,2973000n]],[72354,[0n,27027000n]]]);
const exact= (rows,clearing)=>{
 const spec=expected(clearing);
 return rows.length===3&&new Set(rows.map(r=>r.account_id)).size===3&&rows.every(r=>{
  const pair=spec.get(r.account_id);return pair&&cents(r.debit)===pair[0]&&cents(r.credit)===pair[1];
 });
};
const result=(status,draft=null)=>({status,readOnly:true,executable:false,financeReviewRequired:true,postingDateApprovedForExecution:false,draft});
export function buildBayuHistoricalFleetReversalDraft({entries,publicLines,fleetLines,existingPublicOffsets,existingFleetOffsets}={}){
 if(existingPublicOffsets!==0||existingFleetOffsets!==0)return result('OFFSET_OR_REPLAY_EVIDENCE_REVIEW_REQUIRED');
 if(![entries,publicLines,fleetLines].every(Array.isArray)||entries.length!==2||publicLines.length!==6||fleetLines.length!==6||![entries,publicLines,fleetLines].every(uniqueIds))return result('SOURCE_IDENTITY_OR_CARDINALITY_DRIFT');
 const sources=[{id:33443,source_id:530},{id:33462,source_id:540}];
 if(!sources.every(s=>entries.some(e=>e.id===s.id&&e.source_id===s.source_id&&e.company_id===1&&e.source==='sport_center_payment'&&e.status==='posted'&&e.date==='2026-09-08'&&e.is_reversed===false&&e.is_voided===false&&e.voided_at===null&&e.void_entry_id===null&&typeof e.entry_number==='string'&&e.entry_number.length>0))||new Set(entries.map(e=>e.entry_number)).size!==2)return result('SOURCE_HEADER_DRIFT');
 for(const source of sources){
  const entry=entries.find(e=>e.id===source.id);
  const pl=publicLines.filter(l=>l.entry_id===entry.id);
  const fl=fleetLines.filter(l=>l.source_ref===entry.entry_number);
  if(!pl.every(l=>l.company_id===1)||!exact(pl,75590))return result('PUBLIC_SOURCE_LINE_DRIFT');
  if(!fl.every(l=>l.company_id===1&&l.source_type==='sport_center_payment'&&String(l.source_id)===String(entry.source_id)&&l.ledger_date==='2026-09-08'&&l.period==='2026-09'&&l.is_voided===false)||!exact(fl,49098))return result('HISTORICAL_FLEET_SOURCE_DRIFT');
 }
 const duplicate=entries.find(e=>e.id===33462);
 const reverse=rows=>rows.map(r=>({sourceLineId:String(r.id),accountId:r.account_id,debit:money(cents(r.credit)),credit:money(cents(r.debit))})).sort((a,b)=>a.accountId-b.accountId);
 return result('DISTINCT_HISTORICAL_PROJECTION_DRAFT_FINANCE_REVIEW_REQUIRED',{
  originalPublicEntryId:33462,protectedPublicEntryId:33443,sourcePaymentId:540,
  publicLines:reverse(publicLines.filter(l=>l.entry_id===duplicate.id)),
  historicalFleetLines:reverse(fleetLines.filter(l=>l.source_ref===duplicate.entry_number)),
  ordinaryPublicCompanionAllowed:false,requiresReviewedProjectionLifecycle:true,
  preservesValidHistoricalAccountMapping:true,cashOutflow:false,bankReceiptCreation:false,
 });
}
