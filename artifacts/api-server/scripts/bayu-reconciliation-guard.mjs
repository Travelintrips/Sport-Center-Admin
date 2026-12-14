// Source-only reconciliation gate. No database writes, no calls to external systems.
export const expected = Object.freeze({
  membershipId:80, duplicatePayment:51, originalPayment:46, octoberPayment:75,
  duplicateQrRef:"609086145850", octoberQrRef:"610057641525",
  novemberIssuerQrRef:"611021030026", novemberMerchantCandidate:16,
  octoberPeriod:["2026-10-09","2026-11-09"],
  novemberPeriod:["2026-11-10","2026-12-10"],
  duplicateJournal:1128, duplicateGross:300000, duplicateNet:270270.27, duplicateTax:29729.73,
});
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const dayAfter = value => {const d=new Date(value+"T00:00:00.000Z");d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)};
export function evaluateBayuCorrection(snapshot) {
  const errors=[]; const p=Object.fromEntries((snapshot.payments||[]).map(x=>[x.id,x]));
  const requires=(condition,code)=>{if(!condition)errors.push(code)};
  requires(snapshot.membershipId===expected.membershipId,"WRONG_MEMBERSHIP");
  requires([46,51,75].every(id=>p[id]?.status==="confirmed"),"SOURCE_STATE_CHANGED");
  requires(p[46]?.qrRef===p[51]?.qrRef&&p[46]?.qrRef===expected.duplicateQrRef,"DUPLICATE_QRIS_NOT_PROVEN");
  requires(p[46]?.settlementStatus==="settled" && p[51]?.settlementStatus==="unsettled","SETTLEMENT_STATE_CHANGED");
  requires(p[75]?.qrRef===expected.octoberQrRef&&p[75]?.settlementStatus==="settled","OCTOBER_PAYMENT_NOT_VERIFIED");
  requires(same(p[51]?.period,expected.octoberPeriod) && same(p[75]?.period,expected.novemberPeriod),"EXISTING_PERIODS_CHANGED");
  requires(snapshot.journal?.id===expected.duplicateJournal && snapshot.journal?.status==="posted" && Number(snapshot.journal?.gross)===expected.duplicateGross,"ORIGINAL_JOURNAL_NOT_VERIFIED");
  requires(Math.abs(Number(snapshot.journal?.revenue||0)+Number(snapshot.journal?.tax||0)-Number(snapshot.journal?.gross||0))<0.01,"JOURNAL_NOT_BALANCED");
  requires(snapshot.reversalCount===0,"REVERSAL_ALREADY_EXISTS");
  requires(snapshot.november?.issuerRef===expected.novemberIssuerQrRef,"NOVEMBER_ISSUER_UNVERIFIED");
  requires(snapshot.november?.candidateId===expected.novemberMerchantCandidate && snapshot.november?.matchStatus==="unmatched","NOVEMBER_CANDIDATE_STATE_CHANGED");
  requires(dayAfter(expected.octoberPeriod[1])===expected.novemberPeriod[0],"PERIOD_GAP_OR_OVERLAP");
  if(errors.length)return {decision:"NO_GO",errors,sourceOnly:true};
  return {decision:"READY_FOR_INDEPENDENT_REVIEW",sourceOnly:true,novemberBooking:"HOLD_UNTIL_MERCHANT_REFERENCE_MATCH",requiredActions:["reverse_duplicate_posted_journal_1128_with_original_account_codes","mark_payment_51_as_duplicate_without_deleting_source","move_payment_75_entitlement_only_not_bank_receipt","link_november_qris_once_after_acquirer_match","verify_public_projection_tax_and_x904_no_grant"]};
}
