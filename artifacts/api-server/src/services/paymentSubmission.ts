import { db, bookingsTable, paymentsTable, bookingGroupsTable } from "@workspace/db";
import { eq, inArray, sql } from "drizzle-orm";

type SubmissionTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Booking = typeof bookingsTable.$inferSelect;
type Payment = typeof paymentsTable.$inferSelect;
type GroupTotals = Pick<typeof bookingGroupsTable.$inferSelect, "totalPayment" | "netPayment">;

export class PaymentSubmissionConflict extends Error {
  constructor(
    readonly statusCode = 409,
    readonly code = "PAYMENT_SUBMISSION_CHANGED",
    message = "Booking atau pembayaran sudah berubah. Muat ulang detail booking sebelum mengirim bukti kembali.",
  ) {
    super(message);
    this.name = "PaymentSubmissionConflict";
  }
}

function snapshot(rows: Array<{ id: number }>): string {
  return JSON.stringify([...rows].sort((a, b) => a.id - b.id));
}

/**
 * Slow proof/OCR/enrichment work runs before this boundary. Keep the existing
 * financial validation authoritative: its complete input must still match
 * under locks before any receipt or booking transition can be persisted.
 *
 * Existing receipt rows are locked before booking rows, matching canonical
 * Finance confirmation. This also protects replacement proofs from changing
 * a receipt that Finance confirmed while OCR/storage was running.
 */
export async function lockValidatedPaymentSubmission(tx: SubmissionTx, input: {
  booking: Booking;
  bookings: Booking[];
  payments: Payment[];
  groupTotals?: GroupTotals | null;
}): Promise<Booking[]> {
  const expectedIds = input.bookings.map(row => row.id);
  if (!expectedIds.length) throw new PaymentSubmissionConflict();

  await tx.select({ id: paymentsTable.id }).from(paymentsTable)
    .where(inArray(paymentsTable.bookingId, expectedIds))
    .orderBy(paymentsTable.id).for("update");
  const lockedBookings = await tx.select().from(bookingsTable)
    .where(input.booking.groupRef
      ? eq(bookingsTable.groupRef, input.booking.groupRef)
      : eq(bookingsTable.id, input.booking.id))
    .orderBy(bookingsTable.id).for("update");
  const currentBooking = lockedBookings.find(row => row.id === input.booking.id);
  if (!currentBooking || JSON.stringify(currentBooking) !== JSON.stringify(input.booking) ||
      snapshot(lockedBookings) !== snapshot(input.bookings)) {
    throw new PaymentSubmissionConflict();
  }

  // Never revive a cancelled/refunded scope. Existing checked-in or completed
  // history can still have a legitimate outstanding invoice; the caller keeps
  // the canonical collection rules, while this guard rejects new state drift.
  if (lockedBookings.some(row =>
    ["cancelled", "rejected", "refunded"].includes(row.status))) {
    throw new PaymentSubmissionConflict();
  }
  const currentPayments = await tx.select().from(paymentsTable)
    .where(inArray(paymentsTable.bookingId, expectedIds));
  if (snapshot(currentPayments) !== snapshot(input.payments)) {
    throw new PaymentSubmissionConflict();
  }
  if (input.booking.groupRef && "groupTotals" in input) {
    const [totals] = await tx.select({
      totalPayment: bookingGroupsTable.totalPayment,
      netPayment: bookingGroupsTable.netPayment,
    }).from(bookingGroupsTable)
      .where(eq(bookingGroupsTable.groupRef, input.booking.groupRef)).limit(1);
    if (JSON.stringify(totals ?? null) !== JSON.stringify(input.groupTotals ?? null)) {
      throw new PaymentSubmissionConflict();
    }
  }
  const pendingRefund = await tx.execute(sql`SELECT 1
    FROM sport_center.booking_refund_requests r
    JOIN sport_center.booking_refund_scope s ON s.request_id=r.id
    WHERE r.status='pending' AND s.booking_id IN (
      ${sql.join(expectedIds.map(id => sql`${id}`), sql`, `)}
    ) LIMIT 1`);
  if (pendingRefund.rows.length) throw new PaymentSubmissionConflict();
  return lockedBookings;
}
