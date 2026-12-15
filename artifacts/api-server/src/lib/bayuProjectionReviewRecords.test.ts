import { isBayuProjectionGlobalIdentity, validBayuProjectionRecordInput } from "./bayuProjectionReviewRecords";

describe("v10 delegation proposal non-posting input contract",()=>{
 const digest="a".repeat(64);
 it("accepts only the case candidate digest and request ID",()=>{
  expect(validBayuProjectionRecordInput({candidateDigest:digest,requestId:"23"},"delegation-proposal")).toBe(true);
  for(const body of [{candidateDigest:digest},{candidateDigest:digest,requestId:"23",delegateEmail:"qa@example.invalid"},{candidateDigest:digest,requestId:"23",grantActive:true},{candidateDigest:digest,requestId:"23",ownerOtpVerified:true},{candidateDigest:digest,requestId:23},{candidateDigest:digest,requestId:"0"},{candidateDigest:"bad",requestId:"23"}])expect(validBayuProjectionRecordInput(body,"delegation-proposal")).toBe(false);
 });
 it("distinguishes opaque global identities from numeric record IDs without accepting absent/control data",()=>{
  for(const id of ["9035","qa-global-user-A1","qa_opaque:principal-42","123e4567-e89b-12d3-a456-426614174000"])expect(isBayuProjectionGlobalIdentity(id)).toBe(true);
  for(const id of [undefined,null,9035,""," "," a","a\n","a\u0000b","x".repeat(129)])expect(isBayuProjectionGlobalIdentity(id)).toBe(false);
 });
});
