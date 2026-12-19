import { Router, type Request, type Response } from "express";
import { adminVisAvailableCardsSql, blocksAdminVisReturnSql } from "../services/x904AdminVisCustody";
import { resolveX904NonmemberCard } from "../services/x904NonmemberAccessPolicy";
import { wakeX904CollectedVisAfterHandover } from "../services/x904VisFastWake";
import { autoReserveVisAfterFundsVerified, VisReservationError } from "../services/x904GymVisitorCardReservations";
import { normalizeX904VisitorName } from "../services/x904VisitorName";
import { getConfirmedGymAccessOutcome } from "../services/x904PaidGymAccessOutcome";
import { db, auditLogsTable, bookingsTable, bookingCancellationsTable, facilitiesTable, blockedSchedulesTable, paymentsTable, membershipPaymentsTable, paymentAllocationsTable, promosTable, discountSettingsTable, apMembersTable, bookingHistoryTable, usersTable, verificationLogsTable, companyUsersTable, bookingGroupsTable, settingsTable, waActionTokensTable, waNotifLogsTable, paylabsSettingsTable, bankMutationsTable, companyInvoicesTable, companyInvoiceItemsTable } from "@workspace/db";
import { eq, and, sql, or, ilike, desc, inArray, gte } from "drizzle-orm";
import { adminMiddleware, authMiddleware, verifyToken } from "../lib/auth";
import { DEV_DATE_CORRECTION_QA, devDateCorrectionQaEnabled, isDevDateCorrectionQaBooking, isDevDateCorrectionQaBody } from "../lib/devStagingSafety";
import { isSessionCurrent } from "../lib/roleAuthorization";
import { broadcastAvailabilityChange } from "../lib/supabase";
import { checkSlotAvailable, closeTimeToMinutes, getEffectiveCloseTime } from "../lib/availability";
import { checkInBooking, completeBooking, hasBookingSessionEnded } from "../lib/bookingLifecycle";
import { calculateEventDiscount } from "../lib/bookingPricing";

import {
  notifyBookingCreated,
  notifyBookingCancelled,
  notifyCompanyBookingCreated,
  notifyDpPaid,
  notifyWaAdminNewBooking,
  notifyRecurringBookingGroupCreated,
  notifyAdminBookingApprovalRequest,
  notifyPaymentProofUploaded,
  notifyAdminBookingReport,
} from "../lib/notifications";
import { sendRekapPemakaianToAdmin } from "../lib/rekapPemakaian";
import { createWaToken } from "../lib/waTokens";
import { bookingStatusUrl, bookingInvoiceUrl, createBookingTicket } from "../lib/bookingTicket";
import { hasBookingReadCredential, requireBookingReadAccess, requireBookingActorAccess, authorizedBookingReadTicket, requireGroupInvoiceReadAccess } from "../lib/bookingReadAccess";

import { logAudit, getClientInfo, getUserFromReq } from "../lib/auditLog";
import { logger } from "../lib/logger";
import { syncBookingToBizportal, syncStatusToBizportal, deleteBookingFromBizportal } from "../lib/bizportalSync";
import { getBaseUrl } from "../lib/appUrl";
import { calculateBookingWithholdingTax, calculateWithholdingTax, calculateInclusiveInvoiceTax, recordTaxTransaction, resolveCustomerTax, resolveWithholdingTax, reverseTaxTransaction } from "../lib/tax";
import { additionalChargesTotal, normalizeAdditionalCharges } from "../lib/additionalCharges";
import { issueCorporateReceiptNumber, isCorporateReceiptFullyPaid } from "../lib/corporateReceiptNumber";
import { corporateGroupChargeBlocker } from "../lib/corporateGroupChargeEligibility";
import { reverseJournalEntry, reversePublicAccountingEntry } from "../lib/accounting";
import { generateBookingOrderNumber } from "../lib/orderNumber";
import { syncBookingGroupTotal } from "../lib/groupTotals";
import { hasAdminCartOverlap, adminCartLockKeys } from "../lib/adminMultiFacilityCart";
import { evaluateBookingCancellation } from "../lib/bookingCancellationPolicy";
import {
  FINAL_BANK_MATCH_STATUSES,
  getReconciledPaymentIds,
  isPaymentSettled,
  isPaymentSettledAndMatched,
} from "../lib/paymentReconciliationEligibility";

const INACTIVE_STATUSES = ["cancelled", "expired", "rejected", "refunded"];
const AP_MULTIGUNA_HOURLY_PRICE = 300000;

// An uploaded proof or a legacy paid badge is not a verified settlement.
// Company invoices have one canonical receipt at invoice level, not one payment per booking.
function isCompanyInvoicePaymentConfirmed(invoice: {
  status?: string | null;
  legacyStatus?: string | null;
  paidAt?: Date | string | null;
  netAmount?: string | number | null;
  grandTotal?: string | number | null;
  totalAmount?: string | number | null;
  paidAmount?: string | number | null;
  remainingAmount?: string | number | null;
} | null | undefined): boolean {
  if (!invoice || invoice.status !== "paid" || invoice.legacyStatus !== "paid" || !invoice.paidAt) return false;
  const due = Number(invoice.netAmount ?? invoice.grandTotal ?? invoice.totalAmount ?? 0);
  const paid = Number(invoice.paidAmount ?? 0);
  const remaining = Number(invoice.remainingAmount ?? due - paid);
  return Number.isFinite(due) && due > 0 && paid >= due - 0.005 && remaining <= 0.005;
}

function taxSnapshotFields(taxCalc: Awaited<ReturnType<typeof resolveCustomerTax>>) {
  return {
    ppnRate: taxCalc.taxRate > 0 ? String(taxCalc.taxRate) : null,
    dpp: String(taxCalc.dpp),
    ppnAmount: String(taxCalc.taxAmount),
    grandTotal: String(taxCalc.grandTotal),
    ppnTreatment: taxCalc.ppnTreatment,
    ppnCollectedByCustomer: taxCalc.ppnCollectedByCustomer,
  };
}

const PAYLABS_METHOD_LABELS: Record<string, string> = {
  qris: "Paylabs - QRIS",
  bri: "Paylabs - BRI Virtual Account",
  bca: "Paylabs - BCA Virtual Account",
  bni: "Paylabs - BNI VA",
  mandiri: "Paylabs - Mandiri VA",
  permata: "Paylabs - Permata VA",
  cimb: "Paylabs - CIMB VA",
  btn: "Paylabs - BTN VA",
  danamon: "Paylabs - Danamon VA",
  maybank: "Paylabs - Maybank VA",
  bsi: "Paylabs - BSI VA",
  muamalat: "Paylabs - Muamalat Virtual Account",
  sinarmas: "Paylabs - Sinarmas VA",
  ina: "Paylabs - INA VA",
};

function resolvePaylabsDisplayLabel(
  rawMethod: unknown,
  configuredMethods: Array<{ id?: unknown; name?: unknown }>,
): string | undefined {
  const code = String(rawMethod ?? "").trim().toLowerCase();
  if (!code) return undefined;
  const configured = configuredMethods.find(
    (method) =>
      String(method.id ?? "").trim().toLowerCase() === code &&
      typeof method.name === "string" &&
      method.name.trim(),
  );
  return configured?.name?.toString().trim() || PAYLABS_METHOD_LABELS[code];
}

// Helper: kirim rekap hanya jika tanggal booking = hari ini (WIB)
function todayWIB(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
}
function triggerRekapIfToday(bookingDate: string): void {
  if (bookingDate === todayWIB()) {
    sendRekapPemakaianToAdmin(bookingDate).catch((err) =>
      logger.error({ err }, "[REKAP] Gagal kirim rekap pemakaian (bookings)"),
    );
  }
}

const router = Router();

function isMultigunaFacility(facility: { name?: string | null; category?: string | null }): boolean {
  const normalized = `${facility.name ?? ""} ${facility.category ?? ""}`
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return normalized.includes("multiguna");
}

function isCustomPriceFacility(facility: { name?: string | null }): boolean {
  return /konsumsi/i.test(facility.name ?? "");
}

function isGymFacility(facility: {
  name?: string | null;
  category?: string | null;
  bookingMode?: string | null;
}): boolean {
  return (
    facility.bookingMode === "walk_in" ||
    /gym|fitness/i.test(facility.name ?? "") ||
    /gym|fitness/i.test(facility.category ?? "")
  );
}

function getApDiscount(basePrice: number, setting: {
  discountPercentage?: number | null;
  discountAmount?: number | null;
}, isMultiguna: boolean, durationHours: number): { amount: number; percentage: number; finalPrice: number } {
  if (isMultiguna) {
    const finalPrice = Math.min(basePrice, AP_MULTIGUNA_HOURLY_PRICE * durationHours);
    const amount = Math.max(0, basePrice - finalPrice);
    return {
      amount,
      finalPrice,
      percentage: basePrice > 0 ? Number(((amount / basePrice) * 100).toFixed(2)) : 0,
    };
  }

  const fixedAmount = Number(setting.discountAmount ?? 0);
  const percentage = Number(setting.discountPercentage ?? 0);
  const amount = fixedAmount > 0
    ? Math.min(Math.round(fixedAmount), Math.max(0, basePrice))
    : Math.min(Math.round((basePrice * percentage) / 100), Math.max(0, basePrice));
  return {
    amount,
    finalPrice: Math.max(0, basePrice - amount),
    percentage: basePrice > 0 ? Number(((amount / basePrice) * 100).toFixed(2)) : 0,
  };
}

// ─── POST /bookings/track-payer-selection — log when customer toggles payer type ──
router.post("/bookings/track-payer-selection", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) { res.status(401).json({ error: "Unauthorized" }); return; }
    const payload = verifyToken(authHeader.slice(7));
    if (!payload?.userId) { res.status(401).json({ error: "Unauthorized" }); return; }
    const { selection } = req.body; // 'personal' | 'corporate'
    if (!["personal", "corporate"].includes(String(selection))) { res.status(400).json({ error: "Invalid selection" }); return; }
    logAudit({
      userId: payload.userId,
      userName: (payload as any).name ?? null,
      userRole: payload.role ?? null,
      action: selection === "corporate" ? "CUSTOMER_SELECTED_CORPORATE" : "CUSTOMER_SELECTED_PERSONAL",
      entity: "booking_form",
      ...getClientInfo(req),
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

function addHours(time: string, hours: number): string {
  const [h, m] = time.split(":").map(Number);
  const totalMinutes = h * 60 + (m || 0) + hours * 60;
  const endH = Math.floor(totalMinutes / 60) % 24;
  const endM = totalMinutes % 60;
  return `${endH.toString().padStart(2, "0")}:${endM.toString().padStart(2, "0")}`;
}

async function getBookingWithPayment(id: number) {
  const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
  if (!booking) return null;
  const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, booking.facilityId)).limit(1);
  const groupBookingIds = booking.groupRef
    ? (await db.select({ id: bookingsTable.id }).from(bookingsTable)
        .where(eq(bookingsTable.groupRef, booking.groupRef))).map((row) => row.id)
    : [id];
  const allPayments = await db.select().from(paymentsTable)
    .where(inArray(paymentsTable.bookingId, groupBookingIds));

  const qrisEmailDetectionByPaymentId = new Map<number, {
    status: string;
    transactionAt: string | null;
    confidence: "high" | "low";
  }>();
  const detailPaymentIds = allPayments.map((item) => item.id);
  const qrisProdBannerEnabled =
    process.env.NODE_ENV === "production"
    && String(process.env.QRIS_GMAIL_PROD_BANNER_ENABLED ?? "").trim().toLowerCase() === "true";
  const qrisDetectionEnabled = process.env.NODE_ENV !== "production" || qrisProdBannerEnabled;
  const qrisDetectionTable = process.env.NODE_ENV === "production"
    ? "sport_center.qris_email_transactions"
    : "sport_center.qris_email_transactions_dev";
  const qrisDetectionStatuses = process.env.NODE_ENV === "production"
    ? sql.raw("'reference_match_review'")
    : sql.raw("'reference_match_review','ambiguous','review_required'");

  if (qrisDetectionEnabled && detailPaymentIds.length > 0) {
    try {
      const detectionResult = await db.execute(sql`
        SELECT DISTINCT ON (payment_id)
          payment_id,
          match_status,
          transaction_at
        FROM (
          SELECT
            UNNEST(candidate_payment_ids) AS payment_id,
            match_status,
            transaction_at,
            id
          FROM ${sql.raw(qrisDetectionTable)}
          WHERE candidate_payment_ids && ARRAY[${sql.join(detailPaymentIds.map((paymentId) => sql`${paymentId}`), sql`, `)}]::integer[]
            AND match_status IN (${qrisDetectionStatuses})
        ) qris_email_candidates
        ORDER BY payment_id, id DESC
      `);
      const rows = ((detectionResult as any).rows ?? detectionResult) as Array<{
        payment_id: unknown;
        match_status: unknown;
        transaction_at: unknown;
      }>;
      for (const row of rows) {
        const paymentId = Number(row.payment_id);
        if (!Number.isInteger(paymentId)) continue;
        const status = String(row.match_status ?? "");
        qrisEmailDetectionByPaymentId.set(paymentId, {
          status,
          transactionAt: row.transaction_at == null ? null : new Date(String(row.transaction_at)).toISOString(),
          confidence: status === "reference_match_review" ? "high" : "low",
        });
      }
    } catch {
      // Detection enrichment is optional. If the table is absent or disabled, booking
      // detail must continue to work exactly as before.
    }
  }
  // A booking can retain historical payment rows. Always resolve the
  // canonical display payment from the newest row first so an administrative
  // payment-date correction is not hidden by an older confirmed payment.
  const paymentsNewestFirst = [...allPayments].sort((a, b) => b.id - a.id);
  const [companyInvoiceItem] = await db.select({
    invoiceId: companyInvoiceItemsTable.invoiceId,
    totalAmount: companyInvoiceItemsTable.totalAmount,
  }).from(companyInvoiceItemsTable)
    .where(eq(companyInvoiceItemsTable.bookingId, id))
    .limit(1);
  const companyInvoiceId = booking.companyInvoiceId ?? companyInvoiceItem?.invoiceId;
  const [companyInvoice] = companyInvoiceId
    ? await db.select({
        id: companyInvoicesTable.id,
        status: companyInvoicesTable.status,
        legacyStatus: companyInvoicesTable.legacyStatus,
        grandTotal: companyInvoicesTable.grandTotal,
        totalAmount: companyInvoicesTable.totalAmount,
        netAmount: companyInvoicesTable.netAmount,
        paidAmount: companyInvoicesTable.paidAmount,
        remainingAmount: companyInvoicesTable.remainingAmount,
        paymentMethod: companyInvoicesTable.paymentMethod,
        paymentProofUrl: companyInvoicesTable.paymentProofUrl,
        paidAt: companyInvoicesTable.paidAt,
      }).from(companyInvoicesTable)
        .where(eq(companyInvoicesTable.id, companyInvoiceId))
        .limit(1)
    : [];
  const companyInvoicePayment = companyInvoice && isCompanyInvoicePaymentConfirmed(companyInvoice)
    ? {
        id: -companyInvoice.id,
        bookingId: booking.id,
        amount: Number(companyInvoice.netAmount ?? companyInvoice.grandTotal ?? companyInvoice.totalAmount ?? booking.totalPrice),
        proofUrl: companyInvoice.paymentProofUrl,
        paymentMethod: companyInvoice.paymentMethod,
        paymentProvider: "unknown",
        status: "confirmed",
        paidAt: companyInvoice.paidAt,
        confirmedAt: companyInvoice.paidAt,
        createdAt: companyInvoice.paidAt,
        isCompanyInvoicePayment: true,
      }
    : null;
  const payment =
    paymentsNewestFirst.find((p) => p.status === "pending" || p.status === "confirmed") ??
    paymentsNewestFirst[0] ??
    companyInvoicePayment;
  const allocations = booking.groupRef
    ? await db.select().from(paymentAllocationsTable)
      .where(inArray(paymentAllocationsTable.bookingId, groupBookingIds))
    : [];

  const bookingWithholding = calculateBookingWithholdingTax(booking);

  // Jika booking bagian dari grup recurring, ambil info grup
  let groupInfo: {
    groupTotalPayment: number;
    groupNetTotalPayment: number;
    groupDpp: number;
    groupPpnAmount: number;
    groupPphRate: number;
    groupPphAmount: number;
    groupSessionCount: number;
    groupRef: string;
    additionalCharges: ReturnType<typeof normalizeAdditionalCharges>;
  } | null = null;
  if (booking.groupRef) {
    const [group] = await db.select().from(bookingGroupsTable)
      .where(eq(bookingGroupsTable.groupRef, booking.groupRef)).limit(1);
    const groupBookings = await db.select({
      id: bookingsTable.id,
      additionalCharges: bookingsTable.additionalCharges,
      totalPrice: bookingsTable.totalPrice,
      dpp: bookingsTable.dpp,
      ppnAmount: bookingsTable.ppnAmount,
      grandTotal: bookingsTable.grandTotal,
      ppnTreatment: bookingsTable.ppnTreatment,
      ppnCollectedByCustomer: bookingsTable.ppnCollectedByCustomer,
       companyCustomerId: bookingsTable.companyCustomerId,
      pphRate: bookingsTable.pphRate,
      pphAmount: bookingsTable.pphAmount,
      netAmount: bookingsTable.netAmount,
    })
      .from(bookingsTable).where(eq(bookingsTable.groupRef, booking.groupRef));
    if (group) {
      const groupCharges = groupBookings
        .map((row) => normalizeAdditionalCharges(row.additionalCharges))
        .find((charges) => charges.length > 0) ?? [];
      // totalPrice is the canonical PPN-inclusive selling price. Do not trust
      // legacy group.totalPayment / group.dpp snapshots here: older rows could
      // store PPN additively (grandTotal = totalPrice + ppnAmount), which made
      // a Rp2.000.000 group appear as Rp2.220.000.
      const groupGross = Math.max(
        0,
        Math.round(
          group.totalPaymentOverride != null
            ? Number(group.totalPaymentOverride)
            : groupBookings.reduce(
                (sum, row) => sum + Number(row.totalPrice ?? row.grandTotal ?? 0),
                0,
              ),
        ),
      );
      const storedGroupPpn = Math.max(0, Number(group.ppnAmount ?? 0));
      const groupHasPpn =
        storedGroupPpn > 0 ||
        group.ppnTreatment === "inclusive" ||
        groupBookings.some((row) => Number(row.ppnAmount ?? 0) > 0 || row.ppnTreatment === "inclusive");
      // Tax is calculated once from the aggregate group amount. This avoids
      // both additive legacy tax and per-session rounding drift.
      const groupDpp = groupHasPpn ? Math.round(groupGross / 1.11) : groupGross;
      const storedGroupPph = Math.max(0, Number(group.pphAmount ?? 0));
      const groupPphRate = Math.max(
        0,
        Number(group.pphRate ?? 0) || bookingWithholding.rate || (storedGroupPph > 0 ? 10 : 0),
      );
      const groupPphEnabled =
        booking.companyCustomerId != null &&
        (groupPphRate > 0 || storedGroupPph > 0 || bookingWithholding.enabled);
      const groupWithholding = calculateWithholdingTax(
        groupGross,
        groupDpp,
        groupPphEnabled,
        groupPphRate || 10,
      );
      groupInfo = {
        groupRef: booking.groupRef,
        groupTotalPayment: groupGross,
        // Always derive the group net from the aggregate gross. The stored
        // net_payment can be a legacy per-session sum and must not override
        // the invoice-level withholding calculation.
        groupNetTotalPayment: groupWithholding.netAmount,
        groupDpp,
        groupPpnAmount: groupHasPpn ? Math.max(0, groupGross - groupDpp) : 0,
        groupPphRate: groupWithholding.rate,
        groupPphAmount: groupWithholding.amount,
        groupSessionCount: groupBookings.length,
        additionalCharges: groupCharges,
      };
    }
  }

  const payableTotal = groupInfo?.groupNetTotalPayment ?? bookingWithholding.netAmount;

  // idCardNumber adalah PII — jangan ekspos di endpoint publik (customer invoice).
  const { idCardNumber: _redacted, ...rest } = booking;
  return {
    ...rest,
    idCardNumber: null,
    additionalCharges: normalizeAdditionalCharges(booking.additionalCharges),
    totalPrice: Number(booking.totalPrice),
    discountAmount: Number(booking.discountAmount),
    basePrice: booking.basePrice == null ? null : Number(booking.basePrice),
    apDiscountAmount: Number(booking.apDiscountAmount),
    facilityName: facility?.name ?? "",
    facilityCategory: facility?.category ?? "",
    facilityPricePerHour: facility ? Number(facility.pricePerHour) : null,
    facilityCloseTime: facility?.closeTime ?? null,
    ppnRate: booking.ppnRate == null ? null : Number(booking.ppnRate),
    dpp: booking.dpp == null ? null : Number(booking.dpp),
    ppnAmount: booking.ppnAmount == null ? null : Number(booking.ppnAmount),
    grandTotal: booking.grandTotal == null ? null : Number(booking.grandTotal),
    pphRate: bookingWithholding.enabled ? bookingWithholding.rate : null,
    pphAmount: bookingWithholding.enabled ? bookingWithholding.amount : null,
    netAmount: bookingWithholding.netAmount,
    downPayment: Number(booking.downPayment ?? 0),
    isDpPaid: booking.isDpPaid ?? false,
    payment: payment ? {
      ...payment,
      amount: Number(payment.amount),
      qrisEmailDetection: payment.id > 0 ? qrisEmailDetectionByPaymentId.get(payment.id) ?? null : null,
    } : null,
    payments: allPayments.map((p) => ({
      ...p,
      amount: Number(p.amount),
      qrisEmailDetection: qrisEmailDetectionByPaymentId.get(p.id) ?? null,
    })),
    paymentAllocations: allocations.map((allocation) => ({
      ...allocation,
      amount: Number(allocation.amount),
    })),
    remainingAmount: (() => {
      const total = payableTotal;

      const confirmedDp = allPayments
        .filter((p) => p.paymentType === "dp" && p.status === "confirmed")
        .reduce((s, p) => s + Number(p.amount), 0);
      const dpAmt = Number(booking.downPayment ?? 0);
      return Math.max(0, total - (confirmedDp > 0 ? confirmedDp : dpAmt));
    })(),
    groupInfo,
    companyInvoiceStatus: companyInvoice?.status ?? null,
    companyInvoicePaymentProofUrl: companyInvoice?.paymentProofUrl ?? null,
    companyInvoicePaymentConfirmed: isCompanyInvoicePaymentConfirmed(companyInvoice),
  };
}

router.get("/bookings", adminMiddleware, async (req, res) => {
  try {
    const startedAt = Date.now();
    const {
      status,
      date,
      facilityId,
      customerId,
      customerPhone,
      page,
      pageSize,
      search,
      settlement,
      groupFilter,
      billingFilter,
      paymentFilter,
      dateFrom,
      dateTo,
      paidDateFrom,
      paidDateTo,
    } = req.query;
    const paginationRequested = page != null || pageSize != null;
    const conditions = [];

    // Preserve the legacy exact-status API contract for existing consumers.
    // The paginated admin screen applies its compound status semantics after
    // enrichment so "Selesai" can still include confirmed + completed, etc.
    if (status && !paginationRequested) {
      conditions.push(eq(bookingsTable.status, String(status) as any));
    }
    if (date) conditions.push(eq(bookingsTable.bookingDate, String(date)));
    if (paginationRequested && dateFrom) {
      conditions.push(gte(bookingsTable.bookingDate, String(dateFrom)));
    }
    if (paginationRequested && dateTo) {
      conditions.push(sql`${bookingsTable.bookingDate} <= ${String(dateTo)}`);
    }
    // Payment date is separate from the booking session date. Filter in SQL
    // before list enrichment, group aggregation, summary totals, and pagination.
    if (paginationRequested && (paidDateFrom || paidDateTo)) {
      const from = paidDateFrom ? String(paidDateFrom) : null;
      const to = paidDateTo ? String(paidDateTo) : null;
      const isoDate = /^\d{4}-\d{2}-\d{2}$/;
      if ((from && !isoDate.test(from)) || (to && !isoDate.test(to)) || (from && to && from > to)) {
        res.status(400).json({ error: "Rentang tanggal pembayaran tidak valid" });
        return;
      }
      // Use Jakarta calendar dates, not UTC date truncation.
      // Require confirmed payments, rather than treating an uploaded proof as paid.
      const paymentTimestamp = sql`(COALESCE(pd.paid_at, pd.confirmed_at) AT TIME ZONE 'Asia/Jakarta')::date`;
      const invoiceTimestamp = sql`(ci.paid_at AT TIME ZONE 'Asia/Jakarta')::date`;
      const membershipTimestamp = sql`(COALESCE(mp.payment_date::timestamp, mp.confirmed_at AT TIME ZONE 'Asia/Jakarta'))::date`;
      const dateWithinRange = (value: ReturnType<typeof sql>) => sql`
        (${from ? sql`${value} >= ${from}::date` : sql`TRUE`}
         AND ${to ? sql`${value} <= ${to}::date` : sql`TRUE`})
      `;
      conditions.push(sql`(
        EXISTS (
          SELECT 1 FROM sport_center.sport_payments pd
          WHERE pd.status = 'confirmed'
            AND (
              pd.booking_id = ${bookingsTable.id}
              OR (${bookingsTable.groupRef} IS NOT NULL AND pd.booking_id IN (
                SELECT sbg.id FROM sport_center.sport_bookings sbg
                WHERE sbg.group_ref = ${bookingsTable.groupRef}
              ))
            )
            AND ${dateWithinRange(paymentTimestamp)}
        )
        OR EXISTS (
          SELECT 1 FROM sport_center.company_invoices ci
          WHERE ci.status = 'paid' AND ci.paid_at IS NOT NULL
            AND (
              ci.id = ${bookingsTable.companyInvoiceId}
              OR EXISTS (
                SELECT 1 FROM sport_center.company_invoice_items cii
                WHERE cii.invoice_id = ci.id AND cii.booking_id = ${bookingsTable.id}
              )
            )
            AND ${dateWithinRange(invoiceTimestamp)}
        )
        OR EXISTS (
          SELECT 1 FROM sport_center.sport_membership_payments mp
          WHERE mp.id = ${bookingsTable.membershipPaymentId}
            AND mp.status = 'confirmed'
            -- A confirmed canonical mirror is the same receipt, not an
            -- additional payment on the legacy membership date. The fallback
            -- is only for memberships without a dated confirmed mirror.
            AND NOT EXISTS (
              SELECT 1 FROM sport_center.sport_payments membership_mirror
              WHERE membership_mirror.source_membership_payment_id = mp.id
                AND membership_mirror.booking_id = ${bookingsTable.id}
                AND membership_mirror.status = 'confirmed'
                AND COALESCE(membership_mirror.paid_at, membership_mirror.confirmed_at) IS NOT NULL
            )
            AND ${dateWithinRange(membershipTimestamp)}
        )
      )`);
    }
    if (facilityId) conditions.push(eq(bookingsTable.facilityId, Number(facilityId)));
    if (customerId) conditions.push(eq(bookingsTable.customerId, Number(customerId)));
    if (customerPhone) conditions.push(eq(bookingsTable.customerPhone, String(customerPhone)));

    const bookings = conditions.length > 0
      ? await db
          .select()
          .from(bookingsTable)
          .where(and(...conditions))
          .orderBy(desc(bookingsTable.createdAt))
      : await db
          .select()
          .from(bookingsTable)
          .orderBy(desc(bookingsTable.createdAt));

    const facilityIds = [...new Set(bookings.map((b) => b.facilityId))];
    const bookingIds = bookings.map((b) => b.id);
    const directCompanyInvoiceIds = [
      ...new Set(
        bookings
          .map((b) => b.companyInvoiceId)
          .filter((id): id is number => id != null),
      ),
    ];
    // These two lookups are independent and used by every row, so avoid
    // paying two sequential database round trips on the critical load path.
    const [facilities, companyInvoiceItems] = await Promise.all([
      facilityIds.length > 0
        ? db
            .select({ id: facilitiesTable.id, name: facilitiesTable.name, category: facilitiesTable.category })
            .from(facilitiesTable)
            .where(inArray(facilitiesTable.id, facilityIds))
        : Promise.resolve([]),
      bookingIds.length > 0
        ? db
            .select({
              bookingId: companyInvoiceItemsTable.bookingId,
              invoiceId: companyInvoiceItemsTable.invoiceId,
              totalAmount: companyInvoiceItemsTable.totalAmount,
            })
            .from(companyInvoiceItemsTable)
            .where(inArray(companyInvoiceItemsTable.bookingId, bookingIds))
            .catch((err) => {
              req.log.warn({ err }, "Company invoice item lookup skipped for booking list");
              return [];
            })
        : Promise.resolve([]),
    ]);
    const facilityById = new Map(facilities.map((facility) => [facility.id, facility]));
    const invoiceIdByBookingId = new Map<number, number>();
    const invoiceItemByBookingId = new Map<number, (typeof companyInvoiceItems)[number]>();
    for (const item of companyInvoiceItems) {
      if (item.bookingId == null || item.invoiceId == null) continue;
      if (!invoiceIdByBookingId.has(item.bookingId)) {
        invoiceIdByBookingId.set(item.bookingId, item.invoiceId);
        invoiceItemByBookingId.set(item.bookingId, item);
      }
    }
    const companyInvoiceIds = [
      ...new Set([
        ...directCompanyInvoiceIds,
        ...invoiceIdByBookingId.values(),
      ]),
    ];
    const companyInvoices = companyInvoiceIds.length > 0
      ? await db.select({
          id: companyInvoicesTable.id,
          invoiceNumber: companyInvoicesTable.invoiceNumber,
          status: companyInvoicesTable.status,
          legacyStatus: companyInvoicesTable.legacyStatus,
          grandTotal: companyInvoicesTable.grandTotal,
          totalAmount: companyInvoicesTable.totalAmount,
          pphAmount: companyInvoicesTable.pphAmount,
          netAmount: companyInvoicesTable.netAmount,
          paidAmount: companyInvoicesTable.paidAmount,
          remainingAmount: companyInvoicesTable.remainingAmount,
          paymentMethod: companyInvoicesTable.paymentMethod,
          paymentProofUrl: companyInvoicesTable.paymentProofUrl,
          paidAt: companyInvoicesTable.paidAt,
        }).from(companyInvoicesTable)
          .where(inArray(companyInvoicesTable.id, companyInvoiceIds))
          .catch((err) => {
            req.log.warn({ err }, "Company invoice lookup skipped for booking list");
            return [];
          })
      : [];
    const companyInvoiceById = new Map(companyInvoices.map((invoice) => [invoice.id, invoice]));
    const groupRefs = [
      ...new Set(
        bookings
          .map((b) => b.groupRef)
          .filter((groupRef): groupRef is string => Boolean(groupRef)),
      ),
    ];
    const groupChargeRowsPromise = groupRefs.length > 0
      ? db
          .select({
            groupRef: bookingsTable.groupRef,
            additionalCharges: bookingsTable.additionalCharges,
          })
          .from(bookingsTable)
          .where(inArray(bookingsTable.groupRef, groupRefs))
          .catch((err) => {
            req.log.warn({ err }, "Group charge lookup skipped for booking list");
            return [];
          })
      : Promise.resolve([] as Array<{
          groupRef: string | null;
          additionalCharges: typeof bookingsTable.$inferSelect.additionalCharges;
        }>);
    // Fetch every booking in each referenced group, not only rows surviving
    // the date/facility filter. Group payment obligations span all sessions.
    const fullGroupBookingsPromise = groupRefs.length > 0
      ? db
          .select()
          .from(bookingsTable)
          .where(inArray(bookingsTable.groupRef, groupRefs))
      : Promise.resolve([] as (typeof bookingsTable.$inferSelect)[]);
    const groupsPromise = groupRefs.length > 0
      ? db
          .select()
          .from(bookingGroupsTable)
          .where(inArray(bookingGroupsTable.groupRef, groupRefs))
          .catch((err) => {
            req.log.warn({ err }, "Booking group tax lookup skipped for booking list");
            return [];
          })
      : Promise.resolve([] as (typeof bookingGroupsTable.$inferSelect)[]);
    const [groupChargeRows, groups, fullGroupBookings] = await Promise.all([
      groupChargeRowsPromise,
      groupsPromise,
      fullGroupBookingsPromise,
    ]);
    const paymentLookupBookingIds = [...new Set([
      ...bookingIds,
      ...fullGroupBookings.map((booking) => booking.id),
    ])];
    const allPayments = paymentLookupBookingIds.length > 0
      ? await db
          .select()
          .from(paymentsTable)
          .where(inArray(paymentsTable.bookingId, paymentLookupBookingIds))
      : [];
    const groupAdditionalCharges = new Map<string, ReturnType<typeof normalizeAdditionalCharges>>();
    for (const row of groupChargeRows) {
      if (!row.groupRef || groupAdditionalCharges.has(row.groupRef)) continue;
      const charges = normalizeAdditionalCharges(row.additionalCharges);
      if (charges.length > 0) groupAdditionalCharges.set(row.groupRef, charges);
    }
    const groupTaxByRef = new Map<string, {
      groupTotalPayment: number;
      groupDpp: number;
      groupPpnAmount: number;
      groupPphRate: number;
      groupPphAmount: number;
      groupNetTotalPayment: number;
    }>();
    if (groupRefs.length > 0) {
      const bookingsByGroupRef = new Map<string, typeof fullGroupBookings>();
      for (const booking of fullGroupBookings) {
        if (!booking.groupRef) continue;
        const current = bookingsByGroupRef.get(booking.groupRef) ?? [];
        current.push(booking);
        bookingsByGroupRef.set(booking.groupRef, current);
      }

      for (const group of groups) {
        const groupBookings = bookingsByGroupRef.get(group.groupRef) ?? [];
        const companyBooking = groupBookings.find((booking) => booking.companyCustomerId != null);
        // Keep the admin list aligned with the booking detail resolver.
        // Legacy booking_groups.total_payment / dpp snapshots can be stale after
        // reschedules, price corrections, discounts, or tax migrations. The
        // canonical gross is the explicit override when present, otherwise the
        // current sum of the group's booking rows.
        const groupGross = Math.max(
          0,
          Math.round(
            group.totalPaymentOverride != null
              ? Number(group.totalPaymentOverride)
              : groupBookings.reduce(
                  (sum, booking) =>
                    sum + Number(booking.totalPrice ?? booking.grandTotal ?? 0),
                  0,
                ),
          ),
        );
        const storedGroupPpn = Math.max(0, Number(group.ppnAmount ?? 0));
        const groupHasPpn =
          storedGroupPpn > 0 ||
          group.ppnTreatment === "inclusive" ||
          groupBookings.some(
            (booking) =>
              Number(booking.ppnAmount ?? 0) > 0 ||
              booking.ppnTreatment === "inclusive",
          );
        // Derive DPP from the canonical aggregate gross instead of trusting the
        // legacy group-level DPP snapshot, matching getBookingWithPayment().
        const groupDpp = groupHasPpn ? Math.round(groupGross / 1.11) : groupGross;
        const storedGroupPph = Math.max(0, Number(group.pphAmount ?? 0));
        const bookingPphRate = Math.max(
          0,
          ...groupBookings.map((booking) => Number(booking.pphRate ?? 0) || 0),
        );
        const bookingHasPph = groupBookings.some(
          (booking) => Number(booking.pphAmount ?? 0) > 0 || Number(booking.pphRate ?? 0) > 0,
        );
        const groupPphRate = Math.max(
          0,
          Number(group.pphRate ?? 0) ||
            bookingPphRate ||
            (storedGroupPph > 0 || bookingHasPph ? 10 : 0),
        );
        const groupWithholding = calculateWithholdingTax(
          groupGross,
          groupDpp,
          companyBooking != null && (groupPphRate > 0 || storedGroupPph > 0 || bookingHasPph),
          groupPphRate || 10,
        );
        groupTaxByRef.set(group.groupRef, {
          groupTotalPayment: groupGross,
          groupDpp,
          groupPpnAmount: groupHasPpn ? Math.max(0, groupGross - groupDpp) : 0,
          groupPphRate: groupWithholding.rate,
          groupPphAmount: groupWithholding.amount,
          groupNetTotalPayment: groupWithholding.netAmount,
        });
      }
    }
    const paymentIds = [...new Set(allPayments.map((payment) => payment.id))];
    let reconciledPaymentIds = new Set<number>();
    if (paymentIds.length > 0) {
      try {
        const reconciledMutations = await db
          .select({
            paymentId: bankMutationsTable.matchedPaymentId,
            orderId: bankMutationsTable.matchedOrderId,
          })
          .from(bankMutationsTable)
          .where(and(
            or(
              inArray(bankMutationsTable.matchedPaymentId, paymentIds),
              inArray(bankMutationsTable.matchedOrderId, paymentLookupBookingIds),
            ),
            inArray(bankMutationsTable.status, [...FINAL_BANK_MATCH_STATUSES] as any[]),
          ));
        reconciledPaymentIds = getReconciledPaymentIds(
          allPayments,
          [...bookings, ...fullGroupBookings],
          reconciledMutations,
        );
      } catch (err) {
        // Bank reconciliation is an enrichment for the admin list. Older
        // production databases may not have its tables/columns yet; that
        // must not make the primary booking list unavailable.
        req.log.warn({ err }, "Bank reconciliation lookup skipped for booking list");
      }
    }
    const membershipPaymentIds = [
      ...new Set(
        bookings
          .map((booking) => booking.membershipPaymentId)
          .filter((id): id is number => id != null),
      ),
    ];
    const membershipIds = [
      ...new Set(
        bookings
          .filter(
            (booking) =>
              booking.source === "gym_membership_payment" ||
              booking.source === "gym_membership",
          )
          .map((booking) => booking.membershipId)
          .filter((id): id is number => id != null),
      ),
    ];
    const membershipPayments =
      membershipPaymentIds.length > 0 || membershipIds.length > 0
        ? await db
            .select()
            .from(membershipPaymentsTable)
            .where(
              or(
                ...(membershipPaymentIds.length > 0
                  ? [inArray(membershipPaymentsTable.id, membershipPaymentIds)]
                  : []),
                ...(membershipIds.length > 0
                  ? [inArray(membershipPaymentsTable.membershipId, membershipIds)]
                  : []),
              ),
            )
            .orderBy(desc(membershipPaymentsTable.id))
            .catch((err) => {
              req.log.warn({ err }, "Membership payment lookup skipped for booking list");
              return [];
            })
        : [];
    const membershipPaymentById = new Map(
      membershipPayments.map((payment) => [payment.id, payment]),
    );
    // Read-only grouping metadata. Combined receipt is NOT a normal groupRef
    // and must never trigger group payment/cancel/accounting actions.
    const combinedGymByPaymentId = new Map<number, {
      id: number; amount: number; allocationCount: number; status: string; method: string;
    }>();
    if (membershipPaymentIds.length > 0) {
      try {
        const linked = await db.execute(sql`
          SELECT a.membership_payment_id, r.id receipt_id, r.amount, r.status,
            r.payment_method,
            (SELECT COUNT(*)::int FROM sport_center.gym_combined_receipt_allocations x
             WHERE x.receipt_id=r.id AND x.status='confirmed') allocation_count
          FROM sport_center.gym_combined_receipt_allocations a
          JOIN sport_center.gym_combined_receipts r ON r.id=a.receipt_id
          WHERE a.membership_payment_id IN
            (${sql.join(membershipPaymentIds.map(id=>sql`${id}`),sql`, `)})
            AND a.status='confirmed' AND r.status='photo_approved'
            AND r.bank_mutation_id IS NULL
        `);
        for (const row of linked.rows as any[]) {
          combinedGymByPaymentId.set(Number(row.membership_payment_id), {
            id:Number(row.receipt_id), amount:Number(row.amount),
            allocationCount:Number(row.allocation_count),
            status:String(row.status), method:String(row.payment_method),
          });
        }
      } catch (err) {
        req.log.warn({err}, "Combined Gym read-only list metadata unavailable");
      }
    }

    const latestMembershipPaymentByMembership = new Map<number, (typeof membershipPayments)[number]>();
    const membershipPaymentsByMembership = new Map<
      number,
      (typeof membershipPayments)[number][]
    >();
    for (const payment of membershipPayments) {
      if (!latestMembershipPaymentByMembership.has(payment.membershipId)) {
        latestMembershipPaymentByMembership.set(payment.membershipId, payment);
      }
      const paymentsForMembership =
        membershipPaymentsByMembership.get(payment.membershipId) ?? [];
      paymentsForMembership.push(payment);
      membershipPaymentsByMembership.set(payment.membershipId, paymentsForMembership);
    }

    // Legacy Paylabs rows may have been inserted with only the provider code
    // ("bni", "bri", etc.). Resolve that code from the original transaction
    // for the admin list so old bookings show the selected VA bank too.
    const paylabsMethodByBookingId = new Map<number, string>();
    if (bookingIds.length > 0) {
      try {
        const txRows = await db.execute(sql`
          SELECT DISTINCT ON (booking_id) booking_id, payment_method
          FROM sport_center.paylabs_transactions
          WHERE booking_id IN (${sql.join(bookingIds.map((id) => sql`${id}`), sql`, `)})
          ORDER BY booking_id, created_at DESC
        `);
        const rows = (txRows as any).rows ?? txRows;
        for (const row of rows as Array<{ booking_id?: unknown; payment_method?: unknown }>) {
          if (row.booking_id != null && row.payment_method != null) {
            paylabsMethodByBookingId.set(Number(row.booking_id), String(row.payment_method));
          }
        }
      } catch (err) {
        // The transaction table is created lazily for older databases. The
        // booking list must remain available while that table is unavailable.
        req.log.warn({ err }, "Paylabs transaction lookup skipped for booking list");
      }
    }

    let paylabsLabels: Array<{ id?: unknown; name?: unknown }> = [];
    try {
      const [paylabsSettings] = await db
        .select({ paymentMethodsConfig: paylabsSettingsTable.paymentMethodsConfig })
        .from(paylabsSettingsTable)
        .limit(1);
      paylabsLabels = Array.isArray(paylabsSettings?.paymentMethodsConfig)
        ? paylabsSettings.paymentMethodsConfig as Array<{ id?: unknown; name?: unknown }>
        : [];
    } catch (err) {
      req.log.warn({ err }, "Paylabs method label lookup skipped for booking list");
    }

    // Ambil companyName dari usersTable untuk booking perusahaan
    const companyCustomerIds = [...new Set(bookings.map((b) => b.companyCustomerId).filter((id): id is number => id != null))];
    const companyUsers = companyCustomerIds.length > 0
      ? await db.select({ id: usersTable.id, name: usersTable.name, companyName: usersTable.companyName })
          .from(usersTable)
          .where(inArray(usersTable.id, companyCustomerIds))
          .catch((err) => {
            req.log.warn({ err }, "Company customer lookup skipped for booking list");
            return [];
          })
      : [];
    const companyNameById: Record<number, string> = {};
    for (const u of companyUsers) {
      companyNameById[u.id] = u.companyName ?? u.name ?? "";
    }

    const paymentsByBookingId: Record<number, typeof allPayments> = {};
    for (const p of allPayments) {
      if (!paymentsByBookingId[p.bookingId]) paymentsByBookingId[p.bookingId] = [];
      paymentsByBookingId[p.bookingId].push(p);
    }
    const groupRefByBookingId = new Map(
      fullGroupBookings
        .filter((booking) => Boolean(booking.groupRef))
        .map((booking) => [booking.id, booking.groupRef as string]),
    );
    const paymentsByGroupRef = new Map<string, typeof allPayments>();
    for (const payment of allPayments) {
      const groupRef = groupRefByBookingId.get(payment.bookingId);
      if (!groupRef) continue;
      paymentsByGroupRef.set(groupRef, [
        ...(paymentsByGroupRef.get(groupRef) ?? []),
        payment,
      ]);
    }

    const result = bookings.map((b) => {
      const facility = facilityById.get(b.facilityId);
      // Keep the list projection consistent with the detail drawer: if a
      // booking has more than one historical payment row, the newest active
      // payment is canonical for "Tgl Bayar".
      const bPayments = [...(paymentsByBookingId[b.id] ?? [])]
        .sort((a, b) => b.id - a.id);
      const companyInvoiceId = b.companyInvoiceId ?? invoiceIdByBookingId.get(b.id) ?? null;
      const invoice = companyInvoiceId != null
        ? companyInvoiceById.get(companyInvoiceId)
        : undefined;
      const invoiceItem = invoiceItemByBookingId.get(b.id);
      const membershipPayment =
        (b.membershipPaymentId != null
          ? membershipPaymentById.get(b.membershipPaymentId)
          : undefined) ??
        (b.membershipId != null
          ? membershipPaymentsByMembership
              .get(b.membershipId)
              ?.find(
                (payment) =>
                  payment.periodStart <= b.bookingDate &&
                  b.bookingDate < payment.periodEnd,
              ) ??
            latestMembershipPaymentByMembership.get(b.membershipId)
          : undefined);
      // Company invoice settlement is one canonical payment at invoice level.
      // Expose a read-only synthetic representation per booking for display,
      // without inserting duplicate booking-level payment rows.
      const companyInvoicePayment = invoice && isCompanyInvoicePaymentConfirmed(invoice)
        ? {
            id: -invoice.id,
            bookingId: b.id,
            // The invoice is the only payment at this level. Never expose the
            // individual invoice item/session amount as the paid payment.
            amount: Number(invoice.netAmount ?? invoice.grandTotal ?? invoice.totalAmount ?? 0),
            proofUrl: invoice.paymentProofUrl,
            paymentMethod: invoice.paymentMethod,
            paymentProvider: "company_invoice",
            status: "confirmed" as const,
            settlementStatus: "settled",
            paidAt: invoice.paidAt ?? b.paidAt,
            confirmedAt: invoice.paidAt ?? b.paidAt,
            createdAt: invoice.paidAt ?? b.paidAt,
            isCompanyInvoicePayment: true,
          }
        : null;
      const payment =
        companyInvoicePayment ??
        bPayments.find((p) => p.status === "pending" || p.status === "confirmed") ??
        bPayments[0] ??
        null;
      const transactionPaylabsCode = paylabsMethodByBookingId.get(b.id)?.trim().toLowerCase();
      const paymentMethodCode = String(payment?.paymentMethod ?? "").trim().toLowerCase();
      const configuredPaymentCode = paylabsLabels.some((method) =>
        String(method.id ?? "").trim().toLowerCase() === paymentMethodCode,
      );
      const isPaylabsQrisPayment = payment?.paymentProvider === "paylabs" &&
        (paymentMethodCode === "qris" || paymentMethodCode === "paylabs - qris");
      const isDirectQrisPayment = payment?.paymentProvider === "mandiri_direct" &&
        paymentMethodCode === "qris";
      // Some older Paylabs finalization paths wrote the selected provider code
      // directly to sport_payments without leaving a usable transaction lookup
      // in the list query. Prefer the transaction code, then use the stored
      // code when it matches a configured Paylabs method. A QRIS Direct payment
      // can still have a historical Paylabs transaction row, but that row must
      // not overwrite the corrected QRIS Direct label.
      const canUsePaylabsLegacyLabel = !isDirectQrisPayment &&
        (payment?.paymentProvider === "paylabs" || configuredPaymentCode || Boolean(transactionPaylabsCode));
      const legacyPaylabsCode = canUsePaylabsLegacyLabel
        ? (transactionPaylabsCode
          ?? (isPaylabsQrisPayment ? "qris" : undefined)
          ?? (configuredPaymentCode ? paymentMethodCode : undefined))
        : undefined;
      const selectedPaylabsLabel = legacyPaylabsCode
        ? resolvePaylabsDisplayLabel(legacyPaylabsCode, paylabsLabels)
        : undefined;
      const paymentForResponse = payment && selectedPaylabsLabel &&
        canUsePaylabsLegacyLabel
        ? { ...payment, paymentMethod: selectedPaylabsLabel }
        : payment;
      const serializePaymentForResponse = (p: (typeof allPayments)[number] | typeof companyInvoicePayment) => {
        if (!p) return null;
        const paymentCode = String(p.paymentMethod ?? "").trim().toLowerCase();
        const paymentPaylabsCode = paylabsMethodByBookingId.get(p.bookingId)?.trim().toLowerCase();
        const isPaylabsQris = p.paymentProvider === "paylabs" &&
          (paymentCode === "qris" || paymentCode === "paylabs - qris");
        const isDirectQris = p.paymentProvider === "mandiri_direct" && paymentCode === "qris";
        const isPaylabsPayment = p.paymentProvider === "paylabs"
          || paymentCode === paymentPaylabsCode
          || paylabsLabels.some((method) =>
            String(method.id ?? "").trim().toLowerCase() === paymentCode,
          );
        const label = isPaylabsPayment && !isDirectQris
          ? resolvePaylabsDisplayLabel(isPaylabsQris ? "qris" : paymentCode, paylabsLabels)
          : undefined;
        const isSettled = isPaymentSettled(p);
        const isBankReconciled = isPaymentSettledAndMatched(
          p,
          reconciledPaymentIds.has(p.id),
        );
        return {
          ...p,
          paymentMethod: label ?? p.paymentMethod,
          amount: Number(p.amount),
          isSettled,
          isBankReconciled,
          isSettledOutsideBankReconciliation: isSettled && !isBankReconciled,
        };
      };
      const paymentRowsForResponse = companyInvoicePayment ? [companyInvoicePayment] : bPayments;
      const paymentsForResponse = paymentRowsForResponse
        .map((p) => serializePaymentForResponse(p))
        .filter(Boolean);
      const groupPaymentsForResponse = b.groupRef
        ? (paymentsByGroupRef.get(b.groupRef) ?? [])
            .map((p) => serializePaymentForResponse(p))
            .filter(Boolean)
        : [];
      const grandTotalNum = b.grandTotal != null ? Number(b.grandTotal) : Number(b.totalPrice);
      const dpAmt = Number(b.downPayment ?? 0);
      const bookingWithholding = calculateBookingWithholdingTax(b);
      const groupTax = b.groupRef ? groupTaxByRef.get(b.groupRef) : undefined;
      const companyInvoiceTotal =
        invoice && isCompanyInvoicePaymentConfirmed(invoice)
          ? Number(invoice.grandTotal ?? invoice.totalAmount ?? 0)
          : null;
      return {
        ...b,
        combinedGymReceipt: b.membershipPaymentId != null
          ? (combinedGymByPaymentId.get(b.membershipPaymentId) ?? null)
          : null,
        companyInvoiceId: companyInvoiceId ?? b.companyInvoiceId,
        companyInvoiceNumber: invoice?.invoiceNumber ?? null,
        companyInvoiceTotal: companyInvoiceTotal && companyInvoiceTotal > 0 ? companyInvoiceTotal : null,
        companyInvoicePphAmount: invoice?.pphAmount == null ? null : Number(invoice.pphAmount),
        companyInvoiceNetAmount: invoice?.netAmount == null ? null : Number(invoice.netAmount),
        companyInvoicePaymentMethod: invoice?.paymentMethod ?? null,
        companyInvoicePaymentProofUrl: invoice?.paymentProofUrl ?? null,
        companyInvoiceStatus: invoice?.status ?? null,
        companyInvoicePaidAmount: invoice?.paidAmount == null ? null : Number(invoice.paidAmount),
        companyInvoiceRemainingAmount: invoice?.remainingAmount == null ? null : Number(invoice.remainingAmount),
        companyInvoicePaymentConfirmed: isCompanyInvoicePaymentConfirmed(invoice),
        paidAt: b.paidAt ?? invoice?.paidAt ?? null,
        companyName: b.companyCustomerId ? (companyNameById[b.companyCustomerId] ?? "") : null,
        totalPrice: Number(b.totalPrice),
        discountAmount: Number(b.discountAmount),
        basePrice: b.basePrice == null ? null : Number(b.basePrice),
        apDiscountAmount: Number(b.apDiscountAmount),
        bookingType: b.bookingType ?? "regular",
        eventDiscountAmount: b.eventDiscountAmount == null ? null : Number(b.eventDiscountAmount),
        ppnRate: b.ppnRate == null ? null : Number(b.ppnRate),
        dpp: b.dpp == null ? null : Number(b.dpp),
        ppnAmount: b.ppnAmount == null ? null : Number(b.ppnAmount),
        grandTotal: b.grandTotal == null ? null : Number(b.grandTotal),
        pphRate: bookingWithholding.enabled ? bookingWithholding.rate : null,
        pphAmount: bookingWithholding.enabled ? bookingWithholding.amount : null,
        netAmount: bookingWithholding.netAmount,
        groupTotalPayment: groupTax?.groupTotalPayment ?? null,
        groupDpp: groupTax?.groupDpp ?? null,
        groupPpnAmount: groupTax?.groupPpnAmount ?? null,
        groupPphRate: groupTax?.groupPphRate ?? null,
        groupPphAmount: groupTax?.groupPphAmount ?? null,
        groupNetTotalPayment: groupTax?.groupNetTotalPayment ?? null,
        additionalCharges: normalizeAdditionalCharges(b.additionalCharges),
        groupAdditionalCharges: b.groupRef
          ? (groupAdditionalCharges.get(b.groupRef) ?? [])
          : [],
        downPayment: dpAmt,
        isDpPaid: b.isDpPaid ?? false,
        facilityName: facility?.name ?? "",
        facilityCategory: facility?.category ?? "",
         payment: paymentForResponse
           ? {
               ...paymentForResponse,
               amount: Number(paymentForResponse.amount),
               isSettled: isPaymentSettled(paymentForResponse),
               isBankReconciled: isPaymentSettledAndMatched(
                 paymentForResponse,
                 reconciledPaymentIds.has(paymentForResponse.id),
               ),
               isSettledOutsideBankReconciliation:
                 isPaymentSettled(paymentForResponse) &&
                 !isPaymentSettledAndMatched(
                   paymentForResponse,
                   reconciledPaymentIds.has(paymentForResponse.id),
                 ),
             }
           : null,
        payments: paymentsForResponse,
        groupPayments: groupPaymentsForResponse,
        membershipPayment: membershipPayment
          ? { ...membershipPayment, amount: Number(membershipPayment.amount) }
          : null,
        remainingAmount: (() => {
          const confirmedDp = bPayments
            .filter((p) => p.paymentType === "dp" && p.status === "confirmed")
            .reduce((sum, p) => sum + Number(p.amount), 0);
          return Math.max(0, grandTotalNum - (confirmedDp > 0 ? confirmedDp : dpAmt));
        })(),
      };
    });

    // Read only: reconcile parent payments against all child allocations.
    // A confirmed parent counts as paid for a child only when every allocation
    // belongs to a confirmed booking and the parent amount balances exactly.
    const validGroupAllocationByBooking = new Map<number, number>();
    if (paginationRequested && bookingIds.length > 0) {
      const allocationRows = (await db.execute(sql`
        select a.payment_id,a.booking_id,a.amount,p.amount as parent_amount,
               p.status::text as parent_status,b.status::text as child_status
        from sport_center.sport_payment_allocations a
        join sport_center.sport_payments p on p.id=a.payment_id
        join sport_center.sport_bookings b on b.id=a.booking_id
        where a.payment_id in (
          select distinct payment_id from sport_center.sport_payment_allocations
          where booking_id in (${sql.join(bookingIds.map(id=>sql`${id}`),sql`, `)})
        )
      `)) as any;
      const rows = allocationRows.rows ?? allocationRows;
      const byPayment = new Map<number, any[]>();
      for (const row of rows) {
        const id=Number(row.payment_id);
        byPayment.set(id,[...(byPayment.get(id)??[]),row]);
      }
      for (const allocationList of byPayment.values()) {
        const parent=allocationList[0];
        if (parent.parent_status !== "confirmed" ||
            allocationList.some((row:any)=>row.child_status!=="confirmed") ||
            Math.abs(allocationList.reduce((sum:number,row:any)=>sum+Number(row.amount),0)-Number(parent.parent_amount))>0.005)
          continue;
        for (const row of allocationList)
          validGroupAllocationByBooking.set(Number(row.booking_id),
            (validGroupAllocationByBooking.get(Number(row.booking_id))??0)+Number(row.amount));
      }
    }

    const getCanonicalBookingPayments = (booking: any) => {
      const candidates = [
        ...(Array.isArray(booking.groupPayments) ? booking.groupPayments : []),
        ...(Array.isArray(booking.payments) ? booking.payments : []),
        booking.payment,
        booking.membershipPayment,
      ].filter((payment: any) => payment?.id != null);
      const canonical = new Map<string, any>();
      for (const payment of candidates) {
        const sourceMembershipPaymentId =
          payment.sourceMembershipPaymentId ?? payment.source_membership_payment_id;
        const key = sourceMembershipPaymentId != null
          ? `membership:${sourceMembershipPaymentId}`
          : payment === booking.membershipPayment
            ? `membership:${payment.id}`
            : `sport:${payment.id}`;
        const existing = canonical.get(key);
        // Keep sport_payments mirror where available: it carries settlement/reconciliation metadata.
        if (!existing || (sourceMembershipPaymentId != null && payment !== booking.membershipPayment)) {
          canonical.set(key, payment);
        }
      }
      return [...canonical.values()];
    };

    const getBookingPaymentMetrics = (booking: any) => {
      if (booking.payerType === "company") {
        const invoice = booking.companyInvoiceId != null
          ? companyInvoiceById.get(booking.companyInvoiceId)
          : undefined;
        const due = Number(invoice?.grandTotal ?? invoice?.totalAmount ??
          booking.companyInvoiceTotal ?? booking.grandTotal ?? booking.totalPrice ?? 0);
        const paidAmount = isCompanyInvoicePaymentConfirmed(invoice) ? due : 0;
        return { due, paidAmount, rows: [], isCompanyInvoice: true };
      }
      const due = Number(
        booking.groupRef && Number(booking.groupTotalPayment ?? 0) > 0
          ? booking.groupTotalPayment
          : booking.grandTotal ?? booking.totalPrice ?? 0,
      );
      const rows = getCanonicalBookingPayments(booking);
      const confirmedAmount = rows
        .filter((payment: any) => payment.status === "confirmed")
        .reduce((sum: number, payment: any) => sum + Math.max(0, Number(payment.amount ?? 0)), 0);
      // Group-level payment rows represent the whole group and must not be
      // added to per-session allocations a second time.
      const hasGroupPaymentSet = Boolean(
        booking.groupRef && Array.isArray(booking.groupPayments) && booking.groupPayments.length > 0,
      );
      const allocations = hasGroupPaymentSet
        ? 0
        : (validGroupAllocationByBooking.get(Number(booking.id)) ?? 0);
      return { due, paidAmount: confirmedAmount + allocations, rows, isCompanyInvoice: false };
    };

    const isBookingFullyPaid = (booking: any) => {
      const metrics = getBookingPaymentMetrics(booking);
      return metrics.due > 0 && metrics.paidAmount >= metrics.due - 0.005;
    };

    const getBookingPaymentFilterState = (booking: any) => {
      const metrics = getBookingPaymentMetrics(booking);
      const { due, paidAmount, rows } = metrics;
      const hasRejected = rows.some((payment: any) => payment.status === "rejected");
      const hasWaitingVerification = rows.some((payment: any) =>
        payment.status === "waiting_confirmation",
      );
      if (booking.status === "refunded") return "refunded";
      if (booking.status === "rejected" || hasRejected) return "rejected";
      if (due > 0 && paidAmount > due + 0.005) return "needs_review";
      if (due > 0 && paidAmount >= due - 0.005) return "confirmed";
      if (booking.status === "paid" && paidAmount < due - 0.005) return "needs_review";
      if (
        booking.status === "waiting_confirmation" ||
        hasWaitingVerification
      ) return "waiting_verification";
      if (paidAmount > 0) return "partial";
      return "unpaid";
    };

    let responseRows = result;

    if (paginationRequested) {
      const normalizedSearch = String(search ?? "").trim().toLowerCase();
      const normalizedStatus = String(status ?? "all");
      const normalizedSettlement = String(settlement ?? "all");
      const normalizedGroup = String(groupFilter ?? "all");
      const normalizedBilling = String(billingFilter ?? "all");
      const normalizedPayment = String(paymentFilter ?? "all");

      const isVisibleBooking = (booking: any) =>
        booking.source !== "gym_membership" &&
        !(booking.membershipId != null && booking.membershipPaymentId == null);
      const summaryEligible = result.filter(isVisibleBooking);
      const verificationKeys = new Set(
        summaryEligible
          .filter((booking: any) =>
            booking.status === "waiting_confirmation" || booking.status === "paid"
          )
          .map((booking: any) =>
            booking.groupRef ? `group:${booking.groupRef}` : `booking:${booking.id}`
          ),
      );
      res.setHeader("X-Stats-Total", String(summaryEligible.length));
      res.setHeader("X-Stats-Verification", String(verificationKeys.size));
      res.setHeader(
        "X-Stats-Completed",
        String(
          summaryEligible.filter((booking: any) =>
            booking.status === "completed" || booking.status === "confirmed"
          ).length,
        ),
      );
      res.setHeader(
        "X-Stats-Cancelled",
        String(
          summaryEligible.filter((booking: any) =>
            booking.status === "cancelled" || booking.status === "refunded"
          ).length,
        ),
      );

      const filteredResult = result.filter((booking: any) => {
        const isMembershipCheckIn =
          booking.source === "gym_membership" ||
          (booking.membershipId != null && booking.membershipPaymentId == null);
        if (isMembershipCheckIn) return false;
        // Apply before grouping and pagination, so counts and pages stay accurate.
        if (normalizedPayment !== "all" && getBookingPaymentFilterState(booking) !== normalizedPayment) return false;
        if (normalizedGroup === "group" && !booking.groupRef) return false;
        if (normalizedGroup === "individual" && !!booking.groupRef) return false;
        // Invoice billing status is corporate-specific; personal null status
        // must not be mistaken for "Belum Ditagih".
        if (["unbilled", "billed", "paid"].includes(normalizedBilling) &&
            (booking.payerType !== "company" || booking.billingStatus !== normalizedBilling)) return false;

        if (normalizedStatus === "needs_verification") {
          if (booking.status !== "waiting_confirmation" && booking.status !== "paid") return false;
        } else if (normalizedStatus !== "all" && booking.status !== normalizedStatus) return false;

        const paymentRows = [
          booking.payment,
          ...(Array.isArray(booking.payments) ? booking.payments : []),
        ].filter(Boolean);
        const hasPaymentFlag = (flag: string) =>
          paymentRows.some((payment: any) => payment?.[flag] === true);
        const isSettled = hasPaymentFlag("isSettled");
        const isBankReconciled = hasPaymentFlag("isBankReconciled");
        const isOutsideReconciliation = hasPaymentFlag(
          "isSettledOutsideBankReconciliation",
        );

        if (normalizedSettlement === "bank_reconciled" && !isBankReconciled) return false;
        if (
          normalizedSettlement === "outside_bank_reconciliation" &&
          !isOutsideReconciliation
        ) return false;
        if (normalizedSettlement === "not_settled" && isSettled) return false;

        if (dateFrom && booking.bookingDate < String(dateFrom)) return false;
        if (dateTo && booking.bookingDate > String(dateTo)) return false;

        if (normalizedSearch) {
          const haystacks = [
            booking.customerName,
            booking.companyName,
            booking.orderNumber,
            booking.groupRef,
            booking.facilityName,
            booking.customerPhone,
          ];
          if (!haystacks.some((value) =>
            String(value ?? "").toLowerCase().includes(normalizedSearch)
          )) {
            return false;
          }
        }

        return true;
      });

      // Cash collected in the selected PAYMENT period is not the total value
      // of bookings having a payment in that period. Count each real receipt once
      // (SC-1741 has two receipts on different days).
      const paymentRangeActive = Boolean(paidDateFrom || paidDateTo);
      const paymentDayWib = (value: unknown): string | null => {
        if (!value) return null;
        const date = new Date(String(value));
        if (Number.isNaN(date.getTime())) return null;
        return new Intl.DateTimeFormat("sv-SE", {
          timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
        }).format(date);
      };
      const confirmedPaymentAmounts = new Map<string, number>();
      for (const booking of filteredResult) {
        const candidates = [
          ...(Array.isArray(booking.payments) ? booking.payments : []),
          booking.payment,
        ].filter(Boolean);
        for (const receipt of candidates) {
          if (receipt?.id == null || receipt.status !== "confirmed") continue;
          const date = paymentDayWib(receipt.paidAt ?? receipt.confirmedAt);
          if (!date ||
              (paidDateFrom && date < String(paidDateFrom)) ||
              (paidDateTo && date > String(paidDateTo))) continue;
          const linkedMembershipId = "sourceMembershipPaymentId" in receipt
            ? receipt.sourceMembershipPaymentId : null;
          const isInvoiceReceipt = "isCompanyInvoicePayment" in receipt &&
            receipt.isCompanyInvoicePayment === true;
          const key = linkedMembershipId != null ? `membership:${linkedMembershipId}` :
            isInvoiceReceipt ? `invoice:${Math.abs(Number(receipt.id))}` :
            `payment:${receipt.id}`;
          if (!confirmedPaymentAmounts.has(key)) {
            confirmedPaymentAmounts.set(key, Math.max(0, Number(receipt.amount ?? 0)));
          }
        }
      }
      if (paymentRangeActive) {
        res.setHeader("X-Payment-Period-Amount",
          String([...confirmedPaymentAmounts.values()].reduce((sum, amount) => sum + amount, 0)));
        res.setHeader("X-Payment-Period-Count", String(confirmedPaymentAmounts.size));
      }

      const revenueAmount = (booking: any) =>
        booking.grandTotal != null
          ? Number(booking.grandTotal)
          : Number(booking.totalPrice);
      const revenueLunas = filteredResult.filter(isBookingFullyPaid);
      const revenueCompanyOutstanding = filteredResult.filter((booking: any) =>
        booking.payerType === "company" &&
        (booking.status === "confirmed" || booking.status === "completed") &&
        !isBookingFullyPaid(booking)
      );
      const revenueWaiting = filteredResult.filter((booking: any) =>
        booking.status === "waiting_confirmation" || booking.status === "paid"
      );
      const revenuePending = filteredResult.filter((booking: any) =>
        booking.status === "pending_payment"
      );
      const sumRevenue = (rows: any[]) =>
        rows.reduce((total, booking) => total + revenueAmount(booking), 0);
      const lunasAmount = sumRevenue(revenueLunas);
      const companyOutstandingAmount = sumRevenue(revenueCompanyOutstanding);
      const waitingAmount = sumRevenue(revenueWaiting);
      const pendingAmount = sumRevenue(revenuePending);
      res.setHeader(
        "X-Revenue-Total",
        String(lunasAmount + companyOutstandingAmount + waitingAmount + pendingAmount),
      );
      res.setHeader("X-Revenue-Lunas", String(lunasAmount));
      res.setHeader("X-Revenue-Company-Outstanding", String(companyOutstandingAmount));
      res.setHeader("X-Revenue-Waiting", String(waitingAmount));
      res.setHeader("X-Revenue-Pending", String(pendingAmount));
      res.setHeader("X-Revenue-Lunas-Count", String(revenueLunas.length));
      res.setHeader(
        "X-Revenue-Company-Outstanding-Count",
        String(revenueCompanyOutstanding.length),
      );
      res.setHeader("X-Revenue-Waiting-Count", String(revenueWaiting.length));
      res.setHeader("X-Revenue-Pending-Count", String(revenuePending.length));

      const groupRefsInFilter = new Set(filteredResult.map((b:any)=>String(b.groupRef??"").trim()).filter(Boolean));
      res.setHeader("X-Group-Count",String(groupRefsInFilter.size));
      res.setHeader("X-Group-Sessions",String(filteredResult.filter((b:any)=>Boolean(String(b.groupRef??"").trim())).length));
      res.setHeader("X-Individual-Sessions",String(filteredResult.filter((b:any)=>!String(b.groupRef??"").trim()).length));

      const representatives: typeof filteredResult = [];
      const seenDisplayKeys = new Set<string>();
      for (const booking of filteredResult) {
        const displayKey =
          booking.payerType === "company" && booking.companyInvoiceId != null
            ? `company-invoice:${booking.companyInvoiceId}`
            : booking.groupRef
              ? `group:${booking.groupRef}`
              : null;
        if (displayKey) {
          if (seenDisplayKeys.has(displayKey)) continue;
          seenDisplayKeys.add(displayKey);
        }
        representatives.push(booking);
      }

      const requestedPageSize = Number(pageSize ?? 25);
      const safePageSize = [10, 25, 50, 100, 200, 300].includes(requestedPageSize)
        ? requestedPageSize
        : 25;
      const totalRows = representatives.length;
      const totalPages = Math.max(1, Math.ceil(totalRows / safePageSize));
      const requestedPage = Math.max(1, Number(page ?? 1) || 1);
      const safePage = Math.min(requestedPage, totalPages);
      const start = (safePage - 1) * safePageSize;
      const pageRepresentatives = representatives.slice(start, start + safePageSize);

      const selectedSingletonIds = new Set<number>();
      const selectedDisplayKeys = new Set<string>();
      for (const booking of pageRepresentatives) {
        const displayKey =
          booking.payerType === "company" && booking.companyInvoiceId != null
            ? `company-invoice:${booking.companyInvoiceId}`
            : booking.groupRef
              ? `group:${booking.groupRef}`
              : null;
        if (displayKey) selectedDisplayKeys.add(displayKey);
        else selectedSingletonIds.add(booking.id);
      }

      // Return all sibling sessions for selected grouped obligations so the
      // detail/group dialogs retain their full context. The frontend still
      // applies the active filters to decide which representative is visible.
      responseRows = result.filter((booking: any) => {
        const displayKey =
          booking.payerType === "company" && booking.companyInvoiceId != null
            ? `company-invoice:${booking.companyInvoiceId}`
            : booking.groupRef
              ? `group:${booking.groupRef}`
              : null;
        return displayKey
          ? selectedDisplayKeys.has(displayKey)
          : selectedSingletonIds.has(booking.id);
      });

      res.setHeader("X-Total-Count", String(totalRows));
      res.setHeader("X-Total-Bookings", String(filteredResult.length));
      res.setHeader("X-Page", String(safePage));
      res.setHeader("X-Page-Size", String(safePageSize));
      res.setHeader("X-Total-Pages", String(totalPages));
    }

    res.setHeader(
      "Server-Timing",
      `bookings;dur=${Date.now() - startedAt};desc="bookings endpoint total"`,
    );
    res.json(responseRows);
  } catch (err) {
    req.log.error({ err }, "List bookings error");
    res.status(500).json({ error: "Internal server error" });
  }
});

function timeToMinutesLocal(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
}

export function normalizePhone(raw: string): string {
  let p = String(raw ?? "").replace(/\D/g, "");
  if (p.startsWith("0")) p = "62" + p.slice(1);
  else if (!p.startsWith("62")) p = "62" + p;
  return p;
}



async function generateCustomerCode(): Promise<string> {
  await db.execute(sql`SELECT pg_advisory_lock(42002)`);
  try {
    const rows = await db.select({ code: usersTable.customerCode }).from(usersTable);
    let max = 0;
    for (const row of rows) {
      const m = (row.code ?? "").match(/^C(\d+)$/);
      if (m) { const n = parseInt(m[1]); if (n > max) max = n; }
    }
    return `C${String(max + 1).padStart(5, "0")}`;
  } finally {
    await db.execute(sql`SELECT pg_advisory_unlock(42002)`);
  }
}

function getTodayWIB(): string {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return wib.toISOString().split("T")[0];
}

function getNowMinutesWIB(): number {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return wib.getUTCHours() * 60 + wib.getUTCMinutes();
}

const OPERATIONAL_BOOKING_ROLES = new Set([
  "owner",
  "admin",
  "super_admin",
  "admin_booking",
  "staff",
]);

function isOperationalBookingRole(role: string | null | undefined): boolean {
  return !!role && OPERATIONAL_BOOKING_ROLES.has(role);
}

function canSubmitAdditionalCharges(role: string | null | undefined): boolean {
  return role === "customer" || isOperationalBookingRole(role);
}

function getRequestRole(req: { headers: { authorization?: string } }): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;
  return verifyToken(authHeader.slice(7))?.role ?? null;
}

// Read-only status for an open/reopened payment drawer. Refreshing this view
// must never replay financial confirmation or allocate a card.
router.get("/bookings/:bookingId/x904-paid-access", authMiddleware, async (req, res) => {
  try {
    const rawToken = String(req.headers.authorization ?? "");
    const principal = rawToken.startsWith("Bearer ") ? verifyToken(rawToken.slice(7)) : null;
    if (!principal?.userId || (!isOperationalBookingRole(principal.role) && principal.role !== "finance")) {
      res.status(403).json({ error: "Hanya petugas booking atau keuangan yang boleh memeriksa akses pembayaran." }); return;
    }
    const actor = await db.execute(sql`SELECT role,account_status FROM sport_center.users WHERE id=${principal.userId}`);
    if (actor.rows.length !== 1 || actor.rows[0].account_status !== "active" ||
        actor.rows[0].role !== principal.role) {
      res.status(401).json({ error: "Sesi petugas sudah berubah." }); return;
    }
    const bookingId = Number(req.params.bookingId);
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      res.status(400).json({ error: "Booking tidak valid." }); return;
    }
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, bookingId)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan." }); return; }
    if (Number(booking.facilityId) !== 6 || !["admin", "gym_public_guest"].includes(String(booking.source)) ||
        booking.membershipId != null || booking.membershipPaymentId != null) {
      res.json({ paymentConfirmed: false, gymAccess: null }); return;
    }
    const payments = await db.select().from(paymentsTable).where(and(
      eq(paymentsTable.bookingId, bookingId), eq(paymentsTable.status, "confirmed"),
      sql`COALESCE(${paymentsTable.paymentType}::text,'') <> 'dp'`,
      sql`${paymentsTable.sourceMembershipPaymentId} IS NULL`,
    )).orderBy(desc(paymentsTable.id)).limit(1);
    if (!payments.length) { res.json({ paymentConfirmed: false, gymAccess: null }); return; }
    // The outcome reader verifies the grant's canonical receipt separately;
    // a later balance receipt must not replace an existing payment/grant link.
    res.json({ paymentConfirmed: true, gymAccess: await getConfirmedGymAccessOutcome(booking, payments[0]) });
  } catch {
    res.status(503).json({ error: "Status akses belum dapat dibaca. Muat ulang pemeriksaan." });
  }
});

// Staff-only handoff for a NO-LOGIN ordinary PIN booking. Expected identity
// fields bind the review; they never select or authorize a different identity.
// Access still requires the existing in-person and official-funds attestations.
router.post("/bookings/:bookingId/x904-guest-pin-approve", authMiddleware, async (req, res) => {
  try {
    const rawToken = String(req.headers.authorization ?? "");
    const principal = rawToken.startsWith("Bearer ") ? verifyToken(rawToken.slice(7)) : null;
    if (!principal?.userId || !isOperationalBookingRole(principal.role)) {
      res.status(403).json({ error: "Hanya petugas booking terautentikasi yang boleh mengesahkan PIN." }); return;
    }
    const officialBankReference = String(req.body?.officialBankReference ?? "").trim().toUpperCase();
    if (req.body?.identityChecked !== true ||
        req.body?.officialFundsChecked !== true ||
        !/^[A-Z0-9][A-Z0-9 ._/-]{5,79}$/.test(officialBankReference)) {
      res.status(400).json({ error: "Petugas wajib memeriksa identitas fisik, dana resmi, dan mencatat referensi transaksi bank (minimal 6 karakter)." }); return;
    }
    // Bind an explicit staff review to the identity actually displayed. A
    // refreshed inventory must not substitute a different PIN/UID/name between
    // the checked attestation and this request.
    const hasExpectedIdentity = ["expectedUserPin", "expectedDeviceUid", "expectedDisplayName"]
      .some(key => req.body?.[key] !== undefined);
    const expectedPin = String(req.body?.expectedUserPin ?? "");
    const expectedUid = Number(req.body?.expectedDeviceUid);
    const normalizeReviewedName = (value: unknown) =>
      String(value ?? "").trim().replace(/\s+/g, " ").toLocaleUpperCase("id-ID");
    const expectedName = normalizeReviewedName(req.body?.expectedDisplayName);
    if (hasExpectedIdentity && (!/^[0-9]{1,8}$/.test(expectedPin) ||
        !Number.isSafeInteger(expectedUid) || expectedUid <= 0 ||
        !expectedName || expectedName.length > 100)) {
      res.status(400).json({ error: "Identitas yang diperiksa harus memuat PIN, UID, dan nama lengkap." }); return;
    }
    const matchesReviewedIdentity = (pin: unknown, uid: unknown, name: unknown) =>
      !hasExpectedIdentity || (String(pin) === expectedPin && Number(uid) === expectedUid &&
        normalizeReviewedName(name) === expectedName);
    const bookingId = Number(req.params.bookingId);
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      res.status(400).json({ error: "Booking tidak valid." }); return;
    }
    const now = new Date();
    const wib = new Intl.DateTimeFormat("en-CA", {
      timeZone:"Asia/Jakarta", year:"numeric", month:"2-digit", day:"2-digit",
      hour:"2-digit", hourCycle:"h23",
    }).formatToParts(now);
    const parts = Object.fromEntries(wib.map(p => [p.type, p.value]));
    const currentDate = `${parts.year}-${parts.month}-${parts.day}`;
    const hour = Number(parts.hour);
    if (!Number.isFinite(hour) || hour < 6 || hour >= 23) {
      res.status(409).json({ error: "Aktivasi PIN Gym hanya pada jam operasional 06.00–23.00 WIB." }); return;
    }

    let approvedAccessState = "pending";
    const outcome = await db.transaction(async tx => {
      // Serialize retries and keep authorization and its mandatory audit atomic.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('x904_guest_pin_approval'),${bookingId})`);
      const actor = await tx.execute(sql`SELECT role,account_status FROM sport_center.users
        WHERE id=${principal.userId} FOR SHARE`);
      if (actor.rows.length !== 1 || actor.rows[0].account_status !== 'active' ||
          actor.rows[0].role !== principal.role) return "actor_changed";
      // Payment updates acquire the bank row lock before their grant trigger.
      // A paid public Gym booking created while the registry name was stale
      // may have NO grant row. Restore only its canonical payment -> PIN link
      // after this authenticated staff identity+bank attestation, never by name
      // alone or via a second booking/payment.
      await tx.execute(sql`SELECT id FROM sport_center.sport_payments
        WHERE booking_id=${bookingId} AND status::text='confirmed' FOR UPDATE`);
      const existing = await tx.execute(sql`SELECT access_id
        FROM sport_center.x904_nonmember_daily_access
        WHERE booking_id=${bookingId} FOR UPDATE`);
      if (existing.rows.length === 0) {
        const bookings = await tx.execute(sql`SELECT b.id,b.customer_name,b.booking_date::text AS booking_date,
            b.status::text AS booking_status,b.source,
            COALESCE(b.grand_total,b.total_price) AS payable
          FROM sport_center.sport_bookings b
          WHERE b.id=${bookingId} FOR UPDATE`);
        if (bookings.rows.length!==1) return 'not_found';
        const b=bookings.rows[0] as any;
        if (b.source!=='gym_public_guest' ||
            String(b.booking_date).slice(0,10)!==currentDate ||
            !['confirmed','paid','completed'].includes(String(b.booking_status)) ||
            !String(b.customer_name??'').trim()) return 'not_ready';
        const pay=await tx.execute(sql`SELECT id,confirmed_at,amount,proof_url
          FROM sport_center.sport_payments WHERE booking_id=${bookingId}
            AND status::text='confirmed' FOR UPDATE`);
        if (pay.rows.length!==1 || !pay.rows[0].confirmed_at ||
            !String(pay.rows[0].proof_url??'').trim() ||
            !Number.isFinite(Number(b.payable)) || Number(b.payable)<=0 ||
            Number(pay.rows[0].amount)<Number(b.payable)) return 'payment_not_ready';
        // Do not convert an existing VIS handover into a PIN grant.
        const vis=await tx.execute(sql`SELECT 1 FROM sport_center.gym_vis_card_reservations
          WHERE booking_id=${bookingId} LIMIT 1`);
        if(vis.rows.length) return 'vis_already_reserved';
        const candidate=await tx.execute(sql`SELECT u.user_pin,u.device_uid,u.display_name
          FROM sport_center.gym_x904_lan_users u
          JOIN sport_center.x904_verified_nonmember_identities r
            ON r.device_serial=u.device_serial AND r.user_pin=u.user_pin
              AND r.device_uid=u.device_uid
          WHERE u.device_serial='TDBD234200545' AND u.device_role=0
            AND r.verification_state='verified' AND r.revoked_at IS NULL
            AND upper(regexp_replace(trim(u.display_name),'[[:space:]]+',' ','g'))=
                upper(regexp_replace(trim(${String(b.customer_name)}::text),'[[:space:]]+',' ','g'))
            AND upper(regexp_replace(trim(r.display_name),'[[:space:]]+',' ','g'))=
                upper(regexp_replace(trim(u.display_name),'[[:space:]]+',' ','g'))
          LIMIT 3`);
        if (candidate.rows.length!==1) return 'pin_identity_review';
        const c=candidate.rows[0] as any;
        if (!matchesReviewedIdentity(c.user_pin, c.device_uid, c.display_name))
          return "identity_changed_since_review";
        const pin=String(c.user_pin);
        const uid=Number(c.device_uid);
        if (!/^[0-9]{1,8}$/.test(pin) || !Number.isSafeInteger(uid) || uid<=0 ||
            ['12','79','237','78','90','13','17','11','15'].includes(pin))
          return 'pin_protected';
        const conflict=await tx.execute(sql`SELECT
          (SELECT count(*)::int FROM sport_center.gym_x904_member_mapping m
            WHERE m.device_serial='TDBD234200545' AND m.user_pin=${pin}) AS members,
          (SELECT count(*)::int FROM sport_center.gym_x904_lan_users u
            WHERE u.device_serial='TDBD234200545' AND u.user_pin<>${pin}
              AND upper(regexp_replace(trim(u.display_name),'[[:space:]]+',' ','g'))=
                  upper(regexp_replace(trim(${String(c.display_name)}::text),'[[:space:]]+',' ','g'))) AS duplicates,
          (SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access a
            WHERE a.device_serial='TDBD234200545' AND a.user_pin=${pin}
              AND a.access_state IN ('pending','active','review_required')) AS grants,
          (SELECT count(*)::int FROM sport_center.x904_user_commands q
            WHERE q.device_serial='TDBD234200545' AND q.user_pin=${pin}
              AND q.state IN ('queued','claimed')) AS commands`);
        if (!conflict.rows.length ||
            ['members','duplicates','grants','commands'].some(k=>Number((conflict.rows[0] as any)[k])!==0))
          return 'pin_busy_or_ambiguous';
        const snapshot=await tx.execute(sql`SELECT observed_at,user_count,users
          FROM sport_center.gym_x904_access_snapshots
          WHERE device_serial='TDBD234200545'
          ORDER BY snapshot_id DESC LIMIT 1`);
        if (snapshot.rows.length!==1) return 'snapshot_unavailable';
        const s=snapshot.rows[0] as any;
        const observed=new Date(String(s.observed_at));
        const users=Array.isArray(s.users)?s.users:[];
        if (!Number.isFinite(observed.getTime()) || observed.getTime()>now.getTime() ||
            now.getTime()-observed.getTime()>300_000 ||
            users.length!==Number(s.user_count)) return 'snapshot_stale';
        const matches=users.filter((u:any)=>String(u.pin)===pin &&
          String(u.name??'').trim().toLocaleUpperCase('id-ID')===
            String(c.display_name).trim().toLocaleUpperCase('id-ID') &&
          Number(u.role)===0 && Number(u.group)===2 && u.enabled===true);
        if(matches.length!==1) return 'snapshot_identity_or_group_changed';
        await tx.execute(sql`INSERT INTO sport_center.x904_nonmember_daily_access
          (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,
           booking_id,payment_id,confirmed_at,expires_at,verification_state,access_state)
          VALUES ('TDBD234200545','pin',${'PIN:'+pin},${pin},${uid},
            ${String(c.display_name)},${bookingId},${Number(pay.rows[0].id)},
            ${new Date(String(pay.rows[0].confirmed_at))},
            ${new Date(new Date(String(pay.rows[0].confirmed_at)).getTime()+12*3600_000)},
            'review_required','review_required')`);
      }
      const found = await tx.execute(sql`SELECT a.access_id,a.user_pin,a.device_uid,a.verified_name,
          a.payment_id,a.verification_state,a.access_state,
          b.source,b.status::text AS booking_status,b.booking_date::text AS booking_date,p.status::text AS payment_status,
          p.proof_url,p.amount,p.confirmed_at AS payment_confirmed_at,
          COALESCE(b.grand_total,b.total_price) AS payable_total
        FROM sport_center.x904_nonmember_daily_access a
        JOIN sport_center.sport_bookings b ON b.id=a.booking_id
        LEFT JOIN sport_center.sport_payments p ON p.id=a.payment_id AND p.booking_id=b.id
        WHERE a.booking_id=${bookingId} AND a.identity_type='pin'
          AND a.device_serial='TDBD234200545'
        FOR UPDATE OF a,b`);
      if (found.rows.length !== 1) return "not_found";
      const grant = found.rows[0] as any;
      if (!matchesReviewedIdentity(grant.user_pin, grant.device_uid, grant.verified_name))
        return "identity_changed_since_review";
      if (grant.source !== "gym_public_guest" ||
          String(grant.booking_date).slice(0, 10) !== currentDate ||
          grant.payment_status !== "confirmed" || !grant.payment_id ||
          !["confirmed", "paid", "completed"].includes(String(grant.booking_status)) ||
          !grant.payment_confirmed_at || !String(grant.proof_url ?? "").trim() ||
          !Number.isFinite(Number(grant.payable_total)) || Number(grant.payable_total) <= 0 ||
          !Number.isFinite(Number(grant.amount)) || Number(grant.amount) < Number(grant.payable_total)) return "not_ready";
      if (grant.verification_state === "verified" && ["pending","active"].includes(String(grant.access_state))) {
        if (hasExpectedIdentity) {
          const stillCurrent = await tx.execute(sql`SELECT 1
            FROM sport_center.gym_x904_lan_users u
            JOIN sport_center.x904_verified_nonmember_identities r
              ON r.device_serial=u.device_serial AND r.user_pin=u.user_pin
                AND r.device_uid=u.device_uid
            WHERE u.device_serial='TDBD234200545' AND u.user_pin=${expectedPin}
              AND u.device_uid=${expectedUid} AND u.device_role=0
              AND r.verification_state='verified' AND r.revoked_at IS NULL
              AND upper(regexp_replace(trim(u.display_name),'[[:space:]]+',' ','g'))=${expectedName}
              AND upper(regexp_replace(trim(r.display_name),'[[:space:]]+',' ','g'))=${expectedName}
            LIMIT 2`);
          if (stillCurrent.rows.length !== 1) return "identity_changed_since_review";
        }
        const previous = await tx.execute(sql`SELECT 1 FROM sport_center.audit_logs
          WHERE action='x904_guest_pin_staff_attestation' AND entity='booking' AND entity_id=${bookingId}
            AND "after"->>'accessId'=${String(grant.access_id)}
            AND "after"->>'paymentId'=${String(grant.payment_id)} LIMIT 1`);
        if (previous.rows.length !== 1) return "approval_audit_missing";
        approvedAccessState = String(grant.access_state);
        return "already_approved";
      }
      if (grant.verification_state !== "review_required" || grant.access_state !== "review_required") return "not_ready";
      const pin = String(grant.user_pin);
      if (["12","79","237"].includes(pin)) return "exempt";
      const inventory = await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}
          AND device_uid=${Number(grant.device_uid)} AND device_role=0
          AND upper(regexp_replace(trim(display_name),'[[:space:]]+',' ','g'))=
              upper(regexp_replace(trim(${String(grant.verified_name)}::text),'[[:space:]]+',' ','g'))`);
      const approved = await tx.execute(sql`SELECT 1 FROM sport_center.x904_verified_nonmember_identities
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}
          AND device_uid=${Number(grant.device_uid)}
          AND upper(regexp_replace(trim(display_name),'[[:space:]]+',' ','g'))=
              upper(regexp_replace(trim(${String(grant.verified_name)}::text),'[[:space:]]+',' ','g'))
          AND verification_state='verified' AND revoked_at IS NULL
        FOR SHARE`);
      const member = await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_member_mapping
        WHERE device_serial='TDBD234200545' AND user_pin=${pin} LIMIT 1`);
      if (inventory.rows.length !== 1 || approved.rows.length !== 1 || member.rows.length !== 0) return "identity_changed";
      const activeElsewhere = await tx.execute(sql`SELECT 1
        FROM sport_center.x904_nonmember_daily_access a
        JOIN sport_center.sport_bookings prior ON prior.id=a.booking_id
        WHERE a.device_serial='TDBD234200545'
          AND a.user_pin=${pin} AND a.access_id<>${Number(grant.access_id)}
          AND (
            a.access_state IN ('pending','active')
            OR (a.access_state='review_required'
              AND prior.booking_date=${currentDate}
              AND prior.status NOT IN ('cancelled','expired','rejected','refunded','completed'))
          )
        LIMIT 1`);
      if (activeElsewhere.rows.length) return "pin_busy";
      const updated = await tx.execute(sql`UPDATE sport_center.x904_nonmember_daily_access
        SET verification_state='verified',access_state='pending'
        WHERE access_id=${Number(grant.access_id)}
          AND verification_state='review_required' AND access_state='review_required'
        RETURNING access_id`);
      if (updated.rows.length !== 1) throw new Error("X904_PIN_APPROVAL_NOT_PERSISTED");
      await tx.insert(auditLogsTable).values({
        userId: principal.userId, userRole: principal.role,
        action: "x904_guest_pin_staff_attestation", entity: "booking", entityId: bookingId,
        before: {verificationState: grant.verification_state, accessState: grant.access_state},
        after: {identityChecked:true, officialFundsChecked:true, officialBankReference,
          verifiedBy:principal.userId, accessId:Number(grant.access_id), paymentId:Number(grant.payment_id),
          userPin:String(grant.user_pin), deviceUid:Number(grant.device_uid), accessState:"pending"},
      });
      return "approved";
    });
    if (outcome !== "approved" && outcome !== "already_approved") {
      res.status(outcome === "actor_changed" ? 401 : outcome === "not_found" ? 404 : 409).json({
        error: outcome === "not_found" ? "Booking PIN tanpa login tidak ditemukan." :
          outcome === "identity_changed_since_review" ? "Identitas berubah setelah diperiksa. Muat ulang data dan verifikasi kembali sebelum mengesahkan akses." :
          "Verifikasi tidak dapat disahkan: identitas, pembayaran, tanggal, atau status akses tidak memenuhi syarat.",
        code: outcome,
      });
      return;
    }
    res.json({ success: true, accessState: approvedAccessState, idempotent: outcome === "already_approved", message: "PIN disahkan petugas. Aktivasi menunggu worker dan ACK X904." });
  } catch (error) {
    console.error("[x904-guest-pin-approve]", error);
    res.status(500).json({ error: "Gagal mengesahkan akses PIN nonmember." });
  }
});

// Read-only inventory preview for operational booking staff. Never grants access.
router.get("/bookings/x904-admin-card/availability", authMiddleware, async (req, res) => {
  if (!isOperationalBookingRole(getRequestRole(req))) {
    res.status(403).json({ error: "Hanya petugas booking dapat memeriksa kartu VIS." }); return;
  }
  try {
    const result = await db.execute(adminVisAvailableCardsSql());
    res.set("Cache-Control", "no-store").json({ cards: result.rows.map(row => String(row.code)) });
  } catch (error) {
    console.error("[x904-admin-card-availability]", error);
    res.status(503).json({ error: "Ketersediaan kartu VIS belum dapat diverifikasi." });
  }
});

// Reassign an already-paid, never-handed-over VIS grant without creating a payment.
// Both identity locks match booking creation, handover and return. Never touch
// the old physical custody row (it may still belong to another booking).
router.post("/bookings/:bookingId/x904-admin-card-reassign", authMiddleware, async (req, res) => {
  const rawToken = String(req.headers.authorization ?? "");
  const principal = rawToken.startsWith("Bearer ") ? verifyToken(rawToken.slice(7)) : null;
  if (!principal?.userId || !isOperationalBookingRole(principal.role)) {
    res.status(403).json({ error: "Hanya petugas booking yang boleh mengganti kartu VIS." }); return;
  }
  const bookingId = Number(req.params.bookingId);
  const expectedCardCode = String(req.body?.expectedCardCode ?? "");
  const expectedGrantRevision = String(req.body?.expectedGrantRevision ?? "");
  const newCardCode = String(req.body?.newCardCode ?? "");
  const newCard = resolveX904NonmemberCard(newCardCode);
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0 ||
      !/^VIS00[1-6]$/.test(expectedCardCode) || !/^VIS00[1-6]$/.test(newCardCode) ||
      !/^\d{1,10}$/.test(expectedGrantRevision) || !newCard ||
      newCardCode === expectedCardCode || req.body?.physicalCardNotHandedOver !== true) {
    res.status(400).json({ error: "Pilih kartu pengganti yang berbeda dan konfirmasi bahwa booking ini belum menerima kartu fisik." }); return;
  }
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(90400661)`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
      const actor = await tx.execute(sql`SELECT role,account_status FROM sport_center.users
        WHERE id=${principal.userId} FOR SHARE`);
      if (actor.rows.length !== 1 || actor.rows[0].account_status !== "active" ||
          actor.rows[0].role !== principal.role) return { reason: "actor_changed" };
      const found = await tx.execute(sql`SELECT a.access_id,a.xmin::text AS grant_revision,
          a.identity_label,a.user_pin,a.device_uid,a.verified_name,a.payment_id,
          a.confirmed_at,a.expires_at,a.verification_state,a.access_state,a.activated_at,
          b.booking_date,b.status::text AS booking_status,
          p.status::text AS payment_status,p.amount,p.confirmed_at AS payment_confirmed_at,
          COALESCE(b.grand_total,b.total_price) AS amount_due
        FROM sport_center.x904_nonmember_daily_access a
        JOIN sport_center.sport_bookings b ON b.id=a.booking_id
        JOIN sport_center.sport_payments p ON p.id=a.payment_id AND p.booking_id=b.id
        WHERE a.booking_id=${bookingId} AND a.device_serial='TDBD234200545'
          AND a.identity_type='card' AND b.source='admin' FOR UPDATE OF a,b,p`);
      if (found.rows.length !== 1) return { reason: "grant_missing" };
      const row = found.rows[0] as any;
      if (String(row.identity_label) !== expectedCardCode ||
          String(row.grant_revision) !== expectedGrantRevision) return { reason: "stale_card_review" };
      const wib = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" });
      const hour = Number(wib.slice(11,13));
      if (String(row.booking_date).slice(0,10) !== wib.slice(0,10) || hour < 6 || hour >= 23 ||
          row.booking_status !== "confirmed" || row.payment_status !== "confirmed" ||
          row.confirmed_at == null || row.payment_confirmed_at == null ||
          new Date(String(row.confirmed_at)).getTime() !== new Date(String(row.payment_confirmed_at)).getTime() ||
          !Number.isFinite(Number(row.amount_due)) || Number(row.amount_due) <= 0 ||
          !Number.isFinite(Number(row.amount)) || Number(row.amount) < Number(row.amount_due) ||
          row.expires_at == null || row.access_state !== "pending" ||
          row.verification_state !== "pending" || row.activated_at != null)
        return { reason: "not_ready" };
      const payments = await tx.execute(sql`SELECT count(*)::int AS n FROM sport_center.sport_payments
        WHERE booking_id=${bookingId} AND status::text='confirmed'`);
      if (Number(payments.rows[0]?.n) !== 1) return { reason: "payment_ambiguous" };
      const custody = await tx.execute(sql`SELECT 1 FROM sport_center.gym_vis_card_reservations
        WHERE booking_id=${bookingId} LIMIT 1`);
      if (custody.rows.length) return { reason: "custody_exists" };
      const commanded = await tx.execute(sql`SELECT 1 FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND payload->>'accessId'=${String(row.access_id)} LIMIT 1`);
      if (commanded.rows.length) return { reason: "grant_command_exists" };
      const available = await tx.execute(adminVisAvailableCardsSql());
      const candidate = available.rows.find(item => String(item.code) === newCardCode);
      if (!candidate || !String(candidate.machine_name ?? "").trim()) return { reason: "card_unavailable" };
      const updated = await tx.execute(sql`UPDATE sport_center.x904_nonmember_daily_access
        SET identity_label=${newCardCode},user_pin=${newCard.userPin},
            device_uid=${newCard.deviceUid},verified_name=${String(candidate.machine_name)}
        WHERE access_id=${Number(row.access_id)} AND xmin::text=${expectedGrantRevision}
          AND verification_state='pending' AND access_state='pending' AND activated_at IS NULL
        RETURNING access_id,xmin::text AS grant_revision`);
      if (updated.rows.length !== 1) throw new Error("VIS_REASSIGN_CONFLICT");
      // Audit must commit with the reassignment or the whole transaction rolls back.
      await tx.insert(auditLogsTable).values({
        userId: principal.userId, userRole: principal.role,
        action: "GYM_ADMIN_BOOKING_VIS_REASSIGNED", entity: "booking", entityId: bookingId,
        before: { cardCode: expectedCardCode, userPin: String(row.user_pin), deviceUid: Number(row.device_uid) },
        after: { cardCode: newCardCode, userPin: newCard.userPin, deviceUid: newCard.deviceUid,
          accessId: Number(row.access_id), paymentId: Number(row.payment_id),
          physicalCardNotHandedOver: true, accessState: "pending", verificationState: "pending" },
      });
      return { cardCode: newCardCode, grantRevision: String(updated.rows[0].grant_revision) };
    });
    if (!("cardCode" in result)) {
      const message = result.reason === "stale_card_review" ? "Kartu atau status akses telah berubah. Muat ulang booking dan periksa ulang." :
        result.reason === "card_unavailable" ? "Kartu pengganti tidak lagi tersedia atau kondisi mesin belum aman." :
        result.reason === "custody_exists" || result.reason === "grant_command_exists" ?
          "Kartu sudah tercatat atau memiliki riwayat perintah X904. Penggantian otomatis tidak diizinkan." :
          "Penggantian ditahan: booking, pembayaran, atau status akses tidak memenuhi syarat.";
      res.status(result.reason === "actor_changed" ? 403 : 409).json({ code: result.reason, error: message }); return;
    }
    res.json({ success: true, cardCode: result.cardCode, grantRevision: result.grantRevision,
      message: "Kartu pengganti tercatat tanpa pembayaran ulang. Serah-terima fisik tetap wajib." });
  } catch (error) {
    console.error("[x904-admin-card-reassign]", error);
    res.status(503).json({ error: "Penggantian kartu belum berhasil dicatat. Pembayaran dan akses tidak diubah." });
  }
});

// Explicit physical VIS handover for a paid Gym booking CREATED by operational staff.
// Never confirms payment, creates a second booking, or commands X904 here.
// Only a witnessed handover changes the pending grant into worker eligibility.
router.post("/bookings/:bookingId/x904-admin-card-handover", authMiddleware, async (req, res) => {
  const principal = getRequestRole(req);
  if (!isOperationalBookingRole(principal)) {
    res.status(403).json({ error: "Hanya petugas booking yang dapat mencatat penyerahan kartu VIS." });
    return;
  }
  const expectedCardCode = String(req.body?.expectedCardCode ?? "");
  const expectedGrantRevision = String(req.body?.expectedGrantRevision ?? "");
  if (req.body?.identityChecked !== true || req.body?.physicalCardHandedOver !== true ||
      !/^VIS00[1-6]$/.test(expectedCardCode) || !/^\d{1,10}$/.test(expectedGrantRevision)) {
    res.status(400).json({ error: "Pemeriksaan identitas dan penyerahan kartu fisik wajib dikonfirmasi." });
    return;
  }
  const bookingId = Number(req.params.bookingId);
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
    res.status(400).json({ error: "Booking tidak valid." }); return;
  }
  try {
    const outcome = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(90400661)`);
      // Coordinate with the X904 paid-grant worker and card return path.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
      // Lock the booking first, then every receipt in a stable order. A new
      // receipt referencing this booking cannot pass the FK key-share lock
      // while the booking is locked. Re-read status after concurrent writers.
      const bookingLock = await tx.execute(sql`SELECT id FROM sport_center.sport_bookings
        WHERE id=${bookingId} AND source='admin' FOR UPDATE`);
      if (bookingLock.rows.length !== 1) return { reason: "grant_missing" };
      await tx.execute(sql`SELECT id FROM sport_center.sport_payments
        WHERE booking_id=${bookingId} ORDER BY id FOR UPDATE`);
      const found = await tx.execute(sql`SELECT a.access_id,a.xmin::text AS grant_revision,a.identity_label,a.user_pin,a.device_uid,a.verified_name,
          a.payment_id,a.confirmed_at,a.expires_at,a.verification_state,a.access_state,a.activated_at,
          b.booking_date,b.source,b.status::text AS booking_status,
          p.status::text AS payment_status,p.amount,p.confirmed_at AS payment_confirmed_at,
          COALESCE(b.grand_total,b.total_price) AS amount_due
        FROM sport_center.x904_nonmember_daily_access a
        JOIN sport_center.sport_bookings b ON b.id=a.booking_id
        JOIN sport_center.sport_payments p ON p.id=a.payment_id AND p.booking_id=b.id
        WHERE a.booking_id=${bookingId} AND a.device_serial='TDBD234200545'
          AND a.identity_type='card' AND b.source='admin' FOR UPDATE OF a,b,p`);
      if (found.rows.length !== 1) return { reason: "grant_missing" };
      const row = found.rows[0] as any;
      if (String(row.identity_label) !== expectedCardCode ||
          String(row.grant_revision) !== expectedGrantRevision) return { reason: "stale_card_review" };
      const wib = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" });
      const currentDay = wib.slice(0, 10);
      const currentHour = Number(wib.slice(11, 13));
      if (String(row.booking_date).slice(0,10) !== currentDay || currentHour < 6 || currentHour >= 23 ||
          row.booking_status !== "confirmed" || row.payment_status !== "confirmed" ||
          row.payment_confirmed_at == null || row.confirmed_at == null ||
          new Date(String(row.confirmed_at)).getTime() !== new Date(String(row.payment_confirmed_at)).getTime() ||
          !Number.isFinite(Number(row.amount_due)) || Number(row.amount_due) <= 0 ||
          !Number.isFinite(Number(row.amount)) || Number(row.amount) < Number(row.amount_due) ||
          row.expires_at == null ||
          row.access_state !== "pending" || row.verification_state !== "pending" ||
          row.activated_at != null) return { reason: "not_ready" };
      const matchingPayments = await tx.execute(sql`SELECT count(*)::int AS n
        FROM sport_center.sport_payments
        WHERE booking_id=${bookingId} AND status::text='confirmed'`);
      if (Number(matchingPayments.rows[0]?.n) !== 1) return { reason: "payment_ambiguous" };
      const inventory = await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)}
          AND device_uid=${Number(row.device_uid)} AND device_role=0
          AND regexp_replace(upper(display_name),'[[:space:]]+','','g') =
            regexp_replace(upper(${String(row.identity_label)}::text),'[[:space:]]+','','g')`);
      const mappedCard = resolveX904NonmemberCard(String(row.identity_label));
      if (inventory.rows.length !== 1 || !mappedCard ||
          mappedCard.userPin !== String(row.user_pin) ||
          mappedCard.deviceUid !== Number(row.device_uid)) return { reason: "identity_changed" };
      const memberOwned = await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_member_mapping
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)} LIMIT 1`);
      if (memberOwned.rows.length) return { reason: "member_ownership_conflict" };
      // Validate only the newest complete machine snapshot. Filtering by Group 2
      // before ORDER BY could otherwise accept an older Group 2 observation even
      // when a newer snapshot places the same card in Group 1.
      const snapshot = await tx.execute(sql`SELECT 1 FROM (
          SELECT observed_at,user_count,users FROM sport_center.gym_x904_access_snapshots
          WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1
        ) s
        WHERE s.observed_at>=now()-interval '5 minutes' AND s.observed_at<=now()
          AND jsonb_typeof(s.users)='array' AND jsonb_array_length(s.users)=s.user_count
          AND (SELECT count(*) FROM jsonb_array_elements(s.users) u WHERE u->>'pin'=${String(row.user_pin)})=1
          AND (SELECT count(*) FROM jsonb_array_elements(s.users) u
            WHERE u->>'pin'=${String(row.user_pin)} AND u->>'group'='2'
              AND u->>'role'='0' AND u->>'enabled'='true'
              AND regexp_replace(upper(coalesce(u->>'name','')),'[[:space:]]+','','g') =
                  regexp_replace(upper(${String(row.identity_label)}::text),'[[:space:]]+','','g'))=1`);
      if (snapshot.rows.length !== 1) return { reason: "machine_not_ready" };
      const overlap = await tx.execute(sql`SELECT 1 FROM sport_center.x904_nonmember_daily_access
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)}
          AND access_id<>${Number(row.access_id)} AND access_state IN ('pending','active','review_required') LIMIT 1`);
      if (overlap.rows.length) return { reason: "identity_busy" };
      // Do not hand out a card while a previous activation/suspension command
      // for its physical PIN is still pending at the device executor.
      const inFlight = await tx.execute(sql`SELECT 1 FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)}
          AND state IN ('queued','claimed') LIMIT 1`);
      if (inFlight.rows.length) return { reason: "machine_command_in_flight" };
      // Even failed commands for this grant indicate unresolved prior device
      // activity. A new witnessed handover may not erase that evidence.
      const grantHistory = await tx.execute(sql`SELECT 1 FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND payload->>'accessId'=${String(row.access_id)} LIMIT 1`);
      if (grantHistory.rows.length) return { reason: "grant_command_exists" };
      // Claim the actual physical card in the same transaction as handover.
      // ADMINVIS-HANDOVER is an internal audit key, not a bank receipt.
      const existingCard = await tx.execute(sql`SELECT 1
        FROM sport_center.gym_vis_card_reservations
        WHERE device_serial='TDBD234200545'
          AND (card_code=${String(row.identity_label)} OR booking_id=${bookingId})
          AND state IN ('reserved','collected') LIMIT 1`);
      if (existingCard.rows.length) return { reason: "card_already_claimed" };
      const claimed = await tx.execute(sql`INSERT INTO sport_center.gym_vis_card_reservations
        (booking_id,payment_id,device_serial,card_code,user_pin,device_uid,
         state,funds_reference,funds_verified_by,collected_at)
        VALUES (${bookingId},${Number(row.payment_id)},'TDBD234200545',
          ${String(row.identity_label)},${String(row.user_pin)},${Number(row.device_uid)},
          'collected',${'ADMINVIS-HANDOVER-' + Number(row.payment_id)},
          ${'STAFF-HANDOVER-' + Number((req as any).user?.userId ?? 0)},now())
        RETURNING id`);
      if (claimed.rows.length !== 1) return { reason: "card_claim_failed" };
      const updated = await tx.execute(sql`UPDATE sport_center.x904_nonmember_daily_access
        SET verification_state='verified'
        WHERE access_id=${Number(row.access_id)} AND verification_state='pending'
          AND access_state='pending' AND activated_at IS NULL
        RETURNING access_id`);
      // The custody insert has already occurred inside this transaction.
      // A suppressed/denied update must roll it back, never commit a collected
      // card while leaving the grant unverified and reporting a failed handover.
      if (updated.rows.length !== 1) throw new Error("X904_ADMIN_CARD_HANDOVER_CONFLICT");
      return { accessId: Number(row.access_id), cardCode: String(row.identity_label) };
    });
    if (!("accessId" in outcome)) {
      const message = outcome.reason === "stale_card_review"
        ? "Kartu atau status akses berubah setelah pemeriksaan. Muat ulang dan konfirmasi kartu yang benar."
        : outcome.reason === "card_already_claimed"
        ? "Kartu VIS masih terikat pada reservasi lama. Catat pengembalian fisik booking lama setelah ACK suspend dan read-back terverifikasi."
        : outcome.reason === "identity_busy"
          ? "Kartu VIS masih memiliki hak akses lain. Jangan serahkan kartu."
          : outcome.reason === "machine_command_in_flight"
            ? "Perintah mesin X904 masih berlangsung. Tunggu ACK dan periksa ulang."
            : outcome.reason === "grant_command_exists"
              ? "Hak akses ini sudah memiliki riwayat perintah mesin. Pemeriksaan manual diperlukan."
              : outcome.reason === "member_ownership_conflict"
                ? "Identitas kartu terikat membership. Jangan serahkan kartu."
                : outcome.reason === "machine_not_ready" || outcome.reason === "identity_changed"
              ? "Identitas atau snapshot Group 2 X904 belum valid. Periksa mesin sebelum serah-terima."
              : "Penyerahan VIS ditahan: booking, pembayaran, kartu, atau mesin belum siap.";
      res.status(409).json({ code: outcome.reason, error: message });
      return;
    }
    // The card claim and authorization have already committed atomically.
    wakeX904CollectedVisAfterHandover(true);
    // An optional audit-write outage must not falsely report a failed handover
    // and encourage an operator to repeat it. The collected inventory row is
    // independently durable evidence of the physical handover.
    await logAudit({
      action: "GYM_ADMIN_BOOKING_CARD_PHYSICAL_HANDOVER",
      entity: "booking",
      entityId: bookingId,
      after: { accessId: outcome.accessId, cardCode: outcome.cardCode, witnessed: true, identityChecked: true,
        accessState: "pending", verificationState: "verified", actorRole: principal },
    }).catch(error => console.error("[x904-admin-card-handover] audit failed after commit", error));
    res.json({ success: true, accessId: outcome.accessId, cardCode: outcome.cardCode,
      accessState: "pending", message: "Penyerahan kartu dicatat; aktivasi tetap menunggu worker dan ACK X904." });
  } catch (error) {
    console.error("[x904-admin-card-handover]", error);
    res.status(503).json({ error: "Penyerahan kartu tidak dapat diverifikasi; tidak ada perintah X904 dikirim." });
  }
});

// Assign a physical VIS card to an EXISTING paid Gym booking. Never create a
// duplicate booking/payment and never issue an X904 device command here.
// Handover and device read-back are separate, mandatory gates.
router.post("/bookings/:bookingId/x904-vis-reserve", authMiddleware, async (req, res) => {
  const authorization = String(req.headers.authorization ?? "");
  const principal = authorization.startsWith("Bearer ")
    ? verifyToken(authorization.slice(7)) : null;
  if (!principal?.userId || !isOperationalBookingRole(principal.role)) {
    res.status(403).json({ error: "Hanya petugas booking yang dapat menetapkan kartu VIS." });
    return;
  }
  const bookingId = Number(req.params.bookingId);
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0 ||
      req.body?.identityChecked !== true) {
    res.status(400).json({ error: "Booking dan identitas pengunjung wajib diverifikasi petugas." });
    return;
  }
  try {
    const [booking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.id, bookingId)).limit(1);
    if (!booking || booking.source !== "web" || booking.status !== "confirmed" ||
        booking.payerType !== "personal" || booking.bookingType === "event") {
      res.status(409).json({ error: "Hanya booking web GYM personal yang sudah dikonfirmasi yang dapat memakai penetapan VIS ini." });
      return;
    }
    const [facility] = await db.select().from(facilitiesTable)
      .where(eq(facilitiesTable.id, booking.facilityId)).limit(1);
    if (!facility || !isGymFacility(facility)) {
      res.status(409).json({ error: "Penetapan VIS hanya tersedia untuk booking GYM." });
      return;
    }
    // The field operator never enters a bank statement reference or attests
    // to a bank account they cannot access. Reuse exactly one previously
    // confirmed booking payment, with proof and exact amount rechecked under
    // the VIS transaction lock. ADMINPAY is an internal payment identity,
    // NOT independent bank settlement confirmation.
    const confirmedPayments = await db.select({ id: paymentsTable.id })
      .from(paymentsTable)
      .where(and(eq(paymentsTable.bookingId, booking.id), eq(paymentsTable.status, "confirmed")))
      .limit(2);
    if (confirmedPayments.length !== 1) {
      res.status(409).json({
        code: "payment_ambiguous",
        error: "Pembayaran belum terkonfirmasi atau terdapat lebih dari satu pembayaran terkonfirmasi. Minta verifikasi bagian keuangan.",
      });
      return;
    }
    const confirmedPaymentId = Number(confirmedPayments[0].id);
    const result = await autoReserveVisAfterFundsVerified({
      orderNumber: booking.orderNumber,
      officialBankReference: `ADMINPAY-${confirmedPaymentId}`,
      officialFundsChecked: true,
      confirmedPaymentId,
      verifiedBy: `PAYMENT-CONFIRMED-${principal.userId}`,
      allowWebBooking: true,
    });
    await logAudit({
      userId: principal.userId,
      userRole: principal.role,
      action: "GYM_VIS_EXISTING_WEB_BOOKING_RESERVED",
      entity: "booking",
      entityId: booking.id,
      after: { cardCode: result.cardCode, state: result.state, newReservation: result.newReservation,
        confirmedPaymentId, evidenceType: "existing_confirmed_payment", bankSettlementIndependentlyChecked: false },
      ...getClientInfo(req),
    });
    res.json({ success: true, ...result, message: "Kartu VIS direservasi untuk booking yang sudah dibayar; serah-terima fisik dan ACK mesin masih wajib." });
  } catch (error) {
    if (error instanceof VisReservationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    req.log.error({ err: error }, "Reserve VIS for existing web booking failed");
    res.status(503).json({ error: "Reservasi VIS tidak tersedia. Tidak ada akses baru diterbitkan." });
  }
});

router.post("/bookings", async (req, res) => {
  // Declared outside try so the catch block can release the advisory lock on error
  let slotLockKey: { fId: number; dInt: number } | null = null;
  try {
    const { customerName, customerEmail, facilityId, bookingDate, notes, promoCode, discountAmount, customerType } = req.body;

    const normalizedCustomerName = String(customerName ?? "").trim();
    const normalizedFacilityId = Number(facilityId);
    const normalizedBookingDate = String(bookingDate ?? "").trim();
    const normalizedCustomerPhone = String(req.body.customerPhone ?? "").trim();

    if (
      !normalizedCustomerName ||
      !normalizedCustomerPhone ||
      !Number.isInteger(normalizedFacilityId) ||
      normalizedFacilityId <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(normalizedBookingDate)
    ) {
      res.status(400).json({
        error: "Data booking belum lengkap. Nama, nomor WhatsApp, fasilitas, dan tanggal wajib diisi.",
      });
      return;
    }

    let additionalCharges: ReturnType<typeof normalizeAdditionalCharges>;
    try {
      additionalCharges = normalizeAdditionalCharges(req.body.additionalCharges);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Biaya tambahan tidak valid" });
      return;
    }
    const customerPhone: string = normalizePhone(normalizedCustomerPhone);
    const bookingSource: string = req.body.source || "";
    const adminPaymentChoice = req.body.adminPaymentChoice === "paid" ? "paid" : "unpaid";
    const rawBookingType = req.body.bookingType;
    const bookingType: "regular" | "event" = rawBookingType === "event" ? "event" : "regular";
    const isEvent = bookingType === "event";
    let { startTime, durationHours } = req.body;

    // Deteksi user yang sedang login (opsional — tidak wajib)
    let loggedInUserId: number | null = null;
    let loggedInUser: (typeof usersTable.$inferSelect) | null = null;
    let loggedInRole: string | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader) {
      const payload = authHeader.startsWith("Bearer ") ? verifyToken(authHeader.slice(7)) : null;
      if (!payload?.userId) {
        res.status(401).json({ error: "Sesi tidak valid. Silakan masuk kembali." });
        return;
      }
      const [u] = await db.select().from(usersTable).where(eq(usersTable.id, payload.userId)).limit(1);
      if (!u || !isSessionCurrent(payload.role, { role: u.role, status: u.accountStatus })) {
        res.status(401).json({ error: "Akun atau hak akses telah berubah. Silakan masuk kembali." });
        return;
      }
      loggedInUserId = payload.userId;
      loggedInRole = payload.role;
      loggedInUser = u;
    }
    // Deteksi apakah request berasal dari admin (role selain customer)
    const isAdminRequest = !!loggedInRole && loggedInRole !== "customer";
    if (additionalCharges.length > 0 && !canSubmitAdditionalCharges(loggedInRole)) {
      res.status(401).json({ error: "Login sebagai customer atau operator diperlukan untuk menambahkan biaya tambahan" });
      return;
    }

    // Deteksi apakah company customer dengan tagihan bulanan
    // Prioritas 1: explicit companyCustomerId di body — HANYA boleh dari admin
    // Prioritas 2: customerId di body yang merujuk ke company customer — HANYA dari admin
    // Prioritas 3: loggedInUser sendiri adalah company customer (dari token customer)
    // Prioritas 4: logged-in customer memilih company billing via verifikasi karyawan
    let companyBillingUser: (typeof usersTable.$inferSelect) | null = null;
    // Pending: ada company_users link tapi belum approved/enabled → waiting_confirmation
    let pendingCompanyUser: (typeof usersTable.$inferSelect) | null = null;
    // Admin mengirim companyCustomerId dari form Perusahaan (non-admin pun bisa kirim untuk Prioritas 4)
    const explicitCompanyId = req.body.companyCustomerId ? Number(req.body.companyCustomerId) : null;
    const bodyCustomerId = isAdminRequest && req.body.customerId ? Number(req.body.customerId) : null;
    if (explicitCompanyId && isAdminRequest) {
      const [cu] = await db.select().from(usersTable).where(eq(usersTable.id, explicitCompanyId)).limit(1);
      if (cu?.accountType === "company") {
        if (cu.allowMonthlyBilling) {
          companyBillingUser = cu;
        } else {
          // Perusahaan terdaftar tapi billing belum diaktifkan → pending
          pendingCompanyUser = cu;
        }
      }
    } else if (loggedInUser?.accountType === "company" && explicitCompanyId === loggedInUserId) {
      // Prioritas 3a: akun perusahaan booking untuk dirinya sendiri (companyCustomerId = userId sendiri)
      if (loggedInUser.allowMonthlyBilling) {
        companyBillingUser = loggedInUser;
      } else {
        pendingCompanyUser = loggedInUser;
      }
    } else if (bodyCustomerId && !explicitCompanyId) {
      // Admin membooking atas nama user perusahaan — infer dari customerId
      const [cu] = await db.select().from(usersTable).where(eq(usersTable.id, bodyCustomerId)).limit(1);
      if (cu?.accountType === "company" && cu?.allowMonthlyBilling) companyBillingUser = cu;
    } else if (loggedInUser?.accountType === "company" && loggedInUser?.allowMonthlyBilling) {
      companyBillingUser = loggedInUser;
    } else if (!isAdminRequest && loggedInUserId && req.body.payerType === "company" && explicitCompanyId) {
      // Prioritas 4: customer yang sudah diverifikasi sebagai karyawan memilih tagih ke perusahaan
      const [companyUserRecord] = await db.select().from(companyUsersTable)
        .where(and(
          eq(companyUsersTable.customerId, loggedInUserId),
          eq(companyUsersTable.companyId, explicitCompanyId),
          eq(companyUsersTable.verificationStatus, "approved"),
          eq(companyUsersTable.corporateBillingEnabled, true),
        ))
        .limit(1);
      if (companyUserRecord) {
        const [companyAccount] = await db.select().from(usersTable)
          .where(eq(usersTable.id, explicitCompanyId)).limit(1);
        if (companyAccount) companyBillingUser = companyAccount;
      } else {
        // Ada company_users link tapi pending atau billing belum aktif
        const [pendingRecord] = await db.select().from(companyUsersTable)
          .where(and(
            eq(companyUsersTable.customerId, loggedInUserId),
            eq(companyUsersTable.companyId, explicitCompanyId),
          )).limit(1);
        if (pendingRecord) {
          const [companyAccount] = await db.select().from(usersTable)
            .where(eq(usersTable.id, explicitCompanyId)).limit(1);
          if (companyAccount) pendingCompanyUser = companyAccount;
        }
      }
    }
    const isCompanyBilling = !!companyBillingUser;
    // Only an authenticated admin-created Corporate booking may suppress the
    // customer-facing booking-created WhatsApp. Admin/group reports stay enabled.
    const suppressCustomerBookingWhatsApp =
      isAdminRequest && bookingSource === "admin" &&
      req.body.suppressCustomerWhatsApp === true &&
      req.body.payerType === "company";
    const isPendingCompany = !isCompanyBilling && !!pendingCompanyUser;
    const effectiveCompanyCustomerId = companyBillingUser?.id ?? pendingCompanyUser?.id ?? null;
    // customerId: admin → bodyCustomerId atau null; admin_booking/customer → bodyCustomerId atau loggedInUserId
    // Admin-created guest bookings have no registered customer identity. Never
    // implicitly attach them to the logged-in operator (including super_admin).
    const isAdminGuestBooking = isAdminRequest && bookingSource === "admin" && req.body.customerId === null;
    // A staff session is never the customer's identity, including when the
    // staff member opens the public/web booking form for a walk-in guest.
    // Keep bookedByUserId as the operator audit field instead.
    const staffPersonalBooking = isAdminRequest && !isCompanyBilling && !isPendingCompany;
    if (staffPersonalBooking && bodyCustomerId) {
      const [selectedCustomer] = await db.select({ role: usersTable.role })
        .from(usersTable).where(eq(usersTable.id, bodyCustomerId)).limit(1);
      if (!selectedCustomer || selectedCustomer.role !== "customer") {
        res.status(400).json({ error: "Akun petugas tidak boleh ditetapkan sebagai identitas pelanggan." });
        return;
      }
    }
    const effectiveCustomerId = staffPersonalBooking
      ? bodyCustomerId
      : isAdminGuestBooking ? null : bodyCustomerId ?? (loggedInRole !== "admin" ? loggedInUserId : null);
    const activityType = req.body.activityType || null;
    let numberOfPeople = req.body.numberOfPeople == null ? null : Number(req.body.numberOfPeople);
    const idCardNumber = String(req.body?.idCardNumber || "").trim().toUpperCase() || null;

    const isAp = customerType === "angkasa_pura";
    if (isAp && !idCardNumber) {
      res.status(400).json({ error: "Nomor ID Card wajib untuk customer Angkasa Pura" });
      return;
    }

    // ── Security: personal user TIDAK BOLEH submit payerType=company tanpa verifikasi ──
    const requestedPayerType = req.body.payerType;
    if (!isAdminRequest && requestedPayerType === "company" && !isCompanyBilling && !isPendingCompany) {
      res.status(403).json({
        error: "Booking Corporate tidak diizinkan. Anda harus menjadi karyawan terverifikasi perusahaan terlebih dahulu.",
      });
      return;
    }

    // ── Fetch settings untuk payment_deadline_hours ──────────────────────────
    const [appSettings] = await db.select({
      paymentDeadlineHours: settingsTable.paymentDeadlineHours,
    }).from(settingsTable).limit(1);
    const deadlineHours = Math.max(1, parseInt(appSettings?.paymentDeadlineHours ?? "24") || 24);

    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, normalizedFacilityId)).limit(1);
    if (!facility) {
      res.status(404).json({ error: "Facility not found" });
      return;
    }

    // Legacy Gym records may still have booking_mode = time_slot. Gym access
    // is per visit, so identify it by name/category as a safe fallback.
    const isWalkIn = isGymFacility(facility);
    // Historical admin Gym bookings can reuse a VIS identity as a reference,
    // without creating a new access grant that might affect the physical door.
    const isHistoricalGymNonmember = isWalkIn &&
      /gym|fitness/i.test(String(facility.name ?? "") + " " + String(facility.category ?? "")) &&
      isAdminRequest && bookingSource === "admin" && isOperationalBookingRole(loggedInRole) &&
      normalizedBookingDate < getTodayWIB();
    // Staff must reuse an already paid web Gym booking for the SAME visitor,
    // date and facility rather than creating a second booking solely to
    // generate a VIS grant. Ordinary repeat visits without a VIS selection
    // keep their existing workflow.
    if (isWalkIn && isAdminRequest && bookingSource === "admin" &&
        req.body.x904IdentityType === "card" && normalizedBookingDate === getTodayWIB()) {
      const existingPaid = await db.execute(sql`SELECT b.id,b.order_number
        FROM sport_center.sport_bookings b
        JOIN sport_center.sport_payments p ON p.booking_id=b.id
        WHERE b.facility_id=${normalizedFacilityId}
          AND b.booking_date=${normalizedBookingDate}
          AND b.source IN ('web','gym_public_guest')
          AND b.status::text='confirmed' AND p.status::text='confirmed'
          AND b.customer_phone=${customerPhone}
          AND upper(btrim(b.customer_name))=upper(btrim(${normalizedCustomerName}))
        ORDER BY b.id DESC LIMIT 1`);
      if (existingPaid.rows.length) {
        const original = existingPaid.rows[0] as any;
        res.status(409).json({
          code: "EXISTING_PAID_GYM_BOOKING",
          error: `Pengunjung sudah memiliki booking GYM terbayar ${String(original.order_number)}. Buka booking tersebut dan tetapkan kartu VIS di sana, tanpa membuat pembayaran atau booking baru.`,
          existingBookingId: Number(original.id),
          existingOrderNumber: String(original.order_number),
        });
        return;
      }
    }
    let verifiedX904Identity: { identityType: "pin" | "card"; identityLabel: string; userPin: string; deviceUid: number; displayName: string } | null = null;
    let x904VisitorName: string | null = null;
    const hasX904Identity = req.body.x904IdentityType != null || req.body.x904IdentityValue != null;
    const requiresGymIdentity = isWalkIn &&
      /gym|fitness/i.test(String(facility.name ?? "") + " " + String(facility.category ?? "")) &&
      !isHistoricalGymNonmember && !isCompanyBilling && !isPendingCompany && !isEvent && !isAp;
    if (requiresGymIdentity && !hasX904Identity) {
      const query = new URLSearchParams({ date: normalizedBookingDate });
      const bookingUrl = isOperationalBookingRole(loggedInRole)
        ? `/admin/checkout?${query.toString()}&facilityId=${normalizedFacilityId}`
        : `/wa/booking/${normalizedFacilityId}?${query.toString()}&nonmember=1&self=1`;
      res.status(422).json({
        code: "GYM_IDENTITY_REQUIRED",
        error: "Booking Gym harian memerlukan PIN atau kartu VIS. Lanjutkan melalui formulir booking Gym.",
        bookingUrl,
      });
      return;
    }
    if (hasX904Identity) {
      if (!isWalkIn || !/gym|fitness/i.test(String(facility.name ?? "") + " " + String(facility.category ?? "")) ||
          !isAdminRequest || bookingSource !== "admin" || isCompanyBilling || isEvent ||
          !["pin", "card"].includes(String(req.body.x904IdentityType))) {
        res.status(400).json({ error: "Identitas X904 hanya untuk booking Gym nonmember oleh admin." }); return;
      }
      const identityType = req.body.x904IdentityType as "pin" | "card";
      const identityValue = String(req.body.x904IdentityValue ?? "").trim().toUpperCase();
      const card = identityType === "card" ? resolveX904NonmemberCard(identityValue) : null;
      if ((identityType === "card" && !card) || (identityType === "pin" && !/^[0-9]{1,8}$/.test(identityValue))) {
        res.status(400).json({ error: "Kartu/PIN X904 tidak valid." }); return;
      }
      if (identityType === "card") {
        x904VisitorName = normalizeX904VisitorName(req.body.x904VisitorName);
        if (!isHistoricalGymNonmember && !x904VisitorName) {
          res.status(400).json({ error: "Nama pengunjung pemakai kartu VIS wajib diisi (2–100 karakter)." });
          return;
        }
        if (req.body.x904VisitorName != null && String(req.body.x904VisitorName).trim() && !x904VisitorName) {
          res.status(400).json({ error: "Nama pengunjung tidak valid." });
          return;
        }
      }
      const userPin = card ? card.userPin : identityValue;
      const inventory = await db.execute(sql`SELECT user_pin,device_uid,display_name,device_role FROM sport_center.gym_x904_lan_users WHERE device_serial='TDBD234200545' AND user_pin=${userPin}`);
      if (inventory.rows.length !== 1) { res.status(409).json({ error: "Identitas X904 tidak ditemukan atau tidak unik." }); return; }
      const row = inventory.rows[0] as any;
      if (Number(row.device_role) !== 0 || !Number.isSafeInteger(Number(row.device_uid)) || Number(row.device_uid) <= 0 ||
          (card && (Number(row.device_uid) !== card.deviceUid || String(row.display_name ?? "").replace(/\s+/g, "").toUpperCase() !== card.displayName.replace(/\s+/g, "").toUpperCase()))) {
        res.status(409).json({ error: "Identitas X904 tidak cocok dengan inventaris mesin." }); return;
      }
      // Ordinary PINs must be explicitly approved in the nonmember registry.
      // A valid device inventory entry alone (including test PINs) is NOT
      // authorization to create a paid 12-hour door entitlement.
      if (identityType === "pin") {
        const registry = await db.execute(sql`SELECT 1
          FROM sport_center.x904_verified_nonmember_identities
          WHERE device_serial='TDBD234200545' AND user_pin=${userPin}
            AND device_uid=${Number(row.device_uid)}
            AND upper(regexp_replace(trim(display_name), '[[:space:]]+', ' ', 'g')) =
                upper(regexp_replace(trim(${String(row.display_name)}::text), '[[:space:]]+', ' ', 'g'))
            AND verification_state='verified' AND revoked_at IS NULL LIMIT 1`);
        if (registry.rows.length !== 1) {
          res.status(409).json({ error: "PIN nonmember belum terverifikasi pada registry X904. Verifikasi identitas lewat admin sebelum membuat booking berbayar." });
          return;
        }
      }
      // Fail closed before booking/payment for ordinary PINs owned by members or exempt roles.
      if (identityType === "pin") {
        const ownership = await db.execute(sql`SELECT 1 FROM sport_center.gym_x904_member_mapping
          WHERE device_serial='TDBD234200545' AND user_pin=${userPin} LIMIT 1`);
        if (ownership.rows.length > 0 || ['12', '79', '237'].includes(userPin)) {
          res.status(409).json({ error: "PIN X904 memiliki kepemilikan membership atau pengecualian akses; tidak dapat digunakan untuk booking nonmember otomatis." });
          return;
        }
      }
      // An unresolved *historical* review_required grant must not block a
      // new verified booking. Pending or physically active grants are still
      // exclusive to prevent two simultaneous access owners for one PIN.
      const liveAccess = await db.execute(sql`
        SELECT access_id FROM sport_center.x904_nonmember_daily_access
        WHERE device_serial='TDBD234200545' AND user_pin=${userPin}
          AND access_state IN ('pending','active') LIMIT 1`);
      if (liveAccess.rows.length) {
        res.status(409).json({ error: "PIN/kartu X904 masih memiliki akses berjalan atau aktivasi tertunda. Selesaikan akses sebelumnya sebelum membuat booking baru." });
        return;
      }
      if (card && !isHistoricalGymNonmember) {
        const available = await db.execute(adminVisAvailableCardsSql());
        if (!available.rows.some(item => String(item.code) === identityValue)) {
          res.status(409).json({ code: "VIS_CARD_UNAVAILABLE",
            error: "Kartu VIS masih terikat atau kondisi mesin belum aman. Pilih kartu lain atau selesaikan pengembalian lama." });
          return;
        }
      }
      verifiedX904Identity = { identityType, identityLabel: card ? identityValue : `PIN:${identityValue}`, userPin: String(row.user_pin), deviceUid: Number(row.device_uid), displayName: String(row.display_name).trim() };
    }
    // Ordinary current/future Gym admissions must carry a verified identity.
    // Historical, company, event and AP accounting flows retain their own rules.
    if (isWalkIn) {
      // Gym walk-in: no time slot required, flat rate per visit
      if (numberOfPeople == null) numberOfPeople = 1;
      if (!Number.isInteger(numberOfPeople) || numberOfPeople < 1 || numberOfPeople > 20) {
        res.status(400).json({ error: "Jumlah orang harus berupa bilangan bulat antara 1 dan 20" });
        return;
      }
      startTime = facility.openTime;
      durationHours = 1;
    } else {
      // Jumlah orang hanya berlaku untuk fasilitas walk-in seperti gym.
      numberOfPeople = null;
      // Time slot booking validations
      if (!startTime || !durationHours) {
        res.status(400).json({ error: "startTime and durationHours required" });
        return;
      }
      const parsedDurationHours = Number(durationHours);
      if (!Number.isInteger(parsedDurationHours) || parsedDurationHours < 1) {
        res.status(400).json({ error: "durationHours harus berupa bilangan bulat minimal 1 jam" });
        return;
      }
      durationHours = parsedDurationHours;

      // Operational accounts may record bookings retroactively. Regular
      // customers must still book only future dates and time slots.
      if (!isOperationalBookingRole(loggedInRole)) {
        const todayWIB = getTodayWIB();
        if (bookingDate < todayWIB) {
          res.status(400).json({ error: "Tidak dapat booking tanggal yang sudah lewat" });
          return;
        }
        if (bookingDate === todayWIB) {
          const slotMinutes = timeToMinutesLocal(startTime);
          const nowMinutes = getNowMinutesWIB();
          if (slotMinutes <= nowMinutes) {
            res.status(400).json({ error: "Tidak dapat booking slot yang sudah lewat" });
            return;
          }
        }
      }

      // Validate within operating hours
      const openMin = timeToMinutesLocal(facility.openTime);
      const effectiveCloseTime = getEffectiveCloseTime(facility);
      const closeMin = closeTimeToMinutes(effectiveCloseTime);
      const startMin = timeToMinutesLocal(startTime);
      const endMin = startMin + durationHours * 60;
      if (startMin < openMin || endMin > closeMin) {
        res.status(400).json({ error: `Booking harus dalam jam operasional ${facility.openTime}–${effectiveCloseTime}` });
        return;
      }

      // Conflict check — advisory lock 2-param per (facilityId, date) cegah double booking
      const endTime = addHours(startTime, durationHours);
      const _slotFId = Number(facilityId);
      const _slotDInt = parseInt(bookingDate.replace(/-/g, ""), 10);
      await db.execute(sql`SELECT pg_advisory_lock(${_slotFId}, ${_slotDInt})`);
      slotLockKey = { fId: _slotFId, dInt: _slotDInt };
      const conflicting = await db.select().from(bookingsTable).where(
        and(eq(bookingsTable.facilityId, _slotFId), eq(bookingsTable.bookingDate, bookingDate))
      );
      const active = conflicting.filter((b) => !INACTIVE_STATUSES.includes(b.status));
      const conflict = active.some((b) => {
        const bStart = timeToMinutesLocal(b.startTime);
        const bEnd = timeToMinutesLocal(b.endTime);
        const sMin = timeToMinutesLocal(startTime);
        const eMin = timeToMinutesLocal(endTime);
        return sMin < bEnd && eMin > bStart;
      });
      if (conflict) {
        await db.execute(sql`SELECT pg_advisory_unlock(${slotLockKey.fId}, ${slotLockKey.dInt})`);
        slotLockKey = null;
        res.status(409).json({ error: "Slot waktu ini sudah dipesan. Pilih jam lain." });
        return;
      }
    }

    const endTime = addHours(startTime, durationHours);
    // Gym/walk-in pricing is per person; time-slot facilities remain per duration.
    const requestedCustomPrice = req.body.customPrice == null || req.body.customPrice === ""
      ? null
      : Number(req.body.customPrice);
    if (isCustomPriceFacility(facility) && (
      requestedCustomPrice == null ||
      !Number.isFinite(requestedCustomPrice) ||
      requestedCustomPrice <= 0
    )) {
      res.status(400).json({ error: "Harga Konsumsi wajib diisi dengan nominal lebih dari 0" });
      return;
    }
    const basePrice = isCustomPriceFacility(facility)
      ? Math.round(requestedCustomPrice!)
      : Number(facility.pricePerHour) * (isWalkIn ? numberOfPeople! : durationHours);

    // ── Auto-verifikasi & diskon member AP2 ─────────────────────────────────
    // Jika customer adalah angkasa_pura dan ID card ditemukan di ap_members (aktif),
    // diskon langsung diterapkan saat booking dibuat (verificationStatus → "verified").
    // Jika tidak ditemukan → tetap "pending" untuk verifikasi manual admin.
    let apAutoVerified = false;
    let apAutoDiscountAmount = 0;
    if (isAp && idCardNumber) {
      const [apMember] = await db.select().from(apMembersTable)
        .where(and(eq(apMembersTable.idCardNumber, idCardNumber), eq(apMembersTable.isActive, true)))
        .limit(1);
      if (!apMember || normalizePhone(apMember.phone ?? "") !== customerPhone) {
        res.status(400).json({ error: "ID Card AP tidak aktif atau nomor WhatsApp tidak cocok dengan data Member AP." });
        return;
      }
      if (apMember) {
        const [apSetting] = await db.select().from(discountSettingsTable)
          .where(and(eq(discountSettingsTable.customerType, "angkasa_pura"), eq(discountSettingsTable.isActive, true)))
          .limit(1);
        if (apSetting && (Number(apSetting.discountAmount ?? 0) > 0 || apSetting.discountPercentage > 0)) {
          // AP Multiguna memakai harga khusus Rp300.000/jam, bukan diskon
          // persentase umum AP. Ini juga harus berlaku pada auto-verifikasi;
          // booking yang auto-verified tidak akan melewati endpoint /verify.
          apAutoDiscountAmount = getApDiscount(
            basePrice,
            apSetting,
            isMultigunaFacility(facility),
            durationHours,
          ).amount;
          apAutoVerified = true;
        } else {
          // Member valid tapi diskon nonaktif → tetap auto-verified
          apAutoVerified = true;
        }
      }
    }

    // ── Diskon Event 21,4% ───────────────────────────────────────────────────
    const eventDiscountAmountCalc = isEvent ? calculateEventDiscount(basePrice) : 0;

    const discount = isAp
      ? apAutoDiscountAmount
      : isEvent
        ? eventDiscountAmountCalc
        : Math.min(Number(discountAmount) || 0, basePrice);
    const totalPrice = basePrice - discount + additionalChargesTotal(additionalCharges);
    const taxCalc = await resolveCustomerTax(totalPrice, {
      customerId: effectiveCustomerId,
      companyCustomerId: effectiveCompanyCustomerId,
      bookingDate,
    });
    const pphCalc = await resolveWithholdingTax(
      companyBillingUser?.id,
      taxCalc.grandTotal,
      taxCalc.dpp,
    );
    const orderNumber = await generateBookingOrderNumber();

    // groupRef dari cart checkout (frontend kirim saat multi-lapangan)
    const incomingGroupRef: string | null = req.body.groupRef
      ? String(req.body.groupRef).trim().slice(0, 64) || null
      : null;

    // Upsert booking_groups jika ada groupRef dari cart — HARUS sebelum insert booking
    // karena kolom bookings.group_ref punya FK ke booking_groups.group_ref (baris induk harus ada dulu)
    if (incomingGroupRef) {
      // booking_groups.total_payment menyimpan bruto agregat. PPh hanya
      // memengaruhi nominal net dibayar, bukan dasar total invoice grup.
      const payableAmount = taxCalc.grandTotal;

      const [existingGroup] = await db.select().from(bookingGroupsTable)
        .where(eq(bookingGroupsTable.groupRef, incomingGroupRef)).limit(1);

      if (existingGroup) {
        // Validasi kepemilikan: phone harus cocok (cart selalu kirim phone yang sama)
        const ownerPhone = normalizePhone(String(customerPhone));
        if (existingGroup.customerPhone && existingGroup.customerPhone !== ownerPhone) {
          // Biarkan booking tetap dibuat, tapi jangan update grup orang lain
          req.log.warn({ groupRef: incomingGroupRef }, "groupRef ownership mismatch — skipping group upsert");
        } else {
          // Akumulasi pakai grandTotal (bukan totalPrice) supaya PPN masuk
          await db.update(bookingGroupsTable)
            .set({
              totalPayment: String(Number(existingGroup.totalPayment) + payableAmount),
              updatedAt: new Date(),
            })
            .where(eq(bookingGroupsTable.groupRef, incomingGroupRef));
        }
      } else {
        // Buat grup baru
        await db.insert(bookingGroupsTable).values({
          groupRef: incomingGroupRef,
          customerName: String(customerName),
          customerPhone: normalizePhone(String(customerPhone)),
          totalPayment: String(payableAmount),
          status: "pending",
          notes: `Dari keranjang booking`,
        });
      }
    }

    const [booking] = await db.transaction(async (tx) => {
      if (verifiedX904Identity?.identityType === "card" && !isHistoricalGymNonmember) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(90400661)`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
        const available = await tx.execute(adminVisAvailableCardsSql());
        if (!available.rows.some(item => String(item.code) === verifiedX904Identity?.identityLabel)) {
          throw new VisReservationError(409, "VIS_CARD_UNAVAILABLE",
            "Kartu VIS baru saja terikat atau tidak aman. Pilih kartu lain sebelum melanjutkan pembayaran.");
        }
      }
      // Lock registry ownership for the booking transaction, so an approval
      // revoked after preflight cannot create a paid access grant.
      if (verifiedX904Identity?.identityType === "pin") {
        const verified = await tx.execute(sql`SELECT 1
          FROM sport_center.x904_verified_nonmember_identities
          WHERE device_serial='TDBD234200545'
            AND user_pin=${verifiedX904Identity.userPin}
            AND device_uid=${verifiedX904Identity.deviceUid}
            AND upper(regexp_replace(trim(display_name), '[[:space:]]+', ' ', 'g')) =
                upper(regexp_replace(trim(${verifiedX904Identity.displayName}::text), '[[:space:]]+', ' ', 'g'))
            AND verification_state='verified' AND revoked_at IS NULL
          FOR SHARE`);
        if (verified.rows.length !== 1) throw new Error("X904_NONMEMBER_REGISTRY_CHANGED");
      }
      const createdRows = await tx.insert(bookingsTable).values({
      orderNumber,
      customerId: effectiveCustomerId,
      bookedByUserId: loggedInUserId,
      source: bookingSource || "web",
      customerName,
      customerEmail: customerEmail || "",
      customerPhone,
      facilityId: Number(facilityId),
      bookingDate,
      startTime,
      endTime,
      durationHours: isWalkIn ? 1 : durationHours,
      totalPrice: String(totalPrice),
      promoCode: isAp || isEvent ? null : (promoCode || null),
      discountAmount: String(discount),
      apDiscountAmount: isAp ? String(apAutoDiscountAmount) : "0",
      bookingType,
      eventDiscountAmount: isEvent ? String(eventDiscountAmountCalc) : null,
      customerType: isAp ? "angkasa_pura" : "umum",
      idCardNumber: idCardNumber || null,
      verificationStatus: isAp ? (apAutoVerified ? "verified" : "pending") : "not_required",
      basePrice: String(basePrice),
      activityType,
      numberOfPeople,
      notes: [
        String(notes ?? "").trim(),
        ...(verifiedX904Identity?.identityType === "card" && x904VisitorName
          ? [`Pemakai kartu ${verifiedX904Identity.identityLabel}: ${x904VisitorName}`]
          : []),
        ...(isHistoricalGymNonmember && verifiedX904Identity
          ? [`X904 historis (referensi saja, tanpa akses): ${verifiedX904Identity.identityLabel} / ${verifiedX904Identity.displayName}`]
          : []),
      ].filter(Boolean).join(" | ") || null,
      groupRef: incomingGroupRef,
      // Company billing: auto-confirm KECUALI company punya requirePerBookingApproval = true
      // Pending company: waiting_confirmation (menunggu verifikasi admin perusahaan)
      status: isCompanyBilling
        ? (companyBillingUser?.requirePerBookingApproval ? "waiting_confirmation" : "confirmed")
        : (isPendingCompany ? "waiting_confirmation" : "pending_payment"),
      payerType: (isCompanyBilling || isPendingCompany) ? "company" : "personal",
      companyCustomerId: effectiveCompanyCustomerId,
      paymentRequiredNow: !isCompanyBilling && !isPendingCompany,
      billingStatus: isCompanyBilling ? "unbilled" : null,
      paymentDeadline: (isCompanyBilling || isPendingCompany) ? null : (() => {
        // Deadline = 7 hari setelah tanggal bermain (end of day WIB)
        const d = new Date(bookingDate + "T23:59:59+07:00");
        d.setDate(d.getDate() + 7);
        return d;
      })(),
      bookedForName: (isCompanyBilling || isPendingCompany) ? (req.body.bookedForName?.trim() || customerName) : null,
      bookedForPhone: (isCompanyBilling || isPendingCompany) ? (req.body.bookedForPhone?.trim() || customerPhone) : null,
       ...taxSnapshotFields(taxCalc),
       pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
       pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
       netAmount: pphCalc.enabled ? String(pphCalc.netAmount) : String(pphCalc.grossAmount),
      additionalCharges,
      vendorId: req.body.vendorId ? Number(req.body.vendorId) : null,
    }).returning();
      const created = createdRows[0];
      if (!created) throw new Error("ADMIN_BOOKING_CREATE_FAILED");
      if (verifiedX904Identity && !isHistoricalGymNonmember) {
        await tx.execute(sql`INSERT INTO sport_center.x904_nonmember_daily_access
          (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,visitor_name,booking_id,verification_state,access_state)
          VALUES ('TDBD234200545',${verifiedX904Identity.identityType},${verifiedX904Identity.identityLabel},
            ${verifiedX904Identity.userPin},${verifiedX904Identity.deviceUid},${verifiedX904Identity.displayName},
            ${x904VisitorName},${created.id},${verifiedX904Identity.identityType === 'card' ? 'pending' : 'verified'},'pending')`);
      }
      return createdRows;
    });

    if (incomingGroupRef) {
      await syncBookingGroupTotal(incomingGroupRef);
    }

    // Release slot advisory lock setelah INSERT berhasil
    if (slotLockKey) {
      await db.execute(sql`SELECT pg_advisory_unlock(${slotLockKey.fId}, ${slotLockKey.dInt})`).catch(() => {});
      slotLockKey = null;
    }

    if (promoCode && !isAp) {
      await db.update(promosTable)
        .set({ usedCount: sql`${promosTable.usedCount} + 1` })
        .where(eq(promosTable.code, String(promoCode).toUpperCase()));
    }

    // ── Auto find-or-create customer from phone ───────────────────────
    let customerAutoCreated = false;
    let customerReused = false;
    const rawPhone = String(customerPhone ?? "").trim();
    const normalizedPhone = rawPhone ? normalizePhone(rawPhone) : null;

    if (customerName && !booking.customerId) {
      try {
        // Cari existing user by phone atau by email
        let existingUser: typeof usersTable.$inferSelect | undefined;
        if (normalizedPhone) {
          [existingUser] = await db.select().from(usersTable)
            .where(and(eq(usersTable.phone, normalizedPhone), eq(usersTable.role, "customer"))).limit(1);
        }
        if (!existingUser && customerEmail) {
          [existingUser] = await db.select().from(usersTable)
            .where(and(eq(usersTable.email, String(customerEmail)), eq(usersTable.role, "customer"))).limit(1);
        }

        if (existingUser) {
          await db.update(bookingsTable).set({ customerId: existingUser.id }).where(eq(bookingsTable.id, booking.id));
          (booking as any).customerId = existingUser.id;
          customerReused = true;
          logAudit({ action: "CUSTOMER_REUSED_FROM_PHONE", entity: "booking", entityId: booking.id, after: { customerId: existingUser.id, phone: normalizedPhone }, ...getClientInfo(req) });
        } else {
          const code = await generateCustomerCode();
          const [newUser] = await db.insert(usersTable).values({
            name: String(customerName),
            phone: normalizedPhone ?? null,
            email: customerEmail ? String(customerEmail) : null,
            role: "customer",
            accountType: "personal",
            accountStatus: "active",
            registrationSource: "booking_form",
            customerCode: code,
          }).returning();
          await db.update(bookingsTable).set({ customerId: newUser.id }).where(eq(bookingsTable.id, booking.id));
          (booking as any).customerId = newUser.id;
          customerAutoCreated = true;
          logAudit({ action: "CUSTOMER_AUTO_CREATED_FROM_BOOKING", entity: "user", entityId: newUser.id, after: { name: customerName, phone: normalizedPhone, email: customerEmail }, ...getClientInfo(req) });
        }
      } catch (autoErr) {
        req.log.warn({ autoErr }, "Auto-create customer failed (non-critical)");
      }
    }

    const auditAction = isEvent
      ? "EVENT_BOOKING_CREATED"
      : isAp
        ? "ANGKASAPURA_BOOKING_CREATED"
        : isCompanyBilling
          ? "CORPORATE_BOOKING_CREATED"
          : isPendingCompany
            ? "CORPORATE_BOOKING_PENDING_CREATED"
            : "PERSONAL_BOOKING_CREATED";
    logAudit({
      action: auditAction,
      entity: "booking",
      entityId: booking.id,
      after: {
        orderNumber: booking.orderNumber,
        customerName,
        facilityId,
        bookingDate,
        payerType: booking.payerType ?? "personal",
        companyCustomerId: booking.companyCustomerId ?? null,
        status: booking.status,
      },
      ...getClientInfo(req),
    });

    // Record history
    await db.insert(bookingHistoryTable).values({
      bookingId: booking.id,
      fromStatus: null,
      toStatus: booking.status,
      changedByName: customerName,
      note: isCompanyBilling ? "Booking dibuat (Company Customer — tagihan bulanan)" : "Booking dibuat",
    });

    broadcastAvailabilityChange(Number(facilityId), bookingDate);

    // Record tax transaction (non-blocking)
    if (taxCalc.taxCode) {
      recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, bookingDate).catch(() => {});
    }

    // Sync to Bizportal (non-blocking)
    syncBookingToBizportal({ booking, facilityName: facility.name, facilityCategory: facility.category }).catch(() => {});

    // Send WA notification (non-blocking)
    if (isCompanyBilling) {
      // Notify customer (confirmed) + admin (new company booking)
      const bookingMonth = bookingDate.slice(0, 7);
      notifyCompanyBookingCreated({
        customerName,
        customerPhone,
        orderNumber: booking.orderNumber,
        facilityName: facility.name,
        bookingDate,
        startTime: booking.startTime,
        endTime: booking.endTime,
        totalPrice: totalPrice.toLocaleString("id-ID"),
        companyName: companyBillingUser!.companyName ?? companyBillingUser!.name ?? "",
        periodMonth: bookingMonth,
        picPhone: companyBillingUser!.picPhone ?? undefined,
        suppressCustomerMessage: suppressCustomerBookingWhatsApp,
      }).catch(() => {});
    } else {
      // Deadline = 7 hari setelah tanggal bermain (end of day WIB)
      const deadline = new Date(bookingDate + "T23:59:59+07:00");
      deadline.setDate(deadline.getDate() + 7);
      const deadlineStr = deadline.toLocaleString("id-ID", { timeZone: "Asia/Jakarta", hour12: false });
      const appUrl = await getBaseUrl();

      // Buat proof token agar customer dapat link upload bukti langsung dari WA
      let proofUrl = "";
      let statusUrl = "";
      try {
        if (booking.status === "pending_payment") {
          const proofToken = await createWaToken(booking.id, "upload_proof", 7);
          proofUrl = appUrl ? `${appUrl}/bukti/${proofToken}` : "";
          statusUrl = appUrl ? bookingStatusUrl(appUrl, booking.orderNumber) : "";
        }
      } catch (err) {
        console.error("[WA] Gagal buat proof token:", err);
      }

      notifyBookingCreated({
        customerName,
        customerPhone,
        orderNumber: booking.orderNumber,
        facilityName: facility.name,
        bookingDate,
        startTime: booking.startTime,
        endTime: booking.endTime,
        totalPrice: totalPrice.toLocaleString("id-ID"),
        paymentDeadline: deadlineStr,
        uploadProofUrl: proofUrl || undefined,
        statusUrl: statusUrl || undefined,
        groupRef: incomingGroupRef,
        adminReport: !(isAdminRequest && bookingSource === "admin"),
        suppressCustomerMessage: suppressCustomerBookingWhatsApp,
      }).catch((err) => console.error("[WA] notifyBookingCreated error:", err));

      if (isAdminRequest && bookingSource === "admin" && adminPaymentChoice === "unpaid") {
        notifyAdminBookingReport({ bookingId: booking.id, paymentStatus: "unpaid" })
          .catch((err) => console.error("[WA] admin unpaid booking report failed:", err));
      }

      // Notifikasi admin jika booking berasal dari link Mina AI
      if (bookingSource === "mina") {
        const bookingDow = new Date(bookingDate + "T00:00:00+07:00").getDay();
        const isWeekend = bookingDow === 0 || bookingDow === 6;
        notifyWaAdminNewBooking({
          orderNumber: booking.orderNumber,
          customerName,
          customerPhone,
          facilityName: facility.name,
          bookingDate,
          startTime: booking.startTime,
          endTime: booking.endTime,
          durationHours: Number(durationHours),
          totalPrice: totalPrice.toLocaleString("id-ID"),
          isWeekend,
          appliedRules: "🤖 Booking dari Mina AI",
          statusUrl: bookingStatusUrl(appUrl, booking.orderNumber),
        }).catch(() => {});
      }

      // ─── Kirim WA approval link ke semua admin untuk setiap booking baru ──────
      try {
        if (appUrl && !(isAdminRequest && bookingSource === "admin")) {
          const approvalToken = await createWaToken(booking.id, "approve_booking", 1);
          notifyAdminBookingApprovalRequest({
            orderNumber: booking.orderNumber,
            customerName,
            customerPhone,
            facilityName: facility.name,
            bookingDate,
            startTime: booking.startTime,
            endTime: booking.endTime,
            durationHours: Number(durationHours),
            totalPrice: totalPrice.toLocaleString("id-ID"),
            approvalUrl: `${appUrl}/wa/booking-approval/${approvalToken}`,
            source: bookingSource ?? "portal",
          }).catch(() => {});
        }
      } catch {}
    }

    // ─── Kirim rekap hanya jika booking hari ini (hindari spam untuk advance booking) ──
    triggerRekapIfToday(bookingDate);

    res.status(201).json({
      ...booking,
      publicProofToken: undefined,
      bookingTicket: createBookingTicket(booking.orderNumber),
      totalPrice: Number(booking.totalPrice),
      discountAmount: Number(booking.discountAmount),
      basePrice: booking.basePrice == null ? null : Number(booking.basePrice),
      apDiscountAmount: Number(booking.apDiscountAmount),
      ppnRate: booking.ppnRate == null ? null : Number(booking.ppnRate),
      dpp: booking.dpp == null ? null : Number(booking.dpp),
      ppnAmount: booking.ppnAmount == null ? null : Number(booking.ppnAmount),
      grandTotal: booking.grandTotal == null ? null : Number(booking.grandTotal),
      additionalCharges: normalizeAdditionalCharges(booking.additionalCharges),
      facilityName: facility.name,
      facilityCategory: facility.category,
      payment: null,
      customerAutoCreated,
      customerReused,
    });
  } catch (err) {
    // Pastikan advisory lock dilepas jika terjadi error setelah lock diacquire
    if (slotLockKey) {
      await db.execute(sql`SELECT pg_advisory_unlock(${slotLockKey.fId}, ${slotLockKey.dInt})`).catch(() => {});
    }
    if (err instanceof VisReservationError) {
      res.status(err.status).json({ code: err.code, error: err.message });
      return;
    }
    req.log.error({ err }, "Create booking error");
    // Race-safe fallback for the unique active/pending grant constraint.
    // Do not expose PostgreSQL internals or claim that payment was accepted.
    const pgError = err as { code?: string; constraint?: string };
    if (pgError?.code === "23505" && pgError?.constraint === "x904_nonmember_one_live_access_per_pin_idx") {
      res.status(409).json({ error: "Kartu/PIN X904 masih dipakai oleh akses yang sedang aktif atau tertunda. Periksa riwayat akses sebelum mengulangi pembayaran." });
      return;
    }
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- RECURRING BOOKING HELPERS ---

function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
}

function generateRecurringDates(
  startDate: string,
  repeatType: "weekly" | "monthly",
  repeatCount: number
): string[] {
  const dates: string[] = [];
  const base = new Date(startDate);
  for (let i = 0; i < repeatCount; i++) {
    const d = new Date(base);
    if (repeatType === "weekly") {
      d.setDate(d.getDate() + i * 7);
    } else {
      d.setMonth(d.getMonth() + i);
    }
    dates.push(d.toISOString().split("T")[0]);
  }
  return dates;
}

async function checkSlotConflict(
  facilityId: number,
  bookingDate: string,
  startTime: string,
  endTime: string
): Promise<boolean> {
  const existing = await db.select().from(bookingsTable).where(
    and(eq(bookingsTable.facilityId, facilityId), eq(bookingsTable.bookingDate, bookingDate))
  );
  const active = existing.filter((b) => !["cancelled", "expired", "rejected", "refunded"].includes(b.status));
  const sMin = timeToMinutes(startTime);
  const eMin = timeToMinutes(endTime);
  return active.some((b) => {
    const bStart = timeToMinutes(b.startTime);
    const bEnd = timeToMinutes(b.endTime);
    return sMin < bEnd && eMin > bStart;
  });
}

function recurringScheduleError(
  facility: typeof facilitiesTable.$inferSelect,
  bookingDate: string,
  startTime: string,
  durationHours: number,
  options: { allowPastSchedule?: boolean } = {},
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(bookingDate))) return "Tanggal booking tidak valid";
  const parsedDate = new Date(`${bookingDate}T00:00:00+07:00`);
  if (Number.isNaN(parsedDate.getTime())) return "Tanggal booking tidak valid";
  const today = todayWIB();
  if (!options.allowPastSchedule && bookingDate < today) return "Tanggal booking sudah lewat";
  if (!/^\d{2}:\d{2}$/.test(String(startTime))) return "Jam mulai tidak valid";

  const startMin = timeToMinutes(startTime);
  const openMin = timeToMinutes(facility.openTime);
  const closeMin = closeTimeToMinutes(getEffectiveCloseTime(facility));
  if (startMin < openMin || startMin >= 24 * 60) return "Jam mulai tidak valid";
  if (!Number.isInteger(durationHours) || durationHours < 1) return "Durasi booking minimal 1 jam";
  if (startMin + durationHours * 60 > closeMin) {
    return `Booking harus dalam jam operasional ${facility.openTime}–${getEffectiveCloseTime(facility)}`;
  }
  if (!options.allowPastSchedule && bookingDate === today) {
    const nowWib = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
    if (startMin <= nowWib.getHours() * 60 + nowWib.getMinutes()) return "Slot hari ini sudah lewat";
  }
  return null;
}


// POST /bookings/admin-multi-schedule
// Separate, atomic admin-only path. Legacy recurring and membership flows are unchanged.
router.post("/bookings/admin-multi-schedule", adminMiddleware, async (req, res) => {
  try {
    const {
      customerId: bodyCustomerId, customerName: rawName,
      customerPhone: rawPhone, customerEmail: rawEmail,
      facilityId: rawFacilityId, activityType: rawActivity,
      multiSessions: rawSessions, payerType, companyCustomerId,
      adminPaymentChoice, notes,
    } = req.body ?? {};
    const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    const identity = verifyToken(token);
    if (!identity || identity.role === "customer" ||
        !["admin", "admin_booking", "super_admin", "owner", "staff", "finance"].includes(String(identity.role))) {
      res.status(403).json({ error: "Hanya petugas admin yang dapat membuat booking multi-jadwal" });
      return;
    }
    if (!Array.isArray(rawSessions) || rawSessions.length < 2 || rawSessions.length > 52 ||
        !rawName || !rawPhone || !Number.isInteger(Number(rawFacilityId)) ||
        req.body.bookingType === "event" || req.body.customerType === "angkasa_pura" ||
        req.body.downPaymentAmount != null || req.body.discountAmountPerSession != null ||
        req.body.additionalCharges?.length || req.body.customPrice != null) {
      res.status(400).json({ error: "Data multi-jadwal tidak valid atau menggunakan fitur yang belum didukung" });
      return;
    }
    const facilityId = Number(rawFacilityId);
    const [facility] = await db.select().from(facilitiesTable)
      .where(eq(facilitiesTable.id, facilityId)).limit(1);
    if (!facility || !facility.isActive || facility.bookingMode === "walk_in" ||
        isGymFacility(facility) || isCustomPriceFacility(facility)) {
      res.status(400).json({ error: "Fasilitas tidak tersedia untuk booking multi-jadwal" });
      return;
    }
    const activityType = isMultigunaFacility(facility)
      ? String(rawActivity ?? "") : null;
    if (isMultigunaFacility(facility) &&
        !["futsal","basket","voli"].includes(activityType ?? "")) {
      res.status(400).json({ error: "Jenis olahraga Multiguna wajib dipilih" });
      return;
    }
    const customerName = String(rawName).trim();
    const customerPhone = normalizePhone(String(rawPhone).trim());
    const customerEmail = String(rawEmail ?? "").trim();
    if (!customerName || !customerPhone || customerPhone.replace(/\D/g, "").length < 9) {
      res.status(400).json({ error: "Nama dan WhatsApp wajib valid" }); return;
    }
    // Each stored session owns its facility; old clients may still send only the parent facilityId.
    const multiSessions: Array<{ date: string; startTime: string; durationHours: number; facilityId: number; activityType: string | null }> = rawSessions.map((item: any) => ({
      date: String(item?.date ?? ""),
      startTime: String(item?.startTime ?? ""),
      durationHours: Number(item?.durationHours),
      facilityId: item?.facilityId == null ? facilityId : Number(item.facilityId),
      activityType: item?.activityType == null ? activityType : String(item.activityType),
    })).sort((a, b) =>
      a.date.localeCompare(b.date) || a.facilityId - b.facilityId || a.startTime.localeCompare(b.startTime));
    const facilityById = new Map<number, typeof facility>([[facilityId, facility]]);
    for (const id of new Set(multiSessions.map((session) => session.facilityId))) {
      if (!Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({ error: "ID fasilitas sesi tidak valid" }); return;
      }
      if (!facilityById.has(id)) {
        const [record] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, id)).limit(1);
        if (!record) { res.status(400).json({ error: "Fasilitas sesi tidak ditemukan" }); return; }
        facilityById.set(id, record);
      }
    }
    for (const session of multiSessions) {
      const sessionFacility = facilityById.get(session.facilityId)!;
      if (!sessionFacility.isActive || sessionFacility.bookingMode === "walk_in" ||
          isGymFacility(sessionFacility) || isCustomPriceFacility(sessionFacility)) {
        res.status(400).json({ error: "Salah satu fasilitas tidak tersedia untuk multi-jadwal" }); return;
      }
      if (isMultigunaFacility(sessionFacility) && !["futsal","basket","voli"].includes(session.activityType ?? "")) {
        res.status(400).json({ error: "Jenis olahraga Multiguna wajib diisi untuk setiap fasilitas" }); return;
      }
      const err = recurringScheduleError(sessionFacility, session.date, session.startTime,
        session.durationHours, { allowPastSchedule: isOperationalBookingRole(identity.role) });
      if (err) { res.status(400).json({ error: err }); return; }
    }
    if (hasAdminCartOverlap(multiSessions)) {
      res.status(400).json({ error: "Ada jadwal bertabrakan dalam booking" }); return;
    }
    const minute = (s: string) => timeToMinutes(s);
    const isCorporate = payerType === "company";
    const bodyId = Number(bodyCustomerId);
    const customerId = Number.isInteger(bodyId) && bodyId > 0 ? bodyId : null;
    let company: typeof usersTable.$inferSelect | undefined;
    if (!isCorporate && customerId) {
      const [account] = await db.select({ accountType: usersTable.accountType })
        .from(usersTable).where(eq(usersTable.id, customerId)).limit(1);
      if (!account || account.accountType === "company") {
        res.status(403).json({ error: "Akun perusahaan harus menggunakan booking Corporate" }); return;
      }
    }
    if (isCorporate) {
      if (!customerId || Number(companyCustomerId) !== customerId) {
        res.status(403).json({ error: "Pelanggan perusahaan harus terdaftar" }); return;
      }
      [company] = await db.select().from(usersTable)
        .where(eq(usersTable.id, customerId)).limit(1);
      if (!company || company.accountType !== "company" || !company.allowMonthlyBilling) {
        res.status(403).json({ error: "Akun perusahaan belum berhak memakai invoice" }); return;
      }
      if (adminPaymentChoice === "paid") {
        res.status(400).json({ error: "Pembayaran perusahaan mengikuti invoice" }); return;
      }
    }
    const prepared: Array<{date:string;startTime:string;durationHours:number;facilityId:number;activityType:string|null;facility:typeof facility;price:number;tax:Awaited<ReturnType<typeof resolveCustomerTax>>;withholding:Awaited<ReturnType<typeof resolveWithholdingTax>>}> = [];
    for (const session of multiSessions) {
      const sessionFacility = facilityById.get(session.facilityId)!;
      const price = Number(sessionFacility.pricePerHour) * session.durationHours;
      const tax = await resolveCustomerTax(price, {
        customerId, companyCustomerId: company?.id ?? null, bookingDate: session.date,
      });
      const withholding = await resolveWithholdingTax(company?.id, tax.grandTotal, tax.dpp);
      prepared.push({ ...session, facility: sessionFacility, price, tax, withholding });
    }
    // Generate order numbers before acquiring the single pool connection for
    // the transaction (PROD DB_POOL_MAX=1). Generating them inside tx can deadlock.
    const orderNumbers: string[] = [];
    for (const _session of prepared) orderNumbers.push(await generateBookingOrderNumber());
    const groupRef = "GRP-" + Date.now().toString() + "-" +
      Math.floor(Math.random() * 100000).toString().padStart(5,"0");
    const groupTotal = prepared.reduce((sum, item) => sum + item.tax.grandTotal, 0);
    const created = await db.transaction(async (tx) => {
      for (const key of adminCartLockKeys(multiSessions)) {
        const dateInteger = Number(key.date.replace(/-/g, ""));
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${key.facilityId}, ${dateInteger})`);
      }
      // All conflict checks and all writes share this transaction connection.
      for (const session of prepared) {
        const bookings = await tx.select({
          startTime: bookingsTable.startTime,
          endTime: bookingsTable.endTime,
          status: bookingsTable.status,
        }).from(bookingsTable).where(and(
          eq(bookingsTable.facilityId, session.facilityId),
          eq(bookingsTable.bookingDate, session.date)));
        const blocked = await tx.select({
          startTime: blockedSchedulesTable.startTime,
          endTime: blockedSchedulesTable.endTime,
        }).from(blockedSchedulesTable).where(and(
          eq(blockedSchedulesTable.facilityId, session.facilityId),
          eq(blockedSchedulesTable.date, session.date)));
        const start = minute(session.startTime);
        const end = start + session.durationHours * 60;
        const overlap = (other: { startTime: string; endTime: string }) => {
          const otherStart = minute(other.startTime);
          const otherEnd = minute(other.endTime) || 24 * 60;
          return start < otherEnd && end > otherStart;
        };
        if (bookings.some(b => !INACTIVE_STATUSES.includes(b.status) && overlap(b)) ||
            blocked.some(overlap)) {
          throw new Error("MULTI_SCHEDULE_CONFLICT:" + session.date + ":" + session.startTime);
        }
      }
      await tx.insert(bookingGroupsTable).values({
        groupRef, customerPhone, customerName,
        totalPayment: String(groupTotal), status: "pending",
        notes: "Booking admin multi-jadwal (" + prepared.length + " sesi)",
      });
      const rows = [];
      for (const [index, item] of prepared.entries()) {
        const orderNumber = orderNumbers[index];
        const [row] = await tx.insert(bookingsTable).values({
          orderNumber, groupRef, customerId,
          bookedByUserId: identity.userId,
          customerName, customerPhone, customerEmail,
          facilityId: item.facilityId, bookingDate: item.date, startTime: item.startTime,
          endTime: addHours(item.startTime, item.durationHours),
          durationHours: item.durationHours,
          activityType: item.activityType,
          totalPrice: String(item.price), basePrice: String(item.price),
          source: "admin", bookingType: "regular",
          discountAmount: "0", additionalCharges: [],
          notes: notes ? String(notes).slice(0,2000) : null,
          paymentDeadline: isCorporate ? null : (() => {
            const deadline = new Date(item.date + "T23:59:59+07:00");
            deadline.setDate(deadline.getDate() + 7);
            return deadline;
          })(),
          ...taxSnapshotFields(item.tax),
          pphRate: item.withholding.enabled ? String(item.withholding.rate) : null,
          pphAmount: item.withholding.enabled ? String(item.withholding.amount) : null,
          netAmount: String(item.withholding.netAmount),
          ...(isCorporate ? {
            payerType: "company" as const, companyCustomerId: company!.id,
            bookedForName: customerName, bookedForPhone: customerPhone,
            paymentRequiredNow: false,
            billingStatus: "unbilled" as const,
            status: company!.requirePerBookingApproval ? "waiting_confirmation" as const : "confirmed" as const,
          } : {}),
        }).returning();
        if (!row) throw new Error("MULTI_SCHEDULE_INSERT_FAILED");
        await tx.insert(bookingHistoryTable).values({
          bookingId: row.id, fromStatus: null, toStatus: row.status,
          changedByName: customerName,
          note: isCorporate ? "Booking multi-jadwal perusahaan" : "Booking multi-jadwal dibuat",
        });
        rows.push({
          ...row,
          totalPrice: Number(row.totalPrice),
          grandTotal: Number(row.grandTotal ?? item.price),
          facilityName: item.facility.name,
        });
      }
      return rows;
    });
    await syncBookingGroupTotal(groupRef).catch((err) =>
      req.log.error({ err }, "Multi-schedule group total synchronization failed"));
    for (const item of prepared) broadcastAvailabilityChange(item.facilityId, item.date);
    for (const row of created) {
      const item = prepared.find(p => p.facilityId === row.facilityId && p.date === row.bookingDate && p.startTime === row.startTime);
      if (item?.tax.taxCode) {
        recordTaxTransaction("booking", row.id, row.orderNumber,
          item.tax, item.date).catch(() => {});
      }
    }
    // Single report for the entire unpaid group; paid reports follow settlement.
    if (adminPaymentChoice !== "paid" && created[0]) {
      notifyAdminBookingReport({ bookingId: created[0].id, paymentStatus: "unpaid" })
        .catch((err) => req.log.error({ err }, "Multi-jadwal WA report failed"));
    }
    res.status(201).json({
      created, groupRef, skipped: [],
      totalBookings: created.length, grandTotal: groupTotal,
      totalDpp: prepared.reduce((sum, item) => sum + item.tax.dpp, 0),
      totalPpnAmount: prepared.reduce((sum, item) => sum + item.tax.taxAmount, 0),
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("MULTI_SCHEDULE_CONFLICT:")) {
      res.status(409).json({ error: "Salah satu jadwal sudah terisi. Semua sesi dibatalkan, tidak ada booking baru." });
    } else {
      req.log.error({ err }, "Create admin multi-schedule booking failed");
      res.status(500).json({ error: "Booking multi-jadwal gagal dan tidak disimpan" });
    }
  }
});

// POST /bookings/recurring/check
router.post("/bookings/recurring/check", async (req, res) => {
  try {
    const { facilityId, startDate, startTime, durationHours, repeatType, repeatCount, customPrice: rawCustomPrice } = req.body;
    let additionalCharges: ReturnType<typeof normalizeAdditionalCharges>;
    try {
      additionalCharges = normalizeAdditionalCharges(req.body.additionalCharges);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Biaya tambahan tidak valid" });
      return;
    }
    const allowPastSchedule = isOperationalBookingRole(getRequestRole(req));
    if (additionalCharges.length > 0 && !canSubmitAdditionalCharges(getRequestRole(req))) {
      res.status(401).json({ error: "Login sebagai customer atau operator diperlukan untuk menambahkan biaya tambahan" });
      return;
    }

    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, Number(facilityId))).limit(1);
    if (!facility) { res.status(404).json({ error: "Facility not found" }); return; }

    const scheduleError = recurringScheduleError(
      facility,
      String(startDate),
      String(startTime),
      Number(durationHours),
      { allowPastSchedule },
    );
    if (scheduleError) {
      res.json({ dates: [{ date: String(startDate), available: false, reason: scheduleError }], pricePerSession: 0, validCount: 0, totalPrice: 0 });
      return;
    }
    const endTime = addHours(startTime, durationHours);
    const dates = generateRecurringDates(startDate, repeatType, repeatCount);

    const results = await Promise.all(
      dates.map(async (date) => {
        const conflict = await checkSlotConflict(Number(facilityId), date, startTime, endTime);
        const available = !conflict && await checkSlotAvailable(Number(facilityId), date, startTime, durationHours);
        return { date, available, reason: available ? null : "Slot tidak tersedia atau terblokir" };
      })
    );

    const customPrice = rawCustomPrice == null || rawCustomPrice === "" ? null : Number(rawCustomPrice);
    if (isCustomPriceFacility(facility) && (
      customPrice == null ||
      !Number.isFinite(customPrice) ||
      customPrice <= 0
    )) {
      res.status(400).json({ error: "Harga Konsumsi wajib diisi dengan nominal lebih dari 0" });
      return;
    }
    const pricePerSession = isCustomPriceFacility(facility)
      ? Math.round(customPrice!)
      : Number(facility.pricePerHour) * durationHours;
    const validCount = results.filter((r) => r.available).length;

    res.json({
      dates: results,
      pricePerSession,
      validCount,
      totalPrice: pricePerSession * validCount + (validCount > 0 ? additionalChargesTotal(additionalCharges) : 0),
    });
  } catch (err) {
    req.log.error({ err }, "Check recurring error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /bookings/recurring — create all valid (non-conflicting) bookings
router.post("/bookings/recurring", async (req, res) => {
  try {
    const {
      customerName, customerEmail, facilityId, startDate, startTime, durationHours, activityType: rawActivityType,
      notes, repeatType, repeatCount, specificDates, promoCode, discountAmountPerSession,

      downPaymentAmount,

      // AP2 / customer type


      // Company billing fields (optional)
      payerType, companyCustomerId, customerId: bodyCustomerId, bookedForName, bookedForPhone,
      // AP2 employee fields (optional)
      customerType: rawCustomerType, idCardNumber: rawIdCardNumber,
      bookingType: rawBookingTypeR,
      additionalCharges: rawAdditionalCharges,
      customPrice: rawCustomPrice,
      // External groupRef dari cart checkout (agar semua lapangan + sesi repeat masuk 1 grup)
      groupRef: externalGroupRefRaw,
      source: rawSource,
    } = req.body;
    const externalGroupRef: string | null = externalGroupRefRaw
      ? String(externalGroupRefRaw).trim().slice(0, 64) || null
      : null;
    let additionalCharges: ReturnType<typeof normalizeAdditionalCharges>;
    try {
      additionalCharges = normalizeAdditionalCharges(rawAdditionalCharges);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Biaya tambahan tidak valid" });
      return;
    }
    const bookingTypeR: "regular" | "event" = rawBookingTypeR === "event" ? "event" : "regular";
    const isEventR = bookingTypeR === "event";
    const customerPhone: string = normalizePhone(String(req.body.customerPhone ?? "").trim());
    const customerType: "umum" | "angkasa_pura" = rawCustomerType === "angkasa_pura" ? "angkasa_pura" : "umum";
    const idCardNumber: string | null = customerType === "angkasa_pura"
      ? (String(rawIdCardNumber || "").trim().toUpperCase() || null)
      : null;
    const isAp = customerType === "angkasa_pura";
    if (isAp && !idCardNumber) {
      res.status(400).json({ error: "Nomor ID Card wajib untuk customer Angkasa Pura" });
      return;
    }

    // Deteksi user yang sedang login (opsional) — sama seperti POST /bookings
    let loggedInUserId: number | null = null;
    let loggedInUser: (typeof usersTable.$inferSelect) | null = null;
    let loggedInRole: string | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader) {
      const payload = authHeader.startsWith("Bearer ") ? verifyToken(authHeader.slice(7)) : null;
      if (!payload?.userId) {
        res.status(401).json({ error: "Sesi tidak valid. Silakan masuk kembali." });
        return;
      }
      const [u] = await db.select().from(usersTable).where(eq(usersTable.id, payload.userId)).limit(1);
      if (!u || !isSessionCurrent(payload.role, { role: u.role, status: u.accountStatus })) {
        res.status(401).json({ error: "Akun atau hak akses telah berubah. Silakan masuk kembali." });
        return;
      }
      loggedInUserId = payload.userId;
      loggedInRole = payload.role;
      loggedInUser = u;
    }
    const isAdminRequest = !!loggedInRole && loggedInRole !== "customer";

    // customerId hanya boleh dipercaya dari body ketika request datang dari admin/operator.
    const recurringSource = String(rawSource ?? "").trim().slice(0, 32);
    const adminPaymentChoice = req.body.adminPaymentChoice === "paid" ? "paid" : "unpaid";
    // Match the single-booking admin flow: a guest booking must remain
    // unlinked instead of accidentally inheriting the operator's user ID.
    const isAdminGuestBooking = isAdminRequest && recurringSource === "admin" && bodyCustomerId == null;
    const effectiveCustomerId = isAdminGuestBooking
      ? null
      : (isAdminRequest && bodyCustomerId) ? Number(bodyCustomerId) : loggedInUserId;

    // ── Verifikasi company billing (mirror logika di POST /bookings) ──
    const explicitCompanyId = companyCustomerId ? Number(companyCustomerId) : null;
    let companyBillingUser: (typeof usersTable.$inferSelect) | null = null;
    if (explicitCompanyId && isAdminRequest) {
      const [cu] = await db.select().from(usersTable).where(eq(usersTable.id, explicitCompanyId)).limit(1);
      if (cu?.accountType === "company" && cu.allowMonthlyBilling) companyBillingUser = cu;
    } else if (explicitCompanyId && !isAdminRequest && loggedInUserId) {
      const [companyUserRecord] = await db.select().from(companyUsersTable)
        .where(and(
          eq(companyUsersTable.customerId, loggedInUserId),
          eq(companyUsersTable.companyId, explicitCompanyId),
          eq(companyUsersTable.verificationStatus, "approved"),
          eq(companyUsersTable.corporateBillingEnabled, true),
        ))
        .limit(1);
      if (companyUserRecord) {
        const [companyAccount] = await db.select().from(usersTable).where(eq(usersTable.id, explicitCompanyId)).limit(1);
        if (companyAccount) companyBillingUser = companyAccount;
      }
    }
    // ── Security: hanya admin/operator atau karyawan terverifikasi yang boleh payerType=company ──
    if (payerType === "company" && !companyBillingUser) {
      res.status(403).json({
        error: "Booking Corporate tidak diizinkan. Anda harus menjadi karyawan terverifikasi perusahaan terlebih dahulu.",
      });
      return;
    }
    const isCompanyPayer = payerType === "company" && !!companyBillingUser;
    const verifiedCompanyCustomerId = companyBillingUser?.id ?? null;

    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, Number(facilityId))).limit(1);
    if (!facility) { res.status(404).json({ error: "Facility not found" }); return; }

    // Retain the same Multiguna sport metadata as single bookings and customer checkout.
    const activityType = /multiguna/i.test(String(facility.name ?? "") + " " + String(facility.category ?? ""))
      && ["futsal","basket","voli"].includes(String(rawActivityType ?? ""))
      ? String(rawActivityType)
      : null;
    const endTime = addHours(startTime, durationHours);
    const dates: string[] = Array.isArray(specificDates) && specificDates.length > 0
      ? specificDates
      : generateRecurringDates(startDate, repeatType, repeatCount);
    const uniqueDates = [...new Set(dates.map((date) => String(date)))];
    if (uniqueDates.length !== dates.length) {
      res.status(400).json({ error: "Tanggal recurring tidak boleh duplikat" });
      return;
    }
    const historicalGymSeries = isOperationalBookingRole(loggedInRole) && recurringSource === "admin" &&
      uniqueDates.length > 0 && uniqueDates.every(date => date < getTodayWIB());
    if (isGymFacility(facility) && /gym|fitness/i.test(String(facility.name ?? "") + " " + String(facility.category ?? "")) &&
        !isCompanyPayer && !isEventR && !isAp && !historicalGymSeries) {
      const query = new URLSearchParams({ date: String(startDate ?? uniqueDates[0] ?? "") });
      res.status(422).json({
        code: "GYM_IDENTITY_REQUIRED",
        error: "Tiket harian Gym dibuat per pengunjung dan tanggal dengan PIN atau kartu VIS. Gunakan formulir booking Gym.",
        bookingUrl: isOperationalBookingRole(loggedInRole)
          ? `/admin/checkout?${query.toString()}&facilityId=${Number(facilityId)}`
          : `/wa/booking/${Number(facilityId)}?${query.toString()}&nonmember=1&self=1`,
      });
      return;
    }
    const scheduleErrors = uniqueDates
      .map((date) => recurringScheduleError(
        facility,
        date,
        String(startTime),
        Number(durationHours),
        { allowPastSchedule: isOperationalBookingRole(loggedInRole) },
      ))
      .filter(Boolean);
    if (scheduleErrors.length > 0) {
      res.status(400).json({ error: scheduleErrors[0] });
      return;
    }
    const customPrice = rawCustomPrice == null || rawCustomPrice === "" ? null : Number(rawCustomPrice);
    if (isCustomPriceFacility(facility) && (
      customPrice == null ||
      !Number.isFinite(customPrice) ||
      customPrice <= 0
    )) {
      res.status(400).json({ error: "Harga Konsumsi wajib diisi dengan nominal lebih dari 0" });
      return;
    }
    const basePrice = isCustomPriceFacility(facility)
      ? Math.round(customPrice!)
      : Number(facility.pricePerHour) * durationHours;

    // ── Diskon Event 21,4% (recurring) ──────────────────────────────────────
    const eventDiscountAmountCalcR = isEventR ? calculateEventDiscount(basePrice) : 0;

    // ── Auto-verifikasi & diskon member AP2 (recurring) ─────────────────────
    let apAutoVerifiedR = false;
    let apAutoDiscountAmountR = 0;
    if (isAp && idCardNumber) {
      const [apMemberR] = await db.select().from(apMembersTable)
        .where(and(eq(apMembersTable.idCardNumber, idCardNumber), eq(apMembersTable.isActive, true)))
        .limit(1);
      if (!apMemberR || normalizePhone(apMemberR.phone ?? "") !== customerPhone) {
        res.status(400).json({ error: "ID Card AP tidak aktif atau nomor WhatsApp tidak cocok dengan data Member AP." });
        return;
      }
      if (apMemberR) {
        const [apSettingR] = await db.select().from(discountSettingsTable)
          .where(and(eq(discountSettingsTable.customerType, "angkasa_pura"), eq(discountSettingsTable.isActive, true)))
          .limit(1);
        if (apSettingR && (Number(apSettingR.discountAmount ?? 0) > 0 || apSettingR.discountPercentage > 0)) {
          apAutoDiscountAmountR = getApDiscount(
            basePrice,
            apSettingR,
            isMultigunaFacility(facility),
            durationHours,
          ).amount;
          apAutoVerifiedR = true;
        } else {
          apAutoVerifiedR = true;
        }
      }
    }

    const discount = isAp
      ? apAutoDiscountAmountR
      : isEventR
        ? eventDiscountAmountCalcR
        : Math.min(Number(discountAmountPerSession) || 0, basePrice);
    const baseSessionPrice = Math.max(0, basePrice - discount);
    const additionalChargeAmount = additionalChargesTotal(additionalCharges);
    const requestedDownPayment =
      downPaymentAmount == null || downPaymentAmount === ""
        ? null
        : Number(downPaymentAmount);
    if (
      requestedDownPayment != null &&
      (!Number.isFinite(requestedDownPayment) || requestedDownPayment <= 0)
    ) {
      res.status(400).json({ error: "Jumlah DP tidak valid" });
      return;
    }

    // DP recurring adalah DP untuk seluruh grup, bukan untuk satu sesi.
    // Hitung total projected semua tanggal sebelum insert agar DP seperti
    // Rp100.000 tetap valid untuk 4 sesi @ Rp80.000 (total Rp320.000).
    const taxByDate = new Map<string, Awaited<ReturnType<typeof resolveCustomerTax>>>();
    let projectedGrandTotal = additionalChargeAmount;
    for (const bookingDate of dates) {
      const taxCalc = await resolveCustomerTax(baseSessionPrice, {
        customerId: effectiveCustomerId,
        companyCustomerId: verifiedCompanyCustomerId,
        bookingDate,
      });
      taxByDate.set(bookingDate, taxCalc);
      const pphCalc = await resolveWithholdingTax(
        verifiedCompanyCustomerId,
        taxCalc.grandTotal,
        taxCalc.dpp,
      );
      projectedGrandTotal += pphCalc.netAmount;
    }
    if (
      requestedDownPayment != null &&
      requestedDownPayment >= projectedGrandTotal
    ) {
      res.status(400).json({
        error: `DP grup (${requestedDownPayment}) harus lebih kecil dari total seluruh sesi (${projectedGrandTotal})`,
      });
      return;
    }

    const created: any[] = [];
    const skipped: string[] = [];
    for (const bookingDate of dates) {
      // Advisory lock per (facilityId, date) cegah double booking pada recurring
      const recFId = Number(facilityId);
      const recDInt = parseInt(bookingDate.replace(/-/g, ""), 10);
      await db.execute(sql`SELECT pg_advisory_lock(${recFId}, ${recDInt})`);
      const conflict = await checkSlotConflict(recFId, bookingDate, startTime, endTime);
      if (conflict) {
        await db.execute(sql`SELECT pg_advisory_unlock(${recFId}, ${recDInt})`);
        skipped.push(bookingDate);
        continue;
      }
      // Per-date tax calc: respects effectiveDate backward-compat rule
      // A recurring booking is one payment group. Additional charges belong
      // to the first session that is actually created, not every session.
      const isFirstCreatedSession = created.length === 0;
      const sessionAdditionalCharges = isFirstCreatedSession ? additionalCharges : [];
      const sessionTotalPrice = baseSessionPrice + additionalChargesTotal(sessionAdditionalCharges);
      const taxCalc = isFirstCreatedSession
        ? await resolveCustomerTax(sessionTotalPrice, {
            customerId: effectiveCustomerId,
            companyCustomerId: verifiedCompanyCustomerId,
            bookingDate,
          })
        : taxByDate.get(bookingDate)!;
      const pphCalc = await resolveWithholdingTax(
        companyBillingUser?.id,
        taxCalc.grandTotal,
        taxCalc.dpp,
      );
      const orderNumber = await generateBookingOrderNumber();
      const [booking] = await db.insert(bookingsTable).values({
        orderNumber,
        customerId: effectiveCustomerId,
        bookedByUserId: loggedInUserId,
        customerName,
        customerEmail: customerEmail || "",
        customerPhone,
        source: recurringSource || "web",
        facilityId: Number(facilityId),
        bookingDate,
        startTime,
        endTime,
        durationHours,
        totalPrice: String(sessionTotalPrice),
        promoCode: isAp || isEventR ? null : (promoCode || null),
        discountAmount: String(discount),
        apDiscountAmount: isAp ? String(apAutoDiscountAmountR) : "0",
        bookingType: bookingTypeR,
        eventDiscountAmount: isEventR ? String(eventDiscountAmountCalcR) : null,
        basePrice: String(basePrice),
        customerType,
        idCardNumber: idCardNumber || null,
        verificationStatus: isAp ? (apAutoVerifiedR ? "verified" : "pending") : "not_required",
        activityType,
        notes,
         ...taxSnapshotFields(taxCalc),
        pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
        pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
        netAmount: pphCalc.enabled ? String(pphCalc.netAmount) : String(pphCalc.grossAmount),
        additionalCharges: sessionAdditionalCharges,
        ...(requestedDownPayment != null
          ? {
              // downPayment is the configured amount, not proof that the DP
              // has already been paid. isDpPaid becomes true only after an
              // admin confirms a payment with paymentType="dp".
              downPayment: String(requestedDownPayment),
              isDpPaid: false,
            }
          : {}),
        ...(isCompanyPayer ? {
          payerType: "company",
          companyCustomerId: verifiedCompanyCustomerId as number,
          bookedForName: bookedForName || customerName,
          bookedForPhone: bookedForPhone || customerPhone,
          paymentRequiredNow: false,
          paymentDeadline: null,
          billingStatus: "unbilled",
          status: companyBillingUser?.requirePerBookingApproval ? "waiting_confirmation" : "confirmed",
        } : {}),
      }).returning();
      // Release advisory lock untuk tanggal ini setelah INSERT berhasil
      await db.execute(sql`SELECT pg_advisory_unlock(${recFId}, ${recDInt})`).catch(() => {});
      broadcastAvailabilityChange(Number(facilityId), bookingDate);
      if (taxCalc.taxCode) {
        recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, bookingDate).catch(() => {});
      }

      created.push({
        ...booking,
        totalPrice: Number(booking.totalPrice),
        discountAmount: Number(booking.discountAmount),
        ppnRate: booking.ppnRate == null ? null : Number(booking.ppnRate),
        dpp: booking.dpp == null ? null : Number(booking.dpp),
        ppnAmount: booking.ppnAmount == null ? null : Number(booking.ppnAmount),
        grandTotal: booking.grandTotal == null ? null : Number(booking.grandTotal),
        additionalCharges: normalizeAdditionalCharges(booking.additionalCharges),
        facilityName: facility.name,
        facilityCategory: facility.category,
        payment: null,
      });
    }

    if (promoCode && created.length > 0) {
      await db.update(promosTable)
        .set({ usedCount: sql`${promosTable.usedCount} + ${created.length}` })
        .where(eq(promosTable.code, String(promoCode).toUpperCase()));
    }


    // Hitung dari sum actual booking values
    const grandTotalAmount = created.reduce((sum: number, b: any) => sum + Number(b.grandTotal ?? b.totalPrice), 0);
    const totalDpp = created.reduce((sum: number, b: any) => sum + Number(b.dpp ?? b.totalPrice), 0);
    const totalPpn = created.reduce((sum: number, b: any) => sum + Number(b.ppnAmount ?? 0), 0);

    // ── Grouping logic ──────────────────────────────────────────────────────
    // Prioritas: gunakan externalGroupRef dari cart (agar multi-lapangan + repeat → 1 grup invoice).
    // Fallback: auto-generate groupRef jika ada 2+ sesi (satu lapangan berulang).
    let groupRef: string | null = null;

    if (created.length >= 1) {
      if (externalGroupRef) {
        // Cart meneruskan groupRef bersama — gabungkan semua sesi ke grup yang sama
        const ownerPhone = normalizePhone(String(customerPhone));
        const [existingGroup] = await db.select()
          .from(bookingGroupsTable).where(eq(bookingGroupsTable.groupRef, externalGroupRef)).limit(1);

        if (existingGroup) {
          // Validasi kepemilikan: phone harus cocok, jangan attach ke grup orang lain
          if (existingGroup.customerPhone && existingGroup.customerPhone !== ownerPhone) {
            req.log.warn({ groupRef: externalGroupRef }, "groupRef ownership mismatch pada recurring — skipping external groupRef");
            // groupRef tetap null, booking dibuat tanpa grup
          } else {
            // Grup sudah ada (lapangan lain dari keranjang yang sama) — akumulasi totalPayment
            await db.update(bookingGroupsTable)
              .set({
                totalPayment: String(Number(existingGroup.totalPayment) + grandTotalAmount),
                notes: `Dari keranjang booking (multi-fasilitas)`,
                updatedAt: new Date(),
              })
              .where(eq(bookingGroupsTable.groupRef, externalGroupRef));
            groupRef = externalGroupRef;
          }
        } else {
          // Buat grup baru dengan groupRef dari cart
          await db.insert(bookingGroupsTable).values({
            groupRef: externalGroupRef,
            customerPhone: ownerPhone,
            customerName: String(customerName),
            totalPayment: String(grandTotalAmount),
            status: "pending",
            notes: `Dari keranjang booking (${created.length} sesi berulang)`,
          });
          groupRef = externalGroupRef;
        }
      } else if (created.length >= 2) {
        // Tanpa groupRef eksternal: auto-generate untuk sesi berulang satu lapangan
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = `GRP-${String(Math.floor(Math.random() * 99999) + 1).padStart(5, "0")}`;
          const existing = await db.select({ groupRef: bookingGroupsTable.groupRef })
            .from(bookingGroupsTable).where(eq(bookingGroupsTable.groupRef, candidate)).limit(1);
          if (!existing.length) { groupRef = candidate; break; }
        }
        if (!groupRef) groupRef = `GRP-${Date.now()}`;

        await db.insert(bookingGroupsTable).values({
          groupRef,
          customerPhone: String(customerPhone),
          customerName: String(customerName),
          totalPayment: String(grandTotalAmount),
          status: "pending",
          notes: `Auto-dibuat dari booking berulang (${created.length} sesi)`,
        });
      }

      if (groupRef) {
        const orderNumbers = created.map((b: any) => b.orderNumber as string);
        await db.update(bookingsTable)
          .set({ groupRef })
          .where(inArray(bookingsTable.orderNumber, orderNumbers));

        // Update created array dengan groupRef
        for (const b of created) b.groupRef = groupRef;

        await syncBookingGroupTotal(groupRef);
      }
    }

    // Rekap otomatis jika ada booking yang jatuh hari ini
    const today = todayWIB();
    if (created.some((b: any) => b.bookingDate === today)) {
      triggerRekapIfToday(today);
    }

    // Admin-created paid bookings report only after payment is confirmed.
    // Admin-created unpaid bookings get one complete BOOKING BARU report now.
    if (isAdminRequest && recurringSource === "admin") {
      if (adminPaymentChoice === "unpaid" && created[0]?.id) {
        notifyAdminBookingReport({ bookingId: Number(created[0].id), paymentStatus: "unpaid" })
          .catch((err) => console.error("[WA] admin unpaid group report failed:", err));
      }
    } else {
      // Customer-originated recurring bookings retain the existing admin report.
      notifyRecurringBookingGroupCreated({
        customerName: String(customerName),
        customerPhone,
        groupRef,
        totalPayment: grandTotalAmount,
        sessions: created.map((b: any) => ({
          orderNumber: String(b.orderNumber),
          facilityName: String(b.facilityName ?? facility.name),
          bookingDate: String(b.bookingDate),
          startTime: String(b.startTime),
          endTime: String(b.endTime),
          durationHours: Number(b.durationHours),
          totalPrice: Number(b.grandTotal ?? b.totalPrice),
        })),
        skippedDates: skipped,
      }).catch((err) => console.error("[WA] notifyRecurringBookingGroupCreated error:", err));
    }

    res.status(201).json({ created, skipped, totalBookings: created.length, grandTotal: grandTotalAmount, totalDpp, totalPpnAmount: totalPpn, groupRef });
  } catch (err) {
    req.log.error({ err }, "Create recurring booking error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/bookings/my", authMiddleware, async (req, res) => {
  try {
    const userId = (req as any).user?.userId as number;
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    if (!user) { res.status(404).json({ error: "User not found" }); return; }

    // Ownership is persisted by account ID; an unverified email match is not a claim.
    const bookings = await db.select().from(bookingsTable)
      .where(or(
        eq(bookingsTable.customerId, userId),
        eq(bookingsTable.bookedByUserId, userId),
      ));

    const facilities = await db.select({ id: facilitiesTable.id, name: facilitiesTable.name, category: facilitiesTable.category }).from(facilitiesTable);
    const payments = await db.select().from(paymentsTable);

    const result = bookings.map((b) => {
      const facility = facilities.find((f) => f.id === b.facilityId);
      const payment = payments.filter((p) => p.bookingId === b.id).at(-1);
      return {
        ...b,
        facilityName: facility?.name ?? "",
        facilityCategory: facility?.category ?? "",
        paymentStatus: payment?.status ?? null,
        paymentProofUrl: payment?.proofUrl ?? null,
      };
    }).sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime());

    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Get my bookings error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /bookings/claim — user mengklaim booking lama via nomor order
router.post("/bookings/claim", authMiddleware, async (req, res) => {
  try {
    const userId = (req as any).user?.userId as number;
    const { orderNumber } = req.body;
    if (!orderNumber) {
      res.status(400).json({ error: "Nomor order wajib diisi" });
      return;
    }

    const [booking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.orderNumber, String(orderNumber).trim().toUpperCase())).limit(1);

    if (!booking) {
      res.status(404).json({ error: "Booking tidak ditemukan. Periksa kembali nomor order Anda." });
      return;
    }

    // A raw order is not ownership evidence. Read-only guest tickets cannot link an account.
    if (!await requireBookingActorAccess(req, res, booking)) return;

    // Sudah milik akun lain
    if (booking.customerId && booking.customerId !== userId) {
      res.status(409).json({ error: "Booking ini sudah terhubung ke akun lain." });
      return;
    }

    // Sudah milik akun sendiri
    if (booking.customerId === userId || booking.bookedByUserId === userId) {
      res.status(409).json({ error: "Booking ini sudah ada di riwayat Anda." });
      return;
    }

    const claimed = await db.update(bookingsTable)
      .set({ customerId: userId })
      .where(and(eq(bookingsTable.id, booking.id), sql`${bookingsTable.customerId} IS NULL`))
      .returning({ id: bookingsTable.id });
    if (claimed.length !== 1) {
      res.status(409).json({ error: "Booking sudah terhubung ke akun lain." });
      return;
    }

    res.json({ success: true, orderNumber: booking.orderNumber, facilityId: booking.facilityId });
  } catch (err) {
    req.log.error({ err }, "Claim booking error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/bookings/order/:orderNumber", async (req, res) => {
  try {
    if (!hasBookingReadCredential(req, res)) return;
    const [booking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.orderNumber, req.params.orderNumber)).limit(1);
    if (!booking) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!await requireBookingReadAccess(req, res, booking)) return;
    if (booking.groupRef) {
      const groupBookings = await db.select().from(bookingsTable).where(eq(bookingsTable.groupRef, booking.groupRef));
      if (!await requireGroupInvoiceReadAccess(req, res, booking.groupRef, groupBookings)) return;
    }
    const result = await getBookingWithPayment(booking.id);
    const ticket = await authorizedBookingReadTicket(req, booking);
    res.json({ ...result, publicProofToken: undefined, bookingTicket: ticket,
      invoicePdfUrl: booking.invoicePdfUrl ? booking.groupRef
        ? bookingInvoiceUrl("", booking.groupRef, true) : bookingInvoiceUrl("", booking.orderNumber, false, ticket) : null });
  } catch (err) {
    req.log.error({ err }, "Get booking by order error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/bookings/:id", async (req, res) => {
  try {
    if (!hasBookingReadCredential(req, res)) return;
    const id = parseInt(String(req.params.id));
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!await requireBookingReadAccess(req, res, booking)) return;
    if (booking.groupRef) {
      const groupBookings = await db.select().from(bookingsTable).where(eq(bookingsTable.groupRef, booking.groupRef));
      if (!await requireGroupInvoiceReadAccess(req, res, booking.groupRef, groupBookings)) return;
    }
    const result = await getBookingWithPayment(id);
    const ticket = await authorizedBookingReadTicket(req, booking);
    res.json({ ...result, publicProofToken: undefined, bookingTicket: ticket,
      invoicePdfUrl: booking.invoicePdfUrl ? booking.groupRef
        ? bookingInvoiceUrl("", booking.groupRef, true) : bookingInvoiceUrl("", booking.orderNumber, false, ticket) : null });
  } catch (err) {
    req.log.error({ err }, "Get booking error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/bookings/:id", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const orderNumber = booking.orderNumber;
    await db.transaction(async (tx) => {
      await tx.delete(paymentsTable).where(eq(paymentsTable.bookingId, id));
      await tx.delete(bookingsTable).where(eq(bookingsTable.id, id));
    });
    // Hapus juga dari BizPortal agar data tetap sinkron
    deleteBookingFromBizportal(orderNumber).catch(() => {});
    res.json({ success: true });
  } catch (err) {
    req.log.error({ err }, "Delete booking error");
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("POSTED_ACCOUNTING_JOURNAL_FINANCIAL_FIELDS_IMMUTABLE")) {
      res.status(409).json({
        code: "BOOKING_HAS_POSTED_ACCOUNTING",
        error:
          "Booking sudah memiliki jurnal keuangan dan tidak boleh dihapus permanen. Gunakan panel Pengembalian Dana pada detail booking untuk memproses refund.",
      });
      return;
    }
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /bookings/:id/dp — customer/admin mencatat pembayaran DP
router.patch("/bookings/:id/dp", authMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const { downPaymentAmount } = req.body;

    if (downPaymentAmount == null || isNaN(Number(downPaymentAmount)) || Number(downPaymentAmount) < 0) {
      res.status(400).json({ error: "Jumlah DP tidak valid" });
      return;
    }

    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }


    if (!await requireBookingActorAccess(req, res, booking)) return;
    if (booking.groupRef) {
      const groupBookings = await db.select().from(bookingsTable).where(eq(bookingsTable.groupRef, booking.groupRef));
      if (!await requireGroupInvoiceReadAccess(req, res, booking.groupRef, groupBookings)) return;
    }

    // Recurring bookings are stored as separate rows but are paid through one
    // booking group. Validate the DP against the group total, not the price
    // of the individual session row.

    let grandTotal = Number(booking.grandTotal ?? booking.totalPrice);
    if (booking.groupRef) {
      const [group] = await db.select({ totalPayment: bookingGroupsTable.totalPayment })
        .from(bookingGroupsTable)
        .where(eq(bookingGroupsTable.groupRef, booking.groupRef))
        .limit(1);
      if (group) grandTotal = Number(group.totalPayment);
    }
    const dp = Number(downPaymentAmount);

    if (dp > grandTotal) {
      res.status(400).json({ error: `DP (${dp}) tidak boleh melebihi Grand Total (${grandTotal})` });
      return;
    }

    // Hanya simpan nominal DP — isDpPaid baru di-set true saat pembayaran DP
    // dikonfirmasi admin. Untuk recurring/group booking, DP adalah nominal
    // grup, jadi semua sesi harus membawa konfigurasi yang sama. Sebelumnya
    // hanya sesi yang sedang dibuka yang ter-update, sehingga sesi pertama
    // bisa mendeteksi DP sementara sesi lain mengirim full_payment.
    if (booking.groupRef) {
      await db.update(bookingsTable)
        .set({ downPayment: String(dp), isDpPaid: false, updatedAt: new Date() })
        .where(eq(bookingsTable.groupRef, booking.groupRef));
    } else {
      await db.update(bookingsTable)
        .set({ downPayment: String(dp), isDpPaid: false, updatedAt: new Date() })
        .where(eq(bookingsTable.id, id));
    }

    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, booking.facilityId)).limit(1);
    const remaining = grandTotal - dp;

    // Kirim notifikasi WA ke customer dan admin
    notifyDpPaid({
      customerName: booking.customerName,
      customerPhone: booking.customerPhone,
      orderNumber: booking.orderNumber,
      facilityName: facility?.name ?? "",
      bookingDate: booking.bookingDate,
      startTime: booking.startTime,
      endTime: booking.endTime,
      dpAmount: dp.toLocaleString("id-ID"),
      remainingAmount: remaining.toLocaleString("id-ID"),
      paymentDeadline: booking.paymentDeadline ? new Date(booking.paymentDeadline).toLocaleDateString("id-ID") : undefined,
    }).catch(() => {});

    const result = await getBookingWithPayment(id);
    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Pay DP error");
    res.status(500).json({ error: "Internal server error" });
  }
});


// GET /admin/bookings/receipt-number/:id — authenticated Corporate receipt identity.
// Booking reference is a separate immutable field. No booking/payment mutation.
// An unpaid booking can preview the reserved number, but MUST be marked DRAFT.
router.get("/admin/bookings/receipt-number/:id", adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      res.status(400).json({ error: "ID booking tidak valid" });
      return;
    }
    const [booking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }
    if (booking.payerType !== "company" || booking.companyCustomerId == null) {
      res.status(400).json({ error: "Penomoran ini khusus akun perusahaan" }); return;
    }
    const [company] = await db.select({ accountType: usersTable.accountType })
      .from(usersTable).where(eq(usersTable.id, booking.companyCustomerId)).limit(1);
    if (!company || company.accountType !== "company") {
      res.status(403).json({ error: "Akun perusahaan belum terverifikasi" }); return;
    }

    const groupRef = booking.groupRef;
    const [group] = groupRef
      ? await db.select().from(bookingGroupsTable)
          .where(eq(bookingGroupsTable.groupRef, groupRef)).limit(1)
      : [];
    if (groupRef && !group) { res.status(409).json({error:"Grup booking tidak ditemukan"}); return; }
    const rows = groupRef
      ? await db.select().from(bookingsTable).where(eq(bookingsTable.groupRef, groupRef))
      : [booking];
    if (!rows.length || rows.some(row => row.payerType !== "company" ||
      row.companyCustomerId !== booking.companyCustomerId)) {
      res.status(409).json({ error:"Grup mengandung akun berbeda; kwitansi tidak diterbitkan" });
      return;
    }
    const due=group ? Number(group.netPayment??group.totalPayment) :
      Number(booking.netAmount??booking.totalPrice);
    const paid=await isCorporateReceiptFullyPaid(rows,due);
    const entityType=groupRef ? "booking_group" as const : "booking" as const;
    const identity=await issueCorporateReceiptNumber(
      entityType,group ? group.id : booking.id,groupRef || booking.orderNumber);
    res.setHeader("Cache-Control","no-store");
    res.json({ ...identity, corporate:true, paid, draft:!paid,
      statusLabel:paid?"LUNAS":"DRAFT — BELUM LUNAS",
      customerId:booking.companyCustomerId });
  } catch (err) {
    req.log.error({err},"Corporate receipt identity failed");
    res.status(500).json({error:"Tidak dapat menerbitkan nomor kwitansi perusahaan"});
  }
});

/**
 * Shared administrative cancellation path for PATCH and the legacy POST alias.
 * Both callers enforce adminMiddleware; the body cannot supply the audit actor.
 */
export async function handleBookingCancellation(
  req: Request,
  res: Response,
  input: { reason: unknown; response?: "legacy" },
): Promise<void> {
  const actor = getUserFromReq(req);
  const actorUserId = actor.userId;
  if (typeof actorUserId !== "number" || !Number.isSafeInteger(actorUserId) || actorUserId <= 0) {
    res.status(401).json({ error: "Sesi pengguna tidak valid." });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "ID booking tidak valid." });
    return;
  }
  // Session tokens identify the actor; the account row supplies its current name.
  const [actorRecord] = await db.select({ name: usersTable.name })
    .from(usersTable).where(eq(usersTable.id, actorUserId)).limit(1);
  if (!actorRecord) {
    res.status(401).json({ error: "Sesi pengguna tidak valid." });
    return;
  }
  actor.userName = actorRecord.name;
  const [beforeUpdate] = await db.select().from(bookingsTable)
    .where(eq(bookingsTable.id, id)).limit(1);
  if (!beforeUpdate) {
    res.status(404).json({ error: "Booking tidak ditemukan." });
    return;
  }

  const cancellationReason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!cancellationReason) {
    res.status(400).json({
      code: "BOOKING_CANCELLATION_REASON_REQUIRED",
      error: "Note/alasan pembatalan wajib diisi.",
    });
    return;
  }
  if (cancellationReason.length > 2000) {
    res.status(400).json({ error: "Note pembatalan maksimal 2.000 karakter." });
    return;
  }

  const cancelledAt = new Date();
  const today = todayWIB();
  const cancellation = await db.transaction(async (tx) => {
    // VIS allocation takes these identity locks before locking its booking.
    // Match that order, including groups that may contain a Gym sibling.
    if (Number(beforeUpdate.facilityId) === 6 || beforeUpdate.groupRef) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(90400661)`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
    }
    const lockedRows = await tx
      .select()
      .from(bookingsTable)
      .where(beforeUpdate.groupRef
        ? eq(bookingsTable.groupRef, beforeUpdate.groupRef)
        : eq(bookingsTable.id, id))
      .for("update");

    if (lockedRows.length === 0) return { kind: "not_found" as const };
    const activeRows = lockedRows.filter((row) => row.status !== "cancelled");
    if (activeRows.length === 0) return { kind: "already_cancelled" as const };


    const bookingIds = activeRows.map((row) => row.id);
    const pendingRefund = await tx.execute(sql`SELECT r.id
      FROM sport_center.booking_refund_requests r
      JOIN sport_center.booking_refund_scope s ON s.request_id=r.id
      WHERE r.status='pending' AND s.booking_id IN (${sql.join(bookingIds.map(value => sql`${value}`), sql`, `)})
      LIMIT 1`);
    if (pendingRefund.rows.length) return { kind: "refund_pending" as const };
    const paymentRows = await tx
      .select({ id: paymentsTable.id, bookingId: paymentsTable.bookingId, status: paymentsTable.status })
      .from(paymentsTable)
      .where(inArray(paymentsTable.bookingId, bookingIds));

    const membershipPaymentIds = [...new Set(
      activeRows.map((row) => row.membershipPaymentId).filter((value): value is number => value != null),
    )];
    const membershipPayments = membershipPaymentIds.length > 0
      ? await tx
          .select({ id: membershipPaymentsTable.id, status: membershipPaymentsTable.status })
          .from(membershipPaymentsTable)
          .where(inArray(membershipPaymentsTable.id, membershipPaymentIds))
      : [];

    const invoiceBookingLinks = await tx
      .select({ bookingId: companyInvoiceItemsTable.bookingId, invoiceId: companyInvoiceItemsTable.invoiceId })
      .from(companyInvoiceItemsTable)
      .where(inArray(companyInvoiceItemsTable.bookingId, bookingIds));
    const directInvoiceIds = activeRows
      .map((row) => row.companyInvoiceId)
      .filter((value): value is number => value != null);
    const linkedInvoiceIds = [...new Set([
      ...directInvoiceIds,
      ...invoiceBookingLinks.map((item) => item.invoiceId),
    ])];
    const linkedInvoices = linkedInvoiceIds.length > 0
      ? await tx
          .select({ id: companyInvoicesTable.id, invoiceNumber: companyInvoicesTable.invoiceNumber, status: companyInvoicesTable.status })
          .from(companyInvoicesTable)
          .where(inArray(companyInvoicesTable.id, linkedInvoiceIds))
      : [];
    const [groupRecord] = beforeUpdate.groupRef
      ? await tx.select({ status: bookingGroupsTable.status })
          .from(bookingGroupsTable)
          .where(eq(bookingGroupsTable.groupRef, beforeUpdate.groupRef))
          .limit(1)
      : [];
    const decision = evaluateBookingCancellation({
      bookingStatuses: activeRows.map((row) => String(row.status)),
      paymentStatuses: paymentRows.map((payment) => String(payment.status)),
      membershipPaymentStatuses: membershipPayments.map((payment) => String(payment.status)),
      invoiceNumbers: linkedInvoices.map((invoice) => invoice.invoiceNumber),
      groupStatus: groupRecord?.status ? String(groupRecord.status) : null,
      hasCheckIn: activeRows.some((row) => row.checkedInAt != null),
    });
    if (!decision.allowed) {
      if (decision.kind === "terminal_status") {
        return {
          kind: "terminal_status" as const,
          orders: activeRows.filter((row) =>
            ["completed", "refunded", "rejected", "paid", "confirmed", "waiting_confirmation"].includes(row.status),
          ).map((row) => row.orderNumber),
        };
      }
      if (decision.kind === "booking_used") return { kind: "booking_used" as const };
      if (decision.kind === "payment_confirmed") return { kind: "payment_confirmed" as const };
      if (decision.kind === "payment_pending") return { kind: "payment_pending" as const, paymentCount: paymentRows.length };
      if (decision.kind === "membership_payment") return { kind: "membership_payment_exists" as const, paymentCount: membershipPayments.length };
      return { kind: "company_invoice_exists" as const, invoiceNumbers: linkedInvoices.map((invoice) => invoice.invoiceNumber) };
    }

    const historyRows = activeRows.map((row) => ({
      bookingId: row.id,
      fromStatus: row.status,
      toStatus: "cancelled",
      changedBy: actor.userId ?? null,
      changedByName: actor.userName ?? "Admin",
      note: cancellationReason,
    }));
    for (const row of activeRows) {
      const previousNotes = String(row.adminNotes ?? "").trim();
      const noteEntry = `[PEMBATALAN ${cancelledAt.toISOString()}] ${cancellationReason}`;
      await tx.update(bookingsTable)
        .set({
          status: "cancelled",
          adminNotes: previousNotes ? `${previousNotes}\n${noteEntry}` : noteEntry,
          updatedAt: cancelledAt,
        })
        .where(eq(bookingsTable.id, row.id));
    }
    // Admin bookings and matched public PINs can reserve an identity before payment.
    // Only a standalone guest checkout whose receipts were all rejected qualifies.
    // Paid, activated, commanded, member-owned or physically held identities
    // remain unchanged; this path never creates a device command or a return.
    const guest = activeRows.length === 1 ? activeRows[0] : undefined;
    const rejectedGuestId = guest?.source === "gym_public_guest" &&
      guest.status === "pending_payment" && guest.groupRef == null &&
      paymentRows.length > 0 && paymentRows.every(p => p.bookingId === guest.id && p.status === "rejected")
      ? guest.id : null;
    const unpaidGymBookingIds = activeRows
      .filter(row => Number(row.facilityId) === 6 &&
        (row.source === "admin" || row.id === rejectedGuestId) &&
        row.membershipId == null && row.membershipPaymentId == null)
      .map(row => row.id);
    if (unpaidGymBookingIds.length) {
      await tx.execute(sql`UPDATE sport_center.x904_nonmember_daily_access a
        SET access_state='expired'
        WHERE a.booking_id IN (${sql.join(unpaidGymBookingIds.map(value => sql`${value}`), sql`, `)})
          AND a.device_serial='TDBD234200545' AND a.access_state='pending'
          AND ((a.identity_type='pin' AND a.verification_state='verified')
            OR (a.identity_type='card' AND a.verification_state='pending'))
          AND (a.booking_id IS DISTINCT FROM ${rejectedGuestId}::integer
            OR (a.identity_type='pin' AND a.identity_label='PIN:'||a.user_pin))
          AND a.payment_id IS NULL AND a.confirmed_at IS NULL
          AND a.expires_at IS NULL AND a.activated_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM sport_center.x904_user_commands c
            WHERE c.device_serial=a.device_serial AND
              (c.payload->>'accessId'=a.access_id::text OR
                (c.user_pin=a.user_pin AND c.state IN ('queued','claimed'))))
          AND NOT EXISTS (SELECT 1 FROM sport_center.gym_vis_card_reservations r
            WHERE r.state IN ('reserved','collected') AND
              (r.booking_id=a.booking_id OR
                (r.device_serial=a.device_serial AND r.user_pin=a.user_pin)))
          AND NOT EXISTS (SELECT 1 FROM sport_center.gym_x904_member_mapping m
            WHERE m.device_serial=a.device_serial AND m.user_pin=a.user_pin)`);
    }
    await tx.insert(bookingHistoryTable).values(historyRows);
    // The cancellation receipt and actor must commit with every booking/history row.
    // A conflicting prior receipt fails the transaction instead of being hidden.
    await tx.insert(bookingCancellationsTable).values(activeRows.map((row) => ({
      bookingId: row.id,
      cancelledBy: "admin",
      cancelledByUserId: actor.userId ?? null,
      reason: cancellationReason,
      refundAmount: "0",
      refundStatus: "none",
    })));

    if (beforeUpdate.groupRef) {
      const [group] = await tx.select().from(bookingGroupsTable)
        .where(eq(bookingGroupsTable.groupRef, beforeUpdate.groupRef))
        .limit(1);
      if (group) {
        const previousGroupNotes = String(group.notes ?? "").trim();
        const groupNote = `[PEMBATALAN ${cancelledAt.toISOString()}] ${cancellationReason}`;
        await tx.update(bookingGroupsTable)
          .set({
            status: "cancelled" as any,
            notes: previousGroupNotes ? `${previousGroupNotes}\n${groupNote}` : groupNote,
            updatedAt: cancelledAt,
          })
          .where(eq(bookingGroupsTable.groupRef, beforeUpdate.groupRef));
      }
    }
    return { kind: "cancelled" as const, rows: activeRows };
  });

  if (cancellation.kind === "not_found") {
    res.status(404).json({ error: "Booking tidak ditemukan." });
    return;
  }
  if (cancellation.kind === "already_cancelled") {
    res.status(409).json({ error: "Booking/grup sudah dibatalkan sebelumnya." });
    return;
  }
  if (cancellation.kind === "refund_pending") {
    res.status(409).json({
      code: "BOOKING_REFUND_PENDING",
      error: "Ada pengajuan pengembalian dana yang sedang diproses. Selesaikan atau batalkan pengajuan pada panel Pengembalian Dana terlebih dahulu.",
    });
    return;
  }
  if (cancellation.kind === "terminal_status") {
    res.status(409).json({
      code: "BOOKING_CANCELLATION_REQUIRES_REFUND_OR_REVIEW",
      error: `Pembatalan langsung ditolak karena ada booking berstatus selesai/refund/kedaluwarsa: ${cancellation.orders.join(", ")}. Periksa prosedur refund atau audit terlebih dahulu.`,
    });
    return;
  }
  if (cancellation.kind === "booking_used") {
    res.status(409).json({
      code: "BOOKING_CANCELLATION_AFTER_CHECKIN_BLOCKED",
      error: "Booking sudah digunakan/check-in. Pembatalan langsung ditolak; periksa prosedur koreksi atau refund.",
    });
    return;
  }
  if (cancellation.kind === "payment_confirmed") {
    res.status(409).json({
      code: "BOOKING_CANCELLATION_REQUIRES_REFUND",
      error: "Ada pembayaran atau grup berstatus paid. Buka panel Pengembalian Dana pada detail booking untuk mengajukan refund dan mencocokkan mutasi keluar.",
    });
    return;
  }
  if (cancellation.kind === "payment_pending") {
    res.status(409).json({
      code: "BOOKING_PAYMENT_PENDING",
      error: "Ada pembayaran/bukti yang masih menunggu verifikasi. Selesaikan verifikasi atau penolakan pembayaran terlebih dahulu.",
      paymentCount: cancellation.paymentCount,
    });
    return;
  }
  if (cancellation.kind === "membership_payment_exists") {
    res.status(409).json({
      code: "BOOKING_MEMBERSHIP_PAYMENT_EXISTS",
      error: "Booking terhubung dengan pembayaran membership yang belum dibatalkan. Selesaikan alur membership terlebih dahulu.",
      paymentCount: cancellation.paymentCount,
    });
    return;
  }
  if (cancellation.kind === "company_invoice_exists") {
    res.status(409).json({
      code: "BOOKING_COMPANY_INVOICE_EXISTS",
      error: `Booking terhubung ke invoice perusahaan (${cancellation.invoiceNumbers.join(", ")}). Batalkan/selesaikan invoice melalui alur invoice terlebih dahulu.`,
      invoiceNumbers: cancellation.invoiceNumbers,
    });
    return;
  }

  for (const row of cancellation.rows) {
    syncStatusToBizportal(row.orderNumber, "cancelled", undefined, null, row, undefined, { preservePaymentStatus: true })
      .catch((err) => logger.error({ err, orderNumber: row.orderNumber }, "Sync cancellation to BizPortal failed"));
    const [facility] = await db.select({ name: facilitiesTable.name })
      .from(facilitiesTable).where(eq(facilitiesTable.id, row.facilityId)).limit(1);
    notifyBookingCancelled({
      customerName: row.customerName,
      customerPhone: row.customerPhone,
      orderNumber: row.orderNumber,
      facilityName: facility?.name ?? "",
      bookingDate: row.bookingDate,
      startTime: row.startTime,
      endTime: row.endTime,
      totalPrice: Number(row.totalPrice).toLocaleString("id-ID"),
      reason: cancellationReason,
    }).catch((err) => logger.error({ err, orderNumber: row.orderNumber }, "Booking cancellation notification failed"));
    reverseTaxTransaction(row.id, row.orderNumber, today)
      .catch((err) => logger.error({ err, orderNumber: row.orderNumber }, "Tax reversal after cancellation failed"));
    reverseJournalEntry(row.id, row.orderNumber, `Booking ${row.orderNumber} — dibatalkan: ${cancellationReason}`, today)
      .catch((err) => logger.error({ err, orderNumber: row.orderNumber }, "Journal reversal after cancellation failed"));
    reversePublicAccountingEntry(row.orderNumber, `Booking ${row.orderNumber} — dibatalkan: ${cancellationReason}`, today)
      .catch((err) => logger.error({ err, orderNumber: row.orderNumber }, "Public accounting reversal after cancellation failed"));
    triggerRekapIfToday(row.bookingDate);
  }

  await logAudit({
    userId: actor.userId,
    userName: actor.userName,
    userRole: actor.userRole,
    action: "BOOKING_CANCELLED",
    entity: beforeUpdate.groupRef ? "booking_group" : "booking",
    entityId: beforeUpdate.id,
    before: { groupRef: beforeUpdate.groupRef, bookingIds: cancellation.rows.map((row) => row.id) },
    after: { status: "cancelled", reason: cancellationReason, cancelledCount: cancellation.rows.length },
    ...getClientInfo(req),
  });
  if (input.response === "legacy") {
    res.json({ success: true, message: "Booking berhasil dibatalkan" });
    return;
  }
  const result = await getBookingWithPayment(id);
  res.json(result);
}

const ADMIN_ONLY_STATUSES = ["completed", "cancelled", "refunded"] as const;

router.patch("/bookings/:id", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const { status, adminNotes } = req.body;
    const hasAdditionalChargesUpdate = Object.prototype.hasOwnProperty.call(req.body, "additionalCharges");

    const validStatuses = ["pending_payment", "paid", "confirmed", "completed", "cancelled", "refunded"];
    if (status && !validStatuses.includes(status)) {
      res.status(400).json({ error: `Invalid status: ${status}` });
      return;
    }
    if (adminNotes !== undefined && (typeof adminNotes !== "string" || adminNotes.length > 2000)) {
      res.status(400).json({ error: "Catatan admin harus berupa teks maksimal 2.000 karakter." });
      return;
    }

    if (status === "cancelled") {
      await handleBookingCancellation(req, res, { reason: adminNotes });
      return;
    }

    const [beforeUpdate] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!beforeUpdate) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    // Notes-only must never masquerade as a status transition or trigger
    // payment synchronization, finance reversal, or customer notification.
    if (!status && adminNotes !== undefined && !hasAdditionalChargesUpdate) {
      const [saved] = await db.update(bookingsTable)
        .set({ adminNotes, updatedAt: new Date() })
        .where(eq(bookingsTable.id, id))
        .returning({ id: bookingsTable.id });
      if (!saved) { res.status(404).json({ error: "Not found" }); return; }
      await db.insert(bookingHistoryTable).values({
        bookingId: id,
        fromStatus: beforeUpdate.status,
        toStatus: beforeUpdate.status,
        changedBy: getUserFromReq(req).userId ?? null,
        changedByName: getUserFromReq(req).userName ?? "Admin",
        note: "Catatan admin internal diperbarui (tanpa perubahan status)",
      });
      const refreshed = await getBookingWithPayment(id);
      res.json(refreshed);
      return;
    }

    // Refund requires independent proof of money actually returned.
    // No direct status shortcut is allowed.
    if (beforeUpdate.status === "refunded" && status !== undefined) {
      // Same-status replays must not run the legacy best-effort reversal hooks.
      // The verified refund workflow already posted its canonical money event.
      res.status(409).json({
        code: "BOOKING_REFUND_FINAL",
        error: "Pengembalian dana booking ini sudah selesai. Riwayat refund tersedia pada panel Pengembalian Dana; status tidak dapat dibuka kembali.",
      });
      return;
    }
    if (status === "refunded" && beforeUpdate.status !== "refunded") {
      res.status(409).json({
        code: "REFUND_REQUIRES_VERIFIED_FINANCIAL_WORKFLOW",
        error: "Status Dikembalikan mengikuti verifikasi mutasi keluar pada panel Pengembalian Dana di detail booking.",
      });
      return;
    }
    if (status === "confirmed" && beforeUpdate.status !== "confirmed") {
      const confirmedPayment = await db.select({ id: paymentsTable.id })
        .from(paymentsTable)
        .where(and(eq(paymentsTable.bookingId, id), eq(paymentsTable.status, "confirmed")))
        .limit(1);
      if (!confirmedPayment.length && beforeUpdate.membershipPaymentId == null) {
        res.status(409).json({
          code: "BOOKING_CONFIRM_REQUIRES_PAYMENT_VERIFICATION",
          error: "Konfirmasi booking harus mengikuti verifikasi pembayaran, bukan hanya pilihan status.",
        });
        return;
      }
    }
    if (status && ["pending_payment", "paid"].includes(status) &&
        ["confirmed", "completed", "cancelled", "refunded"].includes(beforeUpdate.status)) {
      res.status(409).json({
        code: "BOOKING_STATUS_DOWNGRADE_BLOCKED",
        error: "Booking yang sudah dikonfirmasi/selesai/dibatalkan tidak boleh diturunkan langsung ke status pembayaran awal.",
      });
      return;
    }


    const updateData: Record<string, unknown> = {};
    if (status && status !== "completed") updateData.status = status;
    if (adminNotes !== undefined) updateData.adminNotes = adminNotes;

    if (hasAdditionalChargesUpdate && beforeUpdate.groupRef) {
      let additionalCharges: ReturnType<typeof normalizeAdditionalCharges>;
      try {
        additionalCharges = normalizeAdditionalCharges(req.body.additionalCharges);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "Biaya tambahan tidak valid" });
        return;
      }

      // Confirmed Corporate bookings may receive an extra charge ONCE before
      // invoicing, without downgrading booking status or creating new sessions.
      // This branch atomically changes the eight rows and their group total.
      if (beforeUpdate.payerType === "company" && beforeUpdate.status === "confirmed") {
        const groupRef = beforeUpdate.groupRef;
        const initialRows = await db.select().from(bookingsTable)
          .where(eq(bookingsTable.groupRef, groupRef)).orderBy(bookingsTable.id);
        // Replacing existing fees from another row without seeing them in the
        // current editor risks dropping them. Require unchanged source snapshot.
        const expected = JSON.stringify(
          initialRows.map(row => [row.id, row.totalPrice, row.additionalCharges]));
        const calculated: Array<{
          row: typeof bookingsTable.$inferSelect;
          rowCharges: ReturnType<typeof normalizeAdditionalCharges>;
          totalPrice: number;
          changed: boolean;
          taxCalc: Awaited<ReturnType<typeof resolveCustomerTax>>;
          pphCalc: Awaited<ReturnType<typeof resolveWithholdingTax>>;
        }> = [];
        for (const row of initialRows) {
          const oldChargeTotal = additionalChargesTotal(normalizeAdditionalCharges(row.additionalCharges));
          const base = row.basePrice != null
            ? Math.max(0, Number(row.basePrice) - Number(row.discountAmount ?? 0))
            : Math.max(0, Number(row.totalPrice) - oldChargeTotal);
          const rowCharges = row.id === id ? additionalCharges : [];
          const totalPrice = base + additionalChargesTotal(rowCharges);
          const changed = totalPrice !== Number(row.totalPrice) ||
            JSON.stringify(rowCharges) !== JSON.stringify(normalizeAdditionalCharges(row.additionalCharges));
          const taxCalc = await resolveCustomerTax(totalPrice, {
            customerId: row.customerId,
            companyCustomerId: row.companyCustomerId,
            bookingDate: row.bookingDate,
          });
          const pphCalc = await resolveWithholdingTax(
            row.companyCustomerId, taxCalc.grandTotal, taxCalc.dpp);
          calculated.push({ row, rowCharges, totalPrice, changed, taxCalc, pphCalc });
        }

        const decision = await db.transaction(async tx => {
          // The monthly invoice generator already holds this advisory lock
          // before reading unbilled bookings. Acquire the SAME locks first so
          // invoice generation cannot race our snapshot change.
          const monthLocks = [...new Set(initialRows.map(row =>
            String(row.bookingDate).slice(0, 7)))].sort();
          for (const month of monthLocks) {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(
              hashtext(${String(beforeUpdate.companyCustomerId)}), hashtext(${month})
            )`);
          }
          // Then lock the group and children for concurrent editing/HTML renders.
          const [group] = await tx.select().from(bookingGroupsTable)
            .where(eq(bookingGroupsTable.groupRef, groupRef)).for("update");
          const rows = await tx.select().from(bookingsTable)
            .where(eq(bookingsTable.groupRef, groupRef)).orderBy(bookingsTable.id).for("update");
          if (!group || JSON.stringify(
            rows.map(row => [row.id, row.totalPrice, row.additionalCharges])) !== expected)
            return { error: "Data booking berubah. Muat ulang sebelum menyimpan biaya." };
          const ids = rows.map(row => row.id);
          const payments = ids.length
            ? await tx.select({ id: paymentsTable.id }).from(paymentsTable)
                .where(inArray(paymentsTable.bookingId, ids))
            : [];
          const invoiceItems = ids.length
            ? await tx.select({ id: companyInvoiceItemsTable.id })
                .from(companyInvoiceItemsTable)
                .where(inArray(companyInvoiceItemsTable.bookingId, ids))
            : [];
          const blocker = corporateGroupChargeBlocker(rows, {
            paymentCount: payments.length,
            invoiceItemCount: invoiceItems.length,
            groupStatus: group.status,
            overrideTotal: group.totalPaymentOverride != null,
          });
          if (blocker) return { error: blocker };
          // A reserved serial can be created by HTML preview before billing.
          // The immutable boundaries are actual invoice/PDF/payment records,
          // checked above. Never change or reuse that reserved serial.

          for (const item of calculated) {
            // Untouched sibling rows must retain their original tax snapshots.
            if (!item.changed) continue;
            // Tax ledger, booking snapshot, and group total succeed or roll
            // back TOGETHER. Never leave a committed booking with stale tax.
            await reverseTaxTransaction(
              item.row.id, item.row.orderNumber, item.row.bookingDate, tx);
            await tx.update(bookingsTable).set({
              additionalCharges: item.rowCharges,
              totalPrice: String(item.totalPrice),
              ...taxSnapshotFields(item.taxCalc),
              pphRate: item.pphCalc.enabled ? String(item.pphCalc.rate) : null,
              pphAmount: item.pphCalc.enabled ? String(item.pphCalc.amount) : null,
              netAmount: String(item.pphCalc.netAmount),
              updatedAt: new Date(),
            }).where(eq(bookingsTable.id, item.row.id));
            if (item.taxCalc.taxCode) {
              await recordTaxTransaction(
                "booking", item.row.id, item.row.orderNumber, item.taxCalc,
                item.row.bookingDate, "posted", "original", undefined, tx);
            }
          }
          const total = calculated.reduce((sum, item) => sum + item.totalPrice, 0);
          // Group invoice tax must be rounded ONCE on total gross, otherwise
          // eight session roundings can differ from the final invoice by Rp1.
          const hasPpn = calculated.some(item => item.changed
            ? (item.taxCalc.taxAmount > 0 || item.taxCalc.taxRate > 0)
            : (Number(item.row.ppnAmount ?? 0) > 0 || Number(item.row.ppnRate ?? 0) > 0));
          const groupTax = hasPpn ? calculateInclusiveInvoiceTax(total) :
            { dpp: total, ppnAmount: 0 };
          const dpp = groupTax.dpp;
          const ppn = groupTax.ppnAmount;
          const pph = calculated.reduce((sum, item) =>
            sum + (item.changed
              ? (item.pphCalc.enabled ? item.pphCalc.amount : 0)
              : Number(item.row.pphAmount ?? 0)), 0);
          await tx.update(bookingGroupsTable).set({
            totalPayment: String(total), dpp: String(dpp), ppnAmount: String(ppn),
            pphAmount: String(pph), netPayment: String(Math.max(0, total - pph)),
            updatedAt: new Date(),
          }).where(eq(bookingGroupsTable.groupRef, groupRef));
          await tx.insert(bookingHistoryTable).values({
            bookingId: id, fromStatus: beforeUpdate.status, toStatus: beforeUpdate.status,
            changedBy: getUserFromReq(req).userId ?? null,
            changedByName: getUserFromReq(req).userName ?? "Admin",
            note: "Biaya tambahan Corporate diperbarui sekali untuk seluruh grup tanpa mengubah status",
          });
          return { ok: true, total };
        });
        if ("error" in decision) {
          res.status(409).json({ error: decision.error });
          return;
        }
        // All financial writes were committed as one transaction above.
        res.json(await getBookingWithPayment(id));
        return;
      }

      const groupBookings = await db
        .select()
        .from(bookingsTable)
        .where(eq(bookingsTable.groupRef, beforeUpdate.groupRef));
      const groupBookingIds = groupBookings.map((row) => row.id);
      const groupPayments = groupBookingIds.length > 0
        ? await db.select({ id: paymentsTable.id })
          .from(paymentsTable)
          .where(inArray(paymentsTable.bookingId, groupBookingIds))
        : [];
      if (groupPayments.length > 0) {
        res.status(409).json({ error: "Biaya tambahan tidak dapat diubah setelah ada pembayaran pada booking grup." });
        return;
      }
      if (groupBookings.some((row) => !["pending_payment", "waiting_confirmation", "waiting_admin_approval"].includes(row.status))) {
        res.status(409).json({ error: "Biaya tambahan hanya dapat diubah sebelum booking grup dibayar atau dikonfirmasi." });
        return;
      }

      // A recurring/cart booking has one charge list for the whole group.
      // Store it on the edited session and clear sibling rows so the amount
      // remains visible without being counted more than once.
      for (const row of groupBookings) {
        const rowCharges = row.id === id ? additionalCharges : [];
        const oldChargeTotal = additionalChargesTotal(normalizeAdditionalCharges(row.additionalCharges));
        const baseSessionPrice = row.basePrice != null
          ? Math.max(0, Number(row.basePrice) - Number(row.discountAmount ?? 0))
          : Math.max(0, Number(row.totalPrice) - oldChargeTotal);
        const totalPrice = baseSessionPrice + additionalChargesTotal(rowCharges);
        const taxCalc = await resolveCustomerTax(totalPrice, {
          customerId: row.customerId,
          companyCustomerId: row.companyCustomerId,
          bookingDate: row.bookingDate,
        });
        const pphCalc = await resolveWithholdingTax(
          row.companyCustomerId,
          taxCalc.grandTotal,
          taxCalc.dpp,
        );

        await reverseTaxTransaction(row.id, row.orderNumber, row.bookingDate);
        await db.update(bookingsTable).set({
          additionalCharges: rowCharges,
          totalPrice: String(totalPrice),
          ...taxSnapshotFields(taxCalc),
          pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
          pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
          netAmount: pphCalc.netAmount > 0 ? String(pphCalc.netAmount) : String(pphCalc.grossAmount),
          updatedAt: new Date(),
        }).where(eq(bookingsTable.id, row.id));
        if (taxCalc.taxCode) {
          await recordTaxTransaction("booking", row.id, row.orderNumber, taxCalc, row.bookingDate);
        }
      }

      await syncBookingGroupTotal(beforeUpdate.groupRef);
    } else if (hasAdditionalChargesUpdate) {
      let additionalCharges: ReturnType<typeof normalizeAdditionalCharges>;
      try {
        additionalCharges = normalizeAdditionalCharges(req.body.additionalCharges);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "Biaya tambahan tidak valid" });
        return;
      }

      const existingPayments = await db
        .select({ id: paymentsTable.id })
        .from(paymentsTable)
        .where(eq(paymentsTable.bookingId, id))
        .limit(1);
      if (existingPayments.length > 0) {
        res.status(409).json({ error: "Biaya tambahan tidak dapat diubah setelah ada pembayaran." });
        return;
      }
      if (!["pending_payment", "waiting_confirmation", "waiting_admin_approval"].includes(beforeUpdate.status)) {
        res.status(409).json({ error: "Biaya tambahan hanya dapat diubah sebelum booking dibayar atau dikonfirmasi." });
        return;
      }

       const oldChargeTotal = additionalChargesTotal(normalizeAdditionalCharges(beforeUpdate.additionalCharges));
       const basePrice = beforeUpdate.basePrice == null
         ? Math.max(0, Number(beforeUpdate.totalPrice) - oldChargeTotal)
         : Number(beforeUpdate.basePrice);
       const discount = Number(beforeUpdate.discountAmount ?? 0);
       const totalPrice = Math.max(0, basePrice - discount) + additionalChargesTotal(additionalCharges);
      const taxCalc = await resolveCustomerTax(totalPrice, {
        customerId: beforeUpdate.customerId,
        companyCustomerId: beforeUpdate.companyCustomerId,
        bookingDate: beforeUpdate.bookingDate,
      });
      const pphCalc = await resolveWithholdingTax(
        beforeUpdate.companyCustomerId,
        taxCalc.grandTotal,
        taxCalc.dpp,
      );

       await reverseTaxTransaction(beforeUpdate.id, beforeUpdate.orderNumber, beforeUpdate.bookingDate);
      updateData.additionalCharges = additionalCharges;
      updateData.totalPrice = String(totalPrice);
       Object.assign(updateData, taxSnapshotFields(taxCalc), {
         pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
         pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
         netAmount: String(pphCalc.netAmount),
       });
       if (taxCalc.taxCode) {
         await recordTaxTransaction("booking", beforeUpdate.id, beforeUpdate.orderNumber, taxCalc, beforeUpdate.bookingDate);
       }
    }

    if (status === "completed" && beforeUpdate && beforeUpdate.status !== "completed") {
      const completion = await completeBooking(id, getUserFromReq(req), new Date(), {
        withoutCheckInReason: req.body?.withoutCheckInReason,
      });
      if (!completion.ok) {
        res.status(400).json({ error: completion.reason });
        return;
      }
    }
    if (Object.keys(updateData).length > 0) {
      await db.update(bookingsTable).set(updateData).where(eq(bookingsTable.id, id));
    }
    const result = await getBookingWithPayment(id);
    if (!result) { res.status(404).json({ error: "Not found" }); return; }

    if (status && beforeUpdate) {
      const [payment] = await db.select().from(paymentsTable).where(eq(paymentsTable.bookingId, id)).limit(1);
      syncStatusToBizportal(beforeUpdate.orderNumber, status, payment?.proofUrl, null, beforeUpdate, undefined, { preservePaymentStatus: true }).catch(() => {});
      // Booking status updates must not create financial events or payment-confirmed
      // notifications. Those are owned by the verified payment confirmation path.

      // Kirim WA notification ke customer saat booking dibatalkan
      if (status === "cancelled" && beforeUpdate.status !== "cancelled") {
        const [facility] = await db
          .select({ name: facilitiesTable.name })
          .from(facilitiesTable)
          .where(eq(facilitiesTable.id, beforeUpdate.facilityId))
          .limit(1);
        notifyBookingCancelled({
          customerName: beforeUpdate.customerName,
          customerPhone: beforeUpdate.customerPhone,
          orderNumber: beforeUpdate.orderNumber,
          facilityName: facility?.name ?? "",
          bookingDate: beforeUpdate.bookingDate,
          startTime: beforeUpdate.startTime,
          endTime: beforeUpdate.endTime,
          totalPrice: Number(beforeUpdate.totalPrice).toLocaleString("id-ID"),
          reason: adminNotes,
        }).catch((err) => logger.error({ err, orderNumber: beforeUpdate.orderNumber }, "[WA] notifyBookingCancelled (direct) error"));
      }

      // FASE 4 & 5: Reversal pajak + jurnal akuntansi saat dibatalkan/refund
      const REVERSAL_STATUSES = ["cancelled", "refunded", "rejected"];
      if (REVERSAL_STATUSES.includes(status)) {
        const today = new Date().toISOString().split("T")[0];
        const reason = `Booking ${beforeUpdate.orderNumber} — status diubah ke ${status}`;
        reverseTaxTransaction(beforeUpdate.id, beforeUpdate.orderNumber, today).catch(() => {});
        reverseJournalEntry(beforeUpdate.id, beforeUpdate.orderNumber, reason, today).catch(() => {});
        reversePublicAccountingEntry(beforeUpdate.orderNumber, reason, today).catch(() => {});
      }
    }

    // Rekap otomatis hanya jika status BENAR-BENAR berubah & booking hari ini
    if (status && beforeUpdate && beforeUpdate.status !== status) {
      triggerRekapIfToday(beforeUpdate.bookingDate);
    }

    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Update booking error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /bookings/:id/sync-company-invoice — repair a booking whose paid
// company invoice is represented by a synthetic payment row in the admin UI.
// Synthetic rows use a negative ID and must never be sent to /payments/:id.
router.post("/bookings/:id/sync-company-invoice", adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "ID booking tidak valid" });
      return;
    }

    const result = await db.transaction(async (tx) => {
      const [booking] = await tx
        .select()
        .from(bookingsTable)
        .where(eq(bookingsTable.id, id))
        .limit(1);
      if (!booking) return { kind: "booking_not_found" as const };

      const [itemLink] = await tx
        .select({ invoiceId: companyInvoiceItemsTable.invoiceId })
        .from(companyInvoiceItemsTable)
        .where(eq(companyInvoiceItemsTable.bookingId, id))
        .limit(1);
      const invoiceId = booking.companyInvoiceId ?? itemLink?.invoiceId ?? null;
      if (invoiceId == null) return { kind: "invoice_not_found" as const };

      const [invoice] = await tx
        .select()
        .from(companyInvoicesTable)
        .where(eq(companyInvoicesTable.id, invoiceId))
        .limit(1);
      if (!invoice) return { kind: "invoice_not_found" as const };
      if (invoice.status !== "paid") {
        return { kind: "invoice_not_paid" as const, invoiceStatus: invoice.status };
      }

      const itemLinks = await tx
        .select({ bookingId: companyInvoiceItemsTable.bookingId })
        .from(companyInvoiceItemsTable)
        .where(eq(companyInvoiceItemsTable.invoiceId, invoiceId));
      const directLinks = await tx
        .select({ id: bookingsTable.id })
        .from(bookingsTable)
        .where(eq(bookingsTable.companyInvoiceId, invoiceId));
      const linkedIds = new Set<number>([id]);
      for (const item of itemLinks) {
        if (item.bookingId != null) linkedIds.add(item.bookingId);
      }
      for (const linked of directLinks) linkedIds.add(linked.id);

      const linkedBookings = await tx
        .select()
        .from(bookingsTable)
        .where(inArray(bookingsTable.id, [...linkedIds]));
      const repairableStatuses = [
        "pending_payment",
        "waiting_confirmation",
        "waiting_admin_approval",
        "paid",
      ];
      const paidAt = invoice.paidAt ?? new Date();
      const changedIds: number[] = [];

      for (const linkedBooking of linkedBookings) {
        const nextStatus = repairableStatuses.includes(linkedBooking.status)
          ? "confirmed"
          : linkedBooking.status;
        await tx
          .update(bookingsTable)
          .set({
            billingStatus: "paid",
            paidAt,
            ...(nextStatus !== linkedBooking.status ? { status: "confirmed" as const } : {}),
            updatedAt: new Date(),
          })
          .where(eq(bookingsTable.id, linkedBooking.id));
        if (nextStatus !== linkedBooking.status || linkedBooking.billingStatus !== "paid") {
          changedIds.push(linkedBooking.id);
        }
      }

      return {
        kind: "ok" as const,
        invoice,
        linkedBookings,
        changedIds,
        paidAt,
      };
    });

    if (result.kind === "booking_not_found") {
      res.status(404).json({ error: "Booking tidak ditemukan" });
      return;
    }
    if (result.kind === "invoice_not_found") {
      res.status(404).json({ error: "Invoice perusahaan tidak ditemukan untuk booking ini" });
      return;
    }
    if (result.kind === "invoice_not_paid") {
      res.status(409).json({ error: `Invoice perusahaan belum lunas (status: ${result.invoiceStatus})` });
      return;
    }

    const activeLinkedBookings = result.linkedBookings.filter(
      (linkedBooking) => !INACTIVE_STATUSES.includes(linkedBooking.status),
    );
    for (const linkedBooking of activeLinkedBookings) {
      const syncedStatus = linkedBooking.status === "completed" ? "completed" : "confirmed";
      syncStatusToBizportal(
        linkedBooking.orderNumber,
        syncedStatus,
        result.invoice.paymentProofUrl,
        result.paidAt,
        { ...linkedBooking, status: syncedStatus, billingStatus: "paid", paidAt: result.paidAt },
      ).catch((err) =>
        req.log.warn({ err, orderNumber: linkedBooking.orderNumber }, "Company invoice booking sync failed"),
      );
    }

    await logAudit({
      ...getUserFromReq(req),
      action: "COMPANY_INVOICE_BOOKING_SYNCED",
      entity: "booking",
      entityId: id,
      before: { bookingIds: result.linkedBookings.map((linkedBooking) => linkedBooking.id) },
      after: { invoiceId: result.invoice.id, changedBookingIds: result.changedIds },
      ...getClientInfo(req),
    });

    const refreshed = await getBookingWithPayment(id);
    res.json({
      success: true,
      invoiceId: result.invoice.id,
      updatedBookingCount: result.changedIds.length,
      booking: refreshed,
    });
  } catch (err) {
    req.log.error({ err }, "Sync company invoice booking error");
    res.status(500).json({ error: "Gagal menyinkronkan booking dengan invoice perusahaan" });
  }
});

// Koreksi tanggal administratif: tidak mengubah nominal maupun status.
// Tanggal pembayaran disimpan pada payment dan booking agar seluruh tampilan
// memakai tanggal pembayaran yang sama.
router.patch("/bookings/:id/dates", adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "ID booking tidak valid" });
      return;
    }

    const qaDateCorrection = process.env.SC_DEV_DATE_CORRECTION_QA_ENABLED === "true";
    if (qaDateCorrection && (!devDateCorrectionQaEnabled(process.env) ||
        id !== DEV_DATE_CORRECTION_QA.bookingId || !isDevDateCorrectionQaBody(req.body))) {
      res.status(403).json({ code: "DEV_DATE_CORRECTION_QA_SCOPE", error: "Koreksi QA DEV hanya untuk tanggal pembayaran fixture yang ditentukan." });
      return;
    }

    const paymentDateOnly =
      req.body?.paymentDateOnly === true ||
      String(req.body?.paymentDateOnly ?? "").toLowerCase() === "true";
    const requestedBookingDate =
      req.body?.bookingDate === undefined ? undefined : String(req.body.bookingDate);
    // A payment-only correction must not accidentally trigger slot-conflict
    // validation when an older client also sends the unchanged booking date.
    const bookingDate = paymentDateOnly ? undefined : requestedBookingDate;
    const paymentDate =
      req.body?.paymentDate === undefined || req.body?.paymentDate === null || req.body?.paymentDate === ""
        ? undefined
        : String(req.body.paymentDate);
    const startTime =
      req.body?.startTime === undefined ? undefined : String(req.body.startTime);
    const endTime =
      req.body?.endTime === undefined ? undefined : String(req.body.endTime);

    const validateDate = (value: string | undefined, label: string) => {
      if (value === undefined) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${label} tidak valid`;
      const [year, month, day] = value.split("-").map(Number);
      const calendarDate = new Date(Date.UTC(year, month - 1, day));
      if (
        Number.isNaN(calendarDate.getTime()) ||
        calendarDate.getUTCFullYear() !== year ||
        calendarDate.getUTCMonth() !== month - 1 ||
        calendarDate.getUTCDate() !== day
      ) {
        return `${label} tidak valid`;
      }
      return null;
    };
    const validateTime = (value: string | undefined, label: string) => {
      if (value === undefined) return null;
      if (!/^\d{2}:\d{2}$/.test(value)) return `${label} tidak valid`;
      const [hour, minute] = value.split(":").map(Number);
      if (hour > 23 || minute > 59) return `${label} tidak valid`;
      return null;
    };
    const dateError =
      validateDate(bookingDate, "Tanggal booking") ??
      validateDate(paymentDate, "Tanggal pembayaran") ??
      validateTime(startTime, "Jam mulai") ??
      validateTime(endTime, "Jam selesai");
    if (dateError) {
      res.status(400).json({ error: dateError });
      return;
    }
    if (startTime !== undefined && endTime !== undefined && startTime >= endTime) {
      res.status(400).json({ error: "Jam selesai harus lebih besar dari jam mulai" });
      return;
    }
    if (bookingDate === undefined && paymentDate === undefined && startTime === undefined && endTime === undefined) {
      res.status(400).json({ error: "Tidak ada tanggal atau jam yang diubah" });
      return;
    }

    const [before] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!before) {
      res.status(404).json({ error: "Booking tidak ditemukan" });
      return;
    }
    if (qaDateCorrection && !isDevDateCorrectionQaBooking(before)) {
      res.status(403).json({ code: "DEV_DATE_CORRECTION_QA_SCOPE", error: "Identitas booking QA DEV tidak sesuai." });
      return;
    }
    const [membershipPayment] =
      before.membershipPaymentId != null
        ? await db
            .select()
            .from(membershipPaymentsTable)
            .where(eq(membershipPaymentsTable.id, before.membershipPaymentId))
            .limit(1)
        : [];
    const isMembershipPaymentBooking =
      before.source === "gym_membership_payment" || before.membershipPaymentId != null;
    const nextStartTime = startTime ?? before.startTime;
    const nextEndTime = endTime ?? before.endTime;
    if ((startTime !== undefined || endTime !== undefined) && nextStartTime >= nextEndTime) {
      res.status(400).json({ error: "Jam selesai harus lebih besar dari jam mulai" });
      return;
    }

    const [facility] = await db
      .select()
      .from(facilitiesTable)
      .where(eq(facilitiesTable.id, before.facilityId))
      .limit(1);
    if (!facility) {
      res.status(404).json({ error: "Fasilitas booking tidak ditemukan" });
      return;
    }

    // Gym/walk-in tidak memakai slot jam. Booking lama mungkin masih
    // menyimpan 06:00–07:00, tetapi tanggalnya tetap boleh dikoreksi tanpa
    // dibandingkan dengan interval booking lain.
    if (
      bookingDate !== undefined &&
      bookingDate !== before.bookingDate &&
      !isGymFacility(facility)
    ) {
      const conflict = await checkSlotConflict(
        before.facilityId,
        bookingDate,
        before.startTime,
        before.endTime,
      );
      if (conflict) {
        res.status(409).json({ error: "Tanggal baru bentrok dengan booking lain pada jam yang sama" });
        return;
      }
    }
    // Koreksi tanggal administratif adalah perbaikan data historis untuk admin.
    // Jangan menerapkan aturan ketersediaan di sini: tanggal baru boleh
    // bertepatan dengan booking lain karena slot tersebut bukan booking baru.

    const updated = await db.transaction(async (tx) => {
      if (qaDateCorrection) {
        // Recheck and lock the exact persisted fixture before any writes.
        const [lockedQaBooking] = await tx.select().from(bookingsTable)
          .where(eq(bookingsTable.id, id)).for("update");
        if (!isDevDateCorrectionQaBooking(lockedQaBooking)) {
          throw new Error("DEV_DATE_CORRECTION_QA_SCOPE");
        }
      }
      const [bookingPayment] = await tx
        .select()
        .from(paymentsTable)
        .where(eq(paymentsTable.bookingId, id))
        .orderBy(desc(paymentsTable.createdAt))
        .limit(1);

      // Company invoice settlement is canonical at invoice level. Legacy
      // bookings can reach the invoice only through company_invoice_items.
      const [companyInvoiceItem] = await tx
        .select({
          invoiceId: companyInvoiceItemsTable.invoiceId,
          totalAmount: companyInvoiceItemsTable.totalAmount,
        })
        .from(companyInvoiceItemsTable)
        .where(eq(companyInvoiceItemsTable.bookingId, id))
        .limit(1);
      const companyInvoiceId = before.companyInvoiceId ?? companyInvoiceItem?.invoiceId;
      const [companyInvoice] = companyInvoiceId != null
        ? await tx
            .select()
            .from(companyInvoicesTable)
            .where(eq(companyInvoicesTable.id, companyInvoiceId))
            .limit(1)
        : [];
      const companyInvoicePayment =
        companyInvoice?.status === "paid"
          ? {
              id: -companyInvoice.id,
              bookingId: id,
              amount: Number(companyInvoiceItem?.totalAmount ?? companyInvoice.grandTotal ?? companyInvoice.totalAmount ?? before.totalPrice),
              proofUrl: companyInvoice.paymentProofUrl,
              paymentMethod: companyInvoice.paymentMethod,
              paymentProvider: "company_invoice",
              status: "confirmed" as const,
              settlementStatus: "settled",
              paidAt: companyInvoice.paidAt,
              confirmedAt: companyInvoice.paidAt,
              createdAt: companyInvoice.paidAt,
              isCompanyInvoicePayment: true,
            }
          : undefined;
      // Do not mutate a stray booking payment when the booking is settled by
      // an invoice; the invoice remains the single accounting payment event.
      let payment = companyInvoicePayment ? undefined : bookingPayment;
      let linkedMembershipPayment = membershipPayment;

      if (paymentDate !== undefined && isMembershipPaymentBooking) {
        // Identity must come from this booking, not the member's latest
        // renewal or the newest arbitrary sport payment on the booking.
        if (before.membershipPaymentId == null || companyInvoicePayment) {
          throw new Error("MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS");
        }

        const [exactMembershipPayment] = await tx
          .select()
          .from(membershipPaymentsTable)
          .where(eq(membershipPaymentsTable.id, before.membershipPaymentId))
          .for("update");
        if (
          !exactMembershipPayment ||
          (before.membershipId != null &&
            exactMembershipPayment.membershipId !== before.membershipId)
        ) {
          throw new Error("MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS");
        }
        linkedMembershipPayment = exactMembershipPayment;

        // Look up the canonical receipt by source first so a mirror on a
        // different booking or duplicate mirrors cannot be silently ignored.
        const mirrors = await tx
          .select()
          .from(paymentsTable)
          .where(eq(paymentsTable.sourceMembershipPaymentId, exactMembershipPayment.id))
          .limit(2)
          .for("update");
        const mirror = mirrors[0];
        if (
          mirrors.length > 1 ||
          (mirror && mirror.bookingId !== id) ||
          (!mirror && bookingPayment)
        ) {
          throw new Error("MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS");
        }
        // An explicitly linked legacy-only membership may have no mirror.
        // Never fall back to an unrelated booking payment.
        payment = mirror;
      }

      if (qaDateCorrection) {
        // Never touch an invoice, unrelated receipt, or a receipt allocated to a
        // settlement batch, including an active unposted batch.
        if (companyInvoiceId != null ||
            linkedMembershipPayment?.id !== DEV_DATE_CORRECTION_QA.membershipPaymentId ||
            linkedMembershipPayment.status !== "confirmed" ||
            payment?.id !== DEV_DATE_CORRECTION_QA.paymentId ||
            payment.status !== "confirmed" || payment.settlementStatus !== "unsettled") {
          throw new Error("DEV_DATE_CORRECTION_QA_SCOPE");
        }
        const activeQaSettlement = await tx.execute(sql`
          SELECT 1 FROM sport_center.payment_settlement_items
          WHERE payment_id = ${payment.id} AND item_status = 'active'
          LIMIT 1
        `);
        if (activeQaSettlement.rows.length > 0) throw new Error("DEV_DATE_CORRECTION_QA_SCOPE");
        // Only the explicitly gated synthetic round-trip can use the reviewed
        // DEV trigger path. The transaction-local marker is not authorization;
        // the database revalidates exact fixture, dates, and receipt identity.
        await tx.execute(sql`SELECT set_config('sport_center.sc0278_date_correction_qa', 'on', true)`);
      }

      if (paymentDate !== undefined && !payment && !linkedMembershipPayment && !companyInvoicePayment) {
        throw new Error("PAYMENT_NOT_FOUND");
      }

      if (paymentDate !== undefined) {
        // TEMPORARY CORRECTION MODE: during the approved historical correction
        // window, allow this admin transaction to update the canonical payment
        // date without rewriting posted public accounting evidence. The setting
        // is transaction-local and automatically returns to "off" afterward.
        await tx.execute(sql`
          SELECT set_config(
            'sport_center.allow_posted_payment_metadata_correction',
            'on',
            true
          )
        `);
        // Re-resolving a confirmed payment can also repair stale settlement
        // metadata on its internal posted journal. Permit only that existing
        // metadata allow-list for this transaction; financial values, journal
        // lines, status, and dates remain immutable in the database guard.
        await tx.execute(sql`
          SELECT set_config(
            'sport_center.allow_posted_accounting_metadata_correction',
            'on',
            true
          )
        `);
      }

      const paymentTimestamp = paymentDate
        ? new Date(`${paymentDate}T12:00:00+07:00`)
        : undefined;
      if (paymentTimestamp && Number.isNaN(paymentTimestamp.getTime())) {
        throw new Error("PAYMENT_DATE_INVALID");
      }
      const durationHours = Math.round(
        (timeToMinutes(nextEndTime) - timeToMinutes(nextStartTime)) / 60,
      );
      const membershipPaymentDateField =
        linkedMembershipPayment?.status === "confirmed" ||
        linkedMembershipPayment?.confirmedAt != null
          ? "confirmedAt"
          : "submittedAt";
      const [booking] = await tx
        .update(bookingsTable)
        .set({
          ...(bookingDate !== undefined ? { bookingDate } : {}),
          ...(startTime !== undefined ? { startTime } : {}),
          ...(endTime !== undefined ? { endTime } : {}),
          ...(startTime !== undefined || endTime !== undefined ? { durationHours } : {}),
          ...(paymentTimestamp &&
          (
            payment != null ||
            companyInvoicePayment != null ||
            linkedMembershipPayment?.status === "confirmed" ||
            before.paidAt != null
          )
            ? { paidAt: paymentTimestamp }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(bookingsTable.id, id))
        .returning();

      if (payment && paymentTimestamp) {
        await tx
          .update(paymentsTable)
          .set({
            paidAt: paymentTimestamp,
            confirmedAt: paymentTimestamp,
            updatedAt: new Date(),
          })
          .where(eq(paymentsTable.id, payment.id));
      }
      if (linkedMembershipPayment && paymentTimestamp && paymentDate !== undefined) {
        await tx
          .update(membershipPaymentsTable)
          .set({
            // Membership history and legacy-only date filtering also use this
            // explicit date. Keep it aligned in the same transaction.
            paymentDate,
            ...(membershipPaymentDateField === "confirmedAt"
              ? { confirmedAt: paymentTimestamp }
              : { submittedAt: paymentTimestamp }),
            updatedAt: new Date(),
          })
          .where(eq(membershipPaymentsTable.id, linkedMembershipPayment.id));
      }
      if (companyInvoicePayment && paymentTimestamp && companyInvoice) {
        await tx
          .update(companyInvoicesTable)
          .set({
            paidAt: paymentTimestamp,
          })
          .where(eq(companyInvoicesTable.id, companyInvoice.id));

        // Keep every booking attached to this invoice aligned with the
        // canonical invoice payment date, including legacy item-only links.
        const invoiceItems = await tx
          .select({ bookingId: companyInvoiceItemsTable.bookingId })
          .from(companyInvoiceItemsTable)
          .where(eq(companyInvoiceItemsTable.invoiceId, companyInvoice.id));
        const relatedBookingIds = new Set<number>([id]);
        for (const item of invoiceItems) {
          if (item.bookingId != null) relatedBookingIds.add(item.bookingId);
        }
        const directBookings = await tx
          .select({ id: bookingsTable.id })
          .from(bookingsTable)
          .where(eq(bookingsTable.companyInvoiceId, companyInvoice.id));
        for (const relatedBooking of directBookings) {
          relatedBookingIds.add(relatedBooking.id);
        }
        await tx
          .update(bookingsTable)
          .set({
            paidAt: paymentTimestamp,
            updatedAt: new Date(),
          })
          .where(inArray(bookingsTable.id, [...relatedBookingIds]));
      }
      return {
        booking,
        payment: companyInvoicePayment
          ? {
              ...companyInvoicePayment,
              ...(paymentTimestamp
                ? { paidAt: paymentTimestamp, confirmedAt: paymentTimestamp }
                : {}),
            }
          : paymentTimestamp
            ? payment
              ? { ...payment, paidAt: paymentTimestamp, confirmedAt: paymentTimestamp }
              : undefined
            : payment,
        membershipPayment:
          paymentTimestamp && linkedMembershipPayment
            ? {
                ...linkedMembershipPayment,
                paymentDate: paymentDate ?? linkedMembershipPayment.paymentDate,
                ...(membershipPaymentDateField === "confirmedAt"
                  ? { confirmedAt: paymentTimestamp }
                  : { submittedAt: paymentTimestamp }),
              }
            : linkedMembershipPayment,
        paymentDate: paymentTimestamp ?? before.paidAt ?? companyInvoicePayment?.paidAt ?? null,
        // The UI must resync only the real sport receipt modified here.
        // A legacy-only membership or invoice cannot be resynced by this endpoint.
        dateCorrectionPaymentId:
          paymentTimestamp && payment &&
          (payment.status === "confirmed" || payment.status === "pending")
            ? payment.id
            : null,
      };
    });

    await logAudit({
      ...getUserFromReq(req),
      action: "BOOKING_DATES_UPDATED",
      entity: "booking",
      entityId: id,
      before: {
        bookingDate: before.bookingDate,
        paymentDate: before.paidAt ?? membershipPayment?.confirmedAt ?? membershipPayment?.submittedAt,
        paymentConfirmedAt: before.paidAt ?? membershipPayment?.confirmedAt,
        membershipPaymentDate: membershipPayment?.paymentDate ?? null,
        startTime: before.startTime,
        endTime: before.endTime,
      },
      after: {
        bookingDate: updated.booking.bookingDate,
        paymentDate:
          updated.payment?.paidAt ??
          updated.membershipPayment?.confirmedAt ??
          updated.membershipPayment?.submittedAt ??
          before.paidAt,
        paymentConfirmedAt: updated.payment?.confirmedAt ?? updated.membershipPayment?.confirmedAt ?? before.paidAt,
        membershipPaymentDate: updated.membershipPayment?.paymentDate ?? null,
        startTime: updated.booking.startTime,
        endTime: updated.booking.endTime,
      },
      ...getClientInfo(req),
    });

    const result = await getBookingWithPayment(id);
    res.json({ ...result, dateCorrectionPaymentId: updated.dateCorrectionPaymentId,
      ...(qaDateCorrection ? { devDateCorrectionQaOnly: true } : {}) });
  } catch (err: any) {
    if (String(err?.message) === "DEV_DATE_CORRECTION_QA_SCOPE") {
      res.status(403).json({
        code: "DEV_DATE_CORRECTION_QA_SCOPE",
        error: "Koreksi QA DEV ditolak: identitas fixture atau status settlement tidak sesuai.",
      });
      return;
    }
    if (String(err?.message) === "MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS") {
      res.status(409).json({
        code: "MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS",
        error: "Tanggal pembayaran tidak diubah: transaksi membership yang terhubung ke booking tidak dapat dipastikan. Periksa keterkaitan pembayaran terlebih dahulu.",
      });
      return;
    }
    if (String(err?.message) === "PAYMENT_NOT_FOUND") {
      res.status(400).json({ error: "Booking ini belum memiliki pembayaran yang dapat dikoreksi" });
      return;
    }
    if (String(err?.message) === "PAYMENT_DATE_INVALID") {
      res.status(400).json({ error: "Tanggal pembayaran tidak valid" });
      return;
    }
    const message = `${String(err?.message ?? "")} ${String(err?.cause?.message ?? "")}`;
    if (
      message.includes("PUBLIC_PAYMENT_ACCOUNTING_ENTRY_MISSING") ||
      message.includes("REVERSED_PUBLIC_ACCOUNTING_ENTRY_IS_IMMUTABLE") ||
      message.includes("POSTED_ACCOUNTING_JOURNAL_FINANCIAL_FIELDS_IMMUTABLE")
    ) {
      res.status(409).json({
        error:
          "Tanggal pembayaran belum dapat dikoreksi karena jurnal akuntansi pembayaran ini belum lengkap atau sudah dikunci. Rekonsiliasi pembayaran terlebih dahulu, lalu coba kembali.",
      });
      return;
    }
    req.log.error({ err }, "Update booking dates error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /bookings/:id/fix-gym-people — koreksi jumlah orang dan harga walk-in Gym (admin)
router.post("/bookings/:id/fix-gym-people", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const numberOfPeople = Number(req.body?.numberOfPeople);
    if (!Number.isInteger(numberOfPeople) || numberOfPeople < 1 || numberOfPeople > 20) {
      res.status(400).json({ error: "Jumlah orang harus berupa bilangan bulat antara 1 dan 20" });
      return;
    }

    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) {
      res.status(404).json({ error: "Booking tidak ditemukan" });
      return;
    }
    if (INACTIVE_STATUSES.includes(booking.status ?? "")) {
      res.status(400).json({ error: "Booking yang sudah tidak aktif tidak dapat dikoreksi" });
      return;
    }

    const [facility] = await db.select().from(facilitiesTable)
      .where(eq(facilitiesTable.id, booking.facilityId))
      .limit(1);
    if (!facility || (facility.category ?? "").toLowerCase() !== "fitness") {
      res.status(400).json({ error: "Koreksi jumlah orang ini hanya untuk booking Gym/Fitness" });
      return;
    }

    const unitPrice = Number(facility.pricePerHour);
    const basePrice = unitPrice * numberOfPeople;
    const discountAmount = 0;
    const existingAdditionalCharges = normalizeAdditionalCharges(booking.additionalCharges);
    const totalPrice = basePrice + additionalChargesTotal(existingAdditionalCharges);
    const taxCalc = await resolveCustomerTax(totalPrice, {
      customerId: booking.customerId,
      companyCustomerId: booking.companyCustomerId,
      bookingDate: booking.bookingDate,
    });
    const pphCalc = await resolveWithholdingTax(
      booking.companyCustomerId,
      taxCalc.grandTotal,
      taxCalc.dpp,
    );

    await db.update(bookingsTable).set({
      numberOfPeople,
      basePrice: String(basePrice),
      discountAmount: String(discountAmount),
      apDiscountAmount: String(discountAmount),
      totalPrice: String(totalPrice),
      ...taxSnapshotFields(taxCalc),
      pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
      pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
      netAmount: pphCalc.enabled ? String(pphCalc.netAmount) : String(pphCalc.grossAmount),
    }).where(eq(bookingsTable.id, id));

    await reverseTaxTransaction(booking.id, booking.orderNumber, booking.bookingDate);
    if (taxCalc.taxCode) {
      await recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, booking.bookingDate);
    }

    if (booking.groupRef) {
      await syncBookingGroupTotal(booking.groupRef);
    }

    const [updatedBooking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.id, id))
      .limit(1);
    if (updatedBooking) {
      syncBookingToBizportal({
        booking: updatedBooking,
        facilityName: facility.name,
        facilityCategory: facility.category,
      }).catch(() => {});
    }

    const { userId, userName, userRole } = getUserFromReq(req);
    const { ipAddress, userAgent } = getClientInfo(req);
    await logAudit({
      userId,
      userName,
      userRole,
      action: "ADMIN_FIXED_GYM_NUMBER_OF_PEOPLE",
      entity: "booking",
      entityId: id,
      before: {
        numberOfPeople: booking.numberOfPeople,
        basePrice: Number(booking.basePrice ?? booking.totalPrice),
        totalPrice: Number(booking.totalPrice),
        grandTotal: booking.grandTotal == null ? null : Number(booking.grandTotal),
      },
      after: {
        numberOfPeople,
        basePrice,
        totalPrice,
        grandTotal: taxCalc.grandTotal,
      },
      ipAddress,
      userAgent,
    });

    const result = await getBookingWithPayment(id);
    res.json({
      success: true,
      message: `Koreksi Gym berhasil. ${numberOfPeople} orang, total Rp ${taxCalc.grandTotal.toLocaleString("id-ID")}.`,
      booking: result,
    });
  } catch (err) {
    req.log.error({ err }, "Fix Gym number of people error");
    res.status(500).json({ error: "Gagal mengoreksi jumlah orang Gym" });
  }
});

// POST /bookings/:id/check-in — tandai booking sudah check-in (admin)
router.post("/bookings/:id/check-in", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }
    const checkIn = await checkInBooking(id, getUserFromReq(req));
    if (!checkIn.ok) { res.status(400).json({ error: checkIn.reason }); return; }
    // Check-in selalu hari ini (divalidasi di atas) — trigger rekap otomatis
    triggerRekapIfToday(booking.bookingDate);
    const result = await getBookingWithPayment(id);
    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Check-in error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Shared helper: run AP2 ID card verification logic
async function runApVerification(
  bookingId: number,
  idCardNumber: string,
  opts: { verifiedByUserId?: number; ipAddress?: string; orderNumber?: string },
) {
  const normalizedIdCardNumber = idCardNumber.trim().toUpperCase();
  const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, bookingId)).limit(1);
  if (!booking) return { notFound: true } as const;

  // A rejected booking can be tried again with a corrected or newly activated
  // AP card. A verified booking remains immutable.
  const canVerify = booking.customerType === "angkasa_pura"
    && (booking.verificationStatus === "pending" || booking.verificationStatus === "rejected");
  if (!canVerify) {
    await db.insert(verificationLogsTable).values({
      bookingId,
      orderNumber: opts.orderNumber ?? booking.orderNumber,
      verifiedByUserId: opts.verifiedByUserId ?? null,
      idCardNumberInput: normalizedIdCardNumber,
      status: "failed",
      notes: `Booking status: ${booking.verificationStatus} / type: ${booking.customerType}`,
      ipAddress: opts.ipAddress ?? null,
    });
    return {
      success: false, result: "not_pending" as const,
      message: `Booking sudah berstatus '${booking.verificationStatus}', tidak perlu verifikasi.`,
    };
  }

  // Pending bookings keep the original-card mismatch guard. After a
  // rejection, allow the admin to correct a typo or replace an old card.
  const isRetryAfterRejection = booking.verificationStatus === "rejected";
  const savedIdCardNumber = booking.idCardNumber?.trim().toUpperCase();
  if (!isRetryAfterRejection && savedIdCardNumber && savedIdCardNumber !== normalizedIdCardNumber) {
    await db.insert(verificationLogsTable).values({
      bookingId,
      orderNumber: opts.orderNumber ?? booking.orderNumber,
      verifiedByUserId: opts.verifiedByUserId ?? null,
      idCardNumberInput: normalizedIdCardNumber,
      status: "mismatch",
      notes: `Expected: ${savedIdCardNumber}, got: ${normalizedIdCardNumber}`,
      ipAddress: opts.ipAddress ?? null,
    });
    return {
      success: false, result: "mismatch" as const,
      message: `ID Card hasil scan (${normalizedIdCardNumber}) tidak cocok dengan data booking (${savedIdCardNumber}).`,
    };
  }

  const [member] = await db.select().from(apMembersTable)
    .where(and(eq(apMembersTable.idCardNumber, normalizedIdCardNumber), eq(apMembersTable.isActive, true)))
    .limit(1);

  if (!member) {
    await db.update(bookingsTable).set({ verificationStatus: "rejected" }).where(eq(bookingsTable.id, bookingId));
    await db.insert(verificationLogsTable).values({
      bookingId,
      orderNumber: opts.orderNumber ?? booking.orderNumber,
      verifiedByUserId: opts.verifiedByUserId ?? null,
      idCardNumberInput: normalizedIdCardNumber,
      status: "failed",
      notes: "ID Card tidak ditemukan di database AP2",
      ipAddress: opts.ipAddress ?? null,
    });
    return {
      success: false, result: "invalid_card" as const,
      message: "ID Card tidak valid atau bukan member Angkasa Pura aktif.",
    };
  }

  const [facility] = await db.select().from(facilitiesTable)
    .where(eq(facilitiesTable.id, booking.facilityId))
    .limit(1);
  const [setting] = await db.select().from(discountSettingsTable)
    .where(eq(discountSettingsTable.customerType, "angkasa_pura")).limit(1);
  const discountEnabled = !!setting && setting.isActive;
  const bookingAdditionalCharges = normalizeAdditionalCharges(booking.additionalCharges);
  const bookingAdditionalChargesTotal = additionalChargesTotal(bookingAdditionalCharges);
  const basePrice = booking.basePrice == null
    ? Math.max(0, Number(booking.totalPrice) - bookingAdditionalChargesTotal)
    : Number(booking.basePrice);
  const durationHours = Math.max(1, Number(booking.durationHours) || 1);
  const specialMultigunaPrice = AP_MULTIGUNA_HOURLY_PRICE * durationHours;
  const isSpecialMultiguna = isMultigunaFacility(facility ?? {});

  let discountPct = 0;
  let discountAmount = 0;
  let finalPrice = basePrice;
  if (discountEnabled) {
    if (isSpecialMultiguna) {
      // Harga khusus AP Multiguna: Rp300.000/jam (Rp350.000 → Rp300.000).
      // Gunakan harga tetap agar hasil tidak menjadi Rp299.985 akibat pembulatan 14,29%.
      finalPrice = Math.min(basePrice, specialMultigunaPrice);
      discountAmount = Math.max(0, basePrice - finalPrice);
      discountPct = basePrice > 0
        ? Number(((discountAmount / basePrice) * 100).toFixed(2))
        : 0;
    } else {
      const apDiscount = getApDiscount(basePrice, setting, false, durationHours);
      discountPct = apDiscount.percentage;
      discountAmount = apDiscount.amount;
      finalPrice = apDiscount.finalPrice;
    }
  }
  const finalTotal = finalPrice + bookingAdditionalChargesTotal;
  const finalTaxCalc = await resolveCustomerTax(finalTotal, {
    customerId: booking.customerId,
    companyCustomerId: booking.companyCustomerId,
    bookingDate: booking.bookingDate ?? undefined,
  });
  const finalPphCalc = await resolveWithholdingTax(
    booking.companyCustomerId,
    finalTaxCalc.grandTotal,
    finalTaxCalc.dpp,
  );

  // Terapkan diskon ke booking utama
  await db.update(bookingsTable).set({
    verificationStatus: "verified",
    idCardNumber: normalizedIdCardNumber,
    apDiscountAmount: String(discountAmount),
    discountAmount: String(discountAmount),
    totalPrice: String(finalTotal),

    ...taxSnapshotFields(finalTaxCalc),
    pphRate: finalPphCalc.enabled ? String(finalPphCalc.rate) : null,
    pphAmount: finalPphCalc.enabled ? String(finalPphCalc.amount) : null,
    netAmount: finalPphCalc.enabled ? String(finalPphCalc.netAmount) : String(finalPphCalc.grossAmount),

  }).where(eq(bookingsTable.id, bookingId));

  // Booking awal dibuat dengan harga normal karena masih menunggu verifikasi.
  // Balikkan jurnal pajak awal lalu catat ulang berdasarkan harga AP final.
  await reverseTaxTransaction(booking.id, booking.orderNumber, booking.bookingDate);
  if (finalTaxCalc.taxCode) {
    await recordTaxTransaction("booking", booking.id, booking.orderNumber, finalTaxCalc, booking.bookingDate);
  }

  // Propagate the verified AP price to Bizportal as well.
  const [verifiedBooking] = await db.select().from(bookingsTable)
    .where(eq(bookingsTable.id, bookingId))
    .limit(1);
  if (verifiedBooking && facility) {
    syncBookingToBizportal({
      booking: verifiedBooking,
      facilityName: facility.name,
      facilityCategory: facility.category,
    }).catch(() => {});
  }

  await db.insert(verificationLogsTable).values({
    bookingId,
    orderNumber: opts.orderNumber ?? booking.orderNumber,
    verifiedByUserId: opts.verifiedByUserId ?? null,
    idCardNumberInput: normalizedIdCardNumber,
    status: "success",
    notes: discountEnabled
      ? `${isSpecialMultiguna ? "Harga khusus AP Multiguna — " : ""}Diskon ${discountPct}% (Rp ${discountAmount.toLocaleString("id-ID")})`
      : "Terverifikasi (diskon nonaktif)",
    ipAddress: opts.ipAddress ?? null,
  });

  // Jika booking ini bagian dari grup (recurring), terapkan diskon ke semua booking grup
  let groupUpdatedCount = 0;
  if (booking.groupRef) {
    const siblings = await db.select().from(bookingsTable)
      .where(and(
        eq(bookingsTable.groupRef, booking.groupRef),
        eq(bookingsTable.customerType, "angkasa_pura"),
        // Sertakan pending DAN verified yang belum dapat diskon (apDiscountAmount null/0)
        // agar semua sesi dalam grup mendapat diskon yang sama
      ))
      .then(rows => rows.filter(s =>
        s.id !== bookingId && // jangan update booking yang sudah diproses
        (s.verificationStatus === "pending" ||
          (s.verificationStatus === "verified" && (!s.apDiscountAmount || Number(s.apDiscountAmount) === 0)))
      ));

    for (const sibling of siblings) {
       const siblingAdditionalCharges = normalizeAdditionalCharges(sibling.additionalCharges);
       const siblingAdditionalChargesTotal = additionalChargesTotal(siblingAdditionalCharges);
       const siblingBase = sibling.basePrice == null
         ? Math.max(0, Number(sibling.totalPrice) - siblingAdditionalChargesTotal)
         : Number(sibling.basePrice);
      const siblingDiscount = Number(setting?.discountAmount ?? 0) > 0
        ? Math.min(Number(setting.discountAmount), siblingBase)
        : Math.round((siblingBase * discountPct) / 100);
       const siblingFinal = siblingBase - siblingDiscount;
       const siblingFinalTotal = siblingFinal + siblingAdditionalChargesTotal;
       const siblingTaxCalc = await resolveCustomerTax(siblingFinalTotal, {
         customerId: sibling.customerId,
         companyCustomerId: sibling.companyCustomerId,
         bookingDate: sibling.bookingDate ?? undefined,
       });
        const siblingPphCalc = await resolveWithholdingTax(
          sibling.companyCustomerId,
          siblingTaxCalc.grandTotal,
          siblingTaxCalc.dpp,
        );
       await reverseTaxTransaction(sibling.id, sibling.orderNumber, sibling.bookingDate);
      await db.update(bookingsTable).set({
        verificationStatus: "verified",
        idCardNumber,
        apDiscountAmount: String(siblingDiscount),
        discountAmount: String(siblingDiscount),
         totalPrice: String(siblingFinalTotal),
         ...taxSnapshotFields(siblingTaxCalc),
         pphRate: siblingPphCalc.enabled ? String(siblingPphCalc.rate) : null,
         pphAmount: siblingPphCalc.enabled ? String(siblingPphCalc.amount) : null,
         netAmount: siblingPphCalc.enabled ? String(siblingPphCalc.netAmount) : String(siblingPphCalc.grossAmount),
      }).where(eq(bookingsTable.id, sibling.id));
       if (siblingTaxCalc.taxCode) {
         await recordTaxTransaction("booking", sibling.id, sibling.orderNumber, siblingTaxCalc, sibling.bookingDate);
       }
      groupUpdatedCount++;
    }

    // Update totalPayment di booking_groups — selalu recalculate ketika ada groupRef,
    // termasuk ketika groupUpdatedCount=0 (booking ini adalah satu-satunya / terakhir yang pending)
    await syncBookingGroupTotal(booking.groupRef);
  }

  return {
    success: true, result: "verified" as const,
    message: discountEnabled

      ? `Verifikasi berhasil. ${isSpecialMultiguna ? "Harga khusus AP Multiguna diterapkan. " : `Diskon ${discountPct}% diterapkan${groupUpdatedCount > 0 ? ` ke ${groupUpdatedCount + 1} booking dalam grup` : ""}. `}Harga akhir Rp ${finalTotal.toLocaleString("id-ID")}.`

      : "ID Card valid. Terverifikasi (diskon Angkasa Pura sedang nonaktif).",
    discountApplied: discountEnabled,
    discountPercentage: discountPct,
    discountAmount,
    finalPrice: finalTotal,
    memberName: member.name,
    bookingId,
    groupUpdatedCount,
  };
}

// POST /bookings/:id/fix-discount — admin menerapkan harga AP secara manual
// tanpa mengubah status verifikasi ID Card.
router.post("/bookings/:id/fix-discount", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, id)).limit(1);
    if (!booking) {
      res.status(404).json({ error: "Booking tidak ditemukan" });
      return;
    }
    if (booking.customerType !== "angkasa_pura") {
      res.status(400).json({ error: "Fix diskon hanya tersedia untuk customer Angkasa Pura" });
      return;
    }
    if (["cancelled", "expired", "refunded"].includes(booking.status)) {
      res.status(400).json({ error: "Booking yang sudah tidak aktif tidak dapat diberi diskon" });
      return;
    }

    const [facility] = await db.select().from(facilitiesTable)
      .where(eq(facilitiesTable.id, booking.facilityId))
      .limit(1);
    if (!facility) {
      res.status(404).json({ error: "Fasilitas tidak ditemukan" });
      return;
    }

    const [setting] = await db.select().from(discountSettingsTable)
      .where(eq(discountSettingsTable.customerType, "angkasa_pura"))
      .limit(1);
    const durationHours = Math.max(1, Number(booking.durationHours) || 1);
    const bookingAdditionalCharges = normalizeAdditionalCharges(booking.additionalCharges);
    const bookingAdditionalChargesTotal = additionalChargesTotal(bookingAdditionalCharges);
    const basePrice = booking.basePrice == null
      ? Number(facility.pricePerHour) * durationHours
      : Number(booking.basePrice);
    const isSpecialMultiguna = isMultigunaFacility(facility);
    const specialMultigunaPrice = AP_MULTIGUNA_HOURLY_PRICE * durationHours;

    // Override admin mengikuti kebijakan AP: Multiguna Rp300.000/jam,
    // fasilitas lain 20% (atau angka yang tersimpan di pengaturan AP).
    let discountPercentage = 20;
    let discountAmount = 0;
    let finalPrice = basePrice;
    if (isSpecialMultiguna) {
      finalPrice = Math.min(basePrice, specialMultigunaPrice);
      discountAmount = Math.max(0, basePrice - finalPrice);
      discountPercentage = basePrice > 0
        ? Number(((discountAmount / basePrice) * 100).toFixed(2))
        : 0;
    } else {
      const apDiscount = getApDiscount(
        basePrice,
        setting ?? { discountPercentage: 20, discountAmount: null },
        false,
        durationHours,
      );
      discountAmount = apDiscount.amount;
      finalPrice = apDiscount.finalPrice;
      discountPercentage = apDiscount.percentage;
    }

    const finalTotal = finalPrice + bookingAdditionalChargesTotal;
    const taxCalc = await resolveCustomerTax(finalTotal, {
      customerId: booking.customerId,
      companyCustomerId: booking.companyCustomerId,
      bookingDate: booking.bookingDate,
    });
    const pphCalc = await resolveWithholdingTax(
      booking.companyCustomerId,
      taxCalc.grandTotal,
      taxCalc.dpp,
    );
    await db.update(bookingsTable).set({
      apDiscountAmount: String(discountAmount),
      discountAmount: String(discountAmount),
      totalPrice: String(finalTotal),
      ...taxSnapshotFields(taxCalc),
      pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
      pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
      netAmount: pphCalc.enabled ? String(pphCalc.netAmount) : String(pphCalc.grossAmount),
    }).where(eq(bookingsTable.id, id));

    await reverseTaxTransaction(booking.id, booking.orderNumber, booking.bookingDate);
    if (taxCalc.taxCode) {
      await recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, booking.bookingDate);
    }

    // Keep a recurring/cart group total in sync when one session is corrected.
    if (booking.groupRef) {
      await syncBookingGroupTotal(booking.groupRef);
    }

    const [updatedBooking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.id, id))
      .limit(1);
    if (updatedBooking) {
      syncBookingToBizportal({
        booking: updatedBooking,
        facilityName: facility.name,
        facilityCategory: facility.category,
      }).catch(() => {});
    }

    const { userId, userName, userRole } = getUserFromReq(req);
    const { ipAddress, userAgent } = getClientInfo(req);
    await logAudit({
      userId,
      userName,
      userRole,
      action: "ADMIN_FIXED_AP_DISCOUNT",
      entity: "booking",
      entityId: id,
      before: {
        totalPrice: Number(booking.totalPrice),
        grandTotal: booking.grandTotal == null ? null : Number(booking.grandTotal),
        verificationStatus: booking.verificationStatus,
      },
      after: {
        totalPrice: finalTotal,
        grandTotal: taxCalc.grandTotal,
        apDiscountAmount: discountAmount,
        verificationStatus: booking.verificationStatus,
        discountPercentage,
      },
      ipAddress,
      userAgent,
    });

    const result = await getBookingWithPayment(id);
    res.json({
      success: true,
      manual: true,
      message: `Fix diskon berhasil. Harga akhir Rp ${finalPrice.toLocaleString("id-ID")}. Status verifikasi ID tetap '${booking.verificationStatus}'.`,
      discountPercentage,
      discountAmount,
      finalPrice,
      booking: result,
    });
  } catch (err) {
    req.log.error({ err }, "Fix AP discount error");
    res.status(500).json({ error: "Gagal menerapkan fix diskon" });
  }
});

// POST /bookings/:id/verify — verifikasi ID Card Angkasa Pura & terapkan diskon (admin)
router.post("/bookings/:id/verify", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const idCardNumber = String(req.body?.idCardNumber || "").trim().toUpperCase();
    if (!idCardNumber) {
      res.status(400).json({ error: "Nomor ID Card wajib diisi" });
      return;
    }
    const { ipAddress } = getClientInfo(req);
    const verifiedByUserId = (req as any).user?.userId ?? undefined;
    const result = await runApVerification(id, idCardNumber, { verifiedByUserId, ipAddress });
    if ("notFound" in result) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }
    if (!result.success) { res.json(result); return; }

    const updated = await getBookingWithPayment(id);
    res.json({ ...result, booking: updated });
  } catch (err) {
    req.log.error({ err }, "Verify booking error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── POST /bookings/groups/:groupRef/reapply-discount — paksa ulang diskon AP ke semua sesi ──
router.post("/bookings/groups/:groupRef/reapply-discount", adminMiddleware, async (req, res) => {
  try {
    const groupRef = String(req.params.groupRef);

    // Ambil semua booking dalam grup yang merupakan AP
    const allBookings = await db.select().from(bookingsTable)
      .where(and(
        eq(bookingsTable.groupRef, groupRef),
        eq(bookingsTable.customerType, "angkasa_pura"),
      ));

    if (!allBookings.length) {
      res.status(404).json({ error: "Tidak ada booking AP dalam grup ini" });
      return;
    }

    // Ambil setting diskon AP
    const [setting] = await db.select().from(discountSettingsTable)
      .where(eq(discountSettingsTable.customerType, "angkasa_pura")).limit(1);
    const discountEnabled = !!setting && setting.isActive;
    const discountPct = discountEnabled ? setting.discountPercentage : 0;
    const fixedDiscountAmount = discountEnabled ? Number(setting?.discountAmount ?? 0) : 0;

    if (!discountEnabled || (discountPct <= 0 && fixedDiscountAmount <= 0)) {
      res.status(400).json({ error: "Diskon AP sedang tidak aktif atau belum diatur" });
      return;
    }

    let updatedCount = 0;
    const details: { orderNumber: string; before: number; after: number; discount: number }[] = [];

    for (const booking of allBookings) {
      const bookingAdditionalCharges = normalizeAdditionalCharges(booking.additionalCharges);
      const bookingAdditionalChargesTotal = additionalChargesTotal(bookingAdditionalCharges);
      const basePrice = booking.basePrice == null
        ? Math.max(0, Number(booking.totalPrice) - bookingAdditionalChargesTotal)
        : Number(booking.basePrice);
      const discountAmount = fixedDiscountAmount > 0
        ? Math.min(fixedDiscountAmount, basePrice)
        : Math.round((basePrice * discountPct) / 100);
      const finalPrice = basePrice - discountAmount;
      const finalTotal = finalPrice + bookingAdditionalChargesTotal;
      const taxCalc = await resolveCustomerTax(finalTotal, {
        customerId: booking.customerId,
        companyCustomerId: booking.companyCustomerId,
        bookingDate: booking.bookingDate ?? undefined,
      });
      const pphCalc = await resolveWithholdingTax(
        booking.companyCustomerId,
        taxCalc.grandTotal,
        taxCalc.taxAmount > 0 ? taxCalc.dpp : finalTotal,
      );

      const before = Number(booking.grandTotal ?? booking.totalPrice);

      await db.update(bookingsTable).set({
        verificationStatus: "verified",
        apDiscountAmount: String(discountAmount),
        discountAmount: String(discountAmount),
        totalPrice: String(finalTotal),
        ...taxSnapshotFields(taxCalc),
        pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
        pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
        netAmount: pphCalc.enabled ? String(pphCalc.netAmount) : String(pphCalc.grossAmount),
      }).where(eq(bookingsTable.id, booking.id));

      await reverseTaxTransaction(booking.id, booking.orderNumber, booking.bookingDate);
      if (taxCalc.taxCode) {
        await recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, booking.bookingDate);
      }

      details.push({
        orderNumber: booking.orderNumber,
        before,
        after: pphCalc.netAmount,
        discount: discountAmount,
      });
      updatedCount++;
    }

    // Update group total
    const newGroupTotal = await syncBookingGroupTotal(String(groupRef));

    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);
    await logAudit({
      ...userInfo,
      action: "AP_GROUP_DISCOUNT_REAPPLIED",
      entity: "booking_group",
      after: { groupRef, discountPct, updatedCount, newGroupTotal },
      ipAddress,
      userAgent,
    });

    res.json({
      success: true,
      groupRef,
      discountPercentage: discountPct,
      updatedCount,
      newGroupTotal,
      details,
      message: `Diskon ${discountPct}% berhasil diterapkan ulang ke ${updatedCount} sesi dalam grup ${groupRef}.`,
    });
  } catch (err) {
    req.log.error({ err }, "Reapply group discount error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── GET /admin/bookings/wa-unnotified — waiting_confirmation tanpa bukti delivery WA admin ────
router.get("/admin/bookings/wa-unnotified", adminMiddleware, async (req, res) => {
  try {
    const waiting = await db
      .select({
        id: bookingsTable.id,
        orderNumber: bookingsTable.orderNumber,
        customerName: bookingsTable.customerName,
        customerPhone: bookingsTable.customerPhone,
        facilityId: bookingsTable.facilityId,
        bookingDate: bookingsTable.bookingDate,
        startTime: bookingsTable.startTime,
        endTime: bookingsTable.endTime,
        totalPrice: bookingsTable.totalPrice,
        status: bookingsTable.status,
        groupRef: bookingsTable.groupRef,
        createdAt: bookingsTable.createdAt,
      })
      .from(bookingsTable)
      .where(eq(bookingsTable.status, "waiting_confirmation"))
      .orderBy(desc(bookingsTable.createdAt));

    const unnotified = [];
    for (const booking of waiting) {
      const coveredBookingIds = booking.groupRef
        ? (await db
            .select({ id: bookingsTable.id })
            .from(bookingsTable)
            .where(eq(bookingsTable.groupRef, booking.groupRef))).map((row) => row.id)
        : [booking.id];

      const [sent] = coveredBookingIds.length > 0
        ? await db
            .select({ id: waNotifLogsTable.id })
            .from(waNotifLogsTable)
            .where(
              and(
                inArray(waNotifLogsTable.bookingId, coveredBookingIds),
                eq(waNotifLogsTable.event, "payment_proof_uploaded_admin"),
                eq(waNotifLogsTable.status, "sent"),
              ),
            )
            .limit(1)
        : [];

      if (!sent) unnotified.push(booking);
    }

    const facilityIds = [...new Set(unnotified.map((b) => b.facilityId))];
    const facilities =
      facilityIds.length > 0
        ? await db
            .select({ id: facilitiesTable.id, name: facilitiesTable.name })
            .from(facilitiesTable)
        : [];

    const result = unnotified.map((b) => {
      const facility = facilities.find((f) => f.id === b.facilityId);
      return {
        ...b,
        totalPrice: Number(b.totalPrice),
        facilityName: facility?.name ?? "",
      };
    });

    res.json(result);
  } catch (err) {
    req.log.error({ err }, "WA unnotified list error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── GET /admin/bookings/:id/wa-logs — riwayat pengiriman WA per booking ─────────────────────
router.get("/admin/bookings/:id/wa-logs", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const logs = await db
      .select()
      .from(waNotifLogsTable)
      .where(eq(waNotifLogsTable.bookingId, id))
      .orderBy(desc(waNotifLogsTable.sentAt));
    res.json(logs);
  } catch (err) {
    req.log.error({ err }, "WA logs fetch error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── POST /admin/bookings/:id/resend-wa — kirim ulang notifikasi WA ke admin ───────────────
router.post("/admin/bookings/:id/resend-wa", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const booking = await getBookingWithPayment(id);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }

    const appUrl = await getBaseUrl();
    const reviewToken = await createWaToken(id, "review_payment", 7);
    const reviewUrl = `${appUrl}/ulasan/${reviewToken}`;

    await notifyPaymentProofUploaded({
      bookingId: booking.id,
      groupRef: booking.groupRef,
      customerName: booking.customerName,
      customerPhone: booking.customerPhone,
      orderNumber: booking.orderNumber,
      facilityName: booking.facilityName,
      bookingDate: booking.bookingDate,
      startTime: booking.startTime,
      endTime: booking.endTime,
      totalPrice: Number(booking.totalPrice).toLocaleString("id-ID"),
      reviewUrl,
    });

    const actorInfo = getUserFromReq(req);
    await logAudit({
      userId: actorInfo?.userId ?? null,
      userName: actorInfo?.userName ?? null,
      userRole: actorInfo?.userRole ?? null,
      action: "WA_PROOF_NOTIFY_RESENT",
      entity: "booking",
      entityId: id,
      after: { orderNumber: booking.orderNumber, reviewUrl },
      ...getClientInfo(req),
    });

    res.json({ ok: true, reviewUrl });
  } catch (err) {
    req.log.error({ err }, "Resend WA error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /bookings/verify-by-order — account-owned AP2 verification; order/ID-card alone are not authorization.
router.post("/bookings/verify-by-order", authMiddleware, async (req, res) => {
  try {
    const orderNumber = String(req.body?.orderNumber || "").trim().toUpperCase();
    const idCardNumber = String(req.body?.idCardNumber || "").trim().toUpperCase();
    if (!orderNumber || !idCardNumber) {
      res.status(400).json({ error: "Nomor order dan nomor ID Card wajib diisi" });
      return;
    }

    const [booking] = await db.select().from(bookingsTable)
      .where(eq(bookingsTable.orderNumber, orderNumber)).limit(1);
    if (!booking) {
      res.status(404).json({ error: "Booking tidak ditemukan" });
      return;
    }

    if (!await requireBookingActorAccess(req, res, booking)) return;
    if (booking.groupRef) {
      const groupBookings = await db.select().from(bookingsTable).where(eq(bookingsTable.groupRef, booking.groupRef));
      if (!await requireGroupInvoiceReadAccess(req, res, booking.groupRef, groupBookings)) return;
    }

    if (booking.customerType !== "angkasa_pura") {
      res.json({
        success: false, result: "not_pending",
        message: "Booking ini bukan untuk karyawan Angkasa Pura.",
      });
      return;
    }

    const ipAddress = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "");
    const result = await runApVerification(booking.id, idCardNumber, { ipAddress, orderNumber });
    if ("notFound" in result) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }
    if (!result.success) { res.json(result); return; }

    // Auto-verifikasi semua booking lain dalam grup yang sama dengan ID Card yang sama
    let groupVerifiedCount = 0;
    if (booking.groupRef) {
      const siblings = await db.select().from(bookingsTable).where(
        and(
          eq(bookingsTable.groupRef, booking.groupRef),
          eq(bookingsTable.verificationStatus, "pending"),
          eq(bookingsTable.customerType, "angkasa_pura"),
        )
      );
      for (const sibling of siblings) {
        const sibResult = await runApVerification(sibling.id, idCardNumber, { ipAddress, orderNumber: sibling.orderNumber });
        if ("success" in sibResult && sibResult.success) groupVerifiedCount++;
      }

      // Preserve a manually agreed invoice total when one exists.
      await syncBookingGroupTotal(booking.groupRef);
    }

    const updated = await getBookingWithPayment(booking.id);
    res.json({ ...result, groupVerifiedCount, booking: updated });
  } catch (err) {
    req.log.error({ err }, "Verify by order error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /admin/bookings/groups/:groupRef/sessions — semua sesi dalam grup (untuk kwitansi gabungan)
router.get("/admin/bookings/groups/:groupRef/sessions", adminMiddleware, async (req, res) => {
  try {
    const groupRef = String(req.params.groupRef);
    const sessions = await db
      .select({
        id: bookingsTable.id,
        orderNumber: bookingsTable.orderNumber,
        bookingDate: bookingsTable.bookingDate,
        startTime: bookingsTable.startTime,
        endTime: bookingsTable.endTime,
        durationHours: bookingsTable.durationHours,
        totalPrice: bookingsTable.totalPrice,
        grandTotal: bookingsTable.grandTotal,
        ppnRate: bookingsTable.ppnRate,
        ppnAmount: bookingsTable.ppnAmount,
        dpp: bookingsTable.dpp,
        status: bookingsTable.status,
        facilityId: bookingsTable.facilityId,
      })
      .from(bookingsTable)
      .where(eq(bookingsTable.groupRef, groupRef))
      .orderBy(bookingsTable.bookingDate);

    if (!sessions.length) {
      res.status(404).json({ error: "Grup tidak ditemukan" });
      return;
    }

    // Ambil nama fasilitas per sesi (mendukung grup multi-fasilitas)
    const uniqueFacilityIds = [...new Set(sessions.map((s) => s.facilityId))];
    const facilities = await db
      .select({ id: facilitiesTable.id, name: facilitiesTable.name })
      .from(facilitiesTable)
      .where(inArray(facilitiesTable.id, uniqueFacilityIds));
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f.name]));

    res.json(sessions.map((s) => ({
      ...s,
      totalPrice: Number(s.totalPrice),
      grandTotal: s.grandTotal != null ? Number(s.grandTotal) : null,
      ppnRate: s.ppnRate != null ? Number(s.ppnRate) : null,
      ppnAmount: s.ppnAmount != null ? Number(s.ppnAmount) : null,
      dpp: s.dpp != null ? Number(s.dpp) : null,
      facilityName: facilityMap[s.facilityId] ?? "",
    })));
  } catch (err) {
    req.log.error({ err }, "Group sessions error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Direct Admin Lapangan VIS return. Booking may still show "confirmed"
// even after its paid door entitlement has expired; only verified Group2
// read-back and witnessed physical return can release the inventory card.
router.post("/bookings/:bookingId/x904-admin-card-return", authMiddleware, async (req, res) => {
  const principal = getRequestRole(req);
  if (!isOperationalBookingRole(principal)) {
    res.status(403).json({ error: "Hanya petugas booking yang dapat mengembalikan kartu VIS." }); return;
  }
  if (req.body?.physicalCardReturned !== true) {
    res.status(400).json({ error: "Petugas wajib memastikan kartu fisik sudah dikembalikan." }); return;
  }
  const bookingId = Number(req.params.bookingId);
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
    res.status(400).json({ error: "Booking tidak valid." }); return;
  }
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(90400661)`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
      const found = await tx.execute(sql`SELECT r.id AS reservation_id,r.card_code,r.user_pin,r.device_uid,
          r.collected_at,r.state AS card_state,
          a.access_id,a.activated_at,a.expires_at,a.access_state,
          b.booking_date,b.status::text AS booking_status
        FROM sport_center.gym_vis_card_reservations r
        JOIN sport_center.x904_nonmember_daily_access a
          ON a.booking_id=r.booking_id AND a.payment_id=r.payment_id
          AND a.device_serial=r.device_serial AND a.user_pin=r.user_pin
          AND a.device_uid=r.device_uid AND a.identity_label=r.card_code
          AND a.identity_type='card'
        JOIN sport_center.sport_bookings b ON b.id=r.booking_id
        WHERE r.booking_id=${bookingId} AND b.source='admin'
          AND r.device_serial='TDBD234200545'
          AND r.funds_reference=('ADMINVIS-HANDOVER-' || r.payment_id::text)
        FOR UPDATE OF r,a`);
      if (found.rows.length !== 1) return { reason: "card_not_found" };
      const row = found.rows[0] as any;
      if (row.card_state === "returned") return { cardCode: String(row.card_code), alreadyReturned: true };
      if (row.card_state !== "collected" || !row.collected_at ||
          !Number.isSafeInteger(Number(row.device_uid)) ||
          row.access_state === "active") return { reason: "card_not_returnable" };

      const now = new Date();
      const dayParts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit",
      }).formatToParts(now);
      const parts = Object.fromEntries(dayParts.map(p => [p.type,p.value]));
      const today = `${parts.year}-${parts.month}-${parts.day}`;
      const hour = Number(new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Jakarta", hour: "2-digit", hourCycle: "h23",
      }).format(now));
      const closingPassed = String(row.booking_date) < today ||
        (String(row.booking_date) === today && hour >= 23);
      const bookingCancelled = ["cancelled","refunded","rejected","expired"].includes(String(row.booking_status));
      if (!closingPassed && !bookingCancelled && row.access_state !== "expired") {
        return { reason: "booking_access_still_open" };
      }
      if (row.activated_at != null && !bookingCancelled &&
          (!row.expires_at || now.getTime() < new Date(String(row.expires_at)).getTime())) {
        return { reason: "paid_access_has_not_expired" };
      }

      const pendingCommands = await tx.execute(sql`SELECT 1 FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)}
          AND state IN ('queued','claimed') LIMIT 1`);
      if (pendingCommands.rows.length) return { reason: "machine_command_in_flight" };
      const competing = await tx.execute(sql`SELECT 1 FROM sport_center.x904_nonmember_daily_access a
        WHERE a.device_serial='TDBD234200545' AND a.user_pin=${String(row.user_pin)}
          AND a.access_id<>${Number(row.access_id)} AND a.access_state IN ('pending','active','review_required')
          AND ${blocksAdminVisReturnSql({ bookingId, cardCode: String(row.card_code),
            deviceUid: Number(row.device_uid), expiredActivated: row.access_state === "expired" && row.activated_at != null })}
        LIMIT 1`);
      if (competing.rows.length) return { reason: "another_access_is_live" };
      const owned = await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_member_mapping
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)} LIMIT 1`);
      if (owned.rows.length) return { reason: "member_ownership_conflict" };
      const inventory = await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)}
          AND device_uid=${Number(row.device_uid)} AND device_role=0
          AND regexp_replace(upper(display_name),'[[:space:]]+','','g')=
              regexp_replace(upper(${String(row.card_code)}::text),'[[:space:]]+','','g')`);
      if (inventory.rows.length !== 1) return { reason: "machine_identity_mismatch" };
      const snap = await tx.execute(sql`SELECT observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545'
        ORDER BY snapshot_id DESC LIMIT 1`);
      if (snap.rows.length !== 1) return { reason: "snapshot_missing" };
      const s = snap.rows[0] as any;
      const observed = new Date(String(s.observed_at));
      const users: any[] = Array.isArray(s.users) ? s.users : [];
      const matches = users.filter(u => String(u.pin) === String(row.user_pin) &&
        Number(u.group) === 2 && Number(u.role) === 0 && u.enabled === true &&
        String(u.name ?? "").replace(/\s+/g, "").toUpperCase() ===
          String(row.card_code).replace(/\s+/g, "").toUpperCase());
      if (!Number.isFinite(observed.getTime()) || observed.getTime() > now.getTime() ||
          now.getTime()-observed.getTime() > 5*60_000 ||
          observed.getTime() < new Date(String(row.collected_at)).getTime() ||
          users.length !== Number(s.user_count) || matches.length !== 1 ||
          users.filter(u => String(u.pin) === String(row.user_pin)).length !== 1)
        return { reason: "machine_group2_not_confirmed" };

      const history = await tx.execute(sql`SELECT command_type,state,completed_at,result,payload,created_at
        FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin=${String(row.user_pin)}
          AND created_at>=${row.collected_at}
        ORDER BY created_at DESC,command_id DESC LIMIT 1`);
      const last = history.rows[0] as any | undefined;
      if (row.activated_at != null) {
        if (row.access_state !== "expired" || !last ||
            last.command_type !== "SUSPEND_USER" || last.state !== "completed" ||
            String(last.payload?.accessId) !== String(row.access_id) ||
            last.result?.readBackConfirmed !== true ||
            Number(last.result?.afterGroup) !== 2 ||
            Number(last.result?.deviceUid) !== Number(row.device_uid) ||
            !last.completed_at ||
            new Date(String(last.completed_at)).getTime() > observed.getTime()) {
          return { reason: "suspend_ack_missing" };
        }
      } else {
        // No activation ever proved: do not assert a physical suspend command.
        // Reject any historical commands for this grant, even failed ones.
        const everCommanded = await tx.execute(sql`SELECT 1 FROM sport_center.x904_user_commands
          WHERE device_serial='TDBD234200545'
            AND payload->>'accessId'=${String(row.access_id)} LIMIT 1`);
        if (everCommanded.rows.length || last) return { reason: "unresolved_machine_history" };
        if (!closingPassed && !bookingCancelled) return { reason: "booking_not_closed" };
        const expired = await tx.execute(sql`UPDATE sport_center.x904_nonmember_daily_access
          SET access_state='expired'
          WHERE access_id=${Number(row.access_id)} AND activated_at IS NULL
            AND access_state IN ('pending','review_required','expired')
          RETURNING access_id`);
        if (expired.rows.length !== 1) return { reason: "grant_cannot_close" };
      }
      const updated = await tx.execute(sql`UPDATE sport_center.gym_vis_card_reservations
        SET state='returned',returned_at=now()
        WHERE id=${Number(row.reservation_id)} AND state='collected' RETURNING id`);
      // A failed custody update must also roll back the earlier grant expiry.
      if (updated.rows.length !== 1) throw new Error("VIS_RETURN_CONFLICT");
      return { cardCode: String(row.card_code), alreadyReturned: false };
    });
    if (!("cardCode" in result)) {
      res.status(409).json({ error: "Kartu tetap ditahan sampai suspend dan pembacaan ulang X904 terbukti.", code: result.reason });
      return;
    }
    // Card return has already committed; preserve the correct outcome even
    // if the supplementary audit sink is temporarily unavailable.
    await logAudit({ action:"GYM_ADMIN_BOOKING_CARD_PHYSICAL_RETURN",
      entity:"booking",entityId:bookingId,
      after:{ cardCode:result.cardCode,physicalCardReturned:true,alreadyReturned:result.alreadyReturned } })
      .catch(error => console.error("[x904-admin-card-return] audit failed after commit",error));
    res.json({ success:true,cardCode:result.cardCode,state:"returned",alreadyReturned:result.alreadyReturned });
  } catch (error) {
    console.error("[x904-admin-card-return]",error);
    res.status(503).json({ error:"Pengembalian VIS belum dapat diverifikasi; kartu tetap ditahan." });
  }
});

export default router;
