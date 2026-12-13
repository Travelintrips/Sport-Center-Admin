import { Router } from "express";
import { db, bookingsTable, facilitiesTable, paymentsTable, companyInvoicesTable, companyInvoiceItemsTable, gymMembershipsTable, expensesTable } from "@workspace/db";
import { desc } from "drizzle-orm";
import { adminMiddleware } from "../lib/auth";
import { csvQrisReportColumns } from "../lib/bookingCsvQrisMdr";

const router = Router();

router.get("/admin/dashboard", adminMiddleware, async (req, res) => {
  try {
    // Read only the fields needed for dashboard aggregates. This endpoint is
    // read-only: preserve the existing paid/status/revenue business rules.
    const startedAt = performance.now();
    const [bookings, facilities, memberships, expenses, recentBookingRows] = await Promise.all([
      db.select({
        id: bookingsTable.id,
        status: bookingsTable.status,
        payerType: bookingsTable.payerType,
        billingStatus: bookingsTable.billingStatus,
        bookingDate: bookingsTable.bookingDate,
        facilityId: bookingsTable.facilityId,
        totalPrice: bookingsTable.totalPrice,
        grandTotal: bookingsTable.grandTotal,
      }).from(bookingsTable),
      db.select({
        id: facilitiesTable.id,
        name: facilitiesTable.name,
        category: facilitiesTable.category,
      }).from(facilitiesTable),
      db.select({
        status: gymMembershipsTable.status,
        totalPrice: gymMembershipsTable.totalPrice,
        startDate: gymMembershipsTable.startDate,
      }).from(gymMembershipsTable),
      db.select({
        paymentStatus: expensesTable.paymentStatus,
        expenseDate: expensesTable.expenseDate,
        totalAmount: expensesTable.totalAmount,
      }).from(expensesTable),
      db.select().from(bookingsTable).orderBy(desc(bookingsTable.id)).limit(5),
    ]);
    const queryMs = Math.round(performance.now() - startedAt);
    if (queryMs >= 750) req.log.warn({ queryMs, bookingCount: bookings.length }, "Slow admin dashboard query");

    const today = new Date().toISOString().split("T")[0];

    // Status membership yang sudah terbayar (active = konfirmasi admin, expired = sudah berakhir tapi pernah aktif)
    const PAID_MEMBERSHIP_STATUSES = ["active", "expired"];
    const paidMemberships = memberships.filter((m) => PAID_MEMBERSHIP_STATUSES.includes(m.status));

    const totalBookings = bookings.length;

    // Hanya hitung booking yang sudah LUNAS:
    // - Pribadi (non-company): status confirmed atau completed
    // - Perusahaan (company): billingStatus = paid (invoice sudah lunas)
    const isPaidBooking = (b: typeof bookings[number]) =>
      b.payerType === "company"
        ? b.billingStatus === "paid"
        : ["confirmed", "completed"].includes(b.status);

    const paidBookings = bookings.filter(isPaidBooking);
    // Pakai grandTotal (DPP + PPN) bila ada, fallback ke totalPrice — konsisten dengan BizPortal
    const bookingRevenue = paidBookings.reduce((sum, b) => sum + (b.grandTotal != null ? Number(b.grandTotal) : Number(b.totalPrice)), 0);
    const membershipRevenue = paidMemberships.reduce((sum, m) => sum + Number(m.totalPrice), 0);
    const totalRevenue = bookingRevenue + membershipRevenue;

    const todayBookings = bookings.filter((b) => b.bookingDate === today).length;
    const pendingBookings = bookings.filter((b) => b.status === "pending_payment").length;
    const activeMemberships = memberships.filter((m) => m.status === "active").length;
    const pendingMemberships = memberships.filter((m) => m.status === "waiting_confirmation").length;

    const bookingsByStatus = ["pending_payment", "paid", "confirmed", "cancelled", "completed"].map((s) => ({
      status: s,
      count: bookings.filter((b) => b.status === s).length,
    }));

    const facilityById = new Map(facilities.map((f) => [f.id, f]));
    const facilityStats: Record<number, { facilityId: number; facilityName: string; bookingCount: number; revenue: number }> = {};
    paidBookings.forEach((b) => {
      if (!facilityStats[b.facilityId]) {
        const fac = facilityById.get(b.facilityId);
        facilityStats[b.facilityId] = { facilityId: b.facilityId, facilityName: fac?.name ?? "", bookingCount: 0, revenue: 0 };
      }
      facilityStats[b.facilityId].bookingCount++;
      facilityStats[b.facilityId].revenue += b.grandTotal != null ? Number(b.grandTotal) : Number(b.totalPrice);
    });
    const topFacilities = Object.values(facilityStats).sort((a, b) => b.bookingCount - a.bookingCount).slice(0, 5);

    // Gabung revenue booking + membership per bulan (hanya yang sudah lunas)
    const monthlyData: Record<string, { month: string; revenue: number; bookings: number; membershipRevenue: number }> = {};
    paidBookings.forEach((b) => {
      const month = b.bookingDate.slice(0, 7);
      if (!monthlyData[month]) monthlyData[month] = { month, revenue: 0, bookings: 0, membershipRevenue: 0 };
      monthlyData[month].revenue += b.grandTotal != null ? Number(b.grandTotal) : Number(b.totalPrice);
      monthlyData[month].bookings++;
    });
    paidMemberships.forEach((m) => {
      const month = m.startDate.slice(0, 7);
      if (!monthlyData[month]) monthlyData[month] = { month, revenue: 0, bookings: 0, membershipRevenue: 0 };
      monthlyData[month].revenue += Number(m.totalPrice);
      monthlyData[month].membershipRevenue += Number(m.totalPrice);
    });
    const revenueByMonth = Object.values(monthlyData).sort((a, b) => a.month.localeCompare(b.month)).slice(-6);

    const recentBookings = recentBookingRows.map((b) => {
      const fac = facilityById.get(b.facilityId);
      return { ...b, totalPrice: Number(b.totalPrice), facilityName: fac?.name ?? "", facilityCategory: fac?.category ?? "", payment: null };
    });

    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const totalExpenses = expenses
      .filter((e) => !["cancelled", "rejected", "draft"].includes(e.paymentStatus) && e.expenseDate.startsWith(thisMonth))
      .reduce((s, e) => s + Number(e.totalAmount), 0);
    const paidExpenses = expenses
      .filter((e) => e.paymentStatus === "paid" && e.expenseDate.startsWith(thisMonth))
      .reduce((s, e) => s + Number(e.totalAmount), 0);
    const netProfit = totalRevenue - totalExpenses;

    res.json({
      totalBookings,
      totalRevenue,
      bookingRevenue,
      membershipRevenue,
      totalExpenses,
      paidExpenses,
      netProfit,
      todayBookings,
      pendingBookings,
      activeMemberships,
      pendingMemberships,
      topFacilities,
      recentBookings,
      bookingsByStatus,
      revenueByMonth,
    });
  } catch (err) {
    req.log.error({ err }, "Dashboard error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/admin/bookings/export", adminMiddleware, async (req, res) => {
  try {
    const { startDate, endDate, dateBasis } = req.query;
    if (dateBasis && !["booking", "payment"].includes(String(dateBasis))) { res.status(400).json({ error: "Invalid dateBasis" }); return; }
    const paymentBasis = dateBasis === "payment";
    let bookings = await db.select().from(bookingsTable);
    const facilities = await db.select().from(facilitiesTable);

    // Keep non-revenue member usage out of every CSV export.
    bookings = bookings.filter((b) => Number(b.totalPrice) > 0);
    const dateWib = (d: Date | string | null | undefined) => {
      if (!d) return "";
      const date = new Date(d);
      if (Number.isNaN(date.getTime())) return "";
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(date);
      const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
      return `${part("year")}-${part("month")}-${part("day")}`;
    };
    const invoiceIds = new Set(bookings.map((b) => b.companyInvoiceId).filter((id): id is number => id != null));
    const invoiceItems = paymentBasis ? await db.select().from(companyInvoiceItemsTable) : [];
    const invoiceIdByBooking = new Map(invoiceItems.filter((i) => i.bookingId != null).map((i) => [i.bookingId!, i.invoiceId]));
    for (const id of invoiceIdByBooking.values()) invoiceIds.add(id);
    // Both export modes may show QRIS payments confirmed for each booking.
    // Booking-date export uses confirmed QRIS receipts for MDR; do not
    // rewrite booking prices or financial ledger records.
    const payments = await db.select().from(paymentsTable);
    const invoices: Array<typeof companyInvoicesTable.$inferSelect> = paymentBasis
      ? await db.select().from(companyInvoicesTable) : [];
    const confirmedPaymentsByBooking = new Map<number, typeof payments>();
    for (const p of payments) {
      if (p.status !== "confirmed") continue;
      const existing = confirmedPaymentsByBooking.get(p.bookingId) ?? [];
      existing.push(p);
      confirmedPaymentsByBooking.set(p.bookingId, existing);
    }
    const invoiceById = new Map(invoices.filter((i) => invoiceIds.has(i.id)).map((i) => [i.id, i]));
    const paymentDateByBooking = new Map<number, string>();
    const bookingGroupById = new Map(bookings.filter((b) => !!b.groupRef).map((b) => [b.id, b.groupRef!]));
    const paymentDateByGroup = new Map<string, string>();
    const rememberGroupDate = (groupRef: string, date: string) => {
      if (date && date > (paymentDateByGroup.get(groupRef) ?? "")) paymentDateByGroup.set(groupRef, date);
    };
    for (const p of payments) {
      if (p.status !== "confirmed") continue;
      const day = dateWib(p.paidAt ?? p.confirmedAt);
      if (day && day > (paymentDateByBooking.get(p.bookingId) ?? "")) paymentDateByBooking.set(p.bookingId, day);
      const groupRef = bookingGroupById.get(p.bookingId);
      if (groupRef) rememberGroupDate(groupRef, day);
    }
    // A confirmed booking status is not proof of payment. Only confirmed
    // payment records can establish a personal/group payment export date.
    const paymentDate = (b: typeof bookings[number]) => {
      if (b.payerType === "company") {
        const invoiceId = b.companyInvoiceId ?? invoiceIdByBooking.get(b.id);
        const invoice = invoiceId ? invoiceById.get(invoiceId) : undefined;
        return invoice?.status === "paid" ? dateWib(invoice.paidAt) : "";
      }
      return (b.groupRef ? paymentDateByGroup.get(b.groupRef) : undefined) || paymentDateByBooking.get(b.id) || "";
    };
    if (paymentBasis) {
      bookings = bookings.filter((b) => {
        const date = paymentDate(b);
        return !!date && (!startDate || date >= String(startDate)) && (!endDate || date <= String(endDate));
      });
    } else {
      if (startDate) bookings = bookings.filter((b) => b.bookingDate >= String(startDate));
      if (endDate) bookings = bookings.filter((b) => b.bookingDate <= String(endDate));
    }

    const formatCreatedAtWib = (value: Date | string | null | undefined) => {
      if (!value) return "";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return "";
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      }).formatToParts(date);
      const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
      return `${part("day")}/${part("month")}/${part("year")} ${part("hour")}:${part("minute")}:${part("second")} WIB`;
    };
    // Payment-month CSV is a receipt ledger, not a booking-value ledger.
    // Export ONE row per confirmed payment (including DP and final payment).
    // Otherwise a confirmed DP on a recurring group incorrectly exports the
    // full price of all group sessions as money received that month.
    const header = "Order Number,Customer Name,Customer Email,Customer Phone,Facility,Date,Start Time,End Time,Duration (hours),QRIS MDR Rule,QRIS MDR,Total Price,Status,Notes,Admin Notes,Created At,Payment Date,Payment Type,Payment ID,Group Ref,Booking Total,Payment Method,QRIS Payment Count,QRIS Gross,QRIS Settlement Status\n";
    const csvRow = (values: unknown[]) =>
      values.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",");
    const rows: string[] = [];
    if (paymentBasis) {
      const bookingById = new Map(bookings.map((b) => [b.id, b]));
      // Need all bookings for representative lookup: filtering by payment date
      // above can remove a session if the payment is linked elsewhere.
      const everyBooking = await db.select().from(bookingsTable);
      const allById = new Map(everyBooking.map((b) => [b.id, b]));
      for (const p of payments) {
        if (p.status !== "confirmed") continue;
        const day = dateWib(p.paidAt ?? p.confirmedAt);
        if (!day || (startDate && day < String(startDate)) || (endDate && day > String(endDate))) continue;
        const b = allById.get(p.bookingId);
        if (!b || b.payerType === "company" || Number(b.totalPrice) <= 0) continue;
        const fac = facilities.find((facility) => facility.id === b.facilityId);
        const qrisCsv = csvQrisReportColumns([p], p.amount);
        rows.push(csvRow([
          b.orderNumber, b.customerName, b.customerEmail, b.customerPhone,
          fac?.name ?? "", b.bookingDate, b.startTime, b.endTime, b.durationHours,
          ...qrisCsv.slice(0, 3), b.status, b.notes ?? "", b.adminNotes ?? "",
          formatCreatedAtWib(b.createdAt), day, p.paymentType ?? "full_payment",
          p.id, b.groupRef ?? "", b.groupRef
            ? everyBooking.filter((item) => item.groupRef === b.groupRef)
                .reduce((sum, item) => sum + Number(item.totalPrice), 0)
            : b.totalPrice,
          p.paymentMethod ?? "", ...qrisCsv.slice(3),
        ]));
      }
      // Corporate payments are canonical at invoice level: do not multiply
      // receipt by the number of invoice items or group sessions.
      const invoicedBookings = new Map<number, typeof everyBooking[number]>();
      for (const b of everyBooking) {
        const id = b.companyInvoiceId ?? invoiceIdByBooking.get(b.id);
        if (id != null && !invoicedBookings.has(id)) invoicedBookings.set(id, b);
      }
      for (const invoice of invoices) {
        if (invoice.status !== "paid") continue;
        const day = dateWib(invoice.paidAt);
        if (!day || (startDate && day < String(startDate)) || (endDate && day > String(endDate))) continue;
        const b = invoicedBookings.get(invoice.id);
        if (!b || b.payerType !== "company") continue;
        const fac = facilities.find((facility) => facility.id === b.facilityId);
        const invoiceQrisCsv = csvQrisReportColumns([], invoice.grandTotal ?? invoice.totalAmount);
        rows.push(csvRow([
          b.orderNumber, b.customerName, b.customerEmail, b.customerPhone,
          fac?.name ?? "", b.bookingDate, b.startTime, b.endTime, b.durationHours,
          ...invoiceQrisCsv.slice(0, 3), b.status, b.notes ?? "", b.adminNotes ?? "",
          formatCreatedAtWib(b.createdAt), day, "company_invoice", `INV-${invoice.id}`,
          b.groupRef ?? "", invoice.grandTotal ?? invoice.totalAmount,
          invoice.paymentMethod ?? "", ...invoiceQrisCsv.slice(3),
        ]));
      }
    } else {
      for (const b of bookings) {
        const fac = facilities.find((facility) => facility.id === b.facilityId);
        const bookingQrisCsv = csvQrisReportColumns(confirmedPaymentsByBooking.get(b.id) ?? [], b.totalPrice);
        rows.push(csvRow([
          b.orderNumber, b.customerName, b.customerEmail, b.customerPhone,
          fac?.name ?? "", b.bookingDate, b.startTime, b.endTime, b.durationHours,
          ...bookingQrisCsv.slice(0, 3), b.status, b.notes ?? "", b.adminNotes ?? "",
          formatCreatedAtWib(b.createdAt), "", "", "", b.groupRef ?? "", b.totalPrice,
          (confirmedPaymentsByBooking.get(b.id) ?? []).map(p => p.paymentMethod ?? "")
            .filter(Boolean).filter((value, index, all) => all.indexOf(value) === index).join(" / "),
          ...bookingQrisCsv.slice(3),
        ]));
      }
    }
    // Payment-basis total is the sum of actual confirmed receipt rows, not booking totals.
    const csv = "\uFEFF" + header + rows.join("\n");
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=bookings.csv");
    res.send(csv);
  } catch (err) {
    req.log.error({ err }, "Export bookings error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
