import { Router } from "express";
import { db, bookingCancellationsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { adminMiddleware } from "../lib/auth";
import { handleBookingCancellation } from "./bookings";

const router = Router();

// The legacy alias uses the same authenticated, transactional policy as PATCH.
router.post("/bookings/:id/cancel", adminMiddleware, async (req, res) => {
  try {
    await handleBookingCancellation(req, res, {
      reason: req.body.reason,
      response: "legacy",
    });
  } catch (err) {
    req.log.error({ err }, "Cancel booking error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /bookings/:id/cancellation — administrative cancellation detail
router.get("/bookings/:id/cancellation", adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: "ID booking tidak valid." });
      return;
    }
    const [cancellation] = await db
      .select()
      .from(bookingCancellationsTable)
      .where(eq(bookingCancellationsTable.bookingId, id))
      .limit(1);
    if (!cancellation) {
      res.status(404).json({ error: "No cancellation record" });
      return;
    }
    res.json({ ...cancellation, refundAmount: Number(cancellation.refundAmount) });
  } catch (err) {
    req.log.error({ err }, "Get cancellation error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
