import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { bookingTableQrisMdr } from "../artifacts/sport-center/src/lib/bookingTableQrisMdr.ts";

const receipt = (amount, mdrAmount, paymentMethod = "QRIS", status = "confirmed") =>
  ({ amount, mdrAmount, paymentMethod, status });

test("MDR 0% for 30k and inclusive 100k, and 0.7% above threshold", () => {
  assert.equal(bookingTableQrisMdr([receipt(30000, 0)], 30000), null);
  assert.equal(bookingTableQrisMdr([receipt(100000, 0)], 100000), null);
  assert.deepEqual(bookingTableQrisMdr([receipt(300000, 2100)], 300000), {
    rule: "0,7%", fee: 2100, net: 297900, estimated: false, mismatch: false,
    recordedMdr: 2100,
  });
  assert.equal(bookingTableQrisMdr([receipt(100001, 700.01)], 100001).net, 99300.99);
});
test("uses per-receipt MDR; mixed payment methods do not double charge", () => {
  assert.equal(bookingTableQrisMdr([
    receipt(100000, 0), receipt(100000, 0), receipt(300000, 0, "Transfer Bank"),
  ], 500000), null);
  assert.deepEqual(bookingTableQrisMdr([
    receipt(100000, 0), receipt(200000, 1400),
  ], 300000), {rule: "0% / 0,7%", fee: 1400, net: 298600, estimated: false, mismatch: false, recordedMdr: 1400});
});
test("recorded MDR mismatch remains visible; never silently rewrites history", () => {
  assert.deepEqual(bookingTableQrisMdr([receipt(200000, 0)], 200000), {
    rule: "0,7%", fee: 1400, net: 198600, estimated: true, mismatch: true,
    recordedMdr: 0,
  });
});
test("missing MDR is clearly estimated, not represented as bank settlement", () => {
  assert.deepEqual(bookingTableQrisMdr([receipt(200000, null)], 200000), {
    rule: "0,7%", fee: 1400, net: 198600, estimated: true, mismatch: false,
    recordedMdr: null,
  });
});
test("ignores non-confirmed and non-QRIS; never invents a gross amount", () => {
  assert.equal(bookingTableQrisMdr([receipt(200000, 1400, "Transfer Bank")], 200000), null);
  assert.equal(bookingTableQrisMdr([receipt(200000, 1400, "QRIS", "pending")], 200000), null);
  assert.equal(bookingTableQrisMdr([receipt(null, null)], 200000), null);
});
test("Bookings table contains QRIS UI within Total and not in payment/status columns", () => {
  const source = readFileSync("artifacts/sport-center/src/pages/admin/Bookings.tsx", "utf8");
  assert.match(source, /const qrisMdrSummary = !hasCompanyInvoice/);
  assert.match(source, /bookingTableQrisMdr\(uniqueConfirmedPayments, bookingDisplayTotal\)/);
  const total = source.indexOf('data-testid="booking-qris-mdr-breakdown"');
  const payment = source.indexOf('Terbayar: {formatCurrency(paymentRecordedAmount)}');
  assert.ok(total > 0 && payment > total);
  assert.match(source, /MDR QRIS \(\{qrisMdrSummary.rule\}\)/);
  assert.match(source, /Total setelah MDR/);
  assert.match(source, /Perlu rekonsiliasi MDR/);
  assert.match(source, /qrisMdrSummary\.recordedMdr/);
  assert.match(source, /qrisMdrSummary\.estimated \? "Estimasi setelah MDR"/);
});

test("two separately exempt receipts stay hidden even when their total exceeds 100k", () => {
  assert.equal(bookingTableQrisMdr([receipt(100000, 0), receipt(100000, 0)], 200000), null);
});
test("SC-1809: 200k QRIS recorded zero displays expected MDR 1,400 without changing ledger", () => {
  const actual = bookingTableQrisMdr([receipt(200000, "0.00")], 200000);
  assert.deepEqual(actual, {
    rule: "0,7%", fee: 1400, net: 198600, estimated: true,
    mismatch: true, recordedMdr: 0,
  });
});

import { summarizeBookingPaymentPeriod, csvQrisReportColumns, confirmedCompanyInvoiceReceipt } from "../artifacts/api-server/src/lib/bookingCsvQrisMdr.ts";
test("December payment-period regression: 36 synthetic receipts, recorded MDR exactly matches CSV", () => {
  const amounts = [700000, ...Array(9).fill(300000), ...Array(4).fill(200000), 350000, 400000];
  const receipts = [
    ...amounts.map(amount => ({amount, payments: [{amount, paymentMethod: "qris", mdrAmount: amount * 0.007}]})),
    ...[...Array(10).fill(30000), 100000].map(amount => ({amount, payments: [{amount, paymentMethod: "QRIS", mdrAmount: 0}]})),
    ...[...Array(5).fill(400000), 900000].map(amount => ({amount, payments: []})),
    ...[
      {grandTotal: 6000000, netAmount: 5450000, pphAmount: 550000},
      {grandTotal: 1400000, netAmount: 1400000, pphAmount: 0},
      {grandTotal: 5000000, netAmount: 4504955, pphAmount: 495045},
    ].map(invoice => ({amount: confirmedCompanyInvoiceReceipt({...invoice, status: "paid", legacyStatus: "paid", paidAt: "2026-12-15", paidAmount: invoice.netAmount, remainingAmount: 0}), payments: [], invoicePph: invoice.pphAmount})),
  ];
  assert.equal(receipts.length, 36);
  const sum = receipts.reduce((total, row) => total + Number(csvQrisReportColumns(row.payments, row.amount)[2]), 0);
  assert.deepEqual(summarizeBookingPaymentPeriod(receipts), {
    gross: 19604955, recordedMdr: 34650, net: 19570305, incompleteCount: 0, recordedPph: 1045045, beforeDeductions: 20650000,
  });
  assert.equal(sum, 19570305);
});
test("summary uses recorded MDR even for historical mismatch and flags missing MDR", () => {
  assert.deepEqual(summarizeBookingPaymentPeriod([
    {amount: 200000, payments: [{amount: 200000, paymentMethod: "QRIS", mdrAmount: 0}]},
    {amount: 300000, payments: [{amount: 300000, paymentMethod: "QRIS", mdrAmount: null}]},
    {amount: 100000, payments: []},
  ]), {gross: 600000, recordedMdr: 0, net: 300000, incompleteCount: 1, recordedPph: 0, beforeDeductions: 600000});
});
test("payment-period UI reads net/MDR headers without silently showing gross or zero when absent", () => {
  const route = readFileSync("artifacts/api-server/src/routes/bookings.ts", "utf8");
  const ui = readFileSync("artifacts/sport-center/src/pages/admin/Bookings.tsx", "utf8");
  for (const header of ["X-Payment-Period-Net", "X-Payment-Period-Mdr", "X-Payment-Period-Pph", "X-Payment-Period-Before-Deductions", "X-Payment-Period-Incomplete-Count"]) {
    assert.ok(route.includes(header));
    assert.ok(ui.includes(header));
  }
  assert.ok(route.includes("summarizeBookingPaymentPeriod([...confirmedPaymentAmounts.values()])"));
  assert.ok(ui.includes("bookingPage.paymentPeriod.incompleteCount !== 0"));
});

test("confirmed corporate invoice uses actual paid amount and never deducts PPh twice", () => {
  const inv = {status: "paid", legacyStatus: "paid", paidAt: "2026-12-23", grandTotal: 1000000, netAmount: 900000, paidAmount: 900000, remainingAmount: 0};
  assert.equal(confirmedCompanyInvoiceReceipt(inv), 900000);
  assert.equal(csvQrisReportColumns([], confirmedCompanyInvoiceReceipt(inv))[2], 900000);
  assert.equal(confirmedCompanyInvoiceReceipt({...inv, paidAmount: 910000}), 910000);
  for (const bad of [{status: "partial_paid"}, {legacyStatus: "unpaid"}, {paidAt: null}, {paidAmount: 800000}, {remainingAmount: 100000}, {paidAmount: Infinity}]) {
    assert.equal(confirmedCompanyInvoiceReceipt({...inv, ...bad}), null);
  }
});
test("missing recorded PPh is not silently fabricated", () => {
  assert.deepEqual(summarizeBookingPaymentPeriod([{amount: 900000, payments: [], invoicePph: null}]), {
    gross: 900000, recordedMdr: 0, net: 900000, incompleteCount: 0, recordedPph: null, beforeDeductions: null,
  });
});
