import { Router } from "express";
import { db, usersTable, bookingsTable, companyInvoicesTable, companyInvoiceItemsTable, facilitiesTable, auditLogsTable, corporateBookingDocumentationTable } from "@workspace/db";
import { eq, and, gte, lt, inArray, isNull, or, desc, sql } from "drizzle-orm";
import multer from "multer";
import path from "path";
import { randomUUID } from "crypto";
import { adminMiddleware } from "../lib/auth";
import { logAudit, getClientInfo, getUserFromReq, logAccountingError } from "../lib/auditLog";
import { pushInvoicePaymentAsBankMutation, syncStatusToBizportal } from "../lib/bizportalSync";
import { createInvoiceJournalEntry, createPublicInvoiceAccountingEntry } from "../lib/accounting";
import { BUCKETS, uploadToStorage } from "../lib/supabaseStorage";
import { uploadProofWithFallback } from "./storage";
import { allowWhatsAppProviderSend } from "../lib/whatsappSafety";
import { getFonnteConfig } from "../lib/fonnteConfig";
import { allocateInvoicePphRounding, discloseInvoicePphRounding } from "../lib/invoicePphAllocation";
import { allocateCorporateInvoiceNumber } from "../lib/corporateInvoiceNumber";
import { readCorporateGymInvoiceDocument } from "../services/corporateGymInvoiceDocument";
import {
  calculateBookingWithholdingTax,
  calculateInclusiveInvoiceTax,
  calculateWithholdingTax,
} from "../lib/tax";

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = file.mimetype.startsWith("image/") || file.mimetype === "application/pdf";
    if (ok) cb(null, true); else cb(new Error("Hanya file gambar atau PDF yang diizinkan"));
  },
});

const router = Router();

// The registry is additive and may not exist on an older DEV baseline.
// If present, its DB trigger also prevents legacy writes from every caller.
async function protectedGymInvoiceIds(executor:Pick<typeof db,"execute">=db):Promise<Set<number>> {
  const registry=await executor.execute(sql`SELECT to_regclass('sport_center.corporate_gym_invoice_bindings') IS NOT NULL AS present`);
  if(registry.rows[0]?.present!==true)return new Set();
  const rows=await executor.execute(sql`SELECT invoice_id FROM sport_center.corporate_gym_invoice_bindings`);
  return new Set(rows.rows.map(row=>Number(row.invoice_id)));
}
async function rejectGymInvoiceMutation(id:number,res:any) {
  if(!(await protectedGymInvoiceIds()).has(id))return false;
  res.status(409).json({code:"CORPORATE_GYM_FINANCE_REQUIRED",error:"Invoice GYM corporate terkunci; gunakan jalur rekonsiliasi Finance resmi."});
  return true;
}


function periodDateRange(periodMonth: string) {
  const [year, month] = periodMonth.split("-").map(Number);
  const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDate = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { startDate, endDate };
}

const COMPANY_PAYMENT_METHODS = ["QRIS", "Transfer Bank"] as const;
type CompanyPaymentMethod = (typeof COMPANY_PAYMENT_METHODS)[number];

function normalizeCompanyPaymentMethod(value: unknown): CompanyPaymentMethod | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "qris") return "QRIS";
  if (normalized === "transfer bank" || normalized === "transfer_bank" || normalized === "transfer") {
    return "Transfer Bank";
  }
  return null;
}

function parseCompanyPaymentDate(value: unknown): Date | null {
  const raw = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T12:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw
    ? null
    : parsed;
}

async function markLinkedBookingsPaid(invoiceId: number, paidAt: Date): Promise<void> {
  const [itemLinks, directLinks] = await Promise.all([
    db
      .select({ bookingId: companyInvoiceItemsTable.bookingId })
      .from(companyInvoiceItemsTable)
      .where(eq(companyInvoiceItemsTable.invoiceId, invoiceId)),
    db
      .select({ id: bookingsTable.id })
      .from(bookingsTable)
      .where(eq(bookingsTable.companyInvoiceId, invoiceId)),
  ]);

  const bookingIds = new Set<number>();
  for (const item of itemLinks) {
    if (item.bookingId != null) bookingIds.add(item.bookingId);
  }
  for (const booking of directLinks) bookingIds.add(booking.id);
  if (bookingIds.size === 0) return;

  const ids = [...bookingIds];
  await db
    .update(bookingsTable)
    .set({ billingStatus: "paid", paidAt, updatedAt: new Date() })
    .where(inArray(bookingsTable.id, ids));

  // A paid invoice is the canonical settlement for all linked bookings.
  // Do not revive bookings that were explicitly cancelled/refunded/completed.
  await db
    .update(bookingsTable)
    .set({ status: "confirmed", updatedAt: new Date() })
    .where(and(
      inArray(bookingsTable.id, ids),
      inArray(bookingsTable.status, [
        "pending_payment",
        "waiting_confirmation",
        "waiting_admin_approval",
        "paid",
      ] as any),
    ));

  const [invoice] = await db
    .select({
      grandTotal: companyInvoicesTable.grandTotal,
      totalAmount: companyInvoicesTable.totalAmount,
      ppnAmount: companyInvoicesTable.ppnAmount,
      ppnRate: companyInvoicesTable.ppnRate,
      paymentProofUrl: companyInvoicesTable.paymentProofUrl,
    })
    .from(companyInvoicesTable)
    .where(eq(companyInvoicesTable.id, invoiceId))
    .limit(1);
  const linkedBookings = await db
    .select()
    .from(bookingsTable)
    .where(inArray(bookingsTable.id, ids));
  const invoiceTotal = Math.round(Number(invoice?.grandTotal ?? invoice?.totalAmount ?? 0));
  const invoicePpn = Math.round(Number(invoice?.ppnAmount ?? 0));
  const invoiceDpp = Math.max(0, invoiceTotal - invoicePpn);
  const primaryBookingId = Math.min(...ids);
  if (invoiceTotal > 0) {
    for (const booking of linkedBookings) {
      const isPrimary = booking.id === primaryBookingId;
      syncStatusToBizportal(
        booking.orderNumber,
        booking.status === "completed" ? "completed" : "confirmed",
        invoice?.paymentProofUrl,
        paidAt,
        { ...booking, billingStatus: "paid" },
        {
          totalPrice: isPrimary ? invoiceTotal : 0,
          grandTotal: isPrimary ? invoiceTotal : 0,
          dpp: isPrimary ? invoiceDpp : 0,
            dppNilaiLain: isPrimary ? Math.round(invoiceDpp * 11 / 12) : 0,
          ppnRate: isPrimary ? Number(invoice?.ppnRate ?? 0) : 0,
          ppnAmount: isPrimary ? invoicePpn : 0,
        },
      ).catch(() => {});
    }
  }
}

// Fallback only for legacy bookings that have no tax snapshot.
function calcTaxBreakdown(totalAmountInclusive: number) {
  return calculateInclusiveInvoiceTax(totalAmountInclusive);
}

function invoiceItemsAsTaxRows(items: Array<{
  subtotal?: string | number | null;
  taxAmount?: string | number | null;
  totalAmount?: string | number | null;
  ppnRate?: string | number | null;
  ppnTreatment?: string | null;
  ppnCollectedByCustomer?: boolean | null;
  pphAmount?: string | number | null;
  pphRate?: string | number | null;
  netAmount?: string | number | null;
}>) {
  // company_invoice_items uses subtotal/totalAmount names, while the shared
  // tax summarizers consume booking-style totalPrice/grandTotal names.
  // Normalize here so adding sessions to an existing invoice sums every item
  // instead of treating all item values as zero.
  return items.map((item) => ({
    totalPrice: item.subtotal ?? item.totalAmount ?? 0,
    ppnAmount: item.taxAmount ?? null,
    grandTotal: item.totalAmount ?? item.subtotal ?? 0,
    ppnRate: item.ppnRate ?? null,
    ppnTreatment: item.ppnTreatment ?? null,
    ppnCollectedByCustomer: item.ppnCollectedByCustomer ?? null,
    pphAmount: item.pphAmount ?? null,
    pphRate: item.pphRate ?? null,
    netAmount: item.netAmount ?? null,
  }));
}

function summarizeBookingTax(rows: Array<{
  totalPrice?: string | number | null;
  dpp?: string | number | null;
  ppnAmount?: string | number | null;
  grandTotal?: string | number | null;
  ppnRate?: string | number | null;
  ppnTreatment?: string | null;
  ppnCollectedByCustomer?: boolean | null;
}>) {
  const hasSnapshot = rows.some((b) => b.dpp != null || b.ppnAmount != null || b.grandTotal != null);
  const totalAmount = rows.reduce(
    (sum, b) => sum + Math.max(0, Math.round(Number(b.totalPrice ?? b.grandTotal ?? 0))),
    0,
  );
  const hasPpn =
    !hasSnapshot ||
    rows.some(
      (b) =>
        Number(b.ppnAmount ?? 0) > 0 ||
        Number(b.ppnRate ?? 0) > 0 ||
        b.ppnTreatment === "inclusive",
    );
  const tax = hasPpn
    ? calcTaxBreakdown(totalAmount)
    : {
        dpp: totalAmount,
        dppNilaiLain: 0,
        ppnAmount: 0,
        grandTotal: totalAmount,
      };
  const rates = [...new Set(rows.map((b) => Number(b.ppnRate ?? 0)).filter((rate) => rate > 0))];
  const collected = rows.length > 0 && rows.every((b) =>
    b.ppnCollectedByCustomer === true || b.ppnTreatment === "collected_by_customer",
  );
  const treatments = [...new Set(rows.map((b) => b.ppnTreatment).filter(Boolean))];
  return {
    totalAmount,
    ...tax,
    ppnRate: rates.length === 1 ? rates[0] : hasPpn ? 11 : 0,
    ppnTreatment: treatments.length === 1 ? treatments[0] : hasPpn ? "inclusive" : "none",
    ppnCollectedByCustomer: collected,
  };
}

function summarizeWithholdingTax(
  rows: Array<{
    pphRate?: string | number | null;
    pphAmount?: string | number | null;
    netAmount?: string | number | null;
    dpp?: string | number | null;
    ppnAmount?: string | number | null;
    grandTotal?: string | number | null;
    totalPrice?: string | number | null;
    ppnTreatment?: string | null;
    ppnCollectedByCustomer?: boolean | null;
  }>,
  tax = summarizeBookingTax(rows),
) {
  // Recalculate from the tax base instead of trusting historical pphAmount or
  // netAmount snapshots. Some booking rows store PPN additively (grandTotal =
  // totalPrice + ppnAmount), while the company invoice presents that same
  // price as PPN-inclusive. Normalize those legacy snapshots before applying
  // withholding so Net never becomes larger than the invoice total.
  const configuredRates = [...new Set(
    rows.map((row) => Math.max(0, Number(row.pphRate ?? 0))).filter((rate) => rate > 0),
  )];
  const storedPphAmount = rows.reduce(
    (sum, row) => sum + Math.max(0, Math.round(Number(row.pphAmount ?? 0))),
    0,
  );
  const enabled = configuredRates.length > 0 || storedPphAmount > 0;
  const rate = configuredRates.length === 1 ? configuredRates[0] : enabled ? 10 : 0;
  const withholding = calculateWithholdingTax(
    tax.grandTotal,
    tax.dpp,
    enabled,
    rate,
  );
  return {
    pphRate: withholding.amount > 0 ? withholding.rate : 0,
    pphAmount: withholding.amount,
    netAmount: withholding.netAmount,
  };
}

// Keep the invoice flow compatible with production databases that may contain
// legacy booking columns not represented in the current Drizzle schema. The
// previous SELECT * made preview fail even when the fields needed for billing
// were present.
const invoiceBookingSelection = {
  id: bookingsTable.id,
  orderNumber: bookingsTable.orderNumber,
  companyCustomerId: bookingsTable.companyCustomerId,
  billingStatus: bookingsTable.billingStatus,
  customerName: bookingsTable.customerName,
  customerPhone: bookingsTable.customerPhone,
  facilityId: bookingsTable.facilityId,
  bookingDate: bookingsTable.bookingDate,
  startTime: bookingsTable.startTime,
  endTime: bookingsTable.endTime,
  durationHours: bookingsTable.durationHours,
  totalPrice: bookingsTable.totalPrice,
  dpp: bookingsTable.dpp,
  ppnAmount: bookingsTable.ppnAmount,
  grandTotal: bookingsTable.grandTotal,
  ppnRate: bookingsTable.ppnRate,
  ppnTreatment: bookingsTable.ppnTreatment,
  ppnCollectedByCustomer: bookingsTable.ppnCollectedByCustomer,
  pphRate: bookingsTable.pphRate,
  pphAmount: bookingsTable.pphAmount,
  netAmount: bookingsTable.netAmount,
} as const;

function invoiceBookingFilter(companyCustomerId: number, startDate: string, endDate: string) {
  return and(
    eq(bookingsTable.companyCustomerId, companyCustomerId),
    eq(bookingsTable.billingStatus, "unbilled"),
    gte(bookingsTable.bookingDate, startDate),
    lt(bookingsTable.bookingDate, endDate),
  );
}

function mapInvoice(
  inv: typeof companyInvoicesTable.$inferSelect,
  companyName?: string,
  items?: any[],
  company?: typeof usersTable.$inferSelect | null,
) {
  const totalAmount = Number(inv.totalAmount); // inclusive price (subtotal pemakaian)
  const storedPpnAmount = Number(inv.ppnAmount ?? 0);
  const storedGrandTotal = Number(inv.grandTotal ?? totalAmount);
  const legacyAdditiveSnapshot =
    storedPpnAmount > 0 &&
    storedGrandTotal > totalAmount &&
    Math.abs(storedGrandTotal - totalAmount - storedPpnAmount) <= 1;
  const fallbackTax = calcTaxBreakdown(totalAmount);
  const ppnAmount = legacyAdditiveSnapshot ? fallbackTax.ppnAmount : storedPpnAmount;
  const grandTotal = legacyAdditiveSnapshot ? fallbackTax.grandTotal : storedGrandTotal;
  const dpp = legacyAdditiveSnapshot
    ? fallbackTax.dpp
    : Math.max(0, grandTotal - ppnAmount);
  const dppNilaiLain = legacyAdditiveSnapshot
    ? fallbackTax.dppNilaiLain
    : Number(inv.dppNilaiLain ?? 0) || (ppnAmount > 0 ? Math.round(dpp * 11 / 12) : 0);
  const storedPphAmount = Math.max(0, Number(inv.pphAmount ?? 0));
  const configuredPphRate = Math.max(0, Number(inv.pphRate ?? 0));
  const pphEnabled = configuredPphRate > 0 || storedPphAmount > 0;
  const pphRate = configuredPphRate > 0 ? configuredPphRate : (pphEnabled ? 10 : 0);
  const withholding = calculateWithholdingTax(grandTotal, dpp, pphEnabled, pphRate);
  const pphAmount = withholding.amount;
  const netAmount = withholding.netAmount;
  const roundingAdjustments = discloseInvoicePphRounding(items ?? [], pphRate, pphAmount);
  const roundingByItemId = new Map(roundingAdjustments.map((entry) => [entry.itemId, entry.adjustment]));
  return {
    id: inv.id,
    invoiceNumber: inv.invoiceNumber,
    companyCustomerId: inv.companyCustomerId,
    companyName: companyName ?? "",
    picName: company?.picName ?? null,
    picPhone: company?.picPhone ?? null,
    picEmail: company?.picEmail ?? null,
    billingAddress: company?.billingAddress ?? null,
    periodMonth: inv.periodMonth,
    totalAmount,  // inclusive = subtotal pemakaian
    dpp,
    dppNilaiLain,
    ppnAmount,
    ppnTreatment: inv.ppnTreatment,
    ppnCollectedByCustomer: inv.ppnCollectedByCustomer,
    pphRate,
    pphAmount,
    netAmount,
    grandTotal,
    status: inv.status,
    paidAt: inv.paidAt ?? null,
    paymentMethod: inv.paymentMethod ?? null,
    paymentProofUrl: inv.paymentProofUrl ?? null,
    paymentNotes: inv.paymentNotes ?? null,
    notes: inv.notes ?? null,
    createdAt: inv.createdAt,
    items: (items ?? []).map((item: any) => ({
      id: item.id,
      invoiceId: item.invoiceId,
      bookingId: item.bookingId,
      orderNumber: item.orderNumber,
      bookingDate: item.bookingDate,
      facilityName: item.facilityName,
      customerName: item.customerName,
      customerPhone: item.customerPhone,
      startTime: item.startTime,
      endTime: item.endTime,
      durationHours: Number(item.durationHours ?? 0),
      pricePerHour: Number(item.pricePerHour ?? 0),
      subtotal: Number(item.subtotal ?? 0),
      taxAmount: Number(item.taxAmount ?? 0),
      totalAmount: Number(item.totalAmount ?? 0),
      pphAmount: Number(item.pphAmount ?? 0),
      roundingAdjustment: roundingByItemId.get(item.id) ?? 0,
    })),
    pphRoundingAdjustments: roundingAdjustments,
  };
}

async function buildAndInsertItems(invoiceId: number, companyId: number, bookings: any[], facilityMap: Record<number, string>, executor: Pick<typeof db, "update" | "insert"> = db) {
  const normalizedBookings = [];
  for (const booking of bookings) {
    const withholding = calculateBookingWithholdingTax(booking);
    const normalizedBooking = {
      ...booking,
      pphRate: withholding.enabled ? withholding.rate : null,
      pphAmount: withholding.enabled ? withholding.amount : null,
      netAmount: withholding.netAmount,
    };

    // Invoice items get normalized per-session PPh, but historical booking
    // financial snapshots must remain untouched. Rounding differences are
    // allocated on invoice items only (never on sport_bookings).
    normalizedBookings.push(normalizedBooking);
  }

  const items = normalizedBookings.map((b) => ({
    invoiceId,
    bookingId: b.id,
    companyId,
    bookingDate: b.bookingDate ?? null,
    facilityName: facilityMap[b.facilityId] ?? "",
    customerName: b.customerName ?? null,
    customerPhone: b.customerPhone ?? null,
    startTime: b.startTime ?? null,
    endTime: b.endTime ?? null,
    durationHours: String(b.durationHours ?? 0),
    pricePerHour: String(b.pricePerHour ?? 0),
    subtotal: String(Number(b.totalPrice ?? 0)),
    taxAmount: String(Number(b.ppnAmount ?? 0)),
    ppnRate: b.ppnRate == null ? null : String(Number(b.ppnRate)),
    ppnTreatment: b.ppnTreatment ?? null,
    ppnCollectedByCustomer: b.ppnCollectedByCustomer === true || b.ppnTreatment === "collected_by_customer",
    pphAmount: String(Number(b.pphAmount ?? 0)),
    totalAmount: String(Number(b.grandTotal ?? b.totalPrice ?? 0)),
    orderNumber: b.orderNumber ?? null,
  }));
  if (items.length > 0) {
    // The same invoice-generation request can be retried or race with another
    // request. Keep one line per (invoice, booking) and make retries idempotent.
    await executor.insert(companyInvoiceItemsTable)
      .values(items)
      .onConflictDoNothing();
  }
}


/**
 * Called within the invoice generation transaction, only for invoices without
 * settled/partial payments. Corrects Rp1 item rounding to the canonical
 * invoice-level withholding value without touching source booking rows.
 */
async function reconcileUnpaidInvoicePphItems(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  invoiceId: number,
  targetPphAmount: number,
) {
  const items = await tx.select().from(companyInvoiceItemsTable)
    .where(eq(companyInvoiceItemsTable.invoiceId, invoiceId));
  const allocations = allocateInvoicePphRounding(items, targetPphAmount);
  for (const allocation of allocations) {
    if (allocation.roundingAdjustment === 0) continue;
    await tx.update(companyInvoiceItemsTable)
      .set({ pphAmount: String(allocation.allocatedPph) })
      .where(eq(companyInvoiceItemsTable.id, allocation.item.id));
  }
}

router.get("/company-invoices", adminMiddleware, async (req, res) => {
  try {
    const { companyCustomerId, status } = req.query;
    // Keep the list query limited to the fields used by the portal. Production
    // databases may contain legacy billing columns, and a SELECT * makes this
    // endpoint unnecessarily sensitive to schema drift.
    let invoices = await db.select({
      id: companyInvoicesTable.id,
      invoiceNumber: companyInvoicesTable.invoiceNumber,
      companyCustomerId: companyInvoicesTable.companyCustomerId,
      periodMonth: companyInvoicesTable.periodMonth,
      totalAmount: companyInvoicesTable.totalAmount,
       dppNilaiLain: companyInvoicesTable.dppNilaiLain,
      ppnAmount: companyInvoicesTable.ppnAmount,
      grandTotal: companyInvoicesTable.grandTotal,
       ppnRate: companyInvoicesTable.ppnRate,
       ppnTreatment: companyInvoicesTable.ppnTreatment,
       ppnCollectedByCustomer: companyInvoicesTable.ppnCollectedByCustomer,
      pphRate: companyInvoicesTable.pphRate,
      pphAmount: companyInvoicesTable.pphAmount,
      netAmount: companyInvoicesTable.netAmount,
      status: companyInvoicesTable.status,
      paidAt: companyInvoicesTable.paidAt,
       paymentMethod: companyInvoicesTable.paymentMethod,
      notes: companyInvoicesTable.notes,
      createdAt: companyInvoicesTable.createdAt,
    }).from(companyInvoicesTable);

    if (companyCustomerId) {
      invoices = invoices.filter((i) => i.companyCustomerId === parseInt(String(companyCustomerId)));
    }
    if (status) {
      invoices = invoices.filter((i) => i.status === status);
    }

    const companies = await db.select({ id: usersTable.id, name: usersTable.name, companyName: usersTable.companyName }).from(usersTable);
    const companyMap = Object.fromEntries(companies.map((c) => [c.id, c.companyName ?? c.name]));

    const result = invoices.map((inv) => mapInvoice(inv as typeof companyInvoicesTable.$inferSelect, companyMap[inv.companyCustomerId]));
    res.json(result.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
  } catch (err) {
    req.log.error({ err, query: req.query }, "List company invoices error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/company-invoices/preview", adminMiddleware, async (req, res) => {
  try {
    const { companyCustomerId, periodMonth } = req.query;
    if (!companyCustomerId || !periodMonth) {
      res.status(400).json({ error: "companyCustomerId dan periodMonth wajib diisi" });
      return;
    }
    const compId = parseInt(String(companyCustomerId));
    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, compId)).limit(1);
    if (!company || company.accountType !== "company") {
      res.status(404).json({ error: "Company customer tidak ditemukan" });
      return;
    }

    const { startDate, endDate } = periodDateRange(String(periodMonth));

    const unbilledBookings = await db
      .select(invoiceBookingSelection)
      .from(bookingsTable)
      .where(invoiceBookingFilter(compId, startDate, endDate));

    const facilities = await db.select({ id: facilitiesTable.id, name: facilitiesTable.name }).from(facilitiesTable);
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f.name]));

    const bookingList = unbilledBookings.map((b) => ({
      id: b.id,
      orderNumber: b.orderNumber,
      facilityName: facilityMap[b.facilityId] ?? "",
      bookingDate: b.bookingDate,
      startTime: b.startTime,
      endTime: b.endTime,
      durationHours: b.durationHours,
      customerName: b.customerName,
      customerPhone: b.customerPhone,
      pricePerHour: 0,
      totalPrice: Number(b.totalPrice ?? 0),
      dpp: b.dpp == null ? null : Number(b.dpp),
      ppnAmount: b.ppnAmount == null ? null : Number(b.ppnAmount),
      grandTotal: b.grandTotal == null ? null : Number(b.grandTotal),
      ppnRate: b.ppnRate == null ? null : Number(b.ppnRate),
      ppnTreatment: b.ppnTreatment ?? null,
      ppnCollectedByCustomer: b.ppnCollectedByCustomer === true || b.ppnTreatment === "collected_by_customer",
      pphRate: b.pphRate == null ? null : Number(b.pphRate),
      pphAmount: b.pphAmount == null ? null : Number(b.pphAmount),
      netAmount: b.netAmount == null ? null : Number(b.netAmount),
    }));

    const tax = summarizeBookingTax(bookingList);
    const { totalAmount: subtotal, dpp, dppNilaiLain, ppnAmount, grandTotal, ppnRate, ppnTreatment, ppnCollectedByCustomer } = tax;
    const withholding = summarizeWithholdingTax(bookingList, tax);
    const { pphRate, pphAmount, netAmount } = withholding;

    // Multiple invoices can exist in the same month. Preview must match
    // the generate endpoint: append to an open invoice, otherwise create a new one.
    const invoicesForPeriod = await db.select().from(companyInvoicesTable).where(
      and(
        eq(companyInvoicesTable.companyCustomerId, compId),
        eq(companyInvoicesTable.periodMonth, String(periodMonth))
      )
    ).orderBy(desc(companyInvoicesTable.createdAt), desc(companyInvoicesTable.id));
    const existingInvoice = invoicesForPeriod.find((invoice) =>
      invoice.status === "unpaid" && Number(invoice.paidAmount ?? 0) === 0,
    ) ?? invoicesForPeriod[0];

    res.json({
      companyName: company.companyName ?? company.name,
      picName: company.picName,
      periodMonth: String(periodMonth),
      bookingCount: bookingList.length,
      subtotal,
      dpp,
      dppNilaiLain,
      ppnAmount,
      ppnRate,
      ppnTreatment,
      ppnCollectedByCustomer,
      pphRate,
      pphAmount,
      netAmount,
      grandTotal,
      bookings: bookingList,
      invoiceCount: invoicesForPeriod.length,
      existingInvoice: existingInvoice ? {
        id: existingInvoice.id,
        invoiceNumber: existingInvoice.invoiceNumber,
        status: existingInvoice.status,
      } : null,
    });
  } catch (err) {
    req.log.error({ err }, "Preview company invoice error");
    res.status(500).json({ error: "Internal server error" });
  }
});

async function handleGenerateInvoice(req: any, res: any) {
  try {
    const { companyCustomerId, periodMonth, notes } = req.body;
    if (!companyCustomerId || !periodMonth) {
      res.status(400).json({ error: "companyCustomerId dan periodMonth wajib diisi" });
      return;
    }

    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, companyCustomerId)).limit(1);
    if (!company || company.accountType !== "company") {
      res.status(404).json({ error: "Company customer tidak ditemukan" });
      return;
    }

    const { startDate, endDate } = periodDateRange(periodMonth);

    await db.transaction(async (tx) => {
      // Serialize all generate requests for the same company and billing period
      // before reading unbilled bookings or existing invoices.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${String(companyCustomerId)}), hashtext(${String(periodMonth)}))`);
    const unbilledBookings = await tx
      .select(invoiceBookingSelection)
      .from(bookingsTable)
      .where(invoiceBookingFilter(companyCustomerId, startDate, endDate));

    const facilities = await tx.select({ id: facilitiesTable.id, name: facilitiesTable.name }).from(facilitiesTable);
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f.name]));

    // Check for existing invoice
    const invoicesForPeriod = await tx.select().from(companyInvoicesTable).where(
      and(
        eq(companyInvoicesTable.companyCustomerId, companyCustomerId),
        eq(companyInvoicesTable.periodMonth, periodMonth)
      )
    ).orderBy(desc(companyInvoicesTable.createdAt), desc(companyInvoicesTable.id));
    // Prefer an open invoice for aggregation. Paid invoices must never be modified.
    const protectedIds=await protectedGymInvoiceIds(tx);
    const ordinaryInvoices=invoicesForPeriod.filter(invoice=>!protectedIds.has(invoice.id));
    const openInvoice = ordinaryInvoices.find((invoice) =>
      invoice.status === "unpaid" && Number(invoice.paidAmount ?? 0) === 0,
    );
    const existingInvoice = openInvoice ?? ordinaryInvoices[0];

    // Maximum two invoices per company per billing month.
    // A third invoice must never be created, even via a direct API call.
    if (invoicesForPeriod.length >= 2 && !openInvoice) {
      return res.status(409).json({
        error: "Maksimal 2 invoice per perusahaan per periode. Tidak dapat membuat invoice tambahan.",
      });
    }

    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);

    if (openInvoice && existingInvoice) {
      // Append only to a fully unpaid invoice. Settled and partially paid
      // invoices stay immutable; new bookings require a separate invoice.
      if (unbilledBookings.length === 0) {
        res.status(409).json({
          error: `Invoice periode ini sudah ada: ${existingInvoice.invoiceNumber}. Tidak ada booking baru untuk ditambahkan.`,
          existingInvoice: {
            id: existingInvoice.id,
            invoiceNumber: existingInvoice.invoiceNumber,
            status: existingInvoice.status,
          },
        });
        return;
      }

      // Add new bookings as items and recalculate totals
      await buildAndInsertItems(existingInvoice.id, companyCustomerId, unbilledBookings, facilityMap, tx);

      // Rebuild invoice totals from the stored booking snapshots on each item.
      const allItems = await tx.select().from(companyInvoiceItemsTable).where(
        eq(companyInvoiceItemsTable.invoiceId, existingInvoice.id)
      );
      const newTax = summarizeBookingTax(invoiceItemsAsTaxRows(allItems));
      const newSubtotal = newTax.totalAmount;
      const {
        pphRate: newPphRate,
        pphAmount: newPphAmount,
        netAmount: newNetAmount,
      } = summarizeWithholdingTax(invoiceItemsAsTaxRows(allItems), newTax);

      const [updated] = await tx.update(companyInvoicesTable)
        .set({
          totalAmount: String(newSubtotal),
           dppNilaiLain: String(newTax.dppNilaiLain),
           ppnAmount: String(newTax.ppnAmount),
           grandTotal: String(newTax.grandTotal),
           ppnRate: String(newTax.ppnRate),
           ppnTreatment: newTax.ppnTreatment ?? "normal",
           ppnCollectedByCustomer: newTax.ppnCollectedByCustomer,
           pphRate: String(newPphRate),
           pphAmount: String(newPphAmount),
           netAmount: String(newNetAmount),
           remainingAmount: String(Math.max(0, newNetAmount - Number(existingInvoice.paidAmount ?? 0))),
          ...(notes ? { notes } : {}),
        })
        .where(eq(companyInvoicesTable.id, existingInvoice.id))
        .returning();

      // Only redistribute rounding when this invoice has no money allocated.
      // Existing paid/partially-paid invoice allocations are immutable.
      if (existingInvoice.status === "unpaid" && Number(existingInvoice.paidAmount ?? 0) === 0) {
        await reconcileUnpaidInvoicePphItems(tx, existingInvoice.id, newPphAmount);
      }

      // Mark new bookings as billed
      for (const b of unbilledBookings) {
        await tx.update(bookingsTable)
          .set({ billingStatus: "billed", companyInvoiceId: existingInvoice.id })
          .where(eq(bookingsTable.id, b.id));
      }


      await logAudit({
        ...userInfo,
        action: "CORPORATE_BILLING_AGGREGATED",
        entity: "company_invoice",
        entityId: existingInvoice.id,
         after: { addedBookings: unbilledBookings.length, invoiceNumber: existingInvoice.invoiceNumber, dppNilaiLain: newTax.dppNilaiLain, dpp: newTax.dpp },
        ipAddress,
        userAgent,
      });

      const updatedItems = await tx.select().from(companyInvoiceItemsTable).where(
        eq(companyInvoiceItemsTable.invoiceId, existingInvoice.id)
      );
      return res.status(200).json({
        ...mapInvoice(updated, company.companyName ?? company.name, updatedItems, company),
        message: `${unbilledBookings.length} booking baru ditambahkan ke invoice existing ${existingInvoice.invoiceNumber}`,
      });
    }

    if (invoicesForPeriod.length >= 2) {
      return res.status(409).json({ error: "Maksimal 2 invoice per perusahaan per periode." });
    }

    // A paid invoice is immutable. Issue a separate invoice for new bookings.
    if (unbilledBookings.length === 0) {
      return res.status(409).json({ error: "Tidak ada booking belum ditagih untuk periode ini." });
    }

    // New invoice (including additional invoice after a paid one) — use each booking's tax snapshot; never re-extract
    // historical values from the current tax settings.
    const tax = summarizeBookingTax(unbilledBookings);
    const { totalAmount, dpp, dppNilaiLain, ppnAmount, grandTotal, ppnRate, ppnTreatment, ppnCollectedByCustomer } = tax;
    const { pphRate, pphAmount, netAmount } = summarizeWithholdingTax(unbilledBookings, tax);

    let inv: typeof companyInvoicesTable.$inferSelect;
    let updated: typeof companyInvoicesTable.$inferSelect;
    let invoiceNumber: string;
    {
    // The database trigger serializes competing inserts and rejects invoice #3.
    [inv] = await tx.insert(companyInvoicesTable).values({
      invoiceNumber: `PENDING-${randomUUID()}`,
      companyCustomerId,
      periodMonth,
      totalAmount: String(totalAmount),
      dppNilaiLain: String(dppNilaiLain),
      ppnAmount: String(ppnAmount),
      grandTotal: String(grandTotal),
      ppnRate: String(ppnRate),
      ppnTreatment: ppnTreatment ?? "normal",
      ppnCollectedByCustomer,
      pphRate: String(pphRate),
      pphAmount: String(pphAmount),
      netAmount: String(netAmount),
      paidAmount: "0",
      remainingAmount: String(netAmount),
      status: "unpaid",
      notes: notes ?? null,
    }).returning();

    // Issue a permanent global number in the SAME transaction as the invoice.
    // The Roman month is the actual Jakarta issuance month, not the service period.
    invoiceNumber = (await allocateCorporateInvoiceNumber(
      "monthly", String(inv.id), query => tx.execute(query)
    )).invoiceNumber;
    [updated] = await tx.update(companyInvoicesTable)
      .set({ invoiceNumber })
      .where(eq(companyInvoicesTable.id, inv.id))
      .returning();

    // Insert line items
    await buildAndInsertItems(inv.id, companyCustomerId, unbilledBookings, facilityMap, tx);
    await reconcileUnpaidInvoicePphItems(tx, inv.id, pphAmount);

    // Mark bookings as billed
    for (const b of unbilledBookings) {
      await tx.update(bookingsTable)
        .set({ billingStatus: "billed", companyInvoiceId: inv.id })
        .where(eq(bookingsTable.id, b.id));
    }

    }


    await logAudit({
      ...userInfo,
      action: "MONTHLY_INVOICE_GENERATED",
      entity: "company_invoice",
      entityId: inv.id,
      after: { invoiceNumber, companyId: companyCustomerId, periodMonth, bookingCount: unbilledBookings.length, totalAmount, dpp, dppNilaiLain, ppnAmount, grandTotal },
      ipAddress,
      userAgent,
    });
    await logAudit({
      ...userInfo,
      action: "CORPORATE_BILLING_AGGREGATED",
      entity: "company_invoice",
      entityId: inv.id,
      after: { invoiceNumber, companyId: companyCustomerId, periodMonth, bookingCount: unbilledBookings.length, totalAmount, dpp, dppNilaiLain, ppnAmount, grandTotal },
      ipAddress,
      userAgent,
    });

    const items = await tx.select().from(companyInvoiceItemsTable).where(
      eq(companyInvoiceItemsTable.invoiceId, inv.id)
    );
    res.status(201).json(mapInvoice(updated, company.companyName ?? company.name, items, company));
    });
  } catch (err) {
    req.log.error({ err }, "Generate company invoice error");
    res.status(500).json({ error: "Internal server error" });
  }
}

router.post("/company-invoices/generate", adminMiddleware, handleGenerateInvoice);
router.post("/company-invoices", adminMiddleware, handleGenerateInvoice);

async function resolveInvoiceItems(id: number, inv: typeof companyInvoicesTable.$inferSelect) {
  const facilities = await db.select({ id: facilitiesTable.id, name: facilitiesTable.name }).from(facilitiesTable);
  const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f.name]));

  // 1. Items table
  let items = await db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));
  if (items.length > 0) return items;

  // 2. Backfill from bookings with companyInvoiceId set
  const linkedBookings = await db.select().from(bookingsTable).where(eq(bookingsTable.companyInvoiceId, id));
  if (linkedBookings.length > 0) {
    await buildAndInsertItems(id, inv.companyCustomerId, linkedBookings, facilityMap);
    return db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));
  }

  // 3. Fallback: find billed/paid company bookings in same period not yet linked to another invoice
  const { startDate, endDate } = periodDateRange(inv.periodMonth);
  const periodBookings = await db.select().from(bookingsTable).where(
    and(
      eq(bookingsTable.companyCustomerId, inv.companyCustomerId),
      inArray(bookingsTable.billingStatus, ["billed", "paid"]),
      gte(bookingsTable.bookingDate, startDate),
      lt(bookingsTable.bookingDate, endDate),
      or(isNull(bookingsTable.companyInvoiceId), eq(bookingsTable.companyInvoiceId, id)),
    )
  );
  if (periodBookings.length > 0) {
    await buildAndInsertItems(id, inv.companyCustomerId, periodBookings, facilityMap);
    for (const b of periodBookings) {
      await db.update(bookingsTable).set({ companyInvoiceId: id }).where(eq(bookingsTable.id, b.id));
    }
    return db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));
  }

  return [];
}

router.get("/company-invoices/:id", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const [inv] = await db.select().from(companyInvoicesTable).where(eq(companyInvoicesTable.id, id)).limit(1);
    if (!inv) { res.status(404).json({ error: "Not found" }); return; }

    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, inv.companyCustomerId)).limit(1);
    const corporateMembership = await readCorporateGymInvoiceDocument(id);
    // A bound membership invoice never backfills from booking data on a GET.
    const items = corporateMembership
      ? await db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId,id))
      : await resolveInvoiceItems(id, inv);
    if(corporateMembership && (items.length!==1 || items[0]?.bookingId!=null)) {
      res.status(409).json({error:"Snapshot item invoice membership tidak lengkap"});return;
    }

    // Ambil dokumentasi corporate untuk setiap booking dalam invoice
    const bookingIds = items.map((i) => i.bookingId).filter(Boolean) as number[];
    let docsByBookingId: Record<number, any[]> = {};
    if (bookingIds.length > 0) {
      const allDocs = await db
        .select()
        .from(corporateBookingDocumentationTable)
        .where(inArray(corporateBookingDocumentationTable.bookingId, bookingIds));
      for (const doc of allDocs) {
        if (!docsByBookingId[doc.bookingId]) docsByBookingId[doc.bookingId] = [];
        docsByBookingId[doc.bookingId].push(doc);
      }
    }

    const invoiceData = mapInvoice(inv, company?.companyName ?? company?.name, items, company);
    // Sisipkan dokumentasi ke setiap item
    const itemsWithDocs = invoiceData.items.map((item) => ({
      ...item,
      documentation: docsByBookingId[item.bookingId] ?? [],
    }));

    res.json({ ...invoiceData, items: itemsWithDocs, ...(corporateMembership?{corporateMembership,
      dpp:corporateMembership.subtotal,dppNilaiLain:corporateMembership.dppNilaiLain,ppnAmount:corporateMembership.ppn,
      pphAmount:corporateMembership.pph,pphRate:corporateMembership.pphRate,grandTotal:corporateMembership.gross,
      netAmount:corporateMembership.net,status:corporateMembership.status}: {}) });
  } catch (err) {
    req.log.error({ err }, "Get company invoice error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/company-invoices/:id/rebuild-items", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if(await rejectGymInvoiceMutation(id,res))return;
    const [inv] = await db.select().from(companyInvoicesTable).where(eq(companyInvoicesTable.id, id)).limit(1);
    if (!inv) { res.status(404).json({ error: "Not found" }); return; }
    if (inv.status !== "unpaid" || Number(inv.paidAmount ?? 0) > 0) {
      res.status(409).json({ error: "Invoice yang sudah memiliki pembayaran tidak boleh dibangun ulang." });
      return;
    }

    // Delete existing items and rebuild from scratch
    await db.delete(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));

    const { startDate, endDate } = periodDateRange(inv.periodMonth);
    const facilities = await db.select({ id: facilitiesTable.id, name: facilitiesTable.name }).from(facilitiesTable);
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f.name]));

    const bookings = await db.select().from(bookingsTable).where(
      and(
        eq(bookingsTable.companyCustomerId, inv.companyCustomerId),
        inArray(bookingsTable.billingStatus, ["billed", "paid"]),
        gte(bookingsTable.bookingDate, startDate),
        lt(bookingsTable.bookingDate, endDate),
        or(isNull(bookingsTable.companyInvoiceId), eq(bookingsTable.companyInvoiceId, id)),
      )
    );

    if (bookings.length > 0) {
      await buildAndInsertItems(id, inv.companyCustomerId, bookings, facilityMap);
      for (const b of bookings) {
        await db.update(bookingsTable).set({ companyInvoiceId: id }).where(eq(bookingsTable.id, b.id));
      }
    }

    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, inv.companyCustomerId)).limit(1);
    const items = await db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));
    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);
    await logAudit({
      ...userInfo,
      action: "COMPANY_INVOICE_ITEMS_REBUILT",
      entity: "company_invoice",
      entityId: id,
      after: {
        invoiceNumber: inv.invoiceNumber,
        companyId: inv.companyCustomerId,
        rebuiltCount: items.length,
        linkedBookingCount: bookings.length,
      },
      ipAddress,
      userAgent,
    });
    res.json({ ...mapInvoice(inv, company?.companyName ?? company?.name, items, company), rebuiltCount: items.length });
  } catch (err) {
    req.log.error({ err }, "Rebuild invoice items error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Apply withholding tax to the booking snapshots that make up an invoice.
// Gross booking values remain unchanged; only PPh and net payable values are
// synchronized to the booking, invoice item, and invoice summary.
router.post("/company-invoices/:id/apply-withholding", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if(await rejectGymInvoiceMutation(id,res))return;
    const rate = Number(req.body?.rate ?? 10);
    const confirmPaidInvoice = req.body?.confirmPaidInvoice === true;
    const reason = String(req.body?.reason ?? "").trim();

    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      res.status(400).json({ error: "Tarif PPh harus berada di antara 0 dan 100 persen" });
      return;
    }

    const [invoice] = await db
      .select()
      .from(companyInvoicesTable)
      .where(eq(companyInvoicesTable.id, id))
      .limit(1);
    if (!invoice) {
      res.status(404).json({ error: "Invoice tidak ditemukan" });
      return;
    }

    const isSettled = invoice.status === "paid" || invoice.status === "partial_paid";
    if (isSettled && !confirmPaidInvoice) {
      res.status(409).json({
        code: "PAID_INVOICE_CONFIRMATION_REQUIRED",
        error: "Invoice sudah memiliki status pembayaran. Konfirmasi koreksi PPh terlebih dahulu.",
      });
      return;
    }
    if (isSettled && !reason) {
      res.status(400).json({ error: "Alasan koreksi wajib diisi untuk invoice yang sudah dibayar" });
      return;
    }

    const existingItems = await resolveInvoiceItems(id, invoice);
    const bookingIds = existingItems
      .map((item: any) => Number(item.bookingId))
      .filter((bookingId: number) => Number.isInteger(bookingId) && bookingId > 0);
    if (bookingIds.length === 0) {
      res.status(409).json({ error: "Invoice belum memiliki booking yang dapat disesuaikan" });
      return;
    }

    let updatedInvoice: typeof companyInvoicesTable.$inferSelect;
    let updatedBookings = 0;
    let aggregatePph = 0;
    let aggregateNet = 0;

    await db.transaction(async (tx) => {
      const bookings = await tx
        .select()
        .from(bookingsTable)
        .where(and(
          inArray(bookingsTable.id, bookingIds),
          eq(bookingsTable.companyCustomerId, invoice.companyCustomerId),
        ));

      const bookingById = new Map(bookings.map((booking) => [booking.id, booking]));
      const missingBookingIds = bookingIds.filter((bookingId) => !bookingById.has(bookingId));
      if (missingBookingIds.length > 0) {
        throw new Error(`Booking invoice tidak ditemukan atau perusahaan tidak cocok: ${missingBookingIds.join(", ")}`);
      }

      // Invoice-level PPh must be calculated once from the aggregate DPP.
      // Summing independently rounded session PPh values can drift by Rp1+.
      const aggregateTax = summarizeBookingTax(bookings);
      const aggregateWithholding = calculateWithholdingTax(
        aggregateTax.grandTotal,
        aggregateTax.dpp,
        rate > 0,
        rate,
      );
      aggregatePph = aggregateWithholding.amount;
      aggregateNet = aggregateWithholding.netAmount;

      for (const bookingId of bookingIds) {
        const booking = bookingById.get(bookingId)!;
        const grandTotal = Math.max(0, Math.round(Number(booking.grandTotal ?? booking.totalPrice ?? 0)));
        const ppnAmount = Math.max(0, Math.round(Number(booking.ppnAmount ?? 0)));
        const dpp = Math.max(0, Math.round(Number(booking.dpp ?? grandTotal - ppnAmount)));
        const withholding = calculateWithholdingTax(grandTotal, dpp, rate > 0, rate);

        await tx.update(bookingsTable)
          .set({
            pphRate: String(withholding.rate),
            pphAmount: String(withholding.amount),
            netAmount: String(withholding.netAmount),
            updatedAt: new Date(),
          })
          .where(eq(bookingsTable.id, bookingId));

        const item = existingItems.find((candidate: any) => Number(candidate.bookingId) === bookingId);
        if (item?.id) {
          await tx.update(companyInvoiceItemsTable)
            .set({ pphAmount: String(withholding.amount) })
            .where(eq(companyInvoiceItemsTable.id, item.id));
        }

        updatedBookings += 1;
      }

      const [updated] = await tx.update(companyInvoicesTable)
        .set({
          pphRate: String(rate),
          pphAmount: String(aggregatePph),
          netAmount: String(aggregateNet),
          remainingAmount: String(
            invoice.status === "paid"
              ? 0
              : Math.max(0, aggregateNet - Number(invoice.paidAmount ?? 0)),
          ),
        })
        .where(eq(companyInvoicesTable.id, id))
        .returning();
      updatedInvoice = updated;
    });

    const [company] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, invoice.companyCustomerId))
      .limit(1);
    const updatedItems = await db
      .select()
      .from(companyInvoiceItemsTable)
      .where(eq(companyInvoiceItemsTable.invoiceId, id));
    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);
    await logAudit({
      ...userInfo,
      action: "COMPANY_INVOICE_WITHHOLDING_APPLIED",
      entity: "company_invoice",
      entityId: id,
      before: {
        status: invoice.status,
        pphRate: invoice.pphRate,
        pphAmount: invoice.pphAmount,
        netAmount: invoice.netAmount,
      },
      after: {
        status: updatedInvoice!.status,
        pphRate: rate,
        pphAmount: aggregatePph,
        netAmount: aggregateNet,
        updatedBookingCount: updatedBookings,
        reason: reason || null,
      },
      ipAddress,
      userAgent,
    });

    res.json({
      ...mapInvoice(updatedInvoice!, company?.companyName ?? company?.name, updatedItems, company),
      updatedBookingCount: updatedBookings,
      accountingReviewRequired: isSettled,
    });
  } catch (err: any) {
    req.log.error({ err }, "Apply company invoice withholding error");
    res.status(500).json({ error: err?.message ?? "Internal server error" });
  }
});

router.patch("/company-invoices/:id", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if(await rejectGymInvoiceMutation(id,res))return;
    const [inv] = await db.select().from(companyInvoicesTable).where(eq(companyInvoicesTable.id, id)).limit(1);
    if (!inv) { res.status(404).json({ error: "Not found" }); return; }

    const { status, notes } = req.body;
    if (status === "paid" && inv.status === "paid" && inv.legacyStatus !== "paid") {
      res.status(409).json({ error: "Invoice memiliki status lunas lama tanpa pembayaran tervalidasi. Rekonsiliasi mutasi bank dan data invoice dahulu; tidak boleh membuat jurnal pembayaran ulang." });
      return;
    }
    const paymentMethod = normalizeCompanyPaymentMethod(req.body?.paymentMethod);
    const paymentDateRaw = String(req.body?.paymentDate ?? "").trim();
    const updates: Partial<typeof companyInvoicesTable.$inferInsert> = {};
    if (status !== undefined) updates.status = status;
    if (notes !== undefined) updates.notes = notes;
    if (req.body?.paymentMethod !== undefined && !paymentMethod) {
      res.status(400).json({ error: "Metode pembayaran harus QRIS atau Transfer Bank" });
      return;
    }
    if (paymentMethod) updates.paymentMethod = paymentMethod;
    if (status === "paid" && inv.status !== "paid") {
      const paidAt = parseCompanyPaymentDate(paymentDateRaw);
      if (!paymentMethod || !paidAt) {
        res.status(400).json({ error: "Metode dan tanggal pembayaran wajib diisi saat invoice dilunasi" });
        return;
      }
      updates.paidAt = paidAt;
      updates.legacyStatus = "paid";
      updates.paidAmount = String(Number(inv.netAmount ?? inv.grandTotal ?? inv.totalAmount ?? 0));
      updates.remainingAmount = "0";
    }

    const [updated] = await db.update(companyInvoicesTable).set(updates).where(eq(companyInvoicesTable.id, id)).returning();

    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);

    if (status === "paid" && inv.status !== "paid") {
      await markLinkedBookingsPaid(id, updated.paidAt ?? new Date());

      await logAudit({
        ...userInfo,
        action: "COMPANY_INVOICE_PAID",
        entity: "company_invoice",
        entityId: id,
        before: { status: inv.status },
        after: { status: "paid", invoiceNumber: inv.invoiceNumber },
        ipAddress,
        userAgent,
      });
    } else if (status !== undefined || notes !== undefined) {
      await logAudit({
        ...userInfo,
        action: "COMPANY_INVOICE_UPDATED",
        entity: "company_invoice",
        entityId: id,
        before: {
          status: inv.status,
          notes: inv.notes,
        },
        after: {
          status: updated.status,
          notes: updated.notes,
        },
        ipAddress,
        userAgent,
      });
    }

    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, updated.companyCustomerId)).limit(1);
    const items = await db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));

    if (status === "paid" && inv.status !== "paid") {
      const paidDate = updated.paidAt ?? new Date();
      const today = paidDate.toISOString().split("T")[0]!;
      const invoicePpn = Number(updated.ppnAmount ?? 0);
      const invCollected = updated.ppnCollectedByCustomer === true || updated.ppnTreatment === "collected_by_customer";
      const invPpn = invCollected ? 0 : invoicePpn;
       const invDpp = Math.max(0, Number(updated.grandTotal ?? updated.totalAmount) - invoicePpn);
      const invPph = Number(updated.pphAmount ?? 0);
      const invPphRate = Number(updated.pphRate ?? 0);
      pushInvoicePaymentAsBankMutation(updated, company?.companyName ?? company?.name, paidDate).catch(() => {});
      createInvoiceJournalEntry(updated.id, updated.invoiceNumber, invDpp, invPpn, today, invPph, invPphRate).catch((err) =>
        logAccountingError({ operation: "createInvoiceJournalEntry", orderNumber: updated.invoiceNumber, bookingId: updated.id, error: err }),
      );
      createPublicInvoiceAccountingEntry(updated.id, updated.invoiceNumber, invDpp, invPpn, today, invPph).catch((err) =>
        logAccountingError({ operation: "createPublicInvoiceAccountingEntry", orderNumber: updated.invoiceNumber, bookingId: updated.id, error: err }),
      );
    }

    res.json(mapInvoice(updated, company?.companyName ?? company?.name, items, company));
  } catch (err) {
    req.log.error({ err }, "Update company invoice error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /company-invoices/:id/audit-trail — invoice-specific audit history
router.get("/company-invoices/:id/audit-trail", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "ID invoice tidak valid" });
      return;
    }

    const [invoice] = await db
      .select({ id: companyInvoicesTable.id, invoiceNumber: companyInvoicesTable.invoiceNumber })
      .from(companyInvoicesTable)
      .where(eq(companyInvoicesTable.id, id))
      .limit(1);

    if (!invoice) {
      res.status(404).json({ error: "Invoice tidak ditemukan" });
      return;
    }

    const logs = await db
      .select()
      .from(auditLogsTable)
      .where(and(
        eq(auditLogsTable.entity, "company_invoice"),
        eq(auditLogsTable.entityId, id),
      ))
      .orderBy(desc(auditLogsTable.createdAt))
      .limit(100);

    res.json({ invoiceId: id, invoiceNumber: invoice.invoiceNumber, logs });
  } catch (err) {
    req.log.error({ err }, "Company invoice audit trail error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Upload payment proof for company invoice
router.post("/company-invoices/:id/upload-payment-proof", adminMiddleware, uploadMiddleware.single("file"), async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if(await rejectGymInvoiceMutation(id,res))return;
    const paymentNotes = String(req.body?.paymentNotes || "").trim() || null;
    const markPaid = req.body?.markPaid === "true" || req.body?.markPaid === true;
    const paymentMethod = normalizeCompanyPaymentMethod(req.body?.paymentMethod);
    const paymentDateRaw = String(req.body?.paymentDate ?? "").trim();

    const [inv] = await db.select().from(companyInvoicesTable).where(eq(companyInvoicesTable.id, id)).limit(1);
    if (!inv) { res.status(404).json({ error: "Invoice tidak ditemukan" }); return; }
    if (markPaid && inv.status === "paid" && inv.legacyStatus !== "paid") {
      res.status(409).json({ error: "Invoice memiliki penanda lunas lama yang belum direkonsiliasi. Bukti transfer tidak boleh menghasilkan mutasi atau jurnal pembayaran kedua." });
      return;
    }
    if (markPaid && (!paymentMethod || !parseCompanyPaymentDate(paymentDateRaw))) {
      res.status(400).json({ error: "Metode dan tanggal pembayaran wajib diisi saat invoice dilunasi" });
      return;
    }

    let proofUrl: string | null = inv.paymentProofUrl ?? null;

    if (req.file) {
      const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
      const objectPath = `invoice-proof-${randomUUID()}${ext}`;
      proofUrl = await uploadToStorage(BUCKETS.proof, objectPath, req.file.buffer, req.file.mimetype);
    }

    const updates: Partial<typeof companyInvoicesTable.$inferInsert> = {
      paymentProofUrl: proofUrl,
      paymentNotes,
    };
    if (req.body?.paymentMethod !== undefined) {
      if (!paymentMethod) {
        res.status(400).json({ error: "Metode pembayaran harus QRIS atau Transfer Bank" });
        return;
      }
      updates.paymentMethod = paymentMethod;
    }

    if (markPaid && inv.status !== "paid") {
      updates.status = "paid";
      updates.legacyStatus = "paid";
      updates.paidAmount = String(Number(inv.netAmount ?? inv.grandTotal ?? inv.totalAmount ?? 0));
      updates.remainingAmount = "0";
      updates.paidAt = parseCompanyPaymentDate(paymentDateRaw)!;
    }

    const [updated] = await db.update(companyInvoicesTable).set(updates).where(eq(companyInvoicesTable.id, id)).returning();

    if (markPaid && inv.status !== "paid") {
      await markLinkedBookingsPaid(id, updated.paidAt ?? new Date());

      const paidDate = updated.paidAt ?? new Date();
      const paidDay = paidDate.toISOString().split("T")[0]!;
      const invoicePpn = Number(updated.ppnAmount ?? 0);
      const invCollected = updated.ppnCollectedByCustomer === true || updated.ppnTreatment === "collected_by_customer";
      const invPpn = invCollected ? 0 : invoicePpn;
      const invDpp = Math.max(0, Number(updated.grandTotal ?? updated.totalAmount) - invoicePpn);
      const invPph = Number(updated.pphAmount ?? 0);
      const invPphRate = Number(updated.pphRate ?? 0);
      pushInvoicePaymentAsBankMutation(updated, undefined, paidDate).catch(() => {});
      createInvoiceJournalEntry(updated.id, updated.invoiceNumber, invDpp, invPpn, paidDay, invPph, invPphRate).catch((err) =>
        logAccountingError({ operation: "createInvoiceJournalEntry", orderNumber: updated.invoiceNumber, bookingId: updated.id, error: err }),
      );
      createPublicInvoiceAccountingEntry(updated.id, updated.invoiceNumber, invDpp, invPpn, paidDay, invPph).catch((err) =>
        logAccountingError({ operation: "createPublicInvoiceAccountingEntry", orderNumber: updated.invoiceNumber, bookingId: updated.id, error: err }),
      );
    }

    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);
    await logAudit({
      ...userInfo,
      action: "COMPANY_INVOICE_PROOF_UPLOADED",
      entity: "company_invoice",
      entityId: id,
      after: { invoiceNumber: inv.invoiceNumber, proofUrl, markPaid },
      ipAddress,
      userAgent,
    });

    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, updated.companyCustomerId)).limit(1);
    const items = await db.select().from(companyInvoiceItemsTable).where(eq(companyInvoiceItemsTable.invoiceId, id));
    res.json(mapInvoice(updated, company?.companyName ?? company?.name, items, company));
  } catch (err) {
    req.log.error({ err }, "Upload company invoice proof error");

    res.status(500).json({ error: "Internal server error" });
  }
});

// Send WhatsApp to PIC
router.post("/company-invoices/:id/send-wa", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if(await rejectGymInvoiceMutation(id,res))return;
    const [inv] = await db.select().from(companyInvoicesTable).where(eq(companyInvoicesTable.id, id)).limit(1);
    if (!inv) { res.status(404).json({ error: "Not found" }); return; }

    const [company] = await db.select().from(usersTable).where(eq(usersTable.id, inv.companyCustomerId)).limit(1);
    const picPhone = company?.picPhone;
    if (!picPhone) {
      res.status(400).json({ error: "Nomor WA PIC perusahaan belum diisi" });
      return;
    }

    const [year, month] = inv.periodMonth.split("-").map(Number);
    const periodLabel = new Date(year, month - 1, 1).toLocaleDateString("id-ID", { year: "numeric", month: "long" });
    const invoiceTotal = Math.max(0, Math.round(Number(inv.totalAmount ?? 0)));
    const storedPpnAmount = Math.max(0, Math.round(Number(inv.ppnAmount ?? 0)));
    const storedGrandTotal = Math.max(0, Math.round(Number(inv.grandTotal ?? invoiceTotal)));
    const legacyAdditiveSnapshot =
      storedPpnAmount > 0 &&
      storedGrandTotal > invoiceTotal &&
      Math.abs(storedGrandTotal - invoiceTotal - storedPpnAmount) <= 1;
    const fallbackTax = calcTaxBreakdown(invoiceTotal);
    const messagePpnAmount = legacyAdditiveSnapshot ? fallbackTax.ppnAmount : storedPpnAmount;
    const messageGrandTotal = legacyAdditiveSnapshot ? fallbackTax.grandTotal : storedGrandTotal;
    const messageDpp = legacyAdditiveSnapshot
      ? fallbackTax.dpp
      : Math.max(0, messageGrandTotal - messagePpnAmount);
    const storedPphAmount = Math.max(0, Number(inv.pphAmount ?? 0));
    const configuredPphRate = Math.max(0, Number(inv.pphRate ?? 0));
    const pphEnabled = configuredPphRate > 0 || storedPphAmount > 0;
    const messagePphRate = configuredPphRate > 0 ? configuredPphRate : (pphEnabled ? 10 : 0);
    const messageWithholding = calculateWithholdingTax(
      messageGrandTotal,
      messageDpp,
      pphEnabled,
      messagePphRate,
    );

    const message = encodeURIComponent(
      `Halo ${company?.picName ?? company?.companyName ?? ""},\n\n` +
      `Berikut tagihan perusahaan Anda:\n` +
      `• No Invoice: *${inv.invoiceNumber}*\n` +
      `• Periode: *${periodLabel}*\n` +
      `• DPP: Rp ${messageDpp.toLocaleString("id-ID")}\n` +
      `• PPN 12%: Rp ${messagePpnAmount.toLocaleString("id-ID")}\n` +
      `• Grand Total: Rp ${messageGrandTotal.toLocaleString("id-ID")}\n` +
      (messageWithholding.enabled
        ? `• PPh dipotong ${messageWithholding.rate}%: Rp ${messageWithholding.amount.toLocaleString("id-ID")}\n`
        : "") +
      `• *Net dibayar: Rp ${messageWithholding.netAmount.toLocaleString("id-ID")}*\n\n` +
      `Mohon segera melakukan pembayaran. Terima kasih.\n\n` +
      `Sport Center Soekarno-Hatta`
    );

    const fonnte = await getFonnteConfig();
    if (
      fonnte.customerToken &&
      fonnte.customerDevice &&
      allowWhatsAppProviderSend({
        channel: "mina",
        recipient: picPhone,
        customerTokenConfigured: true,
      })
    ) {
      const phone = picPhone.replace(/^\+/, "").replace(/^0/, "62");
      await fetch("https://api.fonnte.com/send", {
        method: "POST",
        headers: { Authorization: fonnte.customerToken, "Content-Type": "application/json" },
        body: JSON.stringify({ target: phone, message: decodeURIComponent(message) }),
      });
    }

    const { ipAddress, userAgent } = getClientInfo(req);
    const userInfo = getUserFromReq(req);
    await logAudit({
      ...userInfo,
      action: "COMPANY_INVOICE_WA_SENT",
      entity: "company_invoice",
      entityId: id,
      after: { invoiceNumber: inv.invoiceNumber, picPhone },
      ipAddress,
      userAgent,
    });

    res.json({ success: true, phone: picPhone, message: `Pesan WA berhasil dikirim ke ${picPhone}` });
  } catch (err) {
    req.log.error({ err }, "Send WA company invoice error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
