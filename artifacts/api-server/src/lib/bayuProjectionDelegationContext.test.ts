import { createHash } from "node:crypto";
import { bayuProjectionDelegationContext, inspectBayuProjectionDelegationWindow } from "./bayuProjectionDelegationContext";

const d=(s:string)=>s.repeat(64);
const data=()=>({revision:"a".repeat(40),requestId:"23",candidateDigest:d("b"),parentSnapshotDigest:d("c"),ownerEmail:"qa-owner@example.invalid",ownerSportCenterId:"11",ownerGlobalId:"qa-owner-id",delegateEmail:"qa-reviewer@example.invalid",delegateSportCenterId:"12",delegateGlobalId:"qa-reviewer-id"});

describe("v10 limited reviewer context — no authority",()=>{
 it("retains the exact v10 pending-proposal context and isolates future OTP purpose",()=>{
  const i=data();const r=bayuProjectionDelegationContext(i)!;
  const reference=createHash("sha256").update(JSON.stringify(["sc-bayu-80-projection-delegation-proposal-v10","SC-BAYU-80-20261214",i.revision,i.requestId,i.candidateDigest,i.parentSnapshotDigest,i.ownerEmail,i.ownerSportCenterId,i.ownerGlobalId,i.delegateSportCenterId,i.delegateGlobalId,i.delegateEmail,"DEV_CASE_80_ONLY","PROJECTION_DRAFT_ASSESSMENT_ONLY",1800])).digest("hex");
  expect(r.contextDigest).toBe(reference);
  expect(r.ownerOtpPurposeCandidate).toBe("sc-bayu-80-projection-delegation-otp-v10:"+reference);
  expect(r).toMatchObject({maxGrantSeconds:1800,otpIssuanceAllowed:false,grantActive:false,executionAllowed:false,financePostingAllowed:false});
 });
 it("refuses non-distinct, stale-shaped, malformed or unlinked identities and digest pairs",()=>{
  const i=data();
  for(const change of [{ownerEmail:i.delegateEmail},{ownerSportCenterId:i.delegateSportCenterId},{ownerGlobalId:i.delegateGlobalId},{ownerGlobalId:null},{delegateGlobalId:"x\n"},{delegateSportCenterId:"0"},{delegateEmail:"QA@example.invalid"},{revision:"old"},{requestId:23},{candidateDigest:"bad"},{parentSnapshotDigest:i.candidateDigest}])expect(bayuProjectionDelegationContext({...i,...change})).toBeNull();
 });
 it("binds every change in revision, request and both current digests",()=>{
  const i=data(),old=bayuProjectionDelegationContext(i)!;
  for(const change of [{revision:"d".repeat(40)},{requestId:"24"},{candidateDigest:d("d")},{parentSnapshotDigest:d("e")}]){
   const next=bayuProjectionDelegationContext({...i,...change})!;
   expect(next.contextDigest).not.toBe(old.contextDigest);expect(next.ownerOtpPurposeCandidate).not.toBe(old.ownerOtpPurposeCandidate);
  }
 });
 it("classifies only the bounded time window; never verifies OTP or activates a grant",()=>{
  const start="2026-12-16T00:00:00.000Z",end="2026-12-16T00:30:00.000Z";
  for(const [a,b,n,expected] of [[start,end,Date.parse(start),true],[start,end,Date.parse(end)-1,true],[start,end,Date.parse(end),false],[start,end,Date.parse(start)-1,false],[start,"2026-12-16T00:30:00.001Z",Date.parse(start),false],[start,start,Date.parse(start),false],["2026-02-30T00:00:00.000Z",end,Date.parse(start),false],[start,end,NaN,false]] as const){
   expect(inspectBayuProjectionDelegationWindow(a,b,n)).toEqual({withinWindow:expected,ownerOtpVerified:false,grantActive:false,executionAllowed:false,financePostingAllowed:false});
  }
 });
});
