/**
 * Fail-closed, side-effect-free validation of Owner release evidence.
 * This does not approve, consume OTP, reverse journals or release PROD.
 * A real executor must revalidate+consume OTP atomically under locks.
 */
export const BAYU_CORRECTION_SCOPE = Object.freeze({
  membershipId: 80,
  duplicatePaymentId: 51,
  originalJournalId: 1128,
  duplicatePublicEntryId: 33462,
  validPublicEntryId: 33443,
  octoberPaymentId: 75,
  novemberMerchantCandidateId: 16,
  issuerReference: '611021030026',
  merchantReference: '630648744192',
});
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);
export function validateBayuReleaseEvidence({
  sourceHead, sourceDigest, reviewerReceipt, ownerApproval, merchantBankEvidence,
  now = Date.now(),
}) {
  const blockers=[];
  if (!sha(sourceHead)) blockers.push('SOURCE_HEAD_SHA_MISSING');
  if (!fingerprint(sourceDigest)) blockers.push('SOURCE_REVIEW_DIGEST_MISSING');
  if (!reviewerReceipt || reviewerReceipt.result !== 'PASS' ||
      reviewerReceipt.headSha !== sourceHead ||
      reviewerReceipt.snapshotDigest !== sourceDigest ||
      reviewerReceipt.provenanceVerified !== true ||
      !fingerprint(reviewerReceipt.signedReceiptSha256)) {
    blockers.push('INDEPENDENT_REVIEW_RECEIPT_UNVERIFIED');
  }
  if (!ownerApproval || ownerApproval.status !== 'approved' ||
      ownerApproval.approverRole !== 'owner' ||
      ownerApproval.headSha !== sourceHead ||
      ownerApproval.snapshotDigest !== sourceDigest ||
      ownerApproval.otpPurpose !== 'sc-bayu-80-dual-ledger-correction-v1' ||
      ownerApproval.otpVerified !== true ||
      ownerApproval.otpConsumed !== false ||
      typeof ownerApproval.verifiedAt !== 'number' ||
      !Number.isFinite(ownerApproval.verifiedAt) ||
      now - ownerApproval.verifiedAt < 0 ||
      now - ownerApproval.verifiedAt > 10*60*1000) {
    blockers.push('OWNER_PURPOSE_BOUND_SINGLE_USE_OTP_UNVERIFIED');
  }
  if (!merchantBankEvidence ||
      merchantBankEvidence.issuerRef !== BAYU_CORRECTION_SCOPE.issuerReference ||
      merchantBankEvidence.merchantRef !== BAYU_CORRECTION_SCOPE.merchantReference ||
      merchantBankEvidence.amountRupiah !== 300000 ||
      merchantBankEvidence.transactionDate !== '2026-11-02' ||
      merchantBankEvidence.acquirer !== 'MANDIRI' ||
      !fingerprint(merchantBankEvidence.independentStatementSha256) ||
      merchantBankEvidence.verifiedByIndependentBankSource !== true) {
    blockers.push('ISSUER_ACQUIRER_BANK_CORRELATION_MISSING');
  }
  // External self-assertions are not sufficient for PROD, even if they look valid.
  // Neither reviewerReceipt nor merchantBankEvidence is cryptographically verified
  // here. Actual release requires independent ledger and receipt signature lookup.
  blockers.push('SIGNED_PROVENANCE_AND_OTP_CONSUMPTION_EXECUTOR_NOT_IMPLEMENTED');
  return Object.freeze({
    decision:'NO_GO',
    releaseAllowed:false,
    prodWriteAllowed:false,
    devWriteAllowed:false,
    blockers,
  });
}
