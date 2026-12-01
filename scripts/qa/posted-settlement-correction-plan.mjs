/**
 * Issue #886 — non-mutating preflight for a posted settlement containing a
 * payment whose expected settlement day differs from the batch day.
 *
 * No database access, no reversal, no auth token, no automatic posting.
 * The result is deliberately NOT a permission to rewrite posted journals.
 */
function integerCents(value, field) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(Math.round(amount * 100))) {
    throw new Error(`POSTED_CORRECTION_INVALID_MONEY:${field}`);
  }
  const cents = Math.round(amount * 100);
  if (Math.abs(cents / 100 - amount) > 0.000001) {
    throw new Error(`POSTED_CORRECTION_UNREPRESENTABLE_MONEY:${field}`);
  }
  return cents;
}

function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function planPostedSettlementCorrection({
  batch, journal, items, bankMutation, otherSameDateNet,
}) {
  if (!batch || batch.status !== "posted" || !Number.isSafeInteger(batch.id) ||
      !journal || journal.id !== batch.settlementJournalId || journal.status !== "posted") {
    throw new Error("POSTED_CORRECTION_JOURNAL_NOT_ELIGIBLE");
  }
  if (batch.bankMutationId != null || batch.canonicalBankMutationId != null ||
      batch.reversalCount !== 0 || journal.reversalCount !== 0) {
    throw new Error("POSTED_CORRECTION_ALREADY_LINKED_OR_REVERSED");
  }
  if (!validDate(batch.settlementDate) || !Array.isArray(items) || items.length === 0) {
    throw new Error("POSTED_CORRECTION_BAD_SOURCE");
  }
  if (!bankMutation || bankMutation.companyId !== batch.companyId ||
      bankMutation.status !== "unmatched" || !validDate(bankMutation.date) ||
      bankMutation.date === batch.settlementDate) {
    throw new Error("POSTED_CORRECTION_BANK_EVIDENCE_INVALID");
  }

  const seen = new Set();
  let totalGross = 0;
  let totalMdr = 0;
  let totalNet = 0;
  const wrongDate = [];
  const retained = [];

  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.paymentId) || item.paymentId <= 0 ||
        seen.has(item.paymentId) || item.itemStatus !== "active" ||
        !validDate(item.expectedSettlementDate) || item.companyId !== batch.companyId) {
      throw new Error("POSTED_CORRECTION_INVALID_ACTIVE_ITEM");
    }
    seen.add(item.paymentId);
    const gross = integerCents(item.gross, "gross");
    const mdr = integerCents(item.mdr, "mdr");
    const net = integerCents(item.net, "net");
    if (mdr > gross || net !== gross - mdr) {
      throw new Error("POSTED_CORRECTION_PAYMENT_AMOUNTS_MISMATCH");
    }
    totalGross += gross;
    totalMdr += mdr;
    totalNet += net;
    const target = item.expectedSettlementDate === batch.settlementDate ? retained : wrongDate;
    target.push({ paymentId: item.paymentId, gross, mdr, net, state: item.settlementStatus,
      expectedSettlementDate: item.expectedSettlementDate });
  }

  if (totalGross !== integerCents(batch.gross, "batchGross") ||
      totalMdr !== integerCents(batch.mdr, "batchMdr") ||
      totalNet !== integerCents(batch.net, "batchNet")) {
    throw new Error("POSTED_CORRECTION_BATCH_TOTALS_MISMATCH");
  }
  if (wrongDate.length !== 1 || retained.length === 0 ||
      wrongDate[0].expectedSettlementDate !== bankMutation.date ||
      wrongDate[0].state !== "unsettled" ||
      retained.some((item) => item.state !== "settled")) {
    throw new Error("POSTED_CORRECTION_COMPLEX_STATE_REQUIRES_MANUAL_ACCOUNTING");
  }

  const otherNet = integerCents(otherSameDateNet, "otherSameDateNet");
  const bankNet = integerCents(bankMutation.amount, "bankAmount");
  if (otherNet + wrongDate[0].net !== bankNet) {
    throw new Error("POSTED_CORRECTION_BANK_NET_MISMATCH");
  }

  return Object.freeze({
    status: "PRECHECK_ONLY_POSTED_LEDGER_IMMUTABLE",
    permittedToWrite: false,
    originalBatchId: batch.id,
    originalJournalId: journal.id,
    affectedPaymentId: wrongDate[0].paymentId,
    sourceSettlementDate: batch.settlementDate,
    correctSettlementDate: wrongDate[0].expectedSettlementDate,
    removeFromWrongDatePreview: Object.freeze({
      gross: wrongDate[0].gross / 100,
      mdr: wrongDate[0].mdr / 100,
      net: wrongDate[0].net / 100,
    }),
    retainedPostedCohort: Object.freeze({
      paymentIds: Object.freeze(retained.map(i => i.paymentId)),
      gross: retained.reduce((s, i) => s + i.gross, 0) / 100,
      mdr: retained.reduce((s, i) => s + i.mdr, 0) / 100,
      net: retained.reduce((s, i) => s + i.net, 0) / 100,
    }),
    targetBankAmount: bankNet / 100,
    requiredBeforeExecution: Object.freeze([
      "OWNER_SIGNED_SCOPE",
      "IMMUTABLE_BALANCED_COMPENSATING_JOURNAL",
      "GUARDED_POSTED_ITEM_CORRECTION_CONTRACT",
      "IDEMPOTENCY_AND_CONCURRENCY_QA",
      "DEV_POSTGRESQL_E2E_PASS",
    ]),
  });
}
