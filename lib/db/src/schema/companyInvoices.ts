import { text, serial, timestamp, numeric, integer, boolean, uniqueIndex, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { scSchema } from "./_schema";

export const invoiceStatusEnum = scSchema.enum("invoice_status", ["unpaid", "partial_paid", "paid", "waiting_verification"]);

export const companyInvoicesTable = scSchema.table("company_invoices", {
  id: serial("id").primaryKey(),
  invoiceNumber: text("invoice_number").notNull().unique(),
  companyCustomerId: integer("company_customer_id").notNull().references(() => usersTable.id),
  periodMonth: text("period_month").notNull(),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  dppNilaiLain: numeric("dpp_nilai_lain", { precision: 14, scale: 2 }).notNull().default("0"),
  ppnAmount: numeric("ppn_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  grandTotal: numeric("grand_total", { precision: 14, scale: 2 }).notNull().default("0"),
  ppnRate: numeric("ppn_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  ppnTreatment: text("ppn_treatment").notNull().default("normal"),
  ppnCollectedByCustomer: boolean("ppn_collected_by_customer").notNull().default(false),
  pphRate: numeric("pph_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  pphAmount: numeric("pph_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  netAmount: numeric("net_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  paidAmount: numeric("paid_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  remainingAmount: numeric("remaining_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  // Legacy financial status is a separate persisted column from invoice_status.
  // Both must agree before an invoice is treated as paid in booking reports.
  status: invoiceStatusEnum("invoice_status").notNull().default("unpaid"),
  legacyStatus: text("status"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  paymentMethod: text("payment_method"),
  paymentProofUrl: text("payment_proof_url"),
  paymentNotes: text("payment_notes"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // Multiple invoices per company and month are permitted; paid invoices remain immutable.
}));

export const companyInvoiceItemsTable = scSchema.table("company_invoice_items", {
  id: serial("id").primaryKey(),
  invoiceId: integer("invoice_id").notNull().references(() => companyInvoicesTable.id, { onDelete: "cascade" }),
  bookingId: integer("booking_id"),
  companyId: integer("company_id"),
  bookingDate: text("booking_date"),
  facilityName: text("facility_name"),
  customerName: text("customer_name"),
  customerPhone: text("customer_phone"),
  startTime: text("start_time"),
  endTime: text("end_time"),
  durationHours: numeric("duration_hours", { precision: 6, scale: 2 }),
  pricePerHour: numeric("price_per_hour", { precision: 12, scale: 2 }),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }),
  // Immutable charge details captured on the invoice item, not the booking.
  additionalChargesSnapshot: jsonb("additional_charges_snapshot").$type<Array<{ name: string; amount: number }>>(),
  taxAmount: numeric("tax_amount", { precision: 14, scale: 2 }),
  ppnRate: numeric("ppn_rate", { precision: 5, scale: 2 }),
  ppnTreatment: text("ppn_treatment"),
  ppnCollectedByCustomer: boolean("ppn_collected_by_customer").notNull().default(false),
  pphAmount: numeric("pph_amount", { precision: 14, scale: 2 }),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }),
  orderNumber: text("order_number"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqueInvoiceBooking: uniqueIndex("company_invoice_items_invoice_booking_unique").on(t.invoiceId, t.bookingId),
}));

export const insertCompanyInvoiceSchema = createInsertSchema(companyInvoicesTable).omit({ id: true, createdAt: true });
export const insertCompanyInvoiceItemSchema = createInsertSchema(companyInvoiceItemsTable).omit({ id: true, createdAt: true });
export type InsertCompanyInvoice = z.infer<typeof insertCompanyInvoiceSchema>;
export type InsertCompanyInvoiceItem = z.infer<typeof insertCompanyInvoiceItemSchema>;
export type CompanyInvoice = typeof companyInvoicesTable.$inferSelect;
export type CompanyInvoiceItem = typeof companyInvoiceItemsTable.$inferSelect;
