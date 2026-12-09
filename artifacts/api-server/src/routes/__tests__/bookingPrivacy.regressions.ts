import { describe, expect, test } from "@jest/globals";
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { BOOKING_TICKET_TTL_MS, createBookingTicket, verifyBookingTicket } from "../../lib/bookingTicket";

/** Registered in the existing disposable HTTP/PostgreSQL harness. No external services or real customer records. */
export function registerBookingPrivacyTests(context: {
  pool: pg.Pool;
  request: () => any;
  submitGuest: () => Promise<any>;
  confirmPayment: (bookingId: number) => Promise<number>;
  setTestTime: (at: Date) => Promise<void>;
}) {
  const { pool } = context;
  describe("booking privacy and canonical payment: real HTTP/PostgreSQL", () => {
    async function guest() {
      const created = await context.submitGuest();
      expect(created.status).toBe(201);
      const body = created.body;
      expect(verifyBookingTicket(body.bookingTicket, body.orderNumber)).toBe(true);
      expect(new URL(body.statusUrl).searchParams.get("ticket")).toBe(body.bookingTicket);
      expect(body.uploadProofUrl).toContain("/bukti/");
      expect(body.publicProofToken).toBeUndefined();
      return body;
    }
    function noPrivateData(body: any) {
      for (const key of ["customerName", "customerPhone", "customerEmail", "notes", "payment", "uploadProofUrl", "publicProofToken", "invoicePdfUrl", "bookingTicket"]) {
        expect(body).not.toHaveProperty(key);
      }
    }

    test("anonymous multipart checkout returns usable scoped status while raw order/id cannot disclose it", async () => {
      const booking = await guest();
      for (const path of ["/api/wa/status/" + booking.orderNumber, "/api/bookings/order/" + booking.orderNumber, "/api/bookings/" + booking.id]) {
        const raw = await context.request().get(path);
        expect(raw.status).toBe(403);
        expect(raw.headers["cache-control"]).toContain("no-store");
        noPrivateData(raw.body);
      }
      const status = await context.request().get("/api/wa/status/" + booking.orderNumber)
        .set("X-Booking-Ticket", booking.bookingTicket);
      expect(status.status).toBe(200);
      expect(status.body.orderNumber).toBe(booking.orderNumber);
      expect(status.body.payment.status).toBe("pending");
      expect(status.body.uploadProofUrl).toBeNull();
      const proofCapability = await context.request().get("/api/wa/get-proof-token/" + booking.orderNumber)
        .set("X-Booking-Ticket", booking.bookingTicket);
      expect(proofCapability.status).toBe(401);
      expect(proofCapability.body.token).toBeUndefined();
      const proofPath = "/api/wa/action/" + new URL(booking.uploadProofUrl).pathname.split("/").at(-1);
      const alreadySubmitted = await context.request().get(proofPath);
      expect(alreadySubmitted.status).toBe(409);
      // The creation flow already contains a proof. Recovery becomes available
      // only after Finance rejects it, using the same original guest capability.
      const { createToken } = await import("../../lib/auth.js");
      const paymentId = (await pool.query("SELECT id FROM sport_center.sport_payments WHERE booking_id=$1", [booking.id])).rows[0].id;
      const rejected = await context.request().patch("/api/payments/" + paymentId)
        .set("Authorization", "Bearer " + createToken(303, "finance"))
        .send({ status: "rejected", notes: "ISOLATED privacy proof-recovery fixture" });
      expect(rejected.status).toBe(200);
      const originalProofLink = await context.request().get(proofPath);
      expect(originalProofLink.status).toBe(200);
      expect(verifyBookingTicket(new URL(originalProofLink.body.statusUrl).searchParams.get("ticket"), booking.orderNumber)).toBe(true);
      const saved = (await pool.query("SELECT count(*)::int n FROM sport_center.sport_payments WHERE booking_id=$1", [booking.id])).rows[0];
      expect(saved.n).toBe(1);
    });

    test("wrong order, purpose, forged or expired tickets never reveal a booking", async () => {
      const booking = await guest();
      const invalid = [
        createBookingTicket("ANOTHER-ORDER"),
        createBookingTicket(booking.orderNumber, "group_invoice"),
        booking.bookingTicket.slice(0, -3) + "aaa",
      ];
      for (const ticket of invalid) {
        const result = await context.request().get("/api/wa/status/" + booking.orderNumber).query({ ticket });
        expect(result.status).toBe(403);
        noPrivateData(result.body);
      }
      const at = new Date();
      try {
        await context.setTestTime(new Date(at.getTime() + BOOKING_TICKET_TTL_MS));
        const expired = await context.request().get("/api/wa/status/" + booking.orderNumber).query({ ticket: booking.bookingTicket });
        expect(expired.status).toBe(403);
        noPrivateData(expired.body);
      } finally { await context.setTestTime(at); }
    });

    test("confirmed guest ticket stays usable but cannot renew itself or acquire proof-upload authority", async () => {
      const booking = await guest();
      await context.confirmPayment(booking.id);
      const before = new Date();
      try {
        await context.setTestTime(new Date(before.getTime() + 1000));
        const status = await context.request().get("/api/wa/status/" + booking.orderNumber).query({ ticket: booking.bookingTicket });
        expect(status.status).toBe(200);
        expect(status.body.payment.status).toBe("confirmed");
        expect(status.body.uploadProofUrl).toBeNull();
        expect(new URL(status.body.invoicePdfUrl).searchParams.get("ticket")).toBe(booking.bookingTicket);
        const detail = await context.request().get("/api/bookings/" + booking.id).query({ ticket: booking.bookingTicket });
        expect(detail.status).toBe(200);
        expect(detail.body.bookingTicket).toBe(booking.bookingTicket);
        expect(detail.body.publicProofToken).toBeUndefined();
        const mutation = await context.request().post("/api/payments")
          .set("X-Booking-Ticket", booking.bookingTicket)
          .send({ bookingId: booking.id, amount: 30000, proofUrl: "https://isolated.invalid/read-ticket-proof.jpg" });
        expect(mutation.status).toBe(401);
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.sport_payments WHERE booking_id=$1", [booking.id])).rows[0].n).toBe(1);
      } finally { await context.setTestTime(before); }
    });

    test("current staff and Admin Lapangan retain handover access; wrong, disabled and stale accounts are denied", async () => {
      const booking = await guest();
      const { createToken } = await import("../../lib/auth.js");
      for (const [id, role] of [[302, "staff"], [303, "finance"], [306, "admin"], [307, "admin_booking"]] as const) {
        const result = await context.request().get("/api/wa/status/" + booking.orderNumber)
          .set("Authorization", "Bearer " + createToken(id, role));
        expect(result.status).toBe(200);
      }
      for (const [id, role] of [[304, "staff"], [305, "staff"], [305, "customer"]] as const) {
        const result = await context.request().get("/api/wa/status/" + booking.orderNumber)
          .set("Authorization", "Bearer " + createToken(id, role));
        expect(result.status).toBe(403);
        noPrivateData(result.body);
      }
      const originalEmail = (await pool.query("SELECT email FROM sport_center.users WHERE id=305")).rows[0].email;
      const accountEmail = "privacy-owner-" + randomBytes(6).toString("hex") + "@isolated.invalid";
      try {
        await pool.query("UPDATE sport_center.users SET email=$1 WHERE id=305", [accountEmail]);
        await pool.query("UPDATE sport_center.sport_bookings SET customer_email=$2 WHERE id=$1", [booking.id, accountEmail]);
        for (const path of ["/api/my-bookings", "/api/bookings/my"]) {
          const byEmailOnly = await context.request().get(path).set("Authorization", "Bearer " + createToken(305, "customer"));
          expect(byEmailOnly.status).toBe(200);
          expect(byEmailOnly.body).toEqual([]);
        }
      } finally {
        await pool.query("UPDATE sport_center.users SET email=$1 WHERE id=305", [originalEmail]);
      }
      await pool.query("UPDATE sport_center.sport_bookings SET customer_id=305 WHERE id=$1", [booking.id]);
      const own = await context.request().get("/api/wa/status/" + booking.orderNumber)
        .set("Authorization", "Bearer " + createToken(305, "customer"));
      expect(own.status).toBe(200);
      const claim = await context.request().post("/api/bookings/claim")
        .set("Authorization", "Bearer " + createToken(305, "customer"))
        .send({ orderNumber: booking.orderNumber });
      expect(claim.status).toBe(409);
    });

    test("anonymous PIN enumeration is denied while the no-login name route remains opaque", async () => {
      const denied = await context.request().get("/api/wa/x904-identity").query({ type: "pin", value: "700" });
      expect(denied.status).toBe(401);
      expect(denied.body.displayName).toBeUndefined();
      const route = await context.request().post("/api/wa/gym-name-route").send({ customerName: "PRIVACY UNKNOWN VISITOR" });
      expect(route.status).toBe(200);
      for (const key of ["displayName", "userPin", "deviceUid", "pin", "uid"]) expect(route.body).not.toHaveProperty(key);
    });

    test("actual status selects confirmed replacement and sums distinct DP/balance receipts without counting rejection", async () => {
      const suffix = randomBytes(6).toString("hex");
      const row = (await pool.query("INSERT INTO sport_center.sport_bookings " +
        "(order_number,customer_name,customer_email,customer_phone,facility_id,booking_date,start_time,end_time,duration_hours,total_price,grand_total,status,source) " +
        "VALUES($1,'ISOLATED PAYMENT DISPLAY','privacy@isolated.invalid','628111222333',6," +
        "(now() AT TIME ZONE 'Asia/Jakarta')::date::text,'08:00','09:00',1,30000,30000,'confirmed','web') " +
        "RETURNING id,order_number", ["PRIVACY-PAY-" + suffix])).rows[0];
      async function receipt(status: string, amount: number) {
        await pool.query("INSERT INTO sport_center.sport_payments " +
          "(booking_id,amount,status,proof_url,payment_method,provider_id,provider_order_id,bank_account_id,company_id,confirmed_at) " +
          "VALUES($1,$2,$3::text::sport_center.payment_status,'https://isolated.invalid/payment-display.jpg','Transfer Bank'," +
          "$4,$4,'TEST-ACCOUNT',5,CASE WHEN $3::text='confirmed' THEN now() ELSE NULL END)",
          [row.id, amount, status, "PRIVACY-" + randomBytes(6).toString("hex")]);
      }
      const ticket = createBookingTicket(row.order_number);
      await receipt("rejected", 30000);
      await receipt("confirmed", 10000);
      const partial = await context.request().get("/api/wa/status/" + row.order_number).query({ ticket });
      expect(partial.status).toBe(200);
      expect(partial.body.payment).toMatchObject({ status: "partially_paid", confirmedAmount: 10000, remainingAmount: 20000, confirmedReceiptCount: 1 });
      await receipt("confirmed", 20000);
      await receipt("pending", 30000);
      const paid = await context.request().get("/api/wa/status/" + row.order_number).query({ ticket });
      expect(paid.status).toBe(200);
      expect(paid.body.payment).toMatchObject({ status: "confirmed", confirmedAmount: 30000, remainingAmount: 0, confirmedReceiptCount: 2 });
    });
  });
}
