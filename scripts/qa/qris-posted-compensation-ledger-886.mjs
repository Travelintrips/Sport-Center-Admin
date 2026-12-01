/**
 * Issue #886. Produce balanced accounting-only date reclassification entries.
 * This module intentionally has no database connector or persistence method.
 * The posted source journal and its linked settlement items stay immutable.
 */
function toCents(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) !== n * 100 || !Number.isSafeInteger(n * 100)) {
    throw new Error("QRIS_COMPENSATION_INVALID_MONEY:" + name);
  }
  return Math.round(n * 100);
}
function validateISODate(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
}
export function planQrisDateCompensation({
  correctionPlan,
  journalLines,
  bankAccountCode,
  mdrAccountCode,
  clearingAccountCode,
}) {
  if (!correctionPlan || correctionPlan.status !== "PRECHECK_ONLY_POSTED_LEDGER_IMMUTABLE" ||
      correctionPlan.permittedToWrite !== false ||
      !Number.isSafeInteger(correctionPlan.originalJournalId) ||
      !Number.isSafeInteger(correctionPlan.originalBatchId) ||
      !Number.isSafeInteger(correctionPlan.affectedPaymentId) ||
      !validateISODate(correctionPlan.sourceSettlementDate) ||
      !validateISODate(correctionPlan.correctSettlementDate) ||
      correctionPlan.sourceSettlementDate === correctionPlan.correctSettlementDate) {
    throw new Error("QRIS_COMPENSATION_CORRECTION_PLAN_INVALID");
  }
  const amounts = correctionPlan.removeFromWrongDatePreview;
  const gross = toCents(amounts?.gross, "gross");
  const mdr = toCents(amounts?.mdr, "mdr");
  const net = toCents(amounts?.net, "net");
  if (!gross || !net || net + mdr !== gross) {
    throw new Error("QRIS_COMPENSATION_NET_EQUATION_INVALID");
  }
  const codes = [bankAccountCode, mdrAccountCode, clearingAccountCode];
  if (codes.some(c => typeof c !== "string" || !/^\d+-\d+-[A-Z]+$/.test(c)) ||
      new Set(codes).size !== 3) {
    throw new Error("QRIS_COMPENSATION_ACCOUNTS_INVALID");
  }
  if (!Array.isArray(journalLines) || journalLines.length !== 3) {
    throw new Error("QRIS_COMPENSATION_POSTED_JOURNAL_SHAPE_INVALID");
  }
  const expected = [
    { code: bankAccountCode, type: "debit" },
    { code: mdrAccountCode, type: "debit" },
    { code: clearingAccountCode, type: "credit" },
  ];
  for (const item of expected) {
    const matches = journalLines.filter(l => l.accountCode === item.code && l.lineType === item.type);
    if (matches.length !== 1 || toCents(matches[0].amount, "postedJournalLine") <= 0) {
      throw new Error("QRIS_COMPENSATION_POSTED_JOURNAL_SHAPE_INVALID");
    }
  }
  const originalBank = toCents(journalLines.find(l => l.accountCode === bankAccountCode).amount, "postedBank");
  const originalMdr = toCents(journalLines.find(l => l.accountCode === mdrAccountCode).amount, "postedMdr");
  const originalGross = toCents(journalLines.find(l => l.accountCode === clearingAccountCode).amount, "postedClearing");
  if (originalBank + originalMdr !== originalGross || net > originalBank || mdr > originalMdr || gross > originalGross) {
    throw new Error("QRIS_COMPENSATION_ORIGINAL_JOURNAL_UNBALANCED");
  }
  // The original journal must be the exact ledger of the validated posted
  // batch, not merely any balanced journal large enough to cover BUAN.
  const retained = correctionPlan.retainedPostedCohort;
  if (!retained ||
      originalBank !== net + toCents(retained.net, "retainedNet") ||
      originalMdr !== mdr + toCents(retained.mdr, "retainedMdr") ||
      originalGross !== gross + toCents(retained.gross, "retainedGross")) {
    throw new Error("QRIS_COMPENSATION_ORIGINAL_BATCH_LEDGER_MISMATCH");
  }
  const lines = [
    { accountCode: bankAccountCode, originalType: "debit", amount: net / 100 },
    { accountCode: mdrAccountCode, originalType: "debit", amount: mdr / 100 },
    { accountCode: clearingAccountCode, originalType: "credit", amount: gross / 100 },
  ];
  const correctionEntries = [
    {
      kind: "reverse_wrong_day_component",
      date: correctionPlan.sourceSettlementDate,
      lines: lines.map(l => ({ accountCode: l.accountCode, lineType: l.originalType === "debit" ? "credit" : "debit", amount: l.amount })),
    },
    {
      kind: "restate_correct_day_component",
      date: correctionPlan.correctSettlementDate,
      lines: lines.map(l => ({ accountCode: l.accountCode, lineType: l.originalType, amount: l.amount })),
    },
  ];
  for (const entry of correctionEntries) {
    const debits = entry.lines.filter(l => l.lineType === "debit").reduce((s,l)=>s+toCents(l.amount,"entry"),0);
    const credits = entry.lines.filter(l => l.lineType === "credit").reduce((s,l)=>s+toCents(l.amount,"entry"),0);
    if (debits !== credits || debits !== gross) throw new Error("QRIS_COMPENSATION_UNBALANCED_ENTRY");
  }
  return {
    status: "ACCOUNTING_DATE_RECLASSIFICATION_PREVIEW_ONLY",
    permittedToWrite: false,
    sourceJournalId: correctionPlan.originalJournalId,
    sourceBatchId: correctionPlan.originalBatchId,
    affectedPaymentId: correctionPlan.affectedPaymentId,
    remainingWrongDayBatch: {
      bank: (originalBank-net)/100,
      mdr: (originalMdr-mdr)/100,
      clearing: (originalGross-gross)/100,
    },
    entries: correctionEntries,
    // No journal execution or release of posted items is authorized here.
    requires: ["POSTED_ITEM_SOURCE_CORRECTION", "AUDITED_OWNER_IDENTITY", "IDEMPOTENT_ATOMIC_WRITER", "POSTGRESQL_ROLLBACK_E2E"],
  };
}
