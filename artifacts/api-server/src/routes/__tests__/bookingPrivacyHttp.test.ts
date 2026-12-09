import { afterEach, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import supertest from "supertest";
import { db, bookingsTable, facilitiesTable, paymentsTable, usersTable, settingsTable, waActionTokensTable } from "@workspace/db";
import { createToken } from "../../lib/auth";
import { createBookingTicket, verifyBookingTicket } from "../../lib/bookingTicket";

// The SQL startup migration loader is outside HTTP authorization; no database startup runs here.
jest.unstable_mockModule("../../lib/paymentMirrorMigration.js", () => ({ assertPaymentMirrorMigrationReady: () => undefined }));
const generateInvoice = jest.fn(async () => ({ pdfUrl: basePdfUrl, emailSent: false, waSent: false, errors: [] }));
const generateGroupInvoice = jest.fn(async () => ({ pdfUrl: basePdfUrl, emailSent: false, waSent: false, errors: [] }));
const basePdfUrl = "https://fixture.supabase.co/storage/v1/object/public/invoice-pdfs/isolated.pdf";
jest.unstable_mockModule("../../lib/invoiceDelivery.js", () => ({ sendInvoiceToCustomer: generateInvoice, sendGroupInvoiceToCustomer: generateGroupInvoice }));
const { default: whatsapp } = await import("../whatsapp.js");
const { default: bookings } = await import("../bookings.js");
const { default: invoices } = await import("../invoices.js");
const { default: history } = await import("../bookingHistory.js");
const { default: documentation } = await import("../corporateDocumentation.js");
const { default: extensions } = await import("../bookingExtensions.js");
const { default: reschedule } = await import("../reschedule.js");
const { default: payments } = await import("../payments.js");
const { default: qrCheckin } = await import("../qrCheckin.js");
const { default: reviews } = await import("../reviews.js");
const { default: paylabs } = await import("../paylabsPayment.js");
const app = express();
app.use(express.json());
app.use((req: any, _res, next) => {
  req.log = { info: () => {}, warn: () => {}, error: () => {} };
  next();
});
for (const router of [whatsapp, bookings, invoices, history, documentation, extensions, reschedule, payments, qrCheckin, reviews, paylabs]) app.use("/api", router);
const request = supertest(app);
const order = "SC-ISOLATED-PRIVACY";
const base = {
  id: 71, orderNumber: order, customerId: 7, bookedByUserId: null, groupRef: null,
  customerName: "ISOLATED PRIVATE CUSTOMER", customerPhone: "628111222333",
  customerEmail: "fixture@isolated.invalid", facilityId: 6, source: "web",
  bookingDate: "2026-12-10", startTime: "08:00", endTime: "09:00",
  durationHours: 1, totalPrice: "30000.00", grandTotal: "30000.00",
  discountAmount: "0", apDiscountAmount: "0", status: "confirmed",
  notes: "ISOLATED PRIVATE NOTE", publicProofToken: "private-proof-capability",
  invoicePdfUrl: "https://fixture.supabase.co/storage/v1/object/public/invoices/private.pdf",
};
function fixture(options: { booking?: Record<string, any>; group?: any[]; role?: string; accountStatus?: string } = {}) {
  const booking = { ...base, ...options.booking };
  const queried: unknown[] = [];
  const select = jest.spyOn(db, "select").mockImplementation((() => ({
    from(table: unknown) {
      queried.push(table);
      const rows = table === bookingsTable ? options.group ?? [booking]
        : table === usersTable ? [{ id: 7, name: "ISOLATED PRIVATE CUSTOMER", customerCode: "PRIVATE-CODE", role: options.role ?? "customer", status: options.accountStatus ?? "active" }]
        : table === facilitiesTable ? [{ id: 6, name: "Gym", category: "Fitness", bookingMode: "walk_in", isActive: true, openTime: "06:00", closeTime: "23:00", pricePerHour: "30000" }]
        : table === paymentsTable ? [{ id: 876, bookingId: 71, status: "confirmed", amount: "30000", confirmedAt: new Date(), proofUrl: "https://isolated.invalid/confirmed-proof.jpg" }]
        : table === waActionTokensTable ? [{ id: 1, token: "private-proof-capability", bookingId: 71, action: "upload_proof", expiresAt: new Date(Date.now() + 60000), usedAt: null }]
        : table === settingsTable ? [{ centerName: "Isolated", customerServiceWhatsapp: null }]
        : [];
      const chain: any = {
        where: () => chain, orderBy: () => chain, limit: () => Promise.resolve(rows),
        then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
      };
      return chain;
    },
  })) as any);
  const execute = jest.spyOn(db, "execute").mockResolvedValue({ rows: [] } as any);
  const insert = jest.spyOn(db, "insert").mockImplementation((() => { throw new Error("UNEXPECTED_WRITE"); }) as any);
  const update = jest.spyOn(db, "update").mockImplementation((() => { throw new Error("UNEXPECTED_WRITE"); }) as any);
  const transaction = jest.spyOn(db, "transaction").mockImplementation((async () => { throw new Error("UNEXPECTED_TRANSACTION"); }) as any);
  return { booking, queried, select, execute, insert, update, transaction };
}
afterEach(() => { jest.restoreAllMocks(); generateInvoice.mockClear(); generateGroupInvoice.mockClear(); });

describe("privacy guards on actual HTTP routers with isolated query fixtures", () => {
  it.each([
    "/api/wa/status/" + order,
    "/api/bookings/order/" + order,
    "/api/bookings/71",
    "/api/bookings/71/history",
    "/api/bookings/71/documentation",
    "/api/bookings/71/extend-options",
    "/api/bookings/qr/" + order,
    "/api/public/invoices/" + order + "/pdf",
    "/api/public/invoices/group/GROUP-PRIVATE/pdf",
  ])("denies raw identifier before any data lookup: %s", async path => {
    const calls = fixture();
    const result = await request.get(path);
    expect(result.status).toBe(403);
    expect(result.body.code).toBe("BOOKING_ACCESS_REQUIRED");
    expect(JSON.stringify(result.body)).not.toMatch(/ISOLATED PRIVATE|private-proof|confirmed-proof|customerPhone|invoicePdfUrl/);
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.execute).not.toHaveBeenCalled();
    expect(result.headers["cache-control"]).toContain("no-store");
    expect(result.headers["referrer-policy"]).toBe("no-referrer");
  });

  it.each(["/api/payments", "/api/bookings/71/extend", "/api/bookings/71/documentation", "/api/bookings/71/reschedule", "/api/bookings/claim", "/api/bookings/verify-by-order", "/api/reviews", "/api/paylabs/create-payment"])(
    "denies anonymous mutation, including read-ticket escalation: %s", async path => {
      const calls = fixture();
      const result = await request.post(path).set("X-Booking-Ticket", createBookingTicket(order))
        .send({ bookingId: 71, orderNumber: order, amount: 30000, extraHours: 1 });
      expect(result.status).toBe(401);
      expect(calls.select).not.toHaveBeenCalled();
      expect(calls.insert).not.toHaveBeenCalled();
      expect(calls.update).not.toHaveBeenCalled();
    },
  );

  it.each(["/api/wa/get-proof-token/" + order, "/api/wa/customer/check/628111222333", "/api/paylabs/status/PRIVATE-TRADE"])(
    "raw identifiers and read tickets cannot acquire account/payment authority: %s", async path => {
      const calls = fixture();
      const raw = await request.get(path);
      const ticketOnly = await request.get(path).set("X-Booking-Ticket", createBookingTicket(order));
      expect(raw.status).toBe(401);
      expect(ticketOnly.status).toBe(401);
      expect(JSON.stringify(ticketOnly.body)).not.toMatch(/PRIVATE|private-proof|customerName|customerCode/);
      expect(calls.select).not.toHaveBeenCalled();
      expect(calls.execute).not.toHaveBeenCalled();
    },
  );

  it("only the current owner or operator can recover an existing proof capability", async () => {
    const calls = fixture({ booking: { status: "pending_payment" } });
    const path = "/api/wa/get-proof-token/" + order;
    const denied = await request.get(path).set("Authorization", "Bearer " + createToken(8, "customer"));
    expect(denied.status).toBe(403);
    expect(denied.body.token).toBeUndefined();
    expect(calls.queried).not.toContain(waActionTokensTable);
    const owner = await request.get(path).set("Authorization", "Bearer " + createToken(7, "customer"));
    expect(owner.status).toBe(200);
    expect(owner.body.token).toBe("private-proof-capability");
    expect(owner.headers["cache-control"]).toContain("no-store");
    expect(calls.insert).not.toHaveBeenCalled();
  });

  it("customer phone lookup cannot disclose another account's name or customer code", async () => {
    const calls = fixture();
    const denied = await request.get("/api/wa/customer/check/628111222333")
      .set("Authorization", "Bearer " + createToken(8, "customer"));
    expect(denied.status).toBe(403);
    expect(denied.body.name).toBeUndefined();
    expect(denied.body.customerCode).toBeUndefined();
    const owner = await request.get("/api/wa/customer/check/628111222333")
      .set("Authorization", "Bearer " + createToken(7, "customer"));
    expect(owner.status).toBe(200);
    expect(owner.body.registered).toBe(true);
    expect(calls.insert).not.toHaveBeenCalled();
  });

  it("wrong accounts cannot recover customer names through review submissions or initiate gateway orders", async () => {
    const calls = fixture({ booking: { status: "pending_payment" } });
    const auth = "Bearer " + createToken(8, "customer");
    const review = await request.post("/api/reviews").set("Authorization", auth)
      .send({ bookingId: 71, rating: 5, comment: "ISOLATED" });
    const gateway = await request.post("/api/paylabs/create-payment").set("Authorization", auth)
      .send({ bookingId: 71, paymentMethod: "qris" });
    expect(review.status).toBe(403);
    expect(gateway.status).toBe(403);
    expect(review.body.reviewerName).toBeUndefined();
    expect(calls.execute).not.toHaveBeenCalled();
    expect(calls.insert).not.toHaveBeenCalled();
    expect(calls.update).not.toHaveBeenCalled();
    expect(calls.transaction).not.toHaveBeenCalled();
  });

  it("gateway status enforces booking ownership before returning the local/provider record", async () => {
    const calls = fixture();
    calls.execute.mockResolvedValue({ rows: [{ booking_id: 71, status: "FAILED", raw_response: { private: "PRIVATE-PROVIDER-DATA" } }] } as any);
    const denied = await request.get("/api/paylabs/status/PRIVATE-TRADE")
      .set("Authorization", "Bearer " + createToken(8, "customer"));
    expect(denied.status).toBe(403);
    expect(denied.body.local).toBeUndefined();
    const owner = await request.get("/api/paylabs/status/PRIVATE-TRADE")
      .set("Authorization", "Bearer " + createToken(7, "customer"));
    expect(owner.status).toBe(200);
    expect(owner.body.inquirySkipped).toBe(true);
    expect(owner.body.local.booking_id).toBe(71);
    expect(calls.transaction).not.toHaveBeenCalled();
  });

  it("does not disclose upload capability or renew the guest's booking ticket", async () => {
    const calls = fixture();
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now);
    const ticket = createBookingTicket(order);
    clock.mockReturnValue(now + 1000);
    const status = await request.get("/api/wa/status/" + order).query({ ticket });
    expect(status.status).toBe(200);
    expect(status.body.uploadProofUrl).toBeNull();
    expect(calls.queried).not.toContain(waActionTokensTable);
    expect(new URL(status.body.invoicePdfUrl).searchParams.get("ticket")).toBe(ticket);
    const detail = await request.get("/api/bookings/71").set("X-Booking-Ticket", ticket);
    expect(detail.status).toBe(200);
    expect(detail.body.bookingTicket).toBe(ticket);
    expect(detail.body.publicProofToken).toBeUndefined();
    expect(detail.body.invoicePdfUrl).toContain("?ticket=");
  });

  it("rejects wrong accounts and mismatched header/query capabilities", async () => {
    fixture();
    const wrong = await request.get("/api/bookings/71").set("Authorization", "Bearer " + createToken(8, "customer"));
    expect(wrong.status).toBe(403);
    const mismatch = await request.get("/api/wa/status/" + order)
      .set("X-Booking-Ticket", createBookingTicket(order)).query({ ticket: createBookingTicket("OTHER-ORDER") });
    expect(mismatch.status).toBe(403);
    expect(wrong.body.customerName).toBeUndefined();
  });

  it.each(["owner", "admin", "super_admin", "finance", "admin_booking", "staff", "customer"])(
    "retains current authorized %s reads", async role => {
      fixture({ role });
      const userId = role === "customer" ? 7 : 40;
      const result = await request.get("/api/wa/status/" + order)
        .set("Authorization", "Bearer " + createToken(userId, role));
      expect(result.status).toBe(200);
      expect(result.body.orderNumber).toBe(order);
    },
  );

  it("prevents raw-order claiming and wrong-account proof submissions", async () => {
    const calls = fixture();
    const auth = "Bearer " + createToken(8, "customer");
    const claim = await request.post("/api/bookings/claim").set("Authorization", auth).send({ orderNumber: order });
    expect(claim.status).toBe(403);
    const payment = await request.post("/api/payments").set("Authorization", auth)
      .send({ bookingId: 71, amount: 30000, proofUrl: "https://isolated.invalid/wrong-account.jpg" });
    expect(payment.status).toBe(403);
    const anonymousDp = await request.patch("/api/bookings/71/dp").set("X-Booking-Ticket", createBookingTicket(order)).send({ downPaymentAmount: 10000 });
    expect(anonymousDp.status).toBe(401);
    const wrongDp = await request.patch("/api/bookings/71/dp").set("Authorization", auth).send({ downPaymentAmount: 10000 });
    expect(wrongDp.status).toBe(403);
    const wrongAp = await request.post("/api/bookings/verify-by-order").set("Authorization", auth).send({ orderNumber: order, idCardNumber: "NOT-A-CREDENTIAL" });
    expect(wrongAp.status).toBe(403);
    expect(calls.update).not.toHaveBeenCalled();
    expect(calls.insert).not.toHaveBeenCalled();
  });

  it("denies a single-booking ticket or one customer's account access to a mixed-owner group invoice", async () => {
    fixture({ group: [
      { ...base, groupRef: "GROUP-PRIVATE" },
      { ...base, id: 72, orderNumber: "OTHER-ORDER", customerId: 8, groupRef: "GROUP-PRIVATE" },
    ] });
    const path = "/api/public/invoices/group/GROUP-PRIVATE/pdf";
    expect((await request.get(path).query({ ticket: createBookingTicket(order) })).status).toBe(403);
    expect((await request.get(path).set("Authorization", "Bearer " + createToken(7, "customer"))).status).toBe(403);
    const granted = await request.get(path).query({ ticket: createBookingTicket("GROUP-PRIVATE", "group_invoice") });
    expect(granted.status).toBe(302);
  });

  it("does not use a single-booking PDF URL to bypass a group invoice scope", async () => {
    fixture({ group: [
      { ...base, groupRef: "GROUP-PRIVATE" },
      { ...base, id: 72, orderNumber: "OTHER-ORDER", customerId: 8, groupRef: "GROUP-PRIVATE" },
    ] });
    const denied = await request.get("/api/public/invoices/" + order + "/pdf")
      .query({ ticket: createBookingTicket(order) });
    expect(denied.status).toBe(403);
  });

  it("routes an authorized missing PDF through generation without customer delivery", async () => {
    const calls = fixture({ booking: { invoicePdfUrl: null } });
    const pending = await request.get("/api/public/invoices/" + order + "/pdf").query({ ticket: createBookingTicket(order) });
    expect(pending.status).toBe(302);
    expect(generateInvoice).toHaveBeenCalledWith(order, { userName: "authorized-invoice-read" }, { notifyCustomer: false });
    expect(generateGroupInvoice).not.toHaveBeenCalled();
    expect(calls.insert).not.toHaveBeenCalled();
    expect(calls.update).not.toHaveBeenCalled();
    expect(calls.transaction).not.toHaveBeenCalled();
  });

  it("authorized original proof link supplies a usable status link", async () => {
    fixture({ booking: { status: "pending_payment" } });
    const result = await request.get("/api/wa/action/private-proof-capability");
    expect(result.status).toBe(200);
    expect(verifyBookingTicket(new URL(result.body.statusUrl).searchParams.get("ticket"), order)).toBe(true);
    expect(result.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("denies anonymous identity enumeration through both GET and legacy booking POST", async () => {
    const calls = fixture();
    const lookup = await request.get("/api/wa/x904-identity").query({ type: "pin", value: "700" });
    expect(lookup.status).toBe(401);
    const post = await request.post("/api/wa/booking").send({
      customerName: "ISOLATED", customerPhone: "628111222333", facilityId: 6,
      bookingDate: "2026-12-10", startTime: "08:00", durationHours: 1,
      x904IdentityType: "pin", x904IdentityValue: "700",
    });
    expect(post.status).toBe(403);
    expect(post.body.displayName).toBeUndefined();
    expect(calls.execute).not.toHaveBeenCalled();
    expect(calls.transaction).not.toHaveBeenCalled();
  });
});
