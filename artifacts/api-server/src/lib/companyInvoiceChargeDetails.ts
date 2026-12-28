import { db, bookingsTable, type CompanyInvoice, type CompanyInvoiceItem } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { normalizeAdditionalCharges, additionalChargesTotal } from "./additionalCharges";

// Existing unpaid invoice items may expose current charge metadata only when
// the linked booking, company, invoice and inclusive amount all match.
// Settled historical items never reconstruct mutable source booking details.
export async function enrichCompanyInvoiceCharges(inv: CompanyInvoice, items: CompanyInvoiceItem[]) {
  const legacyIds = items.filter(item => item.additionalChargesSnapshot == null && item.bookingId != null).map(item => item.bookingId!);
    const legacyBookings = inv.status === "unpaid" && Number(inv.paidAmount ?? 0) === 0 && legacyIds.length
      ? await db.select({
          id: bookingsTable.id,
          totalPrice: bookingsTable.totalPrice,
          additionalCharges: bookingsTable.additionalCharges,
        }).from(bookingsTable).where(and(
          inArray(bookingsTable.id, legacyIds),
          eq(bookingsTable.companyInvoiceId, inv.id),
          eq(bookingsTable.companyCustomerId, inv.companyCustomerId),
        ))
      : [];
    const legacyById = new Map(legacyBookings.map(b => [b.id, b]));
  const displayItems = items.map(item => {
      if (item.additionalChargesSnapshot != null) return item;
      const booking = item.bookingId == null ? undefined : legacyById.get(item.bookingId);
      if (!booking || Number(booking.totalPrice) !== Number(item.subtotal)) return item;
      try {
        const charges = normalizeAdditionalCharges(booking.additionalCharges);
        if (additionalChargesTotal(charges) > Number(item.subtotal)) return item;
        return { ...item, verifiedLegacyCharges: charges };
      } catch { return item; }
    });

  return displayItems.map(item => {
    const legacy = "verifiedLegacyCharges" in item ? item.verifiedLegacyCharges : undefined;
    const snapshot = item.additionalChargesSnapshot;
    return {
      ...item,
      additionalCharges: snapshot ?? legacy ?? [],
      additionalChargesUnverified: snapshot == null && legacy == null,
      additionalChargesSource: snapshot != null ? "invoice_snapshot" : legacy != null ? "linked_unpaid_booking" : "unverified",
    };
  });
}
