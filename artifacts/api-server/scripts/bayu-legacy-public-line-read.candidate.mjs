// SOURCE-ONLY integration candidate. Do not import into a route until a
// separately reviewed, authorized DEV read path exists. The caller owns the
// existing transaction; this module never opens connections, sets roles,
// changes permissions, falls back to another reader, or authorizes anything.
import {readFileSync} from 'node:fs';
import {reviewBayuLegacyPublicLineEvidence} from './bayu-legacy-public-line-review.candidate.mjs';
const fixedRead=readFileSync(new URL('./bayu-legacy-public-line-read.dev.candidate.sql',import.meta.url),'utf8');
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
