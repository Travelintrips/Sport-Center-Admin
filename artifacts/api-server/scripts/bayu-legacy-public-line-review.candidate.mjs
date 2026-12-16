// Offline, read-only evidence classification for the exact Bayu #80 case.
// A verified parent association is NOT a database access permission, a
// candidate draft, a Finance decision, an OTP receipt or release authority.
// No runtime route or RLS change is made by this module.
import {createHash} from 'node:crypto';
const result=(status,details={})=>({
  purpose:'sc-bayu-80-legacy-public-line-evidence-review-v1',
  version:'legacy-line-review-v1',status,decision:'NO_GO',readOnly:true,
  accessAuthorized:false,executionAllowed:false,postingAuthorized:false,
  financeDecisionVerified:false,ownerOtpIssuanceEnabled:false,
  draft:null,evidenceDigest:null,...details,
});
const headerFields=['id','company_id','journal_id','source_id','source','status','date','entry_number','previous_entry_id','void_entry_id','is_reversed','is_voided','voided_at','total_debit','total_credit'];
const lineFields=['id','entry_id','company_id','account_id','debit','credit'];
const fleetFields=['id','company_id','source_id','source_type','source_ref','account_id','debit','credit','ledger_date','period','is_voided'];
const present=(r,keys)=>r!==null&&typeof r==='object'&&!Array.isArray(r)&&keys.every(k=>Object.hasOwn(r,k)&&r[k]!==undefined);
const pick=(r,keys)=>Object.fromEntries(keys.map(k=>[k,r[k]]));
const id=(v)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0||typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v);
const unique=(rows)=>rows.every(r=>id(r.id))&&new Set(rows.map(r=>String(r.id))).size===rows.length;
const cents=(v)=>typeof v==='string'&&/^[0-9]{1,16}(?:\.[0-9]{1,2})?$/.test(v)?BigInt(v.split('.')[0])*100n+BigInt((v.split('.')[1]||'').padEnd(2,'0')):null;
const exact=(rows,clearing)=>{
  const expected=new Map([[clearing,[30000000n,0n]],[49109,[0n,2973000n]],[72354,[0n,27027000n]]]);
  return rows.length===3&&new Set(rows.map(r=>r.account_id)).size===3&&rows.every(r=>{
    const pair=expected.get(r.account_id);return !!pair&&cents(r.debit)===pair[0]&&cents(r.credit)===pair[1];
  });
};
const ordered=rows=>[...rows].sort((a,b)=>String(a.id).localeCompare(String(b.id),'en'));
export function reviewBayuLegacyPublicLineEvidence(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return result('EVIDENCE_INCOMPLETE');
  const {entries,publicLines,fleetLines,existingPublicOffsets,existingFleetOffsets}=input;
  if(existingPublicOffsets!==0||existingFleetOffsets!==0)return result('OFFSET_EVIDENCE_HOLD');
  if(![entries,publicLines,fleetLines].every(Array.isArray)||entries.length!==2||publicLines.length!==6||fleetLines.length!==6||
     !entries.every(r=>present(r,headerFields))||!publicLines.every(r=>present(r,lineFields))||!fleetLines.every(r=>present(r,fleetFields))||
     ![entries,publicLines,fleetLines].every(unique))return result('EVIDENCE_INCOMPLETE_OR_IDENTITY_DRIFT');
  const pair=[{id:33443,source:530},{id:33462,source:540}];
  if(!pair.every(s=>entries.some(e=>e.id===s.id&&e.company_id===1&&e.journal_id===8194&&e.source_id===s.source&&e.source==='sport_center_payment'&&e.status==='posted'&&e.date==='2026-09-08'&&typeof e.entry_number==='string'&&e.entry_number.length>0&&e.previous_entry_id===null&&e.void_entry_id===null&&e.is_reversed===false&&e.is_voided===false&&e.voided_at===null&&cents(e.total_debit)===30000000n&&cents(e.total_credit)===30000000n))||
     new Set(entries.map(e=>e.entry_number)).size!==2)return result('PARENT_HEADER_SCOPE_HOLD');
  // The audited historical shape is six explicit NULL values, never missing,
  // coercible, mixed, or foreign-company values. This is not a fallback for
  // normal current rows, and never normalizes NULL into a stored company ID.
  if(!publicLines.every(l=>l.company_id===null))return result('LEGACY_NULL_SHAPE_HOLD');
  for(const s of pair){
    const parent=entries.find(e=>e.id===s.id);
    const pl=publicLines.filter(l=>l.entry_id===parent.id);
    const fl=fleetLines.filter(l=>l.source_ref===parent.entry_number);
    if(!exact(pl,75590))return result('PUBLIC_PARENT_LINE_VECTOR_HOLD');
    if(!fl.every(l=>l.company_id===1&&l.source_id===parent.source_id&&l.source_type===parent.source&&l.source_ref===parent.entry_number&&l.ledger_date===parent.date&&l.period==='2026-09'&&l.is_voided===false)||!exact(fl,49098))return result('FLEET_PARENT_LINE_VECTOR_HOLD');
  }
  const original={entries:ordered(entries.map(r=>pick(r,headerFields))),publicLines:ordered(publicLines.map(r=>pick(r,lineFields))),fleetLines:ordered(fleetLines.map(r=>pick(r,fleetFields))),existingPublicOffsets,existingFleetOffsets};
  const evidenceDigest=createHash('sha256').update(JSON.stringify({purpose:'sc-bayu-80-legacy-public-line-evidence-review-v1',original})).digest('hex');
  return result('LEGACY_PARENT_ASSOCIATION_VERIFIED_REVIEW_ONLY',{evidenceDigest,matchedHeaders:2,matchedPublicLines:6,matchedFleetLines:6,rawNullCompanyCount:6,rawCompanyValuesPreserved:true,freshIndependentReviewRequired:true,livePolicyChangeRequiredBeforeRuntime:true});
}
