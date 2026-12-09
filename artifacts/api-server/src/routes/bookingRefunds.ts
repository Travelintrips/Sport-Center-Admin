import { Router, type Request, type Response } from "express";
import { adminMiddleware, financeMiddleware } from "../lib/auth";
import { getClientInfo } from "../lib/auditLog";
import { RefundAccountingError } from "../lib/bookingRefundAccounting";
import {
  BookingRefundError, getBookingRefunds, listBookingRefunds, requestBookingRefund,
  getRefundBankCandidates, verifyBookingRefund, voidBookingRefund, refundPositiveId,
  type RefundActorContext,
} from "../services/bookingRefunds";

const router = Router();
function context(req: Request): RefundActorContext {
  const user = (req as any).user;
  return { userId: Number(user?.userId), role: user?.role, ...getClientInfo(req) };
}
function failure(req: Request, res: Response, error: unknown): void {
  if (error instanceof BookingRefundError || error instanceof RefundAccountingError) {
    res.status(error.status).json({ code: error.code, error: error.message,
      ...(error instanceof BookingRefundError && error.details !== undefined ? { details: error.details } : {}) });
    return;
  }
  req.log.error({ err: error }, "Verified booking refund operation failed");
  res.status(503).json({ code: "REFUND_UNAVAILABLE", error: "Refund belum dapat diproses. Tidak ada hasil keuangan yang dinyatakan selesai; muat ulang status sebelum mengulangi." });
}
router.get("/bookings/:id/refunds", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await getBookingRefunds(refundPositiveId(req.params.id), context(req))); }
  catch (error) { failure(req, res, error); }
});
router.post("/bookings/:id/refunds", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const result = await requestBookingRefund(refundPositiveId(req.params.id), req.body, context(req));
    res.status(result.alreadyExists ? 200 : 201).json(result);
  } catch (error) { failure(req, res, error); }
});
router.get("/booking-refunds", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await listBookingRefunds(req.query, context(req))); }
  catch (error) { failure(req, res, error); }
});
router.get("/booking-refunds/:id/bank-candidates", financeMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await getRefundBankCandidates(refundPositiveId(req.params.id), context(req))); }
  catch (error) { failure(req, res, error); }
});
router.post("/booking-refunds/:id/verify", financeMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await verifyBookingRefund(refundPositiveId(req.params.id), req.body, context(req))); }
  catch (error) { failure(req, res, error); }
});
router.post("/booking-refunds/:id/void", financeMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await voidBookingRefund(refundPositiveId(req.params.id), req.body, context(req))); }
  catch (error) { failure(req, res, error); }
});

export default router;
