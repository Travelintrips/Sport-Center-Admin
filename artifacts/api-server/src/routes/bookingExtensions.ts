import { Router } from "express";
import { db, bookingsTable, bookingExtensionRequestsTable, facilitiesTable, bookingHistoryTable, paymentsTable, usersTable } from "@workspace/db";
import { eq, and, not, inArray } from "drizzle-orm";
import { adminMiddleware, authMiddleware } from "../lib/auth";
import { hasBookingReadCredential, requireBookingReadAccess, requireBookingActorAccess } from "../lib/bookingReadAccess";
import { logAudit, getClientInfo, getUserFromReq } from "../lib/auditLog";
import {
  recordTaxTransaction,
  resolveCustomerTax,
  resolveWithholdingTax,
  reverseTaxTransaction,
} from "../lib/tax";
import { syncBookingGroupTotal } from "../lib/groupTotals";

const router = Router();

const INACTIVE_STATUSES: ("pending_payment" | "waiting_confirmation" | "waiting_admin_approval" | "paid" | "confirmed" | "completed" | "cancelled" | "rejected" | "expired" | "refunded")[] = ["cancelled", "expired", "rejected", "refunded"];

function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
}

function addHours(time: string, hours: number): string {
  const [h] = time.split(":").map(Number);
  return `${String(h + hours).padStart(2, "0")}:00`;
}

// GET /bookings/:id/extend-options — available extension hours (no conflict, ≤5h, within close time)
router.get("/bookings/:id/extend-options", async (req, res) => {
  try {
    if (!hasBookingReadCredential(req, res)) return;
    const bookingId = parseInt(String(req.params.id));
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, bookingId)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }

    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, booking.facilityId)).limit(1);
    if (!facility) { res.status(404).json({ error: "Fasilitas tidak ditemukan" }); return; }

    if (!await requireBookingReadAccess(req, res, booking)) return;
    const closeMinutes = timeToMinutes(facility.closeTime);
    const existingBookings = await db.select().from(bookingsTable)
      .where(and(
        eq(bookingsTable.facilityId, booking.facilityId),
        eq(bookingsTable.bookingDate, booking.bookingDate),
        not(inArray(bookingsTable.status, INACTIVE_STATUSES)),
        not(eq(bookingsTable.id, bookingId)),
      ));

    const availableHours: number[] = [];
    for (let extra = 1; extra <= 5; extra++) {
      const newEndTime = addHours(booking.endTime, extra);
      if (timeToMinutes(newEndTime) > closeMinutes) break;
      const reqStart = timeToMinutes(booking.endTime);
      const reqEnd = timeToMinutes(newEndTime);
      const conflict = existingBookings.find((b) => {
        const bStart = timeToMinutes(b.startTime);
        const bEnd = timeToMinutes(b.endTime);
        return reqStart < bEnd && reqEnd > bStart;
      });
      if (conflict) break; // stop at first conflict — can't skip gaps
      availableHours.push(extra);
    }

    res.json({
      availableHours,
      facilityPricePerHour: Number(facility.pricePerHour),
      facilityCloseTime: facility.closeTime,
      currentEndTime: booking.endTime,
    });
  } catch (err) {
    req.log.error({ err }, "Extend options error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /bookings/:id/extend — customer requests time extension
router.post("/bookings/:id/extend", authMiddleware, async (req, res) => {
  try {
    const bookingId = parseInt(String(req.params.id));
    const { extraHours, reason } = req.body;

    if (!extraHours || typeof extraHours !== "number" || extraHours < 1 || extraHours > 4) {
      res.status(400).json({ error: "extraHours harus antara 1–4" });
      return;
    }

    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, bookingId)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }

    if (!await requireBookingActorAccess(req, res, booking)) return;
    if (!["pending_payment", "confirmed", "paid", "waiting_confirmation"].includes(booking.status)) {
      res.status(400).json({ error: `Booking berstatus '${booking.status}' tidak dapat diperpanjang` });
      return;
    }

    // Check existing pending extension request
    const existingPending = await db.select().from(bookingExtensionRequestsTable)
      .where(and(eq(bookingExtensionRequestsTable.bookingId, bookingId), eq(bookingExtensionRequestsTable.status, "pending")))
      .limit(1);
    if (existingPending.length > 0) {
      res.status(400).json({ error: "Sudah ada permintaan perpanjangan yang menunggu persetujuan" });
      return;
    }

    // Get facility for pricing + hours check
    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, booking.facilityId)).limit(1);
    if (!facility) { res.status(404).json({ error: "Fasilitas tidak ditemukan" }); return; }

    const newEndTime = addHours(booking.endTime, extraHours);
    const newEndMinutes = timeToMinutes(newEndTime);
    const closeMinutes = timeToMinutes(facility.closeTime);

    if (newEndMinutes > closeMinutes) {
      res.status(400).json({ error: `Perpanjangan melebihi jam tutup fasilitas (${facility.closeTime})` });
      return;
    }

    // Check slot conflicts
    const existingBookings = await db.select().from(bookingsTable)
      .where(and(
        eq(bookingsTable.facilityId, booking.facilityId),
        eq(bookingsTable.bookingDate, booking.bookingDate),
        not(inArray(bookingsTable.status, INACTIVE_STATUSES)),
        not(eq(bookingsTable.id, bookingId)),
      ));

    const reqStart = timeToMinutes(booking.endTime);
    const reqEnd = timeToMinutes(newEndTime);
    const conflict = existingBookings.find((b) => {
      const bStart = timeToMinutes(b.startTime);
      const bEnd = timeToMinutes(b.endTime);
      return reqStart < bEnd && reqEnd > bStart;
    });
    if (conflict) {
      res.status(409).json({ error: "Slot waktu perpanjangan sudah terisi booking lain" });
      return;
    }

    const additionalPrice = Number(facility.pricePerHour) * extraHours;

    const [created] = await db.insert(bookingExtensionRequestsTable).values({
      bookingId,
      extraHours,
      additionalPrice: String(additionalPrice),
      reason: reason || null,
      status: "pending",
    }).returning();

    res.status(201).json({
      ...created,
      newEndTime,
      additionalPrice,
    });
  } catch (err) {
    req.log.error({ err }, "Request extension error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /extension-requests — admin list
router.get("/extension-requests", adminMiddleware, async (req, res) => {
  try {
    const requests = await db.select().from(bookingExtensionRequestsTable)
      .orderBy(bookingExtensionRequestsTable.createdAt);

    const bookingIds = [...new Set(requests.map((r) => r.bookingId))];
    const bookings = bookingIds.length > 0
      ? await db.select().from(bookingsTable).where(inArray(bookingsTable.id, bookingIds))
      : [];
    const facilityIds = [...new Set(bookings.map((b) => b.facilityId))];
    const facilities = facilityIds.length > 0
      ? await db.select({ id: facilitiesTable.id, name: facilitiesTable.name }).from(facilitiesTable).where(inArray(facilitiesTable.id, facilityIds))
      : [];

    const result = requests.map((r) => {
      const booking = bookings.find((b) => b.id === r.bookingId);
      const facility = facilities.find((f) => f.id === booking?.facilityId);
      return {
        ...r,
        additionalPrice: Number(r.additionalPrice),
        newEndTime: booking ? addHours(booking.endTime, r.extraHours) : null,
        booking: booking ? {
          orderNumber: booking.orderNumber,
          customerName: booking.customerName,
          customerPhone: booking.customerPhone,
          facilityName: facility?.name ?? "",
          bookingDate: booking.bookingDate,
          startTime: booking.startTime,
          endTime: booking.endTime,
          status: booking.status,
          totalPrice: Number(booking.totalPrice),
        } : null,
      };
    });

    res.json(result);
  } catch (err) {
    req.log.error({ err }, "List extension requests error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /extension-requests/:id — admin approve/reject
router.patch("/extension-requests/:id", adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    const { action, adminNote } = req.body;

    if (!["approve", "reject"].includes(action)) {
      res.status(400).json({ error: "action harus 'approve' atau 'reject'" });
      return;
    }

    const [request] = await db.select().from(bookingExtensionRequestsTable).where(eq(bookingExtensionRequestsTable.id, id)).limit(1);
    if (!request) { res.status(404).json({ error: "Permintaan tidak ditemukan" }); return; }
    if (request.status !== "pending") {
      res.status(400).json({ error: "Permintaan sudah diproses" });
      return;
    }

    const userInfo = getUserFromReq(req);
    const clientInfo = getClientInfo(req);

    if (action === "approve") {
      const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, request.bookingId)).limit(1);
      if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }

      const newEndTime = addHours(booking.endTime, request.extraHours);
      const newDuration = booking.durationHours + request.extraHours;
      const newTotal = Number(booking.totalPrice) + Number(request.additionalPrice);
      const taxCalc = await resolveCustomerTax(newTotal, {
        customerId: booking.customerId,
        companyCustomerId: booking.companyCustomerId,
        bookingDate: booking.bookingDate,
      });
      const pphCalc = await resolveWithholdingTax(
        booking.companyCustomerId,
        taxCalc.grandTotal,
        taxCalc.dpp,
      );

      await reverseTaxTransaction(booking.id, booking.orderNumber, booking.bookingDate);
      await db.update(bookingsTable).set({
        endTime: newEndTime,
        durationHours: newDuration,
        totalPrice: String(newTotal),
        ppnRate: taxCalc.taxRate > 0 ? String(taxCalc.taxRate) : null,
        dpp: String(taxCalc.dpp),
        ppnAmount: String(taxCalc.taxAmount),
        grandTotal: String(taxCalc.grandTotal),
        ppnTreatment: taxCalc.ppnTreatment,
        ppnCollectedByCustomer: taxCalc.ppnCollectedByCustomer,
        pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
        pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
        netAmount: String(pphCalc.netAmount),
        updatedAt: new Date(),
      }).where(eq(bookingsTable.id, request.bookingId));
      if (taxCalc.taxCode) {
        await recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, booking.bookingDate);
      }
      if (booking.groupRef) {
        await syncBookingGroupTotal(booking.groupRef);
      }

      await db.insert(bookingHistoryTable).values({
        bookingId: request.bookingId,
        fromStatus: booking.status,
        toStatus: booking.status,
        changedByName: userInfo.userName || "admin",
        note: `Perpanjangan disetujui: +${request.extraHours} jam (${booking.endTime} → ${newEndTime}), tambahan Rp ${Number(request.additionalPrice).toLocaleString("id-ID")}`,
      });
    }

    await db.update(bookingExtensionRequestsTable).set({
      status: action === "approve" ? "approved" : "rejected",
      adminNote: adminNote || null,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(bookingExtensionRequestsTable.id, id));

    await logAudit({
      ...userInfo,
      action: `extension_${action}`,
      entity: "booking_extension_request",
      entityId: id,
      after: { action, adminNote },
      ...clientInfo,
    });

    res.json({ success: true, action });
  } catch (err) {
    req.log.error({ err }, "Review extension error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /bookings/:id/extend-direct — admin langsung perpanjang (tanpa approval flow)
router.patch("/bookings/:id/extend-direct", adminMiddleware, async (req, res) => {
  try {
    const bookingId = parseInt(String(req.params.id));
    const { extraHours, adminNote } = req.body;

    if (!extraHours || typeof extraHours !== "number" || extraHours < 1 || extraHours > 8) {
      res.status(400).json({ error: "extraHours harus antara 1–8" });
      return;
    }

    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, bookingId)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }

    const [facility] = await db.select().from(facilitiesTable).where(eq(facilitiesTable.id, booking.facilityId)).limit(1);
    if (!facility) { res.status(404).json({ error: "Fasilitas tidak ditemukan" }); return; }

    const newEndTime = addHours(booking.endTime, extraHours);
    const closeMinutes = timeToMinutes(facility.closeTime);
    if (timeToMinutes(newEndTime) > closeMinutes) {
      res.status(400).json({ error: `Perpanjangan melebihi jam tutup fasilitas (${facility.closeTime})` });
      return;
    }

    // Cek konflik slot
    const existingBookings = await db.select().from(bookingsTable)
      .where(and(
        eq(bookingsTable.facilityId, booking.facilityId),
        eq(bookingsTable.bookingDate, booking.bookingDate),
        not(inArray(bookingsTable.status, INACTIVE_STATUSES)),
        not(eq(bookingsTable.id, bookingId)),
      ));

    const reqStart = timeToMinutes(booking.endTime);
    const reqEnd = timeToMinutes(newEndTime);
    const conflict = existingBookings.find((b) => {
      const bStart = timeToMinutes(b.startTime);
      const bEnd = timeToMinutes(b.endTime);
      return reqStart < bEnd && reqEnd > bStart;
    });
    if (conflict) {
      res.status(409).json({ error: "Slot waktu perpanjangan sudah terisi booking lain" });
      return;
    }

    const additionalPrice = Number(facility.pricePerHour) * extraHours;
    const newDuration = booking.durationHours + extraHours;
    const newTotal = Number(booking.totalPrice) + additionalPrice;
    const taxCalc = await resolveCustomerTax(newTotal, {
      customerId: booking.customerId,
      companyCustomerId: booking.companyCustomerId,
      bookingDate: booking.bookingDate,
    });
    const pphCalc = await resolveWithholdingTax(
      booking.companyCustomerId,
      taxCalc.grandTotal,
      taxCalc.dpp,
    );

    await reverseTaxTransaction(booking.id, booking.orderNumber, booking.bookingDate);
    await db.update(bookingsTable).set({
      endTime: newEndTime,
      durationHours: newDuration,
      totalPrice: String(newTotal),
      ppnRate: taxCalc.taxRate > 0 ? String(taxCalc.taxRate) : null,
      dpp: String(taxCalc.dpp),
      ppnAmount: String(taxCalc.taxAmount),
      grandTotal: String(taxCalc.grandTotal),
      ppnTreatment: taxCalc.ppnTreatment,
      ppnCollectedByCustomer: taxCalc.ppnCollectedByCustomer,
      pphRate: pphCalc.enabled ? String(pphCalc.rate) : null,
      pphAmount: pphCalc.enabled ? String(pphCalc.amount) : null,
      netAmount: String(pphCalc.netAmount),
      updatedAt: new Date(),
    }).where(eq(bookingsTable.id, bookingId));
    if (taxCalc.taxCode) {
      await recordTaxTransaction("booking", booking.id, booking.orderNumber, taxCalc, booking.bookingDate);
    }
    if (booking.groupRef) {
      await syncBookingGroupTotal(booking.groupRef);
    }

    const userInfo = getUserFromReq(req);
    const clientInfo = getClientInfo(req);

    await db.insert(bookingHistoryTable).values({
      bookingId,
      fromStatus: booking.status,
      toStatus: booking.status,
      changedByName: userInfo.userName || "admin",
      note: `Admin perpanjang waktu: +${extraHours} jam (${booking.endTime} → ${newEndTime}), total baru Rp ${newTotal.toLocaleString("id-ID")}${adminNote ? `. Catatan: ${adminNote}` : ""}`,
    });

    await logAudit({
      ...userInfo,
      action: "extend_direct",
      entity: "booking",
      entityId: bookingId,
      after: { extraHours, newEndTime, newTotal },
      ...clientInfo,
    });

    const updated = {
      ...booking,
      endTime: newEndTime,
      durationHours: newDuration,
      totalPrice: newTotal,
    };

    res.json({ success: true, booking: updated, additionalPrice });
  } catch (err) {
    req.log.error({ err }, "Extend direct error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
