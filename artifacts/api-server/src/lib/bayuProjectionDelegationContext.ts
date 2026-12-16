import { createHash } from "node:crypto";

/**
 * Canonical context for the existing v10 pending proposal. Inputs must come from
 * the caller's current, authorized case transaction, never from a client-supplied
 * identity. This module neither issues nor verifies an OTP or grants any access.
 */
const PURPOSE = "sc-bayu-80-projection-delegation-proposal-v10";
const CASE = "SC-BAYU-80-20261214";
const SCOPE = "DEV_CASE_80_ONLY";
const PERMISSION = "PROJECTION_DRAFT_ASSESSMENT_ONLY";
export const BAYU_PROJECTION_DELEGATION_MAX_SECONDS = 1800;
const digest = (v:unknown):v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const id = (v:unknown):v is string => typeof v === "string" && /^[1-9][0-9]{0,18}$/.test(v);
const opaque = (v:unknown):v is string => typeof v === "string" && v.length>=1 && v.length<=128 && v===v.trim() && !/[\x00-\x1f\x7f]/.test(v);
const email = (v:unknown):v is string => typeof v === "string" && v===v.trim().toLowerCase() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

type ContextInput = {
  revision:unknown; requestId:unknown; candidateDigest:unknown; parentSnapshotDigest:unknown;
  ownerEmail:unknown; ownerSportCenterId:unknown; ownerGlobalId:unknown;
  delegateEmail:unknown; delegateSportCenterId:unknown; delegateGlobalId:unknown;
};

export function bayuProjectionDelegationContext(input:ContextInput) {
  if (!input || !/^[a-f0-9]{40}$/.test(typeof input.revision === "string"?input.revision:"") ||
      !id(input.requestId) || !digest(input.candidateDigest) || !digest(input.parentSnapshotDigest) || input.candidateDigest===input.parentSnapshotDigest ||
      !email(input.ownerEmail) || !email(input.delegateEmail) || input.ownerEmail===input.delegateEmail ||
      !id(input.ownerSportCenterId) || !id(input.delegateSportCenterId) || input.ownerSportCenterId===input.delegateSportCenterId ||
      !opaque(input.ownerGlobalId) || !opaque(input.delegateGlobalId) || input.ownerGlobalId===input.delegateGlobalId) return null;
  // Preserve the exact existing v10 proposal hash so stored pending records and
  // the independently reviewed schema contract retain the same meaning.
  const contextDigest=createHash("sha256").update(JSON.stringify([
    PURPOSE,CASE,input.revision,input.requestId,input.candidateDigest,input.parentSnapshotDigest,
    input.ownerEmail,input.ownerSportCenterId,input.ownerGlobalId,input.delegateSportCenterId,input.delegateGlobalId,input.delegateEmail,
    SCOPE,PERMISSION,BAYU_PROJECTION_DELEGATION_MAX_SECONDS,
  ])).digest("hex");
  return { contextDigest, maxGrantSeconds:BAYU_PROJECTION_DELEGATION_MAX_SECONDS,
    // Dedicated namespace for future authorized OTP service integration; this is
    // a purpose candidate only, not an OTP issuance/verification receipt.
    ownerOtpPurposeCandidate:"sc-bayu-80-projection-delegation-otp-v10:"+contextDigest,
    otpIssuanceAllowed:false, grantActive:false, executionAllowed:false, financePostingAllowed:false } as const;
}

/** Review-only time-window classifier; timestamps are not proof of an OTP. */
export function inspectBayuProjectionDelegationWindow(verifiedAt:unknown,expiresAt:unknown,nowMs:number) {
  const exactInstant=(v:unknown):number|null=>{
    if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))return null;
    const ms=Date.parse(v);return Number.isFinite(ms)&&new Date(ms).toISOString()===v?ms:null;
  };
  const start=exactInstant(verifiedAt),end=exactInstant(expiresAt);
  const withinWindow=Number.isSafeInteger(nowMs)&&start!==null&&end!==null&&start<=nowMs&&nowMs<end&&end>start&&end-start<=BAYU_PROJECTION_DELEGATION_MAX_SECONDS*1000;
  // A fresh-looking interval still does not verify identity, receipt, OTP or grant.
  return {withinWindow,ownerOtpVerified:false,grantActive:false,executionAllowed:false,financePostingAllowed:false} as const;
}
