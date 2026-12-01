import test from "node:test";
import assert from "node:assert/strict";
import { planQrisDateCompensation } from "./qris-posted-compensation-ledger-886.mjs";

const baseline = () => ({
  correctionPlan: {
    status: "PRECHECK_ONLY_POSTED_LEDGER_IMMUTABLE",
    permittedToWrite: false, originalJournalId: 7207, originalBatchId: 5738,
    affectedPaymentId: 856, sourceSettlementDate: "2026-11-05",
    correctSettlementDate: "2026-11-04",
    removeFromWrongDatePreview: { gross: 300000, mdr: 2100, net: 297900 },
    retainedPostedCohort: { gross: 630000, mdr: 4200, net: 625800 },
  },
  bankAccountCode: "1-1023-CST",
  mdrAccountCode: "5-3050-CST",
  clearingAccountCode: "1-1024-CST",
  journalLines: [
    { accountCode: "1-1023-CST", lineType: "debit", amount: 923700 },
    { accountCode: "5-3050-CST", lineType: "debit", amount: 6300 },
    { accountCode: "1-1024-CST", lineType: "credit", amount: 930000 },
  ],
});

test("historical #7207 correction produces balanced append-only date reclassification preview", () => {
  const original = baseline();
  const before = structuredClone(original);
  const plan = planQrisDateCompensation(original);
  assert.equal(plan.permittedToWrite, false);
  assert.equal(plan.status, "ACCOUNTING_DATE_RECLASSIFICATION_PREVIEW_ONLY");
  assert.equal(plan.affectedPaymentId, 856);
  assert.deepEqual(plan.remainingWrongDayBatch, { bank: 625800, mdr: 4200, clearing: 630000 });
  assert.deepEqual(plan.entries.map(e => [e.kind,e.date]), [
    ["reverse_wrong_day_component","2026-11-05"],
    ["restate_correct_day_component","2026-11-04"],
  ]);
  assert.deepEqual(plan.entries[0].lines.map(l => [l.accountCode,l.lineType,l.amount]), [
    ["1-1023-CST","credit",297900],["5-3050-CST","credit",2100],["1-1024-CST","debit",300000],
  ]);
  assert.deepEqual(plan.entries[1].lines.map(l => [l.accountCode,l.lineType,l.amount]), [
    ["1-1023-CST","debit",297900],["5-3050-CST","debit",2100],["1-1024-CST","credit",300000],
  ]);
  assert.deepEqual(original,before);
});

test("rejects missing trusted preflight or unauthorized posting marker", () => {
  const v=baseline();v.correctionPlan.permittedToWrite=true;
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_CORRECTION_PLAN_INVALID/);
});

test("rejects invalid source journal or wrong allocation amount", () => {
  let v=baseline();v.journalLines[0].amount=923701;
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_ORIGINAL_JOURNAL_UNBALANCED/);
  v=baseline();v.correctionPlan.removeFromWrongDatePreview.mdr=2000;
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_NET_EQUATION_INVALID/);
});

test("rejects wrong account types and duplicated lines", () => {
  let v=baseline();v.journalLines[2].lineType="debit";
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_POSTED_JOURNAL_SHAPE_INVALID/);
  v=baseline();v.clearingAccountCode=v.bankAccountCode;
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_ACCOUNTS_INVALID/);
});

test("rejects nonsensical dates and unrepresentable amounts", () => {
  let v=baseline();v.correctionPlan.correctSettlementDate="2026-11-05";
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_CORRECTION_PLAN_INVALID/);
  v=baseline();v.correctionPlan.removeFromWrongDatePreview.net=297900.001;
  assert.throws(()=>planQrisDateCompensation(v),/QRIS_COMPENSATION_INVALID_MONEY/);
});


test("rejects a balanced but unrelated source ledger that cannot preserve the three other payments", () => {
  const input=baseline();
  input.journalLines[0].amount=297900;
  input.journalLines[1].amount=2100;
  input.journalLines[2].amount=300000;
  assert.throws(()=>planQrisDateCompensation(input),/QRIS_COMPENSATION_ORIGINAL_BATCH_LEDGER_MISMATCH/);
});
