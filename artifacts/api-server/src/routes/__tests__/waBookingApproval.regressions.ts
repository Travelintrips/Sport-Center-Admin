import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { randomBytes } from "node:crypto";
import type pg from "pg";

/**
 * Registered by the existing isolated HTTP/PostgreSQL pipeline. This file does
 * not connect to a database or start another harness. All booking/payment/
 * token decisions use the real HTTP router and application DB role; only the
 * existing notification boundary is mocked by that parent harness.
 */
export function registerWaBookingApprovalRegressionTests(context: {
  pool: pg.Pool;
  request: () => any;
}) {
  const { pool } = context;
  describe("WhatsApp booking approval: stale capability and atomic decision regressions", () => {
    let approvedNotice: any;
    let rejectedNotice: any;
    beforeEach(async () => {
      const notifications = await import("../../lib/notifications.js");
      approvedNotice = notifications.notifyCustomerBookingApproved;
      rejectedNotice = notifications.notifyCustomerBookingRejectedByAdmin;
      expect(jest.isMockFunction(approvedNotice)).toBe(true);
      expect(jest.isMockFunction(rejectedNotice)).toBe(true);
      approvedNotice.mockClear();
      rejectedNotice.mockClear();
    });
    afterEach(async () => {
      for (const table of ["booking_history", "audit_logs", "wa_action_tokens", "booking_cancellations"]) {
        await pool.query(`DROP TRIGGER IF EXISTS wa_approval_test_failure ON sport_center.${table}`);
      }
      await pool.query("DROP FUNCTION IF EXISTS sport_center.wa_approval_test_failure()");
    });

    async function fixture(status = "waiting_admin_approval") {
      const unique = randomBytes(8).toString("hex");
      const booking = (await pool.query(`INSERT INTO sport_center.sport_bookings
        (order_number,customer_name,customer_email,customer_phone,facility_id,
         booking_date,start_time,end_time,duration_hours,total_price,status,source)
        VALUES ($1,'ISOLATED WA APPROVAL','wa-fixture@isolated.invalid','628111222333',6,
          (now() AT TIME ZONE 'Asia/Jakarta')::date::text,'08:00','09:00',1,30000,$2,'web')
        RETURNING id,order_number`, ["WA-APPROVAL-" + unique, status])).rows[0];
      const token = "approval-" + unique;
      await pool.query(`INSERT INTO sport_center.wa_action_tokens(token,booking_id,action,expires_at)
        VALUES($1,$2,'approve_booking',now()+interval '1 day')`, [token, booking.id]);
      return { id: Number(booking.id), order: String(booking.order_number), token };
    }
    async function addPayment(id: number, status = "pending") {
      return (await pool.query(`INSERT INTO sport_center.sport_payments
        (booking_id,amount,status,proof_url,payment_method,provider_id,provider_order_id,
         bank_account_id,company_id,confirmed_at)
        VALUES ($1,30000,$2::text::sport_center.payment_status,'https://isolated.invalid/approval-proof.jpeg','Transfer Bank',
          $3,$4,'TEST-ACCOUNT',5,CASE WHEN $2::text='confirmed' THEN now() ELSE NULL END)
        RETURNING id`, [id, status, "WA-PAY-" + id, "WA-ORDER-" + id])).rows[0];
    }
    const decide = (token: string, status = "approved", note?: string) =>
      context.request().post("/api/wa/booking-approval").send({ token, status, note });
    async function state(id: number) {
      const tables = [
        ["booking", "sport_bookings", "id"],
        ["payments", "sport_payments", "booking_id"],
        ["history", "booking_history", "booking_id"],
        ["tokens", "wa_action_tokens", "booking_id"],
        ["cancellations", "booking_cancellations", "booking_id"],
      ];
      const result: Record<string, any> = {};
      for (const [label, table, key] of tables) {
        result[label] = (await pool.query(`SELECT to_jsonb(t) AS row
          FROM sport_center.${table} t WHERE ${key}=$1 ORDER BY id`, [id])).rows.map(row => row.row);
      }
      result.audit = (await pool.query(`SELECT to_jsonb(t) AS row FROM sport_center.audit_logs t
        WHERE entity='booking' AND entity_id=$1 ORDER BY id`, [id])).rows.map(row => row.row);
      result.grants = (await pool.query("SELECT to_jsonb(t) AS row FROM sport_center.x904_nonmember_daily_access t WHERE booking_id=$1 ORDER BY access_id", [id])).rows.map(row => row.row);
      result.commands = (await pool.query("SELECT to_jsonb(t) AS row FROM sport_center.x904_user_commands t ORDER BY command_id")).rows.map(row => row.row);
      return result;
    }
    function expectNoNotification() {
      expect(approvedNotice).not.toHaveBeenCalled();
      expect(rejectedNotice).not.toHaveBeenCalled();
    }

    test("ordinary unpaid approval preserves the real form, one decision and a usable next proof token", async () => {
      const f = await fixture();
      const form = await context.request().get("/api/wa/booking-approval/" + f.token);
      expect(form.status).toBe(200);
      expect(form.headers["cache-control"]).toBe("no-store");
      expect(form.body.booking).toMatchObject({ id: f.id, status: "waiting_admin_approval" });
      const result = await decide(f.token, "approved", "Jadwal telah diperiksa");
      expect(result.status).toBe(200);
      const saved = await state(f.id);
      expect(saved.booking[0]).toMatchObject({ status: "pending_payment", approved_by_admin_phone: "wa-link" });
      expect(saved.booking[0].approved_at).not.toBeNull();
      expect(saved.history).toHaveLength(1);
      expect(saved.history[0]).toMatchObject({ from_status: "waiting_admin_approval", to_status: "pending_payment" });
      expect(saved.audit.filter((row: any) => row.action === "WA_APPROVAL_APPROVED")).toHaveLength(1);
      expect(saved.tokens.filter((row: any) => row.action === "approve_booking" && row.used_at)).toHaveLength(1);
      const upload = saved.tokens.filter((row: any) => row.action === "upload_proof");
      expect(upload).toHaveLength(1);
      expect(upload[0].used_at).toBeNull();
      expect(saved.payments).toHaveLength(0);
      expect(saved.cancellations).toHaveLength(0);
      expect(approvedNotice).toHaveBeenCalledTimes(1);
      expect(approvedNotice.mock.calls[0][0].uploadProofUrl).toContain("/bukti/" + upload[0].token);
      expect(approvedNotice.mock.calls[0][0].statusUrl).toContain("ticket=");
      expect(rejectedNotice).not.toHaveBeenCalled();
    });

    test("notification preparation failure after commit does not report a failed or retryable booking decision", async () => {
      const f = await fixture();
      approvedNotice.mockImplementationOnce(() => { throw new Error("INJECTED_NOTIFICATION_FAILURE"); });
      const errors = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect((await decide(f.token)).status).toBe(200);
      } finally { errors.mockRestore(); }
      const saved = await state(f.id);
      expect(saved.booking[0].status).toBe("pending_payment");
      expect(saved.booking[0].approved_at).not.toBeNull();
      expect(saved.history).toHaveLength(1);
      expect(saved.tokens.filter((row: any) => row.action === "approve_booking" && row.used_at)).toHaveLength(1);
      expect((await decide(f.token)).status).toBe(409);
      expect(await state(f.id)).toEqual(saved);
      expect(approvedNotice).toHaveBeenCalledTimes(1);
    });

    test("ordinary unpaid rejection requires its reason and commits cancellation receipt with the decision", async () => {
      const f = await fixture("pending_payment");
      const before = await state(f.id);
      expect((await decide(f.token, "rejected")).status).toBe(400);
      expect(await state(f.id)).toEqual(before);
      const result = await decide(f.token, "rejected", "Jadwal tidak tersedia");
      expect(result.status).toBe(200);
      const saved = await state(f.id);
      expect(saved.booking[0]).toMatchObject({ status: "cancelled", rejected_reason: "Jadwal tidak tersedia" });
      expect(saved.cancellations).toHaveLength(1);
      expect(saved.cancellations[0]).toMatchObject({
        cancelled_by: "admin", cancelled_by_user_id: null, reason: "Jadwal tidak tersedia", refund_status: "none",
      });
      expect(Number(saved.cancellations[0].refund_amount)).toBe(0);
      expect(saved.tokens.filter((row: any) => row.used_at)).toHaveLength(1);
      expect(saved.tokens.filter((row: any) => row.action === "upload_proof")).toHaveLength(0);
      expect(saved.history).toHaveLength(1);
      expect(saved.audit.filter((row: any) => row.action === "WA_APPROVAL_REJECTED")).toHaveLength(1);
      expect(rejectedNotice).toHaveBeenCalledTimes(1);
      expect(approvedNotice).not.toHaveBeenCalled();
    });

    test.each(["approved", "rejected"])("SC1851 sequence: a previously opened form cannot %s after real HTTP payment confirmation", async decision => {
      const f = await fixture("pending_payment");
      expect((await context.request().get("/api/wa/booking-approval/" + f.token)).status).toBe(200);
      const payment = await addPayment(f.id);
      const { createToken } = await import("../../lib/auth.js");
      const confirmed = await context.request().patch("/api/payments/" + payment.id)
        .set("Authorization", "Bearer " + createToken(303, "finance")).send({ status: "confirmed" });
      expect({ status: confirmed.status, error: confirmed.body.error }).toEqual({ status: 200, error: undefined });
      const before = await state(f.id);
      expect(before.booking[0].status).toBe("confirmed");
      expect(before.payments[0].status).toBe("confirmed");
      expect((await context.request().get("/api/wa/booking-approval/" + f.token)).status).toBe(409);
      const response = await decide(f.token, decision, "Late decision must not replace payment");
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("WA_BOOKING_APPROVAL_STALE");
      expect(await state(f.id)).toEqual(before);
      expectNoNotification();
    });

    test("concurrent financial confirmation wins over both stale booking decisions", async () => {
      const f = await fixture("pending_payment");
      const payment = await addPayment(f.id);
      const { createToken } = await import("../../lib/auth.js");
      const responses = await Promise.all([
        context.request().patch("/api/payments/" + payment.id)
          .set("Authorization", "Bearer " + createToken(303, "finance")).send({ status: "confirmed" }),
        decide(f.token, "approved"),
        decide(f.token, "rejected", "Stale concurrent rejection"),
      ]);
      expect(responses.map(response => response.status)).toEqual([200, 409, 409]);
      const saved = await state(f.id);
      expect(saved.booking[0].status).toBe("confirmed");
      expect(saved.payments[0].status).toBe("confirmed");
      expect(saved.tokens.find((row: any) => row.token === f.token).used_at).toBeNull();
      expect(saved.cancellations).toHaveLength(0);
      expect(saved.audit.filter((row: any) => ["WA_APPROVAL_APPROVED", "WA_APPROVAL_REJECTED"].includes(row.action))).toHaveLength(0);
      expectNoNotification();
    });

    test("a rejected receipt does not prevent an otherwise valid unpaid approval or create replacement money", async () => {
      const f = await fixture("pending_payment");
      await addPayment(f.id, "rejected");
      const before = await state(f.id);
      expect((await decide(f.token)).status).toBe(200);
      const saved = await state(f.id);
      expect(saved.payments).toEqual(before.payments);
      expect(saved.tokens.filter((row: any) => row.action === "upload_proof")).toHaveLength(1);
      expect(saved.booking[0].status).toBe("pending_payment");
      expect(approvedNotice).toHaveBeenCalledTimes(1);
    });

    test.each(["waiting_confirmation", "paid", "confirmed", "completed", "cancelled", "rejected", "expired", "refunded"])(
      "neither approval nor rejection can change a booking already %s", async status => {
        const f = await fixture(status);
        const before = await state(f.id);
        for (const decision of ["approved", "rejected"]) {
          expect((await decide(f.token, decision, "Stale form decision")).status).toBe(409);
        }
        expect((await context.request().get("/api/wa/booking-approval/" + f.token)).status).toBe(409);
        expect(await state(f.id)).toEqual(before);
        expectNoNotification();
      },
    );
    test.each(["pending", "waiting_confirmation", "confirmed"])("a %s receipt blocks both decisions even if booking still says pending_payment", async status => {
      const f = await fixture("pending_payment");
      await addPayment(f.id, status);
      const before = await state(f.id);
      for (const decision of ["approved", "rejected"]) {
        expect((await decide(f.token, decision, "Financial state must win")).status).toBe(409);
      }
      expect(await state(f.id)).toEqual(before);
      expectNoNotification();
    });

    test.each(["paid_at", "checked_in_at", "completed_at", "approved_at"])("a persisted %s marker blocks stale pending status", async column => {
      const f = await fixture("pending_payment");
      await pool.query(`UPDATE sport_center.sport_bookings SET ${column}=now() WHERE id=$1`, [f.id]);
      const before = await state(f.id);
      expect((await decide(f.token)).status).toBe(409);
      expect((await decide(f.token, "rejected", "State cannot be erased")).status).toBe(409);
      expect(await state(f.id)).toEqual(before);
      expectNoNotification();
    });

    test("an untouched Gym reservation still permits approval; its rejection uses canonical Admin cancellation", async () => {
      const f = await fixture();
      await pool.query(`INSERT INTO sport_center.x904_nonmember_daily_access
        (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
        VALUES ('TDBD234200545','pin','PIN:700','700',343,'TEST AUTO SUSPEND',$1,'verified','pending')`, [f.id]);
      const before = await state(f.id);
      const denied = await decide(f.token, "rejected", "Requires coordinated access release");
      expect(denied.status).toBe(409);
      expect(denied.body.code).toBe("WA_BOOKING_APPROVAL_ADMIN_REQUIRED");
      expect(await state(f.id)).toEqual(before);
      expect((await decide(f.token)).status).toBe(200);
      const after = await state(f.id);
      expect(after.grants).toEqual(before.grants);
      expect(after.commands).toEqual(before.commands);
    });

    test.each(["used", "expired", "wrong action"])("%s token cannot read an actionable form or write a decision", async mode => {
      const f = await fixture();
      const expected = mode === "used" ? 409 : mode === "expired" ? 410 : 400;
      if (mode === "used") await pool.query("UPDATE sport_center.wa_action_tokens SET used_at=now() WHERE token=$1", [f.token]);
      if (mode === "expired") await pool.query("UPDATE sport_center.wa_action_tokens SET expires_at=now()-interval '1 second' WHERE token=$1", [f.token]);
      if (mode === "wrong action") await pool.query("UPDATE sport_center.wa_action_tokens SET action='review_payment' WHERE token=$1", [f.token]);
      const before = await state(f.id);
      expect((await context.request().get("/api/wa/booking-approval/" + f.token)).status).toBe(expected);
      expect((await decide(f.token)).status).toBe(expected);
      expect(await state(f.id)).toEqual(before);
      expectNoNotification();
    });

    test.each(["same token", "different tokens"])("concurrent approve/reject with %s commits only one decision and cannot reverse its winner", async mode => {
      const f = await fixture();
      const otherToken = mode === "same token" ? f.token : "other-" + randomBytes(8).toString("hex");
      if (mode !== "same token") await pool.query(`INSERT INTO sport_center.wa_action_tokens(token,booking_id,action,expires_at)
        VALUES($1,$2,'approve_booking',now()+interval '1 day')`, [otherToken, f.id]);
      const responses = await Promise.all([
        decide(f.token, "approved"), decide(otherToken, "rejected", "Concurrent decision"),
      ]);
      expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
      const saved = await state(f.id);
      expect(saved.history).toHaveLength(1);
      expect(saved.audit.filter((row: any) => row.action.startsWith("WA_APPROVAL_"))).toHaveLength(1);
      expect(saved.tokens.filter((row: any) => row.action === "approve_booking" && row.used_at)).toHaveLength(1);
      expect(approvedNotice.mock.calls.length + rejectedNotice.mock.calls.length).toBe(1);
      for (const token of [f.token, otherToken]) {
        expect((await decide(token, "approved")).status).toBe(409);
        expect((await decide(token, "rejected", "Replay")).status).toBe(409);
      }
      expect(await state(f.id)).toEqual(saved);
    });

    test("expiry is rechecked after waiting for the booking lock", async () => {
      const f = await fixture();
      await pool.query("UPDATE sport_center.wa_action_tokens SET expires_at=now()+interval '30 seconds' WHERE token=$1", [f.token]);
      const before = await state(f.id);
      const locker = await pool.connect();
      try {
        await locker.query("BEGIN");
        await locker.query("SELECT id FROM sport_center.sport_bookings WHERE id=$1 FOR UPDATE", [f.id]);
        const blockerPid = (await locker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        const pending = decide(f.token).then((response: any) => response);
        let blocked = false;
        for (let attempt = 0; attempt < 200; attempt++) {
          // pg_stat_activity.query truncates long Drizzle SELECT lists before
          // their FROM clause. Inspect the actual blocker relationship instead.
          const waiting = await pool.query(`SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND usename='sport_center_app'
              AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid)) LIMIT 1`, [blockerPid]);
          if (waiting.rows.length) { blocked = true; break; }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
        jest.setSystemTime(new Date(Date.now() + 60_000));
        await locker.query("COMMIT");
        expect((await pending).status).toBe(410);
        expect(await state(f.id)).toEqual(before);
        expectNoNotification();
      } finally {
        await locker.query("ROLLBACK");
        locker.release();
      }
    });

    test.each([
      { table: "booking_history", decision: "approved" },
      { table: "audit_logs", decision: "approved" },
      { table: "wa_action_tokens", decision: "approved" },
      { table: "booking_cancellations", decision: "rejected" },
    ])("$table failure rolls back token, status and all records; the same token can retry safely", async scenario => {
      const f = await fixture();
      const before = await state(f.id);
      await pool.query(`CREATE FUNCTION sport_center.wa_approval_test_failure() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'INJECTED_WA_APPROVAL_FAILURE'; END $$;
        CREATE TRIGGER wa_approval_test_failure BEFORE INSERT ON sport_center.${scenario.table}
        FOR EACH ROW EXECUTE FUNCTION sport_center.wa_approval_test_failure()`);
      const errors = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect((await decide(f.token, scenario.decision, "Atomic decision test")).status).toBe(500);
      } finally { errors.mockRestore(); }
      expect(await state(f.id)).toEqual(before);
      expectNoNotification();
      await pool.query(`DROP TRIGGER wa_approval_test_failure ON sport_center.${scenario.table}`);
      expect((await decide(f.token, scenario.decision, "Atomic decision test")).status).toBe(200);
      const saved = await state(f.id);
      expect(saved.history).toHaveLength(1);
      expect(saved.tokens.filter((row: any) => row.action === "approve_booking" && row.used_at)).toHaveLength(1);
    });
  });
}
