import { Router } from "express";
import { db, bookingsTable, bookingHistoryTable } from "@workspace/db";
import { hasBookingReadCredential, requireBookingReadAccess } from "../lib/bookingReadAccess";
import { eq, asc } from "drizzle-orm";

const router = Router();

router.get("/bookings/:id/history", async (req, res) => {
  try {
    if (!hasBookingReadCredential(req, res)) return;
    const bookingId = parseInt(String(req.params.id));
    const [booking] = await db.select().from(bookingsTable).where(eq(bookingsTable.id, bookingId)).limit(1);
    if (!booking) { res.status(404).json({ error: "Booking tidak ditemukan" }); return; }
    if (!await requireBookingReadAccess(req, res, booking)) return;
    const history = await db
      .select()
      .from(bookingHistoryTable)
      .where(eq(bookingHistoryTable.bookingId, bookingId))
      .orderBy(asc(bookingHistoryTable.createdAt));
    res.json(history);
  } catch (err) {
    req.log.error({ err }, "Get booking history error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
