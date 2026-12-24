import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const route = readFileSync(resolve(process.cwd(), "src/routes/bookings.ts"), "utf8");
const payments = readFileSync(resolve(process.cwd(), "src/routes/payments.ts"), "utf8");
const preparation = readFileSync(resolve(process.cwd(), "src/lib/preparePaymentReconciliation.ts"), "utf8");
const matcher = readFileSync(resolve(process.cwd(), "src/lib/bankMatcher.ts"), "utf8");
const ui = readFileSync(resolve(process.cwd(), "../sport-center/src/pages/admin/Bookings.tsx"), "utf8");

describe("admin payment date correction (membership mirror and settlement boundary)", () => {
  test("legacy membership date is only a fallback for the same receipt without a dated confirmed mirror", () => {
    const filter = route.split("if (paginationRequested && (paidDateFrom || paidDateTo))")[1]?.split("if (facilityId)")[0] ?? "";
    expect(filter).toContain("membership_mirror.source_membership_payment_id = mp.id");
    expect(filter).toContain("membership_mirror.booking_id = ${bookingsTable.id}");
    expect(filter).toContain("membership_mirror.status = 'confirmed'");
    expect(filter).toContain("COALESCE(membership_mirror.paid_at, membership_mirror.confirmed_at) IS NOT NULL");
    expect(filter).toContain("AND NOT EXISTS (");
    expect(filter).toContain("dateWithinRange(membershipTimestamp)");
    expect(filter).toContain("AT TIME ZONE 'Asia/Jakarta'");
  });

  test("explicit membership date is updated in the same date-correction transaction and recorded in audit", () => {
    const correction = route.split('router.patch("/bookings/:id/dates", adminMiddleware')[1]?.split('// POST /bookings/:id/fix-gym-people')[0] ?? "";
    const memberWrite = correction.split(".update(membershipPaymentsTable)")[1]?.split(".where(eq(membershipPaymentsTable.id")[0] ?? "";
    expect(correction).toContain("await db.transaction");
    expect(memberWrite).toContain("paymentDate,");
    expect(memberWrite).toContain("confirmedAt: paymentTimestamp");
    expect(memberWrite).toContain("submittedAt: paymentTimestamp");
    expect(correction).toContain("membershipPaymentDate: membershipPayment?.paymentDate ?? null");
    expect(correction).toContain("membershipPaymentDate: updated.membershipPayment?.paymentDate ?? null");
  });

  test("membership date corrections bind the explicit receipt before writes and reject ambiguous identity", () => {
    const correction = route.split('router.patch("/bookings/:id/dates", adminMiddleware')[1]?.split('// POST /bookings/:id/fix-gym-people')[0] ?? "";
    expect(correction).toContain("before.membershipPaymentId == null || companyInvoicePayment");
    expect(correction).toContain("eq(membershipPaymentsTable.id, before.membershipPaymentId)");
    expect(correction).toContain("eq(paymentsTable.sourceMembershipPaymentId, exactMembershipPayment.id)");
    expect(correction).toContain("mirror.bookingId !== id");
    expect(correction).toContain("mirrors.length > 1");
    expect(correction).toContain("(!mirror && bookingPayment)");
    expect(correction).toContain("payment = mirror;");
    expect(correction).toContain('code: "MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS"');
    expect(correction.indexOf("payment = mirror;")).toBeLessThan(correction.indexOf(".update(bookingsTable)"));
    expect(correction).not.toContain(".orderBy(desc(membershipPaymentsTable.id))");
    expect(correction).toContain("dateCorrectionPaymentId: updated.dateCorrectionPaymentId");
  });

  test("refreshes paginated booking data immediately after the PATCH, independently of resync", () => {
    const update = ui.split("const updateDates = async (")[1]?.split("const syncReconciliationMutation =")[0] ?? "";
    const refresh = update.indexOf("await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });");
    const sync = update.indexOf("syncReconciliationMutation.mutate(paymentId)");
    expect(refresh).toBeGreaterThan(update.indexOf("setSelectedBooking(data)"));
    expect(sync).toBeGreaterThan(refresh);
    expect(update).toContain("const paymentId = data.dateCorrectionPaymentId");
    expect(update).not.toContain("getBookingPayments(selectedBooking)");
  });

  test("QRIS legacy lookup compares text dates against ISO text bounds and stays review-only", () => {
    expect(matcher).toContain("b.booking_date BETWEEN to_char(");
    expect(matcher).toContain("INTERVAL '7 days', 'YYYY-MM-DD'");
    expect(matcher).not.toContain("b.booking_date BETWEEN (${");
    expect(matcher).toContain("GYM_QRIS_METADATA_REVIEW");
    expect(matcher).toContain("hardReview: true");
  });

  test("final settlement evidence is checked before bank mutation writes", () => {
    const sync = payments.split('router.post("/payments/:id/reconciliation-sync", adminMiddleware')[1]?.split('Metadata-only payment edit')[0] ?? "";
    // Both callers must use the same preparation helper. Its finality check
    // must precede all bank-mutation writes, even for a stale receipt status.
    expect(sync).toContain("await db.transaction");
    expect(sync).toContain("const prepared = await preparePaymentReconciliation(tx, id)");
    expect(sync).toContain("await runMatching(prepared.matchingMutationIds, tx)");
    expect(sync.indexOf("await runMatching(prepared.matchingMutationIds, tx)")).toBeGreaterThan(sync.indexOf("await preparePaymentReconciliation(tx, id)"));
    expect(sync).toContain("return { prepared, matchingResult }");
    const guard = preparation.indexOf("FROM sport_center.payment_settlement_items i");
    expect(guard).toBeGreaterThan(-1);
    expect(preparation).toContain("i.item_status = 'active'");
    expect(preparation).not.toContain("b.status IN ('posted', 'reconciled')");
    expect(preparation).toContain("hasProtectedSettlementEvidence(row)");
    expect(preparation.indexOf("hasProtectedSettlementEvidence(row)")).toBeLessThan(preparation.indexOf(".delete(bankReconciliationMatchesTable)"));
    expect(preparation).toContain("RECONCILIATION_LOCKED");
    expect(preparation.indexOf("const stableKey")).toBeGreaterThan(guard);
    expect(preparation.indexOf(".insert(bankMutationsTable)")).toBeGreaterThan(guard);
    expect(preparation.indexOf(".update(bankMutationsTable)")).toBeGreaterThan(guard);
    expect(preparation.indexOf(".delete(bankReconciliationMatchesTable)")).toBeGreaterThan(guard);
  });

  test("date PATCH prepares and matches in the same transaction and UI skips redundant resync", () => {
    const correction = route.split('router.patch("/bookings/:id/dates", adminMiddleware')[1]?.split('// POST /bookings/:id/fix-gym-people')[0] ?? "";
    const begin = correction.indexOf("await db.transaction");
    const prepare = correction.indexOf("await preparePaymentReconciliation(tx, syncPaymentId)");
    const match = correction.indexOf("await runMatching(prepared.matchingMutationIds, tx)");
    const result = correction.indexOf("dateCorrectionReconciliation: syncPaymentId");
    expect(begin).toBeGreaterThan(-1);
    expect(prepare).toBeGreaterThan(begin);
    expect(match).toBeGreaterThan(prepare);
    expect(result).toBeGreaterThan(match);
    expect(correction).toContain('throw new Error("PAYMENT_DATE_RECONCILIATION_FAILED")');
    const update = ui.split("const updateDates = async (")[1]?.split("const syncReconciliationMutation =")[0] ?? "";
    const completed = update.indexOf('if (data.dateCorrectionReconciliation === "completed")');
    const fallback = update.indexOf("syncReconciliationMutation.mutate(paymentId)");
    expect(completed).toBeGreaterThan(-1);
    expect(fallback).toBeGreaterThan(completed);
    expect(update.slice(completed, fallback)).toContain("return;");
  });
});

describe("DEV-only fixture correction contract", () => {
  test("keeps normal admin middleware and locks/rechecks exact DEV scope before any date writes", () => {
    const correction = route.split('router.patch("/bookings/:id/dates", adminMiddleware')[1]?.split('// POST /bookings/:id/fix-gym-people')[0] ?? "";
    expect(correction).toContain("SC_DEV_DATE_CORRECTION_QA_ENABLED");
    expect(correction).toContain("devDateCorrectionQaEnabled(process.env)");
    expect(correction).toContain("isDevDateCorrectionQaBody(req.body)");
    expect(correction).toContain("isDevDateCorrectionQaBooking(lockedQaBooking)");
    expect(correction).toContain("DEV_DATE_CORRECTION_QA.paymentId");
    expect(correction).toContain("payment.settlementStatus !== \"unsettled\"");
    expect(correction.indexOf("activeQaSettlement.rows.length")).toBeGreaterThan(-1);
    expect(correction.indexOf("activeQaSettlement.rows.length")).toBeLessThan(correction.indexOf(".update(bookingsTable)"));
    expect(correction).toContain("devDateCorrectionQaOnly: true");
  });
  test("the server's explicit DEV-only QA response skips reconciliation after list refresh", () => {
    const update = ui.split("const updateDates = async (")[1]?.split("const syncReconciliationMutation =")[0] ?? "";
    expect(update.indexOf("data.devDateCorrectionQaOnly === true")).toBeGreaterThan(update.indexOf("await queryClient.invalidateQueries"));
    expect(update.indexOf("data.devDateCorrectionQaOnly === true")).toBeLessThan(update.indexOf("syncReconciliationMutation.mutate(paymentId)"));
    expect(update).toContain("QA DEV: tanggal tersimpan; rekonsiliasi tidak dijalankan.");
  });
});
