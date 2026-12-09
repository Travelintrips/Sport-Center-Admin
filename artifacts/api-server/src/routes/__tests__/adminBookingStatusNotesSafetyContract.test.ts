import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const route = readFileSync(resolve(process.cwd(), "src/routes/bookings.ts"), "utf8");
const ui = readFileSync(resolve(process.cwd(), "../sport-center/src/pages/admin/Bookings.tsx"), "utf8");
const refundPanel = readFileSync(resolve(process.cwd(), "../sport-center/src/components/admin/BookingRefundPanel.tsx"), "utf8");
const refundQueue = readFileSync(resolve(process.cwd(), "../sport-center/src/components/admin/BookingRefundQueue.tsx"), "utf8");
const refundHooks = readFileSync(resolve(process.cwd(), "../sport-center/src/hooks/use-booking-refunds.ts"), "utf8");

describe("admin booking status and notes safety contract", () => {
  test("notes-only PATCH does not trigger booking status or finance workflows", () => {
    const notesStart = route.indexOf("// Notes-only must never masquerade");
    const refundStart = route.indexOf("// Refund requires", notesStart);
    expect(notesStart).toBeGreaterThan(0);
    expect(refundStart).toBeGreaterThan(notesStart);
    const path = route.slice(notesStart, refundStart);
    expect(path).toContain("if (!status && adminNotes !== undefined && !hasAdditionalChargesUpdate)");
    expect(path).toContain(".set({ adminNotes, updatedAt: new Date() })");
    expect(path).toContain("bookingHistoryTable");
    expect(path).toContain("res.json(refreshed)");
    expect(path).not.toContain("syncStatusToBizportal(");
    expect(path).not.toContain("reversePublicAccountingEntry(");
  });
  test("table and details require reason before cancellation, backend checks payment state", () => {
    expect(ui).toContain("openTableCancellation(id, 1, false)");
    expect(ui).toContain("tableCancellationReason.trim()");
    expect(ui).toContain("cancellationReason.trim()");
    expect(route).toContain("BOOKING_CANCELLATION_REASON_REQUIRED");
    expect(route).toContain("BOOKING_CANCELLATION_REQUIRES_REFUND");
    expect(route).toContain("evaluateBookingCancellation({");
  });
  test("refund requires a dedicated request and verified bank evidence rather than a status dropdown", () => {
    expect(route).toContain("REFUND_REQUIRES_VERIFIED_FINANCIAL_WORKFLOW");
    expect(ui).not.toContain('action="refunded"');
    // The booking detail now delegates to the refund panel. Check the live
    // workflow and its evidence gates instead of the removed inline warning.
    expect(ui).toMatch(/<BookingRefundPanel\b/);
    expect(refundPanel).toContain("useRequestBookingRefund(bookingId)");
    expect(refundHooks).toContain('`/bookings/${bookingId}/refunds`');
    expect(refundQueue).toContain("useVerifyBookingRefund(request.id)");
    expect(refundQueue).toMatch(/selected\s*&&\s*transferReference\.trim\(\)\s*&&\s*proofHref\s*&&\s*recipientConfirmed/);
    expect(refundQueue).toMatch(/canVerify\s*&&\s*request\.canVerify\s*&&\s*request\.status === "pending"/);
    expect(refundQueue).toContain("disabled={!verificationReady}");
    expect(refundQueue).toContain("if (!verificationReady || !selected || !proofHref) return;");
    expect(refundQueue).toContain("bankMutationId: selected.id");
    expect(refundQueue).toContain("proofUrl: proofHref, recipientConfirmed: true");
    expect(refundHooks).toContain('`/booking-refunds/${requestId}/verify`');
  });
  test("confirmed bookings cannot silently become unpaid", () => {
    expect(route).toContain("BOOKING_STATUS_DOWNGRADE_BLOCKED");
    expect(route).toContain("BOOKING_CONFIRM_REQUIRES_PAYMENT_VERIFICATION");
  });
  test("notes use their own callback without submitting status", () => {
    expect(ui).toContain("onClick={() => onSaveAdminNotes(adminNotes)}");
    expect(ui).toContain("data: { adminNotes: notes } as any");
    expect(ui).toContain("Catatan admin tersimpan");
  });
});
