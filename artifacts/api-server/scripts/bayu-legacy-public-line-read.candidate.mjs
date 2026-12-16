// Review-only integration candidate; the dedicated DEV path must remain OFF
// until separately reviewed and authorized. The caller owns the
// existing transaction; this module never opens connections, sets roles,
// changes permissions, falls back to another reader, or authorizes anything.
import {reviewBayuLegacyPublicLineEvidence} from './bayu-legacy-public-line-review.candidate.mjs';
// Inline the fixed read for a self-contained runtime bundle. The contract test
// checks byte parity with the standalone SQL candidate. No request data is used.
const fixedRead="-- Candidate SELECT only, not a migration, role policy, runtime endpoint or grant.\n-- The caller must already be authorized to read every required source row.\n-- Existing RLS is authoritative: this query never changes roles or permissions.\n-- Only execute in a caller-owned read-only, consistent DEV review transaction.\nWITH review_tx AS (\n SELECT current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation') IN ('repeatable read','serializable')\n   AND to_regclass('sport_center.qris_email_transactions_dev') IS NOT NULL\n   AND to_regclass('sport_center.qris_email_transactions') IS NULL AS eligible\n), headers AS (\n SELECT id,company_id,journal_id,source_id,source::text AS source,status::text AS status,date::text AS date,\n   entry_number,previous_entry_id,void_entry_id,is_reversed,is_voided,voided_at::text AS voided_at,total_debit::text AS total_debit,total_credit::text AS total_credit\n FROM public.accounting_entries WHERE company_id=1 AND id IN (33443,33462) AND (SELECT eligible FROM review_tx)\n), lines AS (\n SELECT l.id,l.entry_id,l.company_id,l.account_id,l.debit::text AS debit,l.credit::text AS credit\n FROM public.accounting_entry_lines l JOIN headers h ON h.id=l.entry_id\n), fleet AS (\n SELECT f.id::text AS id,f.company_id,f.source_id,f.source_type,f.source_ref,f.account_id,f.debit::text AS debit,f.credit::text AS credit,f.ledger_date::text AS ledger_date,f.period,f.is_voided\n FROM public.fleet_ledger_entries f JOIN headers h ON f.source_ref=h.entry_number\n WHERE f.company_id=1\n)\nSELECT jsonb_build_object('entries',(SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.id),'[]') FROM headers h),\n 'publicLines',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]') FROM lines l),\n 'fleetLines',(SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id),'[]') FROM fleet f),\n 'existingPublicOffsets',(SELECT count(*)::int FROM public.accounting_entries e WHERE e.company_id=1 AND (e.previous_entry_id IN (33443,33462) OR (e.source::text='historical_duplicate_reversal' AND e.source_id IN (33443,33462)))),\n 'existingFleetOffsets',(SELECT count(*)::int FROM public.fleet_ledger_entries f WHERE f.company_id=1 AND f.source_type='historical_duplicate_reversal' AND f.source_id IN (33443,33462))) AS evidence\nFROM review_tx WHERE eligible;\n";
const hold=status=>({
 purpose:'sc-bayu-80-legacy-public-line-evidence-review-v1',version:'legacy-line-review-v1',
 status,decision:'NO_GO',readOnly:true,accessAuthorized:false,executionAllowed:false,
 postingAuthorized:false,financeDecisionVerified:false,ownerOtpIssuanceEnabled:false,draft:null,evidenceDigest:null,
});
export async function readBayuLegacyPublicLineReview(tx){
 if(!tx||typeof tx.query!=='function')return hold('AUTHORIZED_READ_TRANSACTION_REQUIRED');
 let result;
 try{result=await tx.query(fixedRead)}catch{return hold('LEGACY_SOURCE_READ_UNAVAILABLE')}
 if(!result||!Array.isArray(result.rows)||result.rows.length!==1)return hold('LEGACY_SOURCE_READ_INCOMPLETE_OR_INELIGIBLE');
 const row=result.rows[0];
 if(!row||typeof row!=='object'||Array.isArray(row)||!Object.hasOwn(row,'evidence'))return hold('LEGACY_SOURCE_SHAPE_UNAVAILABLE');
 // Review the returned visible rows only. No raw source rows or error details
 // leave the classifier; denied, absent or incomplete scope cannot qualify.
 return reviewBayuLegacyPublicLineEvidence(row.evidence);
}
