import test from 'node:test';
import assert from 'node:assert/strict';
import {validateBayuReleaseEvidence as gate} from './bayu-release-authorization.mjs';
const sha40='a'.repeat(40),sha64='b'.repeat(64);
const good=()=>({
 sourceHead:sha40,sourceDigest:sha64,now:1_700_000_000_000,
 reviewerReceipt:{result:'PASS',headSha:sha40,snapshotDigest:sha64,provenanceVerified:true,signedReceiptSha256:sha64},
 ownerApproval:{status:'approved',approverRole:'owner',headSha:sha40,snapshotDigest:sha64,otpPurpose:'sc-bayu-80-dual-ledger-correction-v1',otpVerified:true,otpConsumed:false,verifiedAt:1_699_999_950_000},
 merchantBankEvidence:{issuerRef:'611021030026',merchantRef:'630648744192',amountRupiah:300000,transactionDate:'2026-11-02',acquirer:'MANDIRI',independentStatementSha256:sha64,verifiedByIndependentBankSource:true}
});
test('missing everything has independent explicit NO_GO blockers',()=>{const r=gate({});assert.equal(r.decision,'NO_GO');assert.ok(r.blockers.includes('ISSUER_ACQUIRER_BANK_CORRELATION_MISSING'))});
test('even plausible self-asserted evidence cannot authorize financial writes',()=>{const r=gate(good());assert.equal(r.releaseAllowed,false);assert.equal(r.prodWriteAllowed,false);assert.ok(r.blockers.includes('SIGNED_PROVENANCE_AND_OTP_CONSUMPTION_EXECUTOR_NOT_IMPLEMENTED'))});
test('stale OTP fails closed',()=>{const x=good();x.ownerApproval.verifiedAt-=15*60*1000;assert.ok(gate(x).blockers.includes('OWNER_PURPOSE_BOUND_SINGLE_USE_OTP_UNVERIFIED'))});
test('replayed OTP fails closed',()=>{const x=good();x.ownerApproval.otpConsumed=true;assert.ok(gate(x).blockers.includes('OWNER_PURPOSE_BOUND_SINGLE_USE_OTP_UNVERIFIED'))});
test('wrong original PR commit fails closed',()=>{const x=good();x.reviewerReceipt.headSha='c'.repeat(40);assert.ok(gate(x).blockers.includes('INDEPENDENT_REVIEW_RECEIPT_UNVERIFIED'))});
test('merchant reference confusion fails closed',()=>{const x=good();x.merchantBankEvidence.merchantRef='611021030026';assert.ok(gate(x).blockers.includes('ISSUER_ACQUIRER_BANK_CORRELATION_MISSING'))});
test('Owner OTP for a different purpose fails closed',()=>{const x=good();x.ownerApproval.otpPurpose='login';assert.ok(gate(x).blockers.includes('OWNER_PURPOSE_BOUND_SINGLE_USE_OTP_UNVERIFIED'))});
