import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { randomBytes } from "node:crypto";
import type pg from "pg";

/** Actual HTTP handlers and production-like PostgreSQL/RLS from the parent suite.
 * Only its external storage, OCR, notifications and transport boundaries are mocked. */
export function registerPaymentSubmissionRegressionTests(context: {
  pool: pg.Pool;
  request: () => any;
}) {
  const { pool } = context;
  describe("Payment submission: locked receipt persistence and cancellation races", () => {
    let financeToken = "";
    let scanProof: any;
    let originalScanImplementation: any;
    beforeEach(async () => {
      const { createToken } = await import("../../lib/auth.js");
      financeToken = createToken(303, "finance");
      const notices = await import("../../lib/notifications.js");
      expect(jest.isMockFunction(notices.notifyWaProofUploaded)).toBe(true);
      const ocr = await import("../../lib/paymentProofOcr.js");
      scanProof = ocr.scanPaymentProof;
      expect(jest.isMockFunction(scanProof)).toBe(true);
      originalScanImplementation = scanProof.getMockImplementation();
      // The parent intentionally uses an unsupported engine for guest review.
      // These shared-route cases also exercise legacy amount validation: supply
      // a recognized local OCR engine while keeping the real validator intact.
      scanProof.mockImplementation(async (...args: any[]) => ({
        ...await originalScanImplementation(...args), engine: "tesseract",
      }));
    });
    afterEach(async () => {
      scanProof.mockImplementation(originalScanImplementation);
      for (const table of ["booking_history", "audit_logs", "sport_payment_allocations", "wa_action_tokens"]) {
        await pool.query(`DROP TRIGGER IF EXISTS receipt_submission_test_gate ON sport_center.${table}`);
        await pool.query(`DROP TRIGGER IF EXISTS receipt_submission_test_failure ON sport_center.${table}`);
      }
      await pool.query("DROP FUNCTION IF EXISTS sport_center.receipt_submission_test_gate()");
      await pool.query("DROP FUNCTION IF EXISTS sport_center.receipt_submission_test_failure()");
    });

    async function fixture(options: { source?: string; group?: string; facilityId?: number } = {}) {
      const unique = randomBytes(8).toString("hex");
      const facilityId = options.facilityId ?? 6;
      if (facilityId !== 6) {
        await pool.query(`INSERT INTO sport_center.sport_facilities
          (id,name,category,price_per_hour,open_time,close_time,min_duration,booking_mode,is_active)
          VALUES($1,'ISOLATED COURT','Futsal',30000,'06:00','23:00',1,'slot',true)
          ON CONFLICT(id) DO NOTHING`, [facilityId]);
        await pool.query("DELETE FROM sport_center.facility_company_mappings WHERE facility_id=$1", [facilityId]);
        await pool.query(`INSERT INTO sport_center.facility_company_mappings(facility_id,company_id,effective_from)
          VALUES($1,5,'2026-01-01')`, [facilityId]);
      }
      const booking = (await pool.query(`INSERT INTO sport_center.sport_bookings
        (order_number,customer_name,customer_email,customer_phone,facility_id,booking_date,
         start_time,end_time,duration_hours,total_price,status,source,group_ref)
        VALUES($1,'ISOLATED RECEIPT','receipt@isolated.invalid','628111222333',$2,
          (now() AT TIME ZONE 'Asia/Jakarta')::date::text,'08:00','09:00',1,30000,
          'pending_payment',$3,$4) RETURNING id,order_number`,
      ["RECEIPT-" + unique, facilityId, options.source ?? "web", options.group ?? null])).rows[0];
      const approvalToken = "approval-" + unique;
      const proofToken = "proof-" + unique;
      await pool.query(`INSERT INTO sport_center.wa_action_tokens(token,booking_id,action,expires_at)
        VALUES($1,$3,'approve_booking',now()+interval '1 day'),
              ($2,$3,'upload_proof',now()+interval '1 day')`, [approvalToken, proofToken, booking.id]);
      return { id: Number(booking.id), order: booking.order_number, approvalToken, proofToken };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const submit = (kind: "api" | "guest", f: Fixture, amount = 30000) => kind === "api"
      ? context.request().post("/api/payments")
          .set("Authorization", "Bearer " + financeToken)
          .send({ bookingId: f.id, amount, paymentMethod: "Transfer Bank",
            proofUrl: "https://isolated.invalid/submission-proof.jpeg" })
      : context.request().post("/api/wa/proof/" + f.proofToken)
          .field("paymentMethod", "QRIS")
          .attach("proof", Buffer.from([255,216,255,217]),
            { filename: "isolated.jpeg", contentType: "image/jpeg" });
    const reject = (f: Fixture) => context.request().post("/api/wa/booking-approval")
      .send({ token: f.approvalToken, status: "rejected", note: "Actual concurrent cancellation" });
    async function state(ids: number[]) {
      const result: Record<string, any> = {};
      for (const [key, table, column] of [
        ["bookings", "sport_bookings", "id"],
        ["payments", "sport_payments", "booking_id"],
        ["history", "booking_history", "booking_id"],
        ["tokens", "wa_action_tokens", "booking_id"],
        ["cancellations", "booking_cancellations", "booking_id"],
        ["allocations", "sport_payment_allocations", "booking_id"],
      ]) {
        result[key] = (await pool.query(`SELECT to_jsonb(t) AS row FROM sport_center.${table} t
          WHERE ${column}=ANY($1::int[]) ORDER BY id`, [ids])).rows.map(row => row.row);
      }
      result.audit = (await pool.query(`SELECT to_jsonb(t) AS row FROM sport_center.audit_logs t
        WHERE entity='booking' AND entity_id=ANY($1::int[]) ORDER BY id`, [ids])).rows.map(row => row.row);
      result.commands = (await pool.query("SELECT to_jsonb(t) AS row FROM sport_center.x904_user_commands t ORDER BY command_id")).rows.map(row => row.row);
      return result;
    }
    async function waitUntilBlockedBy(blockerPid: number): Promise<number> {
      for (let attempt = 0; attempt < 400; attempt++) {
        const result = await pool.query(`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND usename='sport_center_app'
            AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid)) LIMIT 1`, [blockerPid]);
        if (result.rows[0]) return Number(result.rows[0].pid);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("Expected actual application transaction to wait behind blocker " + blockerPid);
    }
    async function gateHistory(f: Fixture, target: "cancelled" | "confirmed") {
      await pool.query(`CREATE FUNCTION sport_center.receipt_submission_test_gate() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.booking_id=${f.id} AND NEW.to_status='${target}' THEN
            PERFORM pg_advisory_xact_lock(947310,1);
          END IF; RETURN NEW; END $$;
        CREATE TRIGGER receipt_submission_test_gate BEFORE INSERT ON sport_center.booking_history
        FOR EACH ROW EXECUTE FUNCTION sport_center.receipt_submission_test_gate()`);
      const gate = await pool.connect();
      await gate.query("BEGIN");
      await gate.query("SELECT pg_advisory_xact_lock(947310,1)");
      return { gate, pid: Number((await gate.query("SELECT pg_backend_pid() AS pid")).rows[0].pid) };
    }
    async function addPendingPayment(f: Fixture) {
      return (await pool.query(`INSERT INTO sport_center.sport_payments
        (booking_id,amount,status,proof_url,payment_method,provider_id,provider_order_id,
         bank_account_id,company_id,provider_name)
        VALUES($1,30000,'pending','https://isolated.invalid/original.jpeg','Transfer Bank',
          $2,$3,'TEST-ACCOUNT',5,'manual') RETURNING id`,
      [f.id, "RECEIPT-PAY-" + f.id, "RECEIPT-ORDER-" + f.id])).rows[0];
    }

    test.each(["api", "guest"] as const)("%s normal proof commits one pending receipt and history; no access command", async kind => {
      const f = await fixture({ source: kind === "guest" ? "gym_public_guest" : "web" });
      const response = await submit(kind, f);
      expect({ status: response.status, error: response.body.error }).toEqual({
        status: kind === "api" ? 201 : 200, error: undefined,
      });
      const saved = await state([f.id]);
      expect(saved.bookings[0].status).toBe("waiting_confirmation");
      expect(saved.payments).toHaveLength(1);
      expect(saved.payments[0]).toMatchObject({ status: "pending", amount: 30000 });
      expect(saved.history).toHaveLength(1);
      expect(saved.commands).toHaveLength(0);
    });

    test("legacy web Gym proof remains pending for Finance even with recognized matching OCR", async () => {
      const f = await fixture({ source: "web" });
      const response = await submit("guest", f);
      expect({ status: response.status, bookingStatus: response.body.status }).toEqual({
        status: 200, bookingStatus: "waiting_confirmation",
      });
      const saved = await state([f.id]);
      expect(saved.bookings[0].status).toBe("waiting_confirmation");
      expect(saved.payments).toHaveLength(1);
      expect(saved.payments[0].status).toBe("pending");
      expect(saved.commands).toHaveLength(0);
    });

    test.each(["api", "guest"] as const)("%s stale submission cannot reopen the booking when real WA rejection commits first", async kind => {
      const f = await fixture();
      const { gate, pid } = await gateHistory(f, "cancelled");
      const requests: Promise<any>[] = [];
      try {
        const decision = reject(f).then((response: any) => response);
        requests.push(decision);
        const rejectingPid = await waitUntilBlockedBy(pid);
        const submission = submit(kind, f).then((response: any) => response);
        requests.push(submission);
        await waitUntilBlockedBy(rejectingPid);
        await gate.query("COMMIT");
        expect((await decision).status).toBe(200);
        const response = await submission;
        expect(response.status).toBe(409);
        expect(response.body.code).toBe("PAYMENT_SUBMISSION_CHANGED");
        const saved = await state([f.id]);
        expect(saved.bookings[0].status).toBe("cancelled");
        expect(saved.payments).toHaveLength(0);
        expect(saved.allocations).toHaveLength(0);
        expect(saved.history).toHaveLength(1);
        expect(saved.history[0].to_status).toBe("cancelled");
        expect(saved.cancellations).toHaveLength(1);
        expect(saved.commands).toHaveLength(0);
      } finally {
        await gate.query("ROLLBACK");
        gate.release();
        await Promise.allSettled(requests);
      }
    });

    test.each(["api", "guest"] as const)("%s concurrent duplicate proofs persist only one financial receipt", async kind => {
      const f = await fixture({ source: kind === "guest" ? "gym_public_guest" : "web" });
      const results = await Promise.all([submit(kind, f), submit(kind, f)]);
      expect(results.map(r => r.status).sort()).toEqual([kind === "api" ? 201 : 200, 409]);
      const saved = await state([f.id]);
      expect(saved.payments).toHaveLength(1);
      expect(saved.history).toHaveLength(1);
      expect(saved.commands).toHaveLength(0);
    });

    test("replacement proof cannot change a receipt that real Finance confirmation has claimed", async () => {
      const f = await fixture();
      const payment = await addPendingPayment(f);
      const { gate, pid } = await gateHistory(f, "confirmed");
      const requests: Promise<any>[] = [];
      try {
        const confirmation = context.request().patch("/api/payments/" + payment.id)
          .set("Authorization", "Bearer " + financeToken).send({ status: "confirmed" })
          .then((response: any) => response);
        requests.push(confirmation);
        const confirmingPid = await waitUntilBlockedBy(pid);
        const replacement = submit("guest", f).then((response: any) => response);
        requests.push(replacement);
        await waitUntilBlockedBy(confirmingPid);
        await gate.query("COMMIT");
        expect((await confirmation).status).toBe(200);
        expect((await replacement).status).toBe(409);
        const saved = await state([f.id]);
        expect(saved.bookings[0].status).toBe("confirmed");
        expect(saved.payments).toHaveLength(1);
        expect(saved.payments[0]).toMatchObject({
          id: payment.id, status: "confirmed", proof_url: "https://isolated.invalid/original.jpeg",
        });
        expect(saved.history.filter((row: any) => row.to_status === "waiting_confirmation")).toHaveLength(0);
        expect(saved.commands).toHaveLength(0);
      } finally {
        await gate.query("ROLLBACK");
        gate.release();
        await Promise.allSettled(requests);
      }
    });

    test.each([
      { kind: "api" as const, table: "booking_history" },
      { kind: "guest" as const, table: "booking_history" },
      { kind: "guest" as const, table: "audit_logs" },
      { kind: "guest" as const, table: "wa_action_tokens" },
    ])("$kind $table failure rolls back receipt, booking, history and review capability", async scenario => {
      const f = await fixture({ source: scenario.kind === "guest" ? "gym_public_guest" : "web" });
      const before = await state([f.id]);
      await pool.query(`CREATE FUNCTION sport_center.receipt_submission_test_failure() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'INJECTED_RECEIPT_SUBMISSION_FAILURE'; END $$;
        CREATE TRIGGER receipt_submission_test_failure BEFORE INSERT ON sport_center.${scenario.table}
        FOR EACH ROW EXECUTE FUNCTION sport_center.receipt_submission_test_failure()`);
      const errors = jest.spyOn(console, "error").mockImplementation(() => {});
      try { expect((await submit(scenario.kind, f)).status).toBe(500); }
      finally { errors.mockRestore(); }
      expect(await state([f.id])).toEqual(before);
      await pool.query(`DROP TRIGGER receipt_submission_test_failure ON sport_center.${scenario.table}`);
      expect((await submit(scenario.kind, f)).status).toBe(scenario.kind === "api" ? 201 : 200);
      expect((await state([f.id])).payments).toHaveLength(1);
    });

    test("guest upload expiry is rechecked after waiting for the booking lock", async () => {
      const f = await fixture({ source: "gym_public_guest" });
      await pool.query("UPDATE sport_center.wa_action_tokens SET expires_at=now()+interval '30 seconds' WHERE token=$1", [f.proofToken]);
      const before = await state([f.id]);
      const locker = await pool.connect();
      let request: Promise<any> | undefined;
      try {
        await locker.query("BEGIN");
        await locker.query("SELECT id FROM sport_center.sport_bookings WHERE id=$1 FOR UPDATE", [f.id]);
        const pid = Number((await locker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
        request = submit("guest", f).then((response: any) => response);
        await waitUntilBlockedBy(pid);
        jest.setSystemTime(new Date(Date.now() + 60_000));
        await locker.query("COMMIT");
        const response = await request;
        expect(response.status).toBe(410);
        expect(response.body.code).toBe("WA_PROOF_TOKEN_EXPIRED");
        expect(await state([f.id])).toEqual(before);
      } finally {
        await locker.query("ROLLBACK");
        locker.release();
        if (request) await request;
      }
    });

    test("Finance rejection permits a fresh proof through the original reusable guest capability", async () => {
      const f = await fixture({ source: "gym_public_guest" });
      expect((await submit("guest", f)).status).toBe(200);
      const original = (await state([f.id])).payments[0];
      const rejected = await context.request().patch("/api/payments/" + original.id)
        .set("Authorization", "Bearer " + financeToken)
        .send({ status: "rejected", notes: "Isolated bank evidence rejected" });
      expect({ status: rejected.status, error: rejected.body.error }).toEqual({ status: 200, error: undefined });
      expect((await submit("guest", f)).status).toBe(200);
      const saved = await state([f.id]);
      expect(saved.payments.map((row: any) => row.status)).toEqual(["rejected", "pending"]);
      expect(saved.payments[0].proof_url).toBe(original.proof_url);
      expect(saved.tokens.find((row: any) => row.token === f.proofToken).used_at).toBeNull();
      expect(saved.commands).toHaveLength(0);
    });

    async function groupFixture() {
      const group = "RECEIPT-GROUP-" + randomBytes(6).toString("hex");
      await pool.query(`INSERT INTO sport_center.booking_groups
        (group_ref,customer_phone,customer_name,total_payment,net_payment)
        VALUES($1,'628111222333','ISOLATED GROUP',60000,60000)`, [group]);
      return [await fixture({ group }), await fixture({ group })];
    }

    test("group receipt and both allocation rows roll back when allocation storage fails", async () => {
      const members = await groupFixture();
      const ids = members.map(row => row.id);
      const before = await state(ids);
      await pool.query(`CREATE FUNCTION sport_center.receipt_submission_test_failure() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'INJECTED_RECEIPT_ALLOCATION_FAILURE'; END $$;
        CREATE TRIGGER receipt_submission_test_failure BEFORE INSERT ON sport_center.sport_payment_allocations
        FOR EACH ROW EXECUTE FUNCTION sport_center.receipt_submission_test_failure()`);
      const errors = jest.spyOn(console, "error").mockImplementation(() => {});
      try { expect((await submit("api", members[0], 60000)).status).toBe(500); }
      finally { errors.mockRestore(); }
      expect(await state(ids)).toEqual(before);
      await pool.query("DROP TRIGGER receipt_submission_test_failure ON sport_center.sport_payment_allocations");
      expect((await submit("api", members[0], 60000)).status).toBe(201);
      const saved = await state(ids);
      expect(saved.payments).toHaveLength(1);
      expect(saved.allocations).toHaveLength(2);
      expect(saved.allocations.reduce((sum: number, row: any) => sum + Number(row.amount), 0)).toBe(60000);
      expect(saved.history).toHaveLength(2);
    });

    test.each(["cancelled", "rejected", "refunded"])("group receipt cannot revive a %s sibling", async status => {
      const members = await groupFixture();
      await pool.query("UPDATE sport_center.sport_bookings SET status=$1 WHERE id=$2", [status, members[1].id]);
      const before = await state(members.map(row => row.id));
      const response = await submit("api", members[0], 60000);
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("PAYMENT_SUBMISSION_CHANGED");
      expect(await state(members.map(row => row.id))).toEqual(before);
    });

    test("an authorized operator can still collect a checked-in court's additional balance", async () => {
      const f = await fixture({ facilityId: 77 });
      const p = await addPendingPayment(f);
      const confirmed = await context.request().patch("/api/payments/" + p.id)
        .set("Authorization", "Bearer " + financeToken).send({ status: "confirmed" });
      expect(confirmed.status).toBe(200);
      await pool.query(`UPDATE sport_center.sport_bookings
        SET total_price=45000,checked_in_at=now() WHERE id=$1`, [f.id]);
      const response = await submit("api", f, 15000);
      expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
      const saved = await state([f.id]);
      expect(saved.payments).toHaveLength(2);
      expect(saved.payments[0].status).toBe("confirmed");
      expect(saved.payments[1]).toMatchObject({ status: "pending", payment_type: "pelunasan", amount: 15000 });
      expect(saved.bookings[0].checked_in_at).not.toBeNull();
      expect(saved.commands).toHaveLength(0);
    });

    test("a group invoice can still collect money when one earlier session is completed", async () => {
      const members = await groupFixture();
      await pool.query(`UPDATE sport_center.sport_bookings SET status='completed',
        checked_in_at=now(),completed_at=now() WHERE id=$1`, [members[1].id]);
      const response = await submit("api", members[0], 60000);
      expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
      const saved = await state(members.map(row => row.id));
      expect(saved.payments).toHaveLength(1);
      expect(saved.allocations).toHaveLength(2);
      expect(saved.bookings[1].completed_at).not.toBeNull();
      expect(saved.commands).toHaveLength(0);
    });

    test("legacy non-Gym auto-confirm uses the booking lock and cannot reopen a concurrent WA rejection", async () => {
      const f = await fixture({ facilityId: 77 });
      const { gate, pid } = await gateHistory(f, "cancelled");
      const requests: Promise<any>[] = [];
      try {
        const decision = reject(f).then((response: any) => response);
        requests.push(decision);
        const rejectingPid = await waitUntilBlockedBy(pid);
        const submission = submit("guest", f).then((response: any) => response);
        requests.push(submission);
        await waitUntilBlockedBy(rejectingPid);
        await gate.query("COMMIT");
        expect((await decision).status).toBe(200);
        expect((await submission).status).toBe(409);
        const saved = await state([f.id]);
        expect(saved.bookings[0].status).toBe("cancelled");
        expect(saved.payments).toHaveLength(0);
        expect(saved.history).toHaveLength(1);
        expect(saved.commands).toHaveLength(0);
      } finally {
        await gate.query("ROLLBACK");
        gate.release();
        await Promise.allSettled(requests);
      }
    });

    test("legacy non-Gym auto-confirm remains idempotent after a normal successful submission", async () => {
      const f = await fixture({ facilityId: 77 });
      const first = await submit("guest", f);
      expect({ status: first.status, error: first.body.error }).toEqual({ status: 200, error: undefined });
      expect(first.body.status).toBe("confirmed");
      const saved = await state([f.id]);
      expect(saved.payments).toHaveLength(1);
      expect(saved.payments[0].status).toBe("confirmed");
      const replay = await submit("guest", f);
      expect(replay.status).toBe(200);
      expect(replay.body.idempotent).toBe(true);
      expect(await state([f.id])).toEqual(saved);
    });
  });
}
