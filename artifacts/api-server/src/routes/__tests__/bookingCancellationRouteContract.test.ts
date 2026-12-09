import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("universal booking cancellation route contract", () => {
  const route = readFileSync(resolve(process.cwd(), "src/routes/bookings.ts"), "utf8");
  const legacyRoute = readFileSync(resolve(process.cwd(), "src/routes/cancellations.ts"), "utf8");
  const statusRoute = route.split('router.patch("/bookings/:id", adminMiddleware')[1]?.split('router.post("/bookings/:id/sync-company-invoice"')[0] ?? "";
  const cancellationHandler = route.split("export async function handleBookingCancellation(")[1]?.split("const ADMIN_ONLY_STATUSES =")[0] ?? "";

  it("routes both cancellation endpoints through the authenticated shared handler", () => {
    expect(cancellationHandler).not.toBe("");
    expect(route).toContain('router.patch("/bookings/:id", adminMiddleware');
    expect(statusRoute).toContain('if (status === "cancelled")');
    expect(statusRoute).toContain("await handleBookingCancellation(req, res, { reason: adminNotes })");
    expect(legacyRoute).toContain('router.post("/bookings/:id/cancel", adminMiddleware');
    expect(legacyRoute).toContain("await handleBookingCancellation(req, res, {");
    expect(legacyRoute).toContain("reason: req.body.reason");
    expect(legacyRoute).toContain('router.get("/bookings/:id/cancellation", adminMiddleware');
  });

  it("requires a non-empty cancellation reason and records cancellation history", () => {
    expect(cancellationHandler).toContain("Note/alasan pembatalan wajib diisi.");
    expect(cancellationHandler).toContain("tx.insert(bookingHistoryTable).values(historyRows)");
    expect(cancellationHandler).toContain("tx.insert(bookingCancellationsTable).values");
    expect(cancellationHandler).toContain("adminNotes: previousNotes");
  });

  it("cancels every booking in a group under one database transaction", () => {
    expect(cancellationHandler).toContain("db.transaction(async (tx) =>");
    expect(cancellationHandler).toContain("eq(bookingsTable.groupRef, beforeUpdate.groupRef)");
    expect(cancellationHandler).toContain('status: "cancelled" as any');
  });

  it("uses the shared financial guard before changing status", () => {
    expect(cancellationHandler).toContain("evaluateBookingCancellation({");
    expect(cancellationHandler).toContain("paymentsTable.status");
    expect(cancellationHandler).toContain("companyInvoiceItemsTable");
    expect(cancellationHandler).toContain("membershipPaymentsTable");
    expect(cancellationHandler).toContain("hasCheckIn: activeRows.some((row) => row.checkedInAt != null)");
    expect(cancellationHandler).toContain("BOOKING_CANCELLATION_AFTER_CHECKIN_BLOCKED");
  });
});
