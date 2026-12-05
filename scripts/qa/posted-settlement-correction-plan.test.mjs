import { test } from "node:test";
import assert from "node:assert/strict";
import { planPostedSettlementCorrection } from "./posted-settlement-correction-plan.mjs";

const baseline = () => ({
  batch: {
    id: 5738, status: "posted", companyId: 1, settlementDate: "2026-11-05",
    settlementJournalId: 7207, bankMutationId: null, canonicalBankMutationId: null,
    reversalCount: 0, gross: 930000, mdr: 6300, net: 923700,
  },
  journal: { id: 7207, status: "posted", reversalCount: 0 },
  items: [
    { paymentId: 856, companyId: 1, itemStatus: "active", settlementStatus: "unsettled",
      expectedSettlementDate: "2026-11-04", gross: 300000, mdr: 2100, net: 297900 },
    { paymentId: 859, companyId: 1, itemStatus: "active", settlementStatus: "settled",
      expectedSettlementDate: "2026-11-05", gross: 300000, mdr: 2100, net: 297900 },
    { paymentId: 860, companyId: 1, itemStatus: "active", settlementStatus: "settled",
      expectedSettlementDate: "2026-11-05", gross: 300000, mdr: 2100, net: 297900 },
    { paymentId: 861, companyId: 1, itemStatus: "active", settlementStatus: "settled",
      expectedSettlementDate: "2026-11-05", gross: 30000, mdr: 0, net: 30000 },
  ],
  bankMutation: { companyId: 1, status: "unmatched", date: "2026-11-04", amount: 685800 },
  otherSameDateNet: 387900,
});

test("BUAN #856 has exact compensating amounts; three settled payments remain intact", () => {
  const input = baseline();
  const before = structuredClone(input);
  const plan = planPostedSettlementCorrection(input);
  assert.equal(plan.status, "PRECHECK_ONLY_POSTED_LEDGER_IMMUTABLE");
  assert.equal(plan.permittedToWrite, false);
  assert.equal(plan.affectedPaymentId, 856);
  assert.deepEqual(plan.removeFromWrongDatePreview, { gross: 300000, mdr: 2100, net: 297900 });
  assert.deepEqual(plan.retainedPostedCohort.paymentIds, [859, 860, 861]);
  assert.equal(plan.retainedPostedCohort.gross, 630000);
  assert.equal(plan.retainedPostedCohort.mdr, 4200);
  assert.equal(plan.retainedPostedCohort.net, 625800);
  assert.equal(plan.targetBankAmount, 685800);
  assert.deepEqual(input, before, "Planner must not mutate data or replace existing posted journal");
});

test("rejects reversing a batch after bank linkage or any prior reversal", () => {
  const input = baseline();
  input.batch.bankMutationId = 434462;
  assert.throws(() => planPostedSettlementCorrection(input), /POSTED_CORRECTION_ALREADY_LINKED_OR_REVERSED/);
  const input2 = baseline();
  input2.journal.reversalCount = 1;
  assert.throws(() => planPostedSettlementCorrection(input2), /POSTED_CORRECTION_ALREADY_LINKED_OR_REVERSED/);
});

test("rejects any modification touching the other three settled payments", () => {
  const input = baseline();
  input.items[1].settlementStatus = "unsettled";
  assert.throws(() => planPostedSettlementCorrection(input), /POSTED_CORRECTION_COMPLEX_STATE/);
});

test("rejects mismatched bank net, wrong date and cross-company use", () => {
  const input = baseline();
  input.bankMutation.amount += 100;
  assert.throws(() => planPostedSettlementCorrection(input), /POSTED_CORRECTION_BANK_NET_MISMATCH/);
  const dateMismatch = baseline();
  dateMismatch.bankMutation.date = "2026-11-06";
  assert.throws(() => planPostedSettlementCorrection(dateMismatch), /POSTED_CORRECTION_COMPLEX_STATE/);
  const crossCompany = baseline();
  crossCompany.bankMutation.companyId = 2;
  assert.throws(() => planPostedSettlementCorrection(crossCompany), /POSTED_CORRECTION_BANK_EVIDENCE_INVALID/);
});

test("rejects duplicate payment identifiers, invalid money and unbalanced batch", () => {
  const duplicate = baseline();
  duplicate.items[1].paymentId = 856;
  assert.throws(() => planPostedSettlementCorrection(duplicate), /POSTED_CORRECTION_INVALID_ACTIVE_ITEM/);
  const wrongMdr = baseline();
  wrongMdr.items[0].mdr = 0;
  assert.throws(() => planPostedSettlementCorrection(wrongMdr), /POSTED_CORRECTION_PAYMENT_AMOUNTS_MISMATCH/);
  const unbalanced = baseline();
  unbalanced.batch.net = 923701;
  assert.throws(() => planPostedSettlementCorrection(unbalanced), /POSTED_CORRECTION_BATCH_TOTALS_MISMATCH/);
});
