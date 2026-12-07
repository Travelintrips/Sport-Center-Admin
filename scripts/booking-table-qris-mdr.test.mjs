import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { bookingTableQrisMdr } from "../artifacts/sport-center/src/lib/bookingTableQrisMdr.ts";

const receipt = (amount, mdrAmount, paymentMethod = "QRIS", status = "confirmed") =>
  ({ amount, mdrAmount, paymentMethod, status });

test("MDR 0% for 30k and inclusive 100k, and 0.7% above threshold", () => {
  assert.deepEqual(bookingTableQrisMdr([receipt(30000, 0)], 30000), {
    rule: "0%", fee: 0, net: 30000, estimated: false, mismatch: false,
  });
  assert.equal(bookingTableQrisMdr([receipt(100000, 0)], 100000).net, 100000);
  assert.deepEqual(bookingTableQrisMdr([receipt(300000, 2100)], 300000), {
    rule: "0,7%", fee: 2100, net: 297900, estimated: false, mismatch: false,
  });
  assert.equal(bookingTableQrisMdr([receipt(100001, 700.01)], 100001).net, 99300.99);
});
test("uses per-receipt MDR; mixed payment methods do not double charge", () => {
  assert.deepEqual(bookingTableQrisMdr([
    receipt(100000, 0), receipt(100000, 0), receipt(300000, 0, "Transfer Bank"),
  ], 500000), {rule: "0%", fee: 0, net: 500000, estimated: false, mismatch: false});
  assert.deepEqual(bookingTableQrisMdr([
    receipt(100000, 0), receipt(200000, 1400),
  ], 300000), {rule: "0% / 0,7%", fee: 1400, net: 298600, estimated: false, mismatch: false});
});
test("recorded MDR mismatch remains visible; never silently rewrites history", () => {
  assert.deepEqual(bookingTableQrisMdr([receipt(200000, 0)], 200000), {
    rule: "0,7%", fee: 0, net: 200000, estimated: false, mismatch: true,
  });
});
test("missing MDR is clearly estimated, not represented as bank settlement", () => {
  assert.deepEqual(bookingTableQrisMdr([receipt(200000, null)], 200000), {
    rule: "0,7%", fee: 1400, net: 198600, estimated: true, mismatch: false,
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
});
