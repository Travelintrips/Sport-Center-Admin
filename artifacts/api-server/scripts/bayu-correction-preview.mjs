// Deliberately side-effect-free finance review preview.
// Does not approve settlement, book historical receipts, or post journals.
export function buildBayuCorrectionPreview(snapshot) {
  if (snapshot?.membershipId !== 80 || snapshot?.journal?.id !== 1128) {
    throw new Error('BAYU_PREVIEW_SCOPE_DENIED');
  }
  const p = snapshot.payments || [];
  if (p.length !== 3 || p[0]?.id !== 46 || p[1]?.id !== 51 || p[2]?.id !== 75)
    throw new Error('BAYU_PREVIEW_SOURCE_CHANGED');
  if (p[0].status !== 'confirmed' || p[1].status !== 'confirmed' || p[2].status !== 'confirmed')
    throw new Error('BAYU_PREVIEW_PAYMENT_STATE_CHANGED');
  if (p[0].start !== '2026-09-08' || p[0].end !== '2026-10-08' ||
      p[1].start !== '2026-10-09' || p[1].end !== '2026-11-09' ||
      p[2].start !== '2026-11-10' || p[2].end !== '2026-12-10')
    throw new Error('BAYU_PREVIEW_PERIOD_STATE_CHANGED');
  if (snapshot.reversalCount !== 0) throw new Error('BAYU_PREVIEW_ALREADY_REVERSED');
  const gross=Number(snapshot.journal.gross);
  const revenue=Number(snapshot.journal.revenue);
  const vat=Number(snapshot.journal.vat);
  if (snapshot.journal.status !== 'posted' ||
      gross!==300000 || revenue!==270270.27 || vat!==29729.73 ||
      Math.abs(revenue+vat-gross)>0.01)
    throw new Error('BAYU_PREVIEW_JOURNAL_CHANGED');
  const lines = [
    {account:'4-1017-CST',direction:'debit',amount:270270.27},
    {account:'2-1020-CST',direction:'debit',amount:29729.73},
    {account:'1-1024-CST',direction:'credit',amount:300000},
  ];
  return {
    type:'PROPOSAL_ONLY', executable:false,
    sourcePaymentIds:[46,51,75], originalJournalId:1128,
    correctiveJournal:{originalUnchanged:true, lines},
    corrections:[
      {kind:'VOID_DUPLICATE_ENTITLEMENT',paymentId:51,originalProofRetained:true},
      {kind:'REMAP_PERIOD_ONLY',paymentId:75,periodStart:'2026-10-09',periodEnd:'2026-11-09',originalPaymentDateUnchanged:true},

    ],
    ownerManualBooking:{membershipId:80,kind:'OWNER_CREATES_AFTER_CORRECTION',paymentDate:'2026-11-02',
      periodStart:'2026-11-10',periodEnd:'2026-12-10',amountRupiah:300000,
      issuerQrReference:'611021030026',merchantCandidateId:16,receiptCreationAllowed:false,
      autoCreateAllowed:false,ready:false},
    x904ChangesAllowed:false, bizportalPostingAllowed:false, prodWritesAllowed:false,
    requiredGates:[
      'CROSS_REFERENCE_VERIFIED_BY_ACQUIRER',
      'OWNER_RELEASE_OTP_BOUND_TO_SNAPSHOT',
      'INDEPENDENT_REVIEW_RECEIPT',
      'REAL_APP_AND_ACCOUNTING_E2E_PASS',
    ],
  };
}
