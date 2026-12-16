import { createHmac, timingSafeEqual } from "node:crypto";

// A signed, purpose-specific receipt is not a general role grant. This helper
// signs only the narrow delegation fields and never changes a user or a ledger.
export function bayuDelegationProof(metadata:Record<string,unknown>,ownerEmail:string,secret=process.env.SESSION_SECRET):string {
  if(!secret || secret.length<32)throw new Error("BAYU_DELEGATION_PROOF_KEY_UNAVAILABLE");
  const signed=[
    metadata.purpose,metadata.proposalId,metadata.requestId,metadata.contextDigest,metadata.snapshotDigest,
    metadata.revision,metadata.delegateSportCenterId,metadata.delegateGlobalId,metadata.scope,
    metadata.permission,metadata.otpEvidenceId,metadata.otpPurpose,metadata.verifiedAt,metadata.expiresAt,
    metadata.grantActive,metadata.ownerOtpVerified,metadata.financePostingAllowed,metadata.executionAllowed,
    ownerEmail.trim().toLowerCase(),
  ];
  return createHmac("sha256",secret).update(JSON.stringify(signed)).digest("hex");
}
export function verifyBayuDelegationProof(metadata:Record<string,unknown>,ownerEmail:string,secret=process.env.SESSION_SECRET):boolean {
  try {
    const signature=metadata.proofSignature;
    if(typeof signature!=="string"||! /^[a-f0-9]{64}$/.test(signature))return false;
    return timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(bayuDelegationProof(metadata,ownerEmail,secret),"hex"));
  }catch{return false}
}
