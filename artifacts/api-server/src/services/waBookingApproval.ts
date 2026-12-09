import { randomBytes } from "node:crypto";
import {
  db, auditLogsTable, bookingCancellationsTable, bookingHistoryTable,
  bookingsTable, paymentsTable, waActionTokensTable,
} from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { evaluateBookingCancellation } from "../lib/bookingCancellationPolicy";

export class WaBookingApprovalError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
    this.name = "WaBookingApprovalError";
  }
}

type ApprovalTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type ApprovalDecision = "approved" | "rejected";

function unavailable(code = "WA_BOOKING_APPROVAL_STALE"): never {
  throw new WaBookingApprovalError(409, code,
    "Booking sudah berubah atau memasuki proses pembayaran. Link persetujuan ini tidak dapat dipakai lagi; periksa detail booking di Admin.");
}

/**
 * Lock the capability before the booking. Competing requests for this token
 * serialize, and different tokens for the same booking serialize on its row.
 * No payment row is updated here. A pending receipt already blocks BOTH
 * decisions, so payment confirmation cannot be bypassed by the approval link.
 */
async function loadEligibleApproval(tx: ApprovalTx, token: string, decision?: ApprovalDecision) {
  const [tokenRow] = await tx.select().from(waActionTokensTable)
    .where(eq(waActionTokensTable.token, token)).limit(1).for("update");
  if (!tokenRow) throw new WaBookingApprovalError(404, "WA_APPROVAL_TOKEN_INVALID", "Link tidak valid");
  if (tokenRow.action !== "approve_booking") {
    throw new WaBookingApprovalError(400, "WA_APPROVAL_ACTION_INVALID", "Link tidak valid untuk aksi ini");
  }
  if (tokenRow.usedAt) {
    throw new WaBookingApprovalError(409, "WA_APPROVAL_TOKEN_USED", "Link ini sudah digunakan");
  }

  const [booking] = await tx.select().from(bookingsTable)
    .where(eq(bookingsTable.id, tokenRow.bookingId)).limit(1).for("update");
  if (!booking) throw new WaBookingApprovalError(404, "WA_APPROVAL_BOOKING_NOT_FOUND", "Booking tidak ditemukan");

  // Evaluate expiry AFTER waiting for both locks, not from an earlier read.
  const now = new Date();
  if (tokenRow.expiresAt && tokenRow.expiresAt.getTime() <= now.getTime()) {
    throw new WaBookingApprovalError(410, "WA_APPROVAL_TOKEN_EXPIRED", "Link sudah kedaluwarsa");
  }
  if (!["waiting_admin_approval", "pending_payment"].includes(booking.status) ||
      booking.approvedAt || booking.approvedByAdminPhone || booking.paidAt ||
      booking.isDpPaid || booking.checkedInAt || booking.completedAt ||
      (booking.paymentDeadline && booking.paymentDeadline.getTime() <= now.getTime())) unavailable();

  // A single-booking capability must not decide a group, membership or invoice
  // workflow. Those scopes keep their existing authenticated Admin handlers.
  if (booking.groupRef || booking.membershipId != null || booking.membershipPaymentId != null ||
      booking.companyInvoiceId != null || booking.payerType === "company") {
    unavailable("WA_BOOKING_APPROVAL_ADMIN_REQUIRED");
  }
  const payments = await tx.select({ status: paymentsTable.status })
    .from(paymentsTable).where(eq(paymentsTable.bookingId, booking.id));
  const links = await tx.execute(sql`SELECT
    EXISTS (SELECT 1 FROM sport_center.company_invoice_items i
      WHERE i.booking_id=${booking.id}) AS has_invoice,
    EXISTS (SELECT 1 FROM sport_center.booking_refund_requests r
      JOIN sport_center.booking_refund_scope s ON s.request_id=r.id
      WHERE s.booking_id=${booking.id} AND r.status='pending') AS has_pending_refund`);
  const financialLinks = links.rows[0] as { has_invoice: boolean; has_pending_refund: boolean };
  const cancellation = evaluateBookingCancellation({
    bookingStatuses: [booking.status],
    paymentStatuses: payments.map(payment => String(payment.status)),
    membershipPaymentStatuses: [],
    invoiceNumbers: financialLinks.has_invoice ? ["linked invoice"] : [],
    hasCheckIn: Boolean(booking.checkedInAt),
  });
  if (!cancellation.allowed || financialLinks.has_pending_refund ||
      payments.some(payment => !["rejected", "cancelled"].includes(String(payment.status)))) {
    unavailable();
  }

  // An untouched pending Gym reservation does not prevent ordinary approval.
  // Rejection of an allocated identity must use canonical Admin cancellation,
  // which releases an eligible unpaid reservation and checks device ownership.
  const access = await tx.execute(sql`SELECT
    EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access a
      WHERE a.booking_id=${booking.id}) AS has_access,
    EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access a
      WHERE a.booking_id=${booking.id}
        AND (a.payment_id IS NOT NULL OR a.confirmed_at IS NOT NULL OR a.activated_at IS NOT NULL
          OR a.access_state='active')) AS has_used_access,
    EXISTS (SELECT 1 FROM sport_center.gym_vis_card_reservations r
      WHERE r.booking_id=${booking.id}) AS has_vis`);
  const accessLinks = access.rows[0] as { has_access: boolean; has_used_access: boolean; has_vis: boolean };
  if (accessLinks.has_used_access) unavailable();
  if (decision === "rejected" && (accessLinks.has_access || accessLinks.has_vis)) {
    throw new WaBookingApprovalError(409, "WA_BOOKING_APPROVAL_ADMIN_REQUIRED",
      "Booking memiliki reservasi akses Gym. Batalkan melalui detail booking di Admin agar reservasi PIN/kartu dan pembayaran diperiksa bersama.");
  }
  return { tokenRow, booking, now, canReject: !accessLinks.has_access && !accessLinks.has_vis };
}

export async function readWaBookingApproval(token: string) {
  return db.transaction(tx => loadEligibleApproval(tx, token));
}

/**
 * Consume the token, decide the booking, record mandatory history/audit and
 * create the next payment-proof capability in ONE transaction. Notifications
 * are sent by the route only after this transaction commits.
 */
export async function decideWaBookingApproval(input: {
  token: string;
  status: ApprovalDecision;
  note?: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  const note = String(input.note ?? "").trim();
  if (note.length > 2000 || (input.status === "rejected" && !note)) {
    throw new WaBookingApprovalError(400, "WA_APPROVAL_NOTE_REQUIRED",
      input.status === "rejected" && !note
        ? "Alasan penolakan wajib diisi."
        : "Catatan maksimal 2.000 karakter.");
  }

  return db.transaction(async tx => {
    const { tokenRow, booking, now } = await loadEligibleApproval(tx, input.token, input.status);
    const nextStatus = input.status === "approved" ? "pending_payment" : "cancelled";
    const [consumed] = await tx.update(waActionTokensTable).set({ usedAt: now })
      .where(and(eq(waActionTokensTable.id, tokenRow.id), isNull(waActionTokensTable.usedAt)))
      .returning({ id: waActionTokensTable.id });
    if (!consumed) unavailable("WA_APPROVAL_TOKEN_USED");

    const paymentDeadline = booking.paymentDeadline ?? new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const [updated] = await tx.update(bookingsTable).set(input.status === "approved" ? {
      status: nextStatus,
      approvedByAdminPhone: "wa-link",
      approvedAt: now,
      paymentDeadline,
      updatedAt: now,
    } : {
      status: nextStatus,
      rejectedReason: note,
      adminNotes: [String(booking.adminNotes ?? "").trim(), `[PEMBATALAN ${now.toISOString()}] ${note}`]
        .filter(Boolean).join("\n"),
      updatedAt: now,
    }).where(eq(bookingsTable.id, booking.id)).returning();
    if (!updated) unavailable();

    await tx.insert(bookingHistoryTable).values({
      bookingId: booking.id,
      fromStatus: booking.status,
      toStatus: nextStatus,
      changedByName: "admin (WhatsApp approval)",
      note: input.status === "approved"
        ? (note ? `Disetujui. Catatan: ${note}` : "Disetujui via WhatsApp Mini Form")
        : `Ditolak. Alasan: ${note}`,
    });
    if (input.status === "rejected") {
      await tx.insert(bookingCancellationsTable).values({
        bookingId: booking.id,
        cancelledBy: "admin",
        cancelledByUserId: null,
        reason: note,
        refundAmount: "0",
        refundStatus: "none",
      });
    }
    await tx.insert(auditLogsTable).values({
      action: input.status === "approved" ? "WA_APPROVAL_APPROVED" : "WA_APPROVAL_REJECTED",
      entity: "booking",
      entityId: booking.id,
      before: { status: booking.status },
      after: { status: nextStatus, note: note || null, approvalTokenId: tokenRow.id },
      userName: "admin (WhatsApp approval)",
      userRole: "wa_link",
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    });

    let uploadToken: string | null = null;
    if (input.status === "approved") {
      uploadToken = randomBytes(6).toString("base64url");
      await tx.insert(waActionTokensTable).values({
        token: uploadToken,
        bookingId: booking.id,
        action: "upload_proof",
        expiresAt: new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000),
      });
    }
    return { booking: updated, uploadToken };
  });
}
