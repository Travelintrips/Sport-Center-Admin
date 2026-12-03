/**
 * Issue #894: read-only Mandiri settlement evidence planner.
 * This module deliberately has no database connection and cannot post, approve,
 * edit payment metadata, or bypass immutable posted-journal guards.
 */
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || Math.round(n * 100) !== n * 100) {
    throw new Error("INVALID_FINANCIAL_AMOUNT");
  }
  return Math.round(n * 100);
}
export function planMandiriQrisCorrection894({ report, bankMutation, payments, settlementDate, providerMdrRate, perPaymentEvidenceVerified = false }) {
  if (!Array.isArray(payments) || payments.length !== 4 || new Set(payments.map(p => p.id)).size !== 4) {
    throw new Error("PAYMENT_COHORT_INVALID");
  }
  if (payments.map(p => p.id).sort((a,b) => a-b).join(",") !== "894,895,896,897") {
    throw new Error("PAYMENT_ID_SCOPE_MISMATCH");
  }
  if (settlementDate !== "2026-11-14" || bankMutation.transactionDate !== settlementDate || bankMutation.status !== "unmatched" || bankMutation.direction !== "IN" || bankMutation.id !== 434494 || bankMutation.companyId !== 1) {
    throw new Error("BANK_EVIDENCE_MISMATCH");
  }
  if (report.date !== settlementDate || report.accountEnding !== "7220") throw new Error("REPORT_SCOPE_MISMATCH");
  const gross = payments.reduce((n,p)=> n + money(p.amount),0);
  const currentMdr = payments.reduce((n,p)=> n + money(p.mdrAmount),0);
  if (gross !== money(report.gross) || money(report.discount) + money(report.net) !== gross || money(bankMutation.amount) !== money(report.net)) {
    throw new Error("GROSS_BANK_REPORT_MISMATCH");
  }
  for (const p of payments) {
    if (p.companyId !== 1 || p.provider !== "mandiri_direct" || p.method !== "QRIS" || p.status !== "confirmed" || p.settlementStatus !== "unsettled" || p.expectedSettlementDate !== settlementDate || p.hasActiveSettlement || p.hasBankMatch || !p.postedConfirmationJournal) {
      throw new Error("PAYMENT_SOURCE_NOT_CORRECTABLE");
    }
  }
  const target894 = payments.find(p=>p.id===894);
  const target895 = payments.find(p=>p.id===895);
  const target896 = payments.find(p=>p.id===896);
  const target897 = payments.find(p=>p.id===897);
  // The attested report's Rp480k / Rp30k grouping must not be used to
  // fabricate per-payment bank identifiers. Preserve each known source
  // amount and fee exactly before proposing any correction.
  if (
    money(target894.amount) !== 35000000 ||
    money(target894.mdrAmount) !== 245000 ||
    money(target894.netAmount) !== 34755000 ||
    money(target897.amount) !== 3000000 ||
    money(target897.mdrAmount) !== 0 ||
    money(target897.netAmount) !== 3000000
  ) {
    throw new Error("SOURCE_BASELINE_CHANGED");
  }
  if (money(target895.amount) !== 10000000 || money(target895.mdrAmount) !== 0 || money(target895.netAmount) !== 10000000 || money(target896.amount) !== 3000000 || money(target896.mdrAmount) !== 0 || money(target896.netAmount) !== 0 || providerMdrRate !== 0.007) {
    throw new Error("SOURCE_BASELINE_CHANGED");
  }
  const missingDiscount = money(report.discount) - currentMdr;
  const proposedMdr895 = Math.round(money(target895.amount) * providerMdrRate);
  if (missingDiscount !== proposedMdr895) throw new Error("DISCOUNT_CANNOT_BE_ATTRIBUTED");
  return {
    status: "SOURCE_CORRECTION_PROPOSAL_READ_ONLY",
    gross: gross/100,
    existingMdr: currentMdr/100,
    reportMdr: money(report.discount)/100,
    reportNet: money(report.net)/100,
    currentCalculatedNet: (gross-currentMdr)/100,
    proposedBankDifference: 0,
    proposedChanges: [
      {paymentId:895, mdrRate:providerMdrRate, mdrAmount:proposedMdr895/100, netAmount:(money(target895.amount)-proposedMdr895)/100},
      {paymentId:896, mdrRate:0, mdrAmount:0, netAmount:money(target896.amount)/100}
    ],
    perPaymentEvidenceVerified: perPaymentEvidenceVerified === true,
    permittedToWrite: false,
    requires: ["Owner-authorized audited financial correction", "posted journal conservation or balanced compensation", "DEV PostgreSQL E2E plus rollback", "per-payment fee evidence or documented approved provider policy"]
  };
}
