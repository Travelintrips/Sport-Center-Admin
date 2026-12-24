import { jest, beforeAll, afterAll, beforeEach, describe, test, expect } from "@jest/globals";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { SQL, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import {
  db, pool, facilitiesTable, bookingsTable, bookingHistoryTable,
  bookingGroupsTable, blockedSchedulesTable, paymentsTable,
  paymentAllocationsTable, companyInvoiceItemsTable, companyInvoicesTable,
  usersTable, rescheduleRequestsTable, auditLogsTable,
  bankMutationsTable, bankReconciliationMatchesTable, membershipPaymentsTable,
} from "@workspace/db";

// Actual admin HTTP route and Drizzle/PostgreSQL transaction, disposable CI DB only.
// No CST-DEV/PROD connection, real notifications, or real payment is permitted.
const isolatedUrl = process.env.ADMIN_MULTIFACILITY_ISOLATED_PG_URL;
const suite = isolatedUrl ? describe : describe.skip;
if (isolatedUrl && (
  !/^postgres(?:ql)?:\/\/[^@/]+@127\.0\.0\.1:55444\/multifacility_checkout_isolated(?:\?|$)/.test(isolatedUrl) ||
  isolatedUrl !== process.env.SUPABASE_DATABASE_URL_DEV ||
  process.env.NODE_ENV !== "test"
)) throw new Error("ISOLATED_MULTIFACILITY_DATABASE_REQUIRED");

suite("admin two-court checkout — real HTTP and PostgreSQL", () => {
  let request: any;
  let isolatedRouteApp: any;
  let nextOrder = 0;
  let rescheduleToken: string;
  const dialect = new PgDialect();
  const quote = (v: unknown) => "'" + String(v).replace(/'/g, "''") + "'";
  const ident = (v: string) => '"' + v.replace(/"/g, '""') + '"';

  async function makeTable(table: any) {
    const cfg = getTableConfig(table);
    const columns = [];
    for (const c of cfg.columns as any[]) {
      let type = c.getSQLType();
      if (c.enum) {
        const en = c.enum;
        const name = `${ident(en.schema || "sport_center")}.${ident(en.enumName)}`;
        // Reproduce the pre-PR937 database enum only in this disposable PostgreSQL fixture.
        const enumValues = en.enumName === "recon_candidate_type"
          ? en.enumValues.filter((value: string) => value !== "group_payment") : en.enumValues;
        await pool.query(
          `DO $$ BEGIN CREATE TYPE ${name} AS ENUM (${enumValues.map(quote).join(",")}); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        );
        type = name;
      }
      let def = "";
      if (c.default !== undefined) {
        if (c.default instanceof SQL) def = dialect.sqlToQuery(c.default).sql;
        else if (typeof c.default === "boolean" || typeof c.default === "number")
          def = String(c.default);
        else if (typeof c.default === "object") def = quote(JSON.stringify(c.default)) + "::jsonb";
        else def = quote(c.default);
      }
      columns.push(
        `${ident(c.name)} ${type}${c.notNull ? " NOT NULL" : ""}${def ? " DEFAULT " + def : ""}${c.primary ? " PRIMARY KEY" : ""}${c.isUnique ? " UNIQUE" : ""}`,
      );
    }
    await pool.query(`CREATE TABLE ${ident(cfg.schema!)}.${ident(cfg.name)} (${columns.join(",")})`);
  }

  beforeAll(async () => {
    const existing = await pool.query("SELECT to_regnamespace('sport_center') AS existing");
    if (existing.rows[0]?.existing) throw new Error("ISOLATED_MULTIFACILITY_DATABASE_MUST_BE_EMPTY");
    await pool.query("CREATE SCHEMA sport_center");
    for (const table of [
      facilitiesTable, bookingsTable, bookingHistoryTable, bookingGroupsTable,
      blockedSchedulesTable, paymentsTable, paymentAllocationsTable,
      companyInvoicesTable, companyInvoiceItemsTable, usersTable,
      rescheduleRequestsTable, auditLogsTable, bankMutationsTable, bankReconciliationMatchesTable,
      membershipPaymentsTable,
    ]) {
      await makeTable(table);
    }
    // Minimal settlement tables for the resync finality guard. No accounting
    // posting or live settlement worker is invoked by this disposable fixture.
    await pool.query(`CREATE TABLE sport_center.payment_settlement_batches (id serial PRIMARY KEY, status text NOT NULL, bank_mutation_id integer, canonical_bank_mutation_id integer)`);
    await pool.query(`CREATE TABLE sport_center.payment_settlement_items (id serial PRIMARY KEY, settlement_id integer NOT NULL, payment_id integer NOT NULL, item_status text NOT NULL)`);
    // The atomic matcher reads MDR configuration inside the correction transaction.
    // Minimal read schema only; no live configuration or bank data is copied.
    await pool.query(`CREATE TABLE sport_center.uat_qris_mdr_configs (
      company_id integer NOT NULL, bank_account_id text NOT NULL,
      provider_code text NOT NULL, expected_mdr_rate numeric NOT NULL,
      rate_tolerance numeric NOT NULL, effective_from date NOT NULL, effective_until date
    )`);
    await pool.query(`
      INSERT INTO sport_center.sport_facilities
        (id, name, category, price_per_hour, open_time, close_time, min_duration, booking_mode, is_active)
      VALUES
        (5, 'Badminton Court A', 'Badminton', 100000, '06:00', '23:00', 1, 'time_slot', true),
        (2, 'Badminton Court B', 'Badminton', 100000, '06:00', '23:00', 1, 'time_slot', true)
    `);

    await pool.query("INSERT INTO sport_center.users (id,name,role,account_status) VALUES (1,\'ISOLATED ADMIN\',\'admin\',\'active\')");
    const auth = await import("../../lib/auth.js");
    rescheduleToken = auth.createToken(1, "admin");
    jest.unstable_mockModule("../../lib/auth.js", () => ({
      ...auth,
      adminMiddleware: (req: any, res: any, next: any) =>
        (req.path.startsWith("/reschedule-requests") || req.path.endsWith("/reconciliation-sync"))
          ? auth.adminMiddleware(req, res, next) : next(),
      verifyToken: (token: string) => token === "isolated-test" ? { role: "admin", userId: 1 } : auth.verifyToken(token),
    }));
    const tax = await import("../../lib/tax.js");
    jest.unstable_mockModule("../../lib/tax.js", () => ({
      ...tax,
      resolveCustomerTax: jest.fn(async (amount: number) => ({
        taxRate: 0, dpp: amount, taxAmount: 0, grandTotal: amount,
        ppnTreatment: "none", ppnCollectedByCustomer: false, taxCode: null,
      })),
      resolveWithholdingTax: jest.fn(async (_customerId: unknown, amount: number) => ({
        enabled: false, rate: 0, amount: 0, netAmount: amount,
      })),
      recordTaxTransaction: jest.fn(async () => undefined),
      reverseTaxTransaction: jest.fn(async () => undefined),
    }));
    const notifications = await import("../../lib/notifications.js");
    jest.unstable_mockModule("../../lib/notifications.js", () =>
      Object.fromEntries(Object.entries(notifications).map(([name, value]) => [
        name, typeof value === "function" ? jest.fn(async () => undefined) : value,
      ])),
    );
    jest.unstable_mockModule("../../lib/orderNumber.js", () => ({
      generateBookingOrderNumber: jest.fn(async () => `SC-ISOLATED-MULTI-${++nextOrder}`),
    }));
    jest.unstable_mockModule("../../lib/groupTotals.js", () => ({
      syncBookingGroupTotal: jest.fn(async () => undefined),
    }));
    const realtime = await import("../../lib/supabase.js");
    jest.unstable_mockModule("../../lib/supabase.js", () => ({
      ...realtime,
      broadcastAvailabilityChange: jest.fn(async () => undefined),
    }));
    // The resync endpoint must never invoke the unrelated payment mirror startup.
    // Fail closed if any handler under this fixture attempts it; no mirror SQL runs.
    jest.unstable_mockModule("../../lib/paymentMirrorMigration.js", () => ({
      assertPaymentMirrorMigrationReady: () => { throw new Error("ISOLATED_RECONCILIATION_MIRROR_OPERATION_NOT_ALLOWED"); },
    }));
    const { default: express } = await import("express");
    const { default: supertest } = await import("supertest");
    const { default: router } = await import("../bookings.js");
    const { default: rescheduleRouter } = await import("../reschedule.js");
    const { default: paymentsRouter } = await import("../payments.js");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.log = { info: () => undefined, warn: () => undefined, error: () => undefined };
      next();
    });
    app.use("/api", rescheduleRouter);
    app.use("/api", paymentsRouter);
    app.use("/api", router);
    request = supertest(app);
    isolatedRouteApp = app;
  }, 30000);

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE sport_center.sport_membership_payments, sport_center.payment_settlement_items, sport_center.payment_settlement_batches, sport_center.bank_reconciliation_matches, sport_center.bank_mutations, sport_center.reschedule_requests, sport_center.audit_logs, sport_center.company_invoice_items, sport_center.company_invoices, sport_center.sport_payment_allocations, sport_center.sport_payments, sport_center.booking_history, sport_center.booking_groups, sport_center.sport_bookings, sport_center.blocked_schedules");
  });

  const dates = ["2026-12-04", "2026-12-11", "2026-12-18"];
  const sessions = [5, 2].flatMap(facilityId =>
    dates.map(date => ({ facilityId, date, startTime: "19:00", durationHours: 2 })),
  );
  function submit(multiSessions: any[] = sessions) {
    return request.post("/api/bookings/admin-multi-schedule")
      .set("Authorization", "Bearer isolated-test")
      .send({
        customerName: "ISOLATED TEST ONLY", customerPhone: "628111222333",
        customerEmail: "", facilityId: 5, payerType: "personal",
        adminPaymentChoice: "unpaid", multiSessions,
      });
  }
  async function counts() {
    const { rows } = await pool.query(`
      SELECT (SELECT count(*)::int FROM sport_center.sport_bookings) AS bookings,
             (SELECT count(*)::int FROM sport_center.booking_groups) AS groups,
             (SELECT count(*)::int FROM sport_center.booking_history) AS history
    `);
    return rows[0];
  }

  test("creates six distinct Court A/B sessions in one group with correct facility and price", async () => {
    const response = await submit();
    expect(response.status).toBe(201);
    expect(response.body.totalBookings).toBe(6);
    expect(response.body.grandTotal).toBe(1_200_000);
    expect(await counts()).toEqual({ bookings: 6, groups: 1, history: 6 });
    const { rows } = await pool.query(`
      SELECT facility_id, booking_date, start_time, end_time, total_price, group_ref
      FROM sport_center.sport_bookings ORDER BY booking_date, facility_id
    `);
    expect(new Set(rows.map((row: any) => row.group_ref)).size).toBe(1);
    expect(rows.map((row: any) => Number(row.facility_id))).toEqual([2,5,2,5,2,5]);
    expect(rows.every((row: any) =>
      Number(row.total_price) === 200_000 &&
      String(row.start_time).startsWith("19:00") &&
      String(row.end_time).startsWith("21:00")
    )).toBe(true);
  });

  test("blocks second submission and preserves the original group", async () => {
    expect((await submit()).status).toBe(201);
    expect((await submit()).status).toBe(409);
    expect(await counts()).toEqual({ bookings: 6, groups: 1, history: 6 });
  });

  test("one Court B blocked slot prevents all six inserts", async () => {
    await pool.query(`
      INSERT INTO sport_center.blocked_schedules (facility_id, date, start_time, end_time, reason)
      VALUES (2, '2026-12-11', '19:30', '20:30', 'ISOLATED TEST BLOCK')
    `);
    const response = await submit();
    expect([400, 409]).toContain(response.status);
    expect(await counts()).toEqual({ bookings: 0, groups: 0, history: 0 });
  });

  test("same-court overlapping sessions are rejected without writes", async () => {
    const duplicate = { ...sessions[0]!, startTime: "20:00" };
    expect((await submit([...sessions, duplicate])).status).toBe(400);
    expect(await counts()).toEqual({ bookings: 0, groups: 0, history: 0 });
  });
  test("confirmed Corporate group accepts one-time consumption without creating new bookings", async () => {
    const created = await submit();
    expect(created.status).toBe(201);
    const groupRef = created.body.groupRef as string;
    await pool.query(`
      UPDATE sport_center.sport_bookings
      SET payer_type='company', company_customer_id=59,
          status='confirmed', billing_status='unbilled'
      WHERE group_ref=$1
    `, [groupRef]);
    const rows = await pool.query(
      "SELECT id FROM sport_center.sport_bookings WHERE group_ref=$1 ORDER BY id", [groupRef],
    );
    const bookingId = Number(rows.rows[0].id);
    const response = await request.patch("/api/bookings/" + bookingId)
      .set("Authorization", "Bearer isolated-test")
      .send({ additionalCharges: [{name:"Konsumsi Air Mineral - 1 Dus", amount:133200}] });
    expect(response.status).toBe(200);
    const result = await pool.query(`
      SELECT count(*)::int AS sessions,
             sum(total_price)::numeric AS gross,
             count(*) FILTER (WHERE status='confirmed' AND billing_status='unbilled')::int AS unchanged_statuses,
             count(*) FILTER (WHERE jsonb_array_length(additional_charges)>0)::int AS fee_rows
        FROM sport_center.sport_bookings WHERE group_ref=$1
    `, [groupRef]);
    expect(result.rows[0].sessions).toBe(6);
    expect(Number(result.rows[0].gross)).toBe(1_333_200);
    expect(result.rows[0].unchanged_statuses).toBe(6);
    expect(result.rows[0].fee_rows).toBe(1);
    const group = await pool.query(
      "SELECT total_payment FROM sport_center.booking_groups WHERE group_ref=$1", [groupRef],
    );
    expect(Number(group.rows[0].total_payment)).toBe(1_333_200);
    const second = await request.patch("/api/bookings/" + bookingId)
      .set("Authorization", "Bearer isolated-test")
      .send({ additionalCharges: [{name:"Konsumsi Air Mineral - 1 Dus", amount:133200}] });
    expect(second.status).toBe(200);
    const again = await pool.query(
      "SELECT total_payment FROM sport_center.booking_groups WHERE group_ref=$1", [groupRef],
    );
    expect(Number(again.rows[0].total_payment)).toBe(1_333_200);
  });

  // Real reschedule HTTP handlers and PostgreSQL, with synthetic confirmed six-session group.
  // The dedicated CI database fence above must remain unchanged.
  async function seedPaidRescheduleGroup() {
    const created = await submit();
    expect(created.status).toBe(201);
    const groupRef = String(created.body.groupRef);
    await pool.query("UPDATE sport_center.sport_bookings SET status='confirmed' WHERE group_ref=$1", [groupRef]);
    const rows = (await pool.query(
      "SELECT id, facility_id FROM sport_center.sport_bookings WHERE group_ref=$1 ORDER BY id",
      [groupRef],
    )).rows;
    expect(rows).toHaveLength(6);
    const bookingId = Number(rows[0].id);
    const payment = (await pool.query(
      "INSERT INTO sport_center.sport_payments (booking_id,amount,provider_id,provider_order_id,bank_account_id,status,payment_type,paid_at) VALUES ($1,1200000,'fixture-provider','fixture-order','fixture-bank','confirmed','full_payment','2026-12-02T05:00:00Z') RETURNING id",
      [bookingId],
    )).rows[0];
    await pool.query("INSERT INTO sport_center.sport_payment_allocations (payment_id,booking_id,amount) SELECT $1,id,200000 FROM sport_center.sport_bookings WHERE group_ref=$2", [payment.id, groupRef]);
    return { groupRef, bookingId, facilityId: Number(rows[0].facility_id), paymentId: Number(payment.id) };
  }
  async function requestNewSchedule(bookingId: number) {
    return request.post("/api/bookings/" + bookingId + "/reschedule")
      .set("Authorization", "Bearer " + rescheduleToken)
      .send({ newDate: "2099-05-01", newStartTime: "18:00", newEndTime: "20:00", reason: "ISOLATED reschedule test" });
  }
  async function reviewSchedule(id: number) {
    return request.patch("/api/reschedule-requests/" + id)
      .set("Authorization", "Bearer " + rescheduleToken)
      .send({ action: "approve", reviewNote: "ISOLATED fixture review" });
  }
  function groupSnapshot(groupRef: string) {
    return pool.query("SELECT id, group_ref, order_number, facility_id, booking_date, start_time, end_time, total_price, status FROM sport_center.sport_bookings WHERE group_ref=$1 ORDER BY id", [groupRef]);
  }
  test("payment-date filter ignores stale membership mirror date and date PATCH aligns future corrections", async () => {
    const membership = (await pool.query(`INSERT INTO sport_center.sport_membership_payments
      (membership_id,period_start,period_end,months,amount,status,payment_method,payment_date,confirmed_at)
      VALUES (80,'2026-12-11','2027-01-11',1,300000,'confirmed','qris','2026-12-15','2026-12-07T05:00:00Z') RETURNING id`)).rows[0];
    const booking = (await pool.query(`INSERT INTO sport_center.sport_bookings
      (order_number,customer_name,customer_email,customer_phone,facility_id,booking_date,start_time,end_time,duration_hours,total_price,grand_total,status,billing_status,source,membership_id,membership_payment_id,paid_at)
      VALUES ('ISOLATED-SC-DATE','ISOLATED FIXTURE','','628111222333',5,'2026-12-11','00:00','01:00',1,300000,300000,'confirmed','paid','gym_membership_payment',80,$1,'2026-12-07T05:00:00Z') RETURNING id`, [membership.id])).rows[0];
    const payment = (await pool.query(`INSERT INTO sport_center.sport_payments
      (booking_id,source_membership_payment_id,amount,provider_id,provider_order_id,bank_account_id,status,payment_type,paid_at,confirmed_at)
      VALUES ($1,$2,300000,'fixture-provider','fixture-order','fixture-bank','confirmed','full_payment','2026-12-07T05:00:00Z','2026-12-07T05:00:00Z') RETURNING id`, [booking.id,membership.id])).rows[0];
    const filter = async (day: string) => {
      const result = await request.get("/api/bookings").query({ page: 1, pageSize: 25, paidDateFrom: day, paidDateTo: day })
        .set("Authorization", "Bearer " + rescheduleToken);
      expect(result.status).toBe(200);
      return result;
    };
    expect((await filter("2026-12-15")).body).toEqual([]);
    const corrected = await filter("2026-12-07");
    expect(corrected.body.map((row: any) => row.id)).toEqual([booking.id]);
    expect(corrected.headers["x-payment-period-amount"]).toBe("300000");
    const patch = await request.patch("/api/bookings/" + booking.id + "/dates")
      .set("Authorization", "Bearer " + rescheduleToken).send({ paymentDate: "2026-12-08", paymentDateOnly: true });
    expect(patch.status).toBe(200);
    expect(patch.body.dateCorrectionPaymentId).toBe(payment.id);
    expect(patch.body.dateCorrectionReconciliation).toBe("completed");
    const candidate = (await pool.query("SELECT transaction_date::text FROM sport_center.bank_mutations WHERE mutation_key=$1", ["SC-PAY-" + payment.id])).rows;
    expect(candidate).toEqual([{transaction_date:"2026-12-08"}]);
    const snapshot = (await pool.query(`SELECT p.status::text,p.amount::text,
      (p.paid_at AT TIME ZONE 'Asia/Jakarta')::date::text AS canonical_date,
      m.payment_date,(m.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date::text AS membership_date
      FROM sport_center.sport_payments p JOIN sport_center.sport_membership_payments m ON m.id=p.source_membership_payment_id
      WHERE p.id=$1`, [payment.id])).rows[0];
    expect(snapshot).toMatchObject({status:"confirmed", amount:"300000.00", canonical_date:"2026-12-08", payment_date:"2026-12-08", membership_date:"2026-12-08"});
    expect((await filter("2026-12-07")).body).toEqual([]);
    expect((await filter("2026-12-08")).body.map((row: any) => row.id)).toEqual([booking.id]);
  });

  // More than one renewal can belong to a member. Never infer a receipt
  // from insertion order, even when a later payment is attached to the booking.
  async function seedMembershipDateReceipt(periodStart: string, periodEnd: string, paymentDay: string) {
    return (await pool.query(`INSERT INTO sport_center.sport_membership_payments
      (membership_id,period_start,period_end,months,amount,status,payment_method,payment_date,confirmed_at)
      VALUES (80,$1,$2,1,300000,'confirmed','qris',$3,$4) RETURNING id`,
      [periodStart, periodEnd, paymentDay, paymentDay + "T05:00:00Z"])).rows[0];
  }

  async function seedMembershipDateBooking(membershipPaymentId: number | null, order: string) {
    return (await pool.query(`INSERT INTO sport_center.sport_bookings
      (order_number,customer_name,customer_email,customer_phone,facility_id,booking_date,start_time,end_time,duration_hours,total_price,grand_total,status,billing_status,source,membership_id,membership_payment_id,paid_at)
      VALUES ($1,'ISOLATED FIXTURE','','628111222333',5,'2026-12-11','00:00','01:00',1,300000,300000,'confirmed','paid','gym_membership_payment',80,$2,'2026-12-07T05:00:00Z') RETURNING id`,
      [order, membershipPaymentId])).rows[0];
  }

  async function seedMembershipDateMirror(bookingId: number, membershipPaymentId: number, paymentDay: string, ref: string) {
    return (await pool.query(`INSERT INTO sport_center.sport_payments
      (booking_id,source_membership_payment_id,amount,provider_id,provider_order_id,bank_account_id,status,payment_type,paid_at,confirmed_at,created_at)
      VALUES ($1,$2,300000,'fixture-provider',$3,'fixture-bank','confirmed','full_payment',$4,$4,$4) RETURNING id`,
      [bookingId, membershipPaymentId, ref, paymentDay + "T05:00:00Z"])).rows[0];
  }

  async function correctMembershipDate(bookingId: number) {
    return request.patch("/api/bookings/" + bookingId + "/dates")
      .set("Authorization", "Bearer " + rescheduleToken)
      .send({ paymentDate: "2026-12-08", paymentDateOnly: true });
  }


  // Manual UI preview: this test is opt-in, never part of ordinary CI. The
  // isolatedUrl guard above and the disposable schema setup remain mandatory.
  const manualPreview = process.env.SC958_MANUAL_PREVIEW === "true" ? test : test.skip;
  manualPreview("SC958 manual isolated booking-date preview", async () => {
    if (process.env.SC958_MANUAL_PREVIEW !== "true" ||
        process.env.NODE_ENV !== "test" ||
        isolatedUrl !== "postgresql://postgres@127.0.0.1:55444/multifacility_checkout_isolated") {
      throw new Error("SC958_MANUAL_PREVIEW_REQUIRES_DISPOSABLE_DB");
    }
    const { default: express } = await import("express");
    const frontend = "/candidate/artifacts/sport-center/dist/public";
    const index = readFileSync(frontend + "/index.html", "utf8");
    if (!index.includes("/assets/")) throw new Error("SC958_BUILT_FRONTEND_REQUIRED");
    await pool.query("UPDATE sport_center.sport_facilities SET name='Gym / Fitness Center (QA)' WHERE id=5");
    const openM = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const openB = await seedMembershipDateBooking(openM.id, "QA-SC-1854");
    const openP = await seedMembershipDateMirror(openB.id, openM.id, "2026-12-07", "fixture-preview-open");
    const finalM = await seedMembershipDateReceipt("2027-01-11", "2027-02-11", "2026-12-07");
    const finalB = await seedMembershipDateBooking(finalM.id, "QA-SC-1819");
    const finalP = await seedMembershipDateMirror(finalB.id, finalM.id, "2026-12-07", "fixture-preview-final");
    const batch = (await pool.query("INSERT INTO sport_center.payment_settlement_batches(status) VALUES ('posted') RETURNING id")).rows[0];
    await pool.query("INSERT INTO sport_center.payment_settlement_items(settlement_id,payment_id,item_status) VALUES ($1,$2,'active')", [batch.id, finalP.id]);
    const finalSnapshot = async () => JSON.stringify({
      booking: (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [finalB.id])).rows,
      receipt: (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [finalP.id])).rows,
      membership: (await pool.query("SELECT * FROM sport_center.sport_membership_payments WHERE id=$1", [finalM.id])).rows,
      batch: (await pool.query("SELECT * FROM sport_center.payment_settlement_batches WHERE id=$1", [batch.id])).rows,
      allocation: (await pool.query("SELECT * FROM sport_center.payment_settlement_items WHERE payment_id=$1", [finalP.id])).rows,
    });
    const lockedBefore = await finalSnapshot();
    const token = rescheduleToken; // synthetic-only test identity
    const ids = new Set([String(openB.id), String(finalB.id)]);
    const preview = express();
    preview.disable("x-powered-by");
    preview.use(express.json({ limit: "8kb" }));
    let corrected = false;
    let lockedRejected = false;
    let resolveDone: () => void = () => undefined;
    let rejectDone: (error: Error) => void = () => undefined;
    const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    preview.use((req: any, res: any, next: any) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-SC958-Preview", "synthetic-only");
      if (!["127.0.0.1:3239", "localhost:3239"].includes(req.get("host") ?? "")) {
        return res.status(403).json({ error: "QA_LOOPBACK_HOST_REQUIRED" });
      }
      next();
    });
    preview.get("/__qa/start", (_req: any, res: any) => {
      res.type("html").send("<!doctype html><title>SC958 synthetic preview</title><script>localStorage.setItem('sport_center_token'," +
        JSON.stringify(token) + ");location.replace('/admin/bookings');</script><p>Opening isolated QA preview...</p>");
    });
    // Static build is served unmodified except a visible synthetic banner on the
    // SPA entry document. No external browser connection is admitted by CSP.
    preview.get("/admin/bookings", (_req: any, res: any) => res.type("html").send(index.replace("</body>",
      '<div style="position:fixed;bottom:0;left:0;z-index:2147483647;background:#fef3c7;color:#78350f;padding:4px 12px;font:12px sans-serif">SC958 QA — DATABASE SINTETIS — BUKAN CST-DEV/PROD</div></body>')));
    preview.get("/__qa/status", (_req: any, res: any) => res.json({ syntheticOnly: true, corrected, lockedRejected, openOrder: "QA-SC-1854", lockedOrder: "QA-SC-1819" }));
    preview.get("/__qa/finish", async (_req: any, res: any) => {
      try {
        const receipt = (await pool.query("SELECT (paid_at AT TIME ZONE 'Asia/Jakarta')::date::text AS date,amount::text AS amount FROM sport_center.sport_payments WHERE id=$1", [openP.id])).rows[0];
        const membership = (await pool.query("SELECT payment_date FROM sport_center.sport_membership_payments WHERE id=$1", [openM.id])).rows[0];
        const mutation = (await pool.query("SELECT transaction_date::text AS date FROM sport_center.bank_mutations WHERE mutation_key=$1", ["SC-PAY-" + openP.id])).rows;
        const filter = async (day: string) => {
          const response = await request.get("/api/bookings").query({ page: 1, pageSize: 25, paidDateFrom: day, paidDateTo: day }).set("Authorization", "Bearer " + token);
          if (response.status !== 200 || !Array.isArray(response.body)) throw new Error("SC958_PREVIEW_LIST_READBACK_FAILED");
          return response.body.map((b: any) => Number(b.id));
        };
        const oldIds = await filter("2026-12-07");
        const newIds = await filter("2026-12-08");
        const results = {
          corrected, lockedRejected,
          canonical: receipt?.date === "2026-12-08" && receipt?.amount === "300000.00",
          membership: membership?.payment_date === "2026-12-08",
          bankCandidate: mutation.length === 1 && mutation[0]?.date === "2026-12-08",
          oldFilter: !oldIds.includes(Number(openB.id)) && oldIds.includes(Number(finalB.id)),
          newFilter: newIds.includes(Number(openB.id)) && !newIds.includes(Number(finalB.id)),
          finalUnchanged: await finalSnapshot() === lockedBefore,
        };
        if (Object.values(results).some(value => !value)) return res.status(409).json({ result: "NOT_VERIFIED", ...results });
        res.on("finish", resolveDone);
        res.json({ result: "PASS", ...results });
      } catch {
        res.status(500).json({ result: "NOT_VERIFIED", error: "SC958_PREVIEW_READBACK_FAILED" });
      }
    });
    // The real route under test is mounted only for its two fixture IDs and
    // exactly one permitted date correction. All other writes are rejected.
    preview.use("/api", (req: any, res: any, next: any) => {
      if (req.method === "GET" && req.path === "/facilities") return res.json([{ id: 5, name: "Gym / Fitness Center (QA)", isActive: true }]);
      if (req.method === "GET" && req.path === "/settings") return res.json({});
      if (req.get("authorization") !== "Bearer " + token) return res.status(401).json({ error: "QA_TOKEN_REQUIRED" });
      if (req.method === "GET" && req.path === "/auth/me") return res.json({ id: 1, name: "SYNTHETIC QA ADMIN", role: "admin", accountStatus: "active" });
      if (req.method === "GET" && ["/bookings/groups", "/admin/bookings/wa-unnotified"].includes(req.path)) return res.json([]);
      if (req.method === "GET" && req.path === "/admin/paylabs/settings") return res.json({ paymentMethodsConfig: [] });
      if (req.method === "GET" && (req.path === "/bookings" || /^\/bookings\/[0-9]+$/.test(req.path) && ids.has(req.path.split("/")[2]))) return next();
      const match = /^\/bookings\/([0-9]+)\/dates$/.exec(req.path);
      if (req.method === "PATCH" && match && ids.has(match[1]) &&
          req.body?.paymentDateOnly === true && req.body?.paymentDate === "2026-12-08" &&
          Object.keys(req.body).length === 2) {
        res.on("finish", () => {
          if (match[1] === String(openB.id) && res.statusCode === 200) corrected = true;
          if (match[1] === String(finalB.id) && res.statusCode === 423) lockedRejected = true;
        });
        return next();
      }
      return res.status(403).json({ error: "QA_OPERATION_NOT_ALLOWED" });
    });
    preview.use(isolatedRouteApp);
    preview.use(express.static(frontend, { index: false, fallthrough: true }));
    const server = await new Promise<any>((resolve, reject) => {
      const listener = preview.listen(3239, "127.0.0.1", () => resolve(listener));
      listener.once("error", reject);
    });
    let socketServer: any;
    const timer = setTimeout(() => rejectDone(new Error("SC958_PREVIEW_MANUAL_WINDOW_EXPIRED")), 15 * 60 * 1000);
    try {
      // No published container port or external interface: the host may relay
      // only through this explicitly mounted Unix socket to its own loopback.
      socketServer = await new Promise<any>((resolve, reject) => {
        const listener = preview.listen("/qa-socket/sc958.sock", () => resolve(listener));
        listener.once("error", reject);
      });
      const probe = await fetch("http://127.0.0.1:3239/api/bookings", { headers: { Authorization: "Bearer " + token } });
      expect(probe.status).toBe(200);
      expect((await probe.json() as any[]).map(b => b.orderNumber).sort()).toEqual(["QA-SC-1819", "QA-SC-1854"]);
      const html = await fetch("http://127.0.0.1:3239/admin/bookings");
      expect(html.status).toBe(200);
      expect(await html.text()).toContain("DATABASE SINTETIS");
      console.info("SC958_MANUAL_PREVIEW_READY=PASS");
      await done;
      console.info("SC958_MANUAL_ISOLATED_PREVIEW=PASS");
    } finally {
      clearTimeout(timer);
      if (socketServer) {
        socketServer.closeAllConnections();
        await new Promise<void>(resolve => socketServer.close(() => resolve()));
      }
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 17 * 60 * 1000);

  test.each(["posted", "reconciled", "draft"])(
    "SC957: %s allocation rejects date PATCH and preserves all persisted evidence",
    async (batchStatus) => {
      const membership = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
      const booking = await seedMembershipDateBooking(membership.id, "ISOLATED-SC-LOCKED-DATE");
      const payment = await seedMembershipDateMirror(booking.id, membership.id, "2026-12-07", "fixture-locked");
      const batch = (await pool.query(
        "INSERT INTO sport_center.payment_settlement_batches (status) VALUES ($1) RETURNING id", [batchStatus],
      )).rows[0];
      await pool.query(
        "INSERT INTO sport_center.payment_settlement_items (settlement_id,payment_id,item_status) VALUES ($1,$2,'active')",
        [batch.id, payment.id],
      );
      const snapshot = async () => ({
        booking: (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [booking.id])).rows,
        membership: (await pool.query("SELECT * FROM sport_center.sport_membership_payments WHERE id=$1", [membership.id])).rows,
        payment: (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [payment.id])).rows,
        batch: (await pool.query("SELECT * FROM sport_center.payment_settlement_batches WHERE id=$1", [batch.id])).rows,
        items: (await pool.query("SELECT * FROM sport_center.payment_settlement_items WHERE payment_id=$1", [payment.id])).rows,
      });
      const before = await snapshot();
      const response = await correctMembershipDate(booking.id);
      expect(response.status).toBe(423);
      expect(response.body.code).toBe("RECONCILIATION_LOCKED");
      expect(await snapshot()).toEqual(before);
    },
  );

  test("SC957: restricted fixture role with RLS can correct dates but cannot finalize or touch unrelated receipts", async () => {
    const role = "sc957_isolated_date_writer";
    const m = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const b = await seedMembershipDateBooking(m.id, "ISOLATED-SC-RLS-TARGET");
    const p = await seedMembershipDateMirror(b.id, m.id, "2026-12-07", "fixture-rls");
    const otherM = await seedMembershipDateReceipt("2026-12-12", "2027-01-12", "2026-12-07");
    const otherB = await seedMembershipDateBooking(otherM.id, "ISOLATED-SC-RLS-OTHER");
    const otherP = await seedMembershipDateMirror(otherB.id, otherM.id, "2026-12-07", "fixture-rls-other");
    const bankKey = "SC-PAY-" + p.id;
    const tables = ["sport_bookings", "sport_payments", "sport_membership_payments", "company_invoice_items",
      "company_invoices", "payment_settlement_items", "payment_settlement_batches", "bank_mutations",
      "bank_reconciliation_matches", "sport_facilities", "uat_qris_mdr_configs"];
    const policy = "sc957_fixture";
    const lifecycle = await pool.connect();
    let roleCreated = false;
    let restoreTransaction: (() => void) | undefined;
    const snapshotOther = async () => ({
      booking: (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1",[otherB.id])).rows,
      payment: (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1",[otherP.id])).rows,
      membership: (await pool.query("SELECT * FROM sport_center.sport_membership_payments WHERE id=$1",[otherM.id])).rows,
    });
    const otherBefore = await snapshotOther();
    try {
      const identity = (await lifecycle.query("SELECT current_database() db, current_user actor")).rows[0];
      expect(identity).toEqual({db:"multifacility_checkout_isolated",actor:"postgres"});
      expect((await lifecycle.query("SELECT count(*)::int n FROM pg_roles WHERE rolname=$1",[role])).rows[0].n).toBe(0);
      await lifecycle.query("BEGIN");
      await lifecycle.query("CREATE ROLE sc957_isolated_date_writer NOLOGIN NOSUPERUSER NOBYPASSRLS");
      await lifecycle.query("GRANT USAGE ON SCHEMA sport_center TO sc957_isolated_date_writer");
      // All rows in this disposable database are synthetic. Keep read visibility
      // across them so RLS cannot hide competing receipt or settlement evidence.
      for (const table of tables) {
        await lifecycle.query(`ALTER TABLE sport_center.${table} ENABLE ROW LEVEL SECURITY;
          GRANT SELECT ON sport_center.${table} TO ${role};
          CREATE POLICY ${policy}_read ON sport_center.${table} FOR SELECT TO ${role} USING (true)`);
      }
      for (const [table, cols, id] of [
        ["sport_bookings","paid_at,updated_at", b.id],
        ["sport_payments","paid_at,confirmed_at,updated_at",p.id],
        ["sport_membership_payments","payment_date,confirmed_at,submitted_at,updated_at",m.id],
      ]) {
        const targetId = Number(id);
        expect(Number.isSafeInteger(targetId)).toBe(true);
        await lifecycle.query(`GRANT UPDATE (${cols}) ON sport_center.${table} TO ${role};
          CREATE POLICY ${policy}_write ON sport_center.${table} FOR UPDATE TO ${role}
          USING (id=${targetId}) WITH CHECK (id=${targetId})`);
      }
      const safeBank = `mutation_key='${bankKey}' AND status IN ('unmatched','need_review','auto_matched','duplicate_need_review')
        AND accounting_posted=false AND journal_id IS NULL`;
      const safeCandidate = `status='candidate' AND mutation_id IN (SELECT id FROM sport_center.bank_mutations WHERE mutation_key='${bankKey}')`;
      await lifecycle.query(`GRANT INSERT,UPDATE ON sport_center.bank_mutations TO ${role};
        CREATE POLICY ${policy}_insert ON sport_center.bank_mutations FOR INSERT TO ${role} WITH CHECK (${safeBank});
        CREATE POLICY ${policy}_write ON sport_center.bank_mutations FOR UPDATE TO ${role} USING (${safeBank}) WITH CHECK (${safeBank});
        GRANT INSERT,DELETE ON sport_center.bank_reconciliation_matches TO ${role};
        CREATE POLICY ${policy}_insert ON sport_center.bank_reconciliation_matches FOR INSERT TO ${role} WITH CHECK (${safeCandidate});
        CREATE POLICY ${policy}_delete ON sport_center.bank_reconciliation_matches FOR DELETE TO ${role} USING (${safeCandidate})`);
      for (const name of ["bank_mutations","bank_reconciliation_matches"]) {
        const sequence = (await lifecycle.query("SELECT pg_get_serial_sequence($1,'id') AS seq",["sport_center."+name])).rows[0].seq;
        if (sequence) await lifecycle.query(`GRANT USAGE ON SEQUENCE ${sequence} TO ${role}`);
      }
      await lifecycle.query("COMMIT");
      roleCreated = true;

      const original = db.transaction.bind(db);
      let roleCheckCount = 0;
      // Apply the restricted role to the exact Drizzle transaction used by the
      // HTTP route. Outer readback/audit remains fixture-admin; no live role is altered.
      const transactionSpy = jest.spyOn(db, "transaction").mockImplementation(((callback: any, config: any) =>
        original(async (tx) => {
          await tx.execute(sql.raw("SET LOCAL ROLE sc957_isolated_date_writer"));
          const result = await tx.execute(sql`SELECT current_user AS actor, current_setting('row_security') AS rls`);
          expect(result.rows[0]).toMatchObject({actor:role,rls:"on"});
          roleCheckCount++;
          return callback(tx);
        }, config)) as typeof db.transaction);
      restoreTransaction = () => transactionSpy.mockRestore();
      const corrected = await correctMembershipDate(b.id);
      expect(corrected.status).toBe(200);
      expect(corrected.body.dateCorrectionReconciliation).toBe("completed");
      expect(roleCheckCount).toBeGreaterThan(0);
      expect(await snapshotOther()).toEqual(otherBefore);
      const bank = (await pool.query("SELECT id,accounting_posted,journal_id FROM sport_center.bank_mutations WHERE mutation_key=$1",[bankKey])).rows[0];
      expect(bank).toMatchObject({accounting_posted:false,journal_id:null});
      const posted = (await pool.query("INSERT INTO sport_center.payment_settlement_batches(status) VALUES ('posted') RETURNING id")).rows[0];
      await pool.query("INSERT INTO sport_center.payment_settlement_items(settlement_id,payment_id,item_status) VALUES ($1,$2,'active')",[posted.id,p.id]);
      const locked = await correctMembershipDate(b.id);
      expect(locked.status).toBe(423);
      expect(locked.body.code).toBe("RECONCILIATION_LOCKED");
      restoreTransaction();
      restoreTransaction = undefined;

      await lifecycle.query("BEGIN");
      await lifecycle.query("SET LOCAL ROLE sc957_isolated_date_writer");
      expect((await lifecycle.query("UPDATE sport_center.sport_payments SET paid_at=now() WHERE id=$1",[otherP.id])).rowCount).toBe(0);
      for (const [statement,params] of [
        ["UPDATE sport_center.bank_mutations SET status='approved' WHERE id=$1",[bank.id]],
        ["UPDATE sport_center.sport_payments SET settlement_status='settled' WHERE id=$1",[p.id]],
        ["UPDATE sport_center.payment_settlement_batches SET status='reconciled' WHERE id=$1",[posted.id]],
      ] as const) {
        await lifecycle.query("SAVEPOINT denied");
        await expect(lifecycle.query(statement,[...params])).rejects.toMatchObject({code:"42501"});
        await lifecycle.query("ROLLBACK TO SAVEPOINT denied");
        await lifecycle.query("RELEASE SAVEPOINT denied");
      }
      await lifecycle.query("ROLLBACK");
      expect(await snapshotOther()).toEqual(otherBefore);
    } finally {
      restoreTransaction?.();
      await lifecycle.query("ROLLBACK").catch(()=>{});
      if (roleCreated) {
        for (const table of tables) for (const suffix of ["read","write","insert","delete"]) {
          await lifecycle.query(`DROP POLICY IF EXISTS ${policy}_${suffix} ON sport_center.${table}`);
        }
        await lifecycle.query("DROP OWNED BY sc957_isolated_date_writer; DROP ROLE sc957_isolated_date_writer");
      }
      lifecycle.release();
    }
    expect((await pool.query("SELECT count(*)::int n FROM pg_roles WHERE rolname=$1",[role])).rows[0].n).toBe(0);
  });

  test("SC957: absent optional UAT MDR table allows review-only QRIS correction", async () => {
    const membership = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const booking = await seedMembershipDateBooking(membership.id, "ISOLATED-SC-NO-MDR");
    const payment = await seedMembershipDateMirror(booking.id, membership.id, "2026-12-07", "fixture-no-mdr");
    await pool.query(`UPDATE sport_center.sport_payments SET
      payment_method='QRIS', payment_provider='mandiri_direct', provider_name='mandiri_direct',
      company_id=1, expected_settlement_date='2026-12-08' WHERE id=$1`, [payment.id]);
    await pool.query("ALTER TABLE sport_center.uat_qris_mdr_configs RENAME TO qa_hidden_mdr_config");
    try {
      const response = await correctMembershipDate(booking.id);
      expect(response.status).toBe(200);
      expect(response.body.dateCorrectionReconciliation).toBe("completed");
      const mutation = (await pool.query(`SELECT id,status,transaction_date::text,
        accounting_posted,journal_id FROM sport_center.bank_mutations WHERE mutation_key=$1`,
        ["SC-PAY-" + payment.id])).rows[0];
      expect(mutation).toMatchObject({status:"need_review",transaction_date:"2026-12-08",accounting_posted:false,journal_id:null});
      const candidates = (await pool.query(`SELECT status,match_reason FROM sport_center.bank_reconciliation_matches
        WHERE mutation_id=$1`, [mutation.id])).rows;
      expect(candidates).toEqual([expect.objectContaining({status:"candidate",match_reason:expect.stringContaining("MDR_CONFIG_MISSING")})]);
    } finally {
      await pool.query("ALTER TABLE sport_center.qa_hidden_mdr_config RENAME TO uat_qris_mdr_configs");
    }
  });

  test("SC957: matcher database failure rolls back date and candidate writes", async () => {
    const membership = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const booking = await seedMembershipDateBooking(membership.id, "ISOLATED-SC-ATOMIC");
    const payment = await seedMembershipDateMirror(booking.id, membership.id, "2026-12-07", "fixture-atomic");
    const snapshot = async () => ({
      booking: (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [booking.id])).rows,
      membership: (await pool.query("SELECT * FROM sport_center.sport_membership_payments WHERE id=$1", [membership.id])).rows,
      payment: (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [payment.id])).rows,
      bank: (await pool.query("SELECT * FROM sport_center.bank_mutations ORDER BY id")).rows,
      candidates: (await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches ORDER BY id")).rows,
    });
    const before = await snapshot();
    // Preparation INSERT succeeds; the later matcher UPDATE must fail.
    await pool.query(`CREATE FUNCTION sport_center.qa_fail_matcher() RETURNS trigger LANGUAGE plpgsql AS $qa_matcher$
      BEGIN RAISE EXCEPTION 'ISOLATED_MATCHER_FAILURE'; END; $qa_matcher$;
      CREATE TRIGGER qa_fail_matcher BEFORE UPDATE ON sport_center.bank_mutations
      FOR EACH ROW EXECUTE FUNCTION sport_center.qa_fail_matcher();`);
    try {
      const response = await correctMembershipDate(booking.id);
      expect(response.status).toBe(500);
      expect(response.body.code).toBe("PAYMENT_DATE_RECONCILIATION_FAILED");
      expect(await snapshot()).toEqual(before);
    } finally {
      await pool.query("DROP TRIGGER qa_fail_matcher ON sport_center.bank_mutations; DROP FUNCTION sport_center.qa_fail_matcher()");
    }
    // With only the failure injection removed, the same correction must succeed.
    const retried = await correctMembershipDate(booking.id);
    expect(retried.status).toBe(200);
    expect(retried.body.dateCorrectionReconciliation).toBe("completed");
    expect((await pool.query("SELECT transaction_date::text FROM sport_center.bank_mutations WHERE mutation_key=$1", ["SC-PAY-" + payment.id])).rows)
      .toEqual([{transaction_date:"2026-12-08"}]);
  });

  test.each(["approved", "posted_evidence", "approved_match"])(
    "SC957: concurrent finality %s cannot be overwritten by an already-started matcher",
    async (finality) => {
      const mutation = (await pool.query(`INSERT INTO sport_center.bank_mutations
        (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status)
        VALUES (1,'fixture-bank','2026-12-04','ISOLATED biaya admin',0,15000,15000,'OUT',$1,'unmatched') RETURNING id`,
        ["SC958-RACE-"+finality])).rows[0];
      const id = Number(mutation.id);
      const {runMatching} = await import("../../lib/bankMatcher.js");
      const writer = await pool.connect();
      let matching: ReturnType<typeof runMatching> | undefined;
      let matchingError: unknown;
      let locked = false;
      try {
        await writer.query("BEGIN");
        locked = true;
        const pid = (await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        await writer.query("SELECT id FROM sport_center.bank_mutations WHERE id=$1 FOR UPDATE", [id]);
        // Start the real matcher before the independent finalizer commits.
        // Wait for actual PostgreSQL lock contention, not timing guesses.
        matching = runMatching([id]);
        void matching.catch(error => { matchingError = error; });
        const deadline=Date.now()+8000;
        let blocked=false;
        while(Date.now()<deadline) {
          if(matchingError) throw matchingError;
          // pg_stat_activity may retain its transaction-local statistics snapshot.
          await writer.query("SELECT pg_stat_clear_snapshot()");
          const waiting=(await writer.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE $1 = ANY(pg_blocking_pids(a.pid))) AS blocked",[pid])).rows[0].blocked;
          if(waiting){blocked=true;break;}
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        expect(blocked).toBe(true);
        if(finality==="approved") {
          await writer.query("UPDATE sport_center.bank_mutations SET status='approved' WHERE id=$1",[id]);
        } else if(finality==="posted_evidence") {
          await writer.query("UPDATE sport_center.bank_mutations SET accounting_posted=true WHERE id=$1",[id]);
        } else {
          await writer.query(`INSERT INTO sport_center.bank_reconciliation_matches
            (mutation_id,candidate_type,candidate_id,match_score,status)
            VALUES ($1,'expense',900001,100,'approved')`,[id]);
        }
        const finalMutation=(await writer.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1",[id])).rows;
        const finalMatches=(await writer.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1 ORDER BY id",[id])).rows;
        await writer.query("COMMIT"); locked=false;
        await matching;
        expect((await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1",[id])).rows).toEqual(finalMutation);
        expect((await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1 ORDER BY id",[id])).rows).toEqual(finalMatches);
        console.info("SC958_MATCHER_CONCURRENT_"+String(finality).toUpperCase()+"=PASS");
      } finally {
        if(locked) await writer.query("ROLLBACK");
        writer.release();
        if(matching) await matching.catch(()=>undefined);
      }
    }, 20000,
  );

  test.each(["posted_two_candidates", "posted_one_candidate", "draft_key_only", "posted_order_only", "posted_legacy_key"])(
    "SC957: SC958 global matcher preserves allocated evidence: %s", async label => {
      const member = await seedMembershipDateReceipt("2026-11-01","2026-12-01","2026-11-03");
      const booking = await seedMembershipDateBooking(member.id,"ISOLATED-SETTLEMENT-"+label);
      const payment = await seedMembershipDateMirror(booking.id,member.id,"2026-11-03","fixture-"+label);
      const batch=(await pool.query("INSERT INTO sport_center.payment_settlement_batches(status) VALUES ($1) RETURNING id",
        [label==="draft_key_only"?"draft":"posted"])).rows[0];
      await pool.query("INSERT INTO sport_center.payment_settlement_items(settlement_id,payment_id,item_status) VALUES ($1,$2,'active')",[batch.id,payment.id]);
      const key=label==="draft_key_only"?"SC-PAY-"+payment.id:
        label==="posted_legacy_key"?"SC-ISOLATED-SETTLEMENT-"+label:"ISOLATED-"+label;
      await pool.query(`INSERT INTO sport_center.bank_mutations
        (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id,matched_order_id)
        VALUES (1,'fixture-bank','2026-11-07','SYNTHETIC SETTLEMENT',300000,0,300000,'IN',$1,'auto_matched',$2,$3)`,
        [key,label==="draft_key_only"||label==="posted_order_only"||label==="posted_legacy_key"?null:payment.id,label==="posted_order_only"?booking.id:null]);
      if(label==="posted_two_candidates") await pool.query(`INSERT INTO sport_center.bank_mutations
        (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id,matched_order_id)
        VALUES (1,'fixture-bank','2026-11-03','SYNTHETIC CANDIDATE',300000,0,300000,'IN',$1,'unmatched',$2,$3)`,
        ["SC-PAY-"+payment.id,payment.id,booking.id]);
      const snapshot=async()=>({
        bank:(await pool.query("SELECT * FROM sport_center.bank_mutations ORDER BY id")).rows,
        matches:(await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches ORDER BY id")).rows,
        payments:(await pool.query("SELECT * FROM sport_center.sport_payments ORDER BY id")).rows,
        batches:(await pool.query("SELECT * FROM sport_center.payment_settlement_batches ORDER BY id")).rows,
        items:(await pool.query("SELECT * FROM sport_center.payment_settlement_items ORDER BY id")).rows,
        membership:(await pool.query("SELECT * FROM sport_center.sport_membership_payments ORDER BY id")).rows,
        bookings:(await pool.query("SELECT * FROM sport_center.sport_bookings ORDER BY id")).rows,
        invoices:(await pool.query("SELECT * FROM sport_center.company_invoices ORDER BY id")).rows,
      });
      const before=await snapshot();
      expect((await correctMembershipDate(booking.id)).status).toBe(423);
      const {runMatching}=await import("../../lib/bankMatcher.js");
      expect((await runMatching()).processed).toBe(0);
      expect(await snapshot()).toEqual(before);
      console.info("SC958_GLOBAL_ALLOCATED_"+label.toUpperCase()+"=PASS");
    }, 30000,
  );

  test.each(["bank_mutation_id","canonical_bank_mutation_id"])(
    "SC957: SC958 directly linked settlement bank mutation is preserved: %s", async column => {
      const mutation=(await pool.query(`INSERT INTO sport_center.bank_mutations
        (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status)
        VALUES (1,'fixture-bank','2026-11-03','SYNTHETIC SETTLEMENT',300000,0,300000,'IN','ISOLATED-DIRECT','unmatched') RETURNING id`)).rows[0];
      await pool.query(`INSERT INTO sport_center.payment_settlement_batches(status,${column}) VALUES ('posted',$1)`,[mutation.id]);
      const before=(await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1",[mutation.id])).rows;
      const {runMatching}=await import("../../lib/bankMatcher.js");
      expect((await runMatching([mutation.id])).processed).toBe(0);
      expect((await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1",[mutation.id])).rows).toEqual(before);
      console.info("SC958_GLOBAL_DIRECT_"+column.toUpperCase()+"=PASS");
    },
  );

  test("SC957: SC958 concurrent settlement allocation rolls back candidate refresh", async () => {
    const member=await seedMembershipDateReceipt("2026-11-01","2026-12-01","2026-11-03");
    const booking=await seedMembershipDateBooking(member.id,"ISOLATED-RACE-ALLOCATION");
    const payment=await seedMembershipDateMirror(booking.id,member.id,"2026-11-03","fixture-race-allocation");
    const mutation=(await pool.query(`INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id)
      VALUES (1,'fixture-bank','2026-11-03','SYNTHETIC RACE',300000,0,300000,'IN','ISOLATED-RACE','unmatched',$1) RETURNING id`,[payment.id])).rows[0];
    const candidate=(await pool.query(`INSERT INTO sport_center.bank_reconciliation_matches
      (mutation_id,candidate_type,candidate_id,match_score,status)
      VALUES ($1,'payment',$2,60,'candidate') RETURNING id`,[mutation.id,payment.id])).rows[0];
    const before=(await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1",[mutation.id])).rows;
    const beforeCandidate=(await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE id=$1",[candidate.id])).rows;
    const writer=await pool.connect();
    let locked=false;
    let matching: Promise<unknown> | undefined;
    try {
      await writer.query("BEGIN"); locked=true;
      const pid=(await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await writer.query("SELECT id FROM sport_center.bank_reconciliation_matches WHERE id=$1 FOR UPDATE",[candidate.id]);
      const {runMatching}=await import("../../lib/bankMatcher.js");
      matching=runMatching([mutation.id]);
      void matching.catch(()=>undefined);
      let blocked=false;
      const deadline=Date.now()+8000;
      while(Date.now()<deadline){
        await writer.query("SELECT pg_stat_clear_snapshot()");
        blocked=(await writer.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE $1=ANY(pg_blocking_pids(a.pid))) AS blocked",[pid])).rows[0].blocked;
        if(blocked)break;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      expect(blocked).toBe(true);
      const batch=(await writer.query("INSERT INTO sport_center.payment_settlement_batches(status) VALUES ('posted') RETURNING id")).rows[0];
      await writer.query("INSERT INTO sport_center.payment_settlement_items(settlement_id,payment_id,item_status) VALUES ($1,$2,'active')",[batch.id,payment.id]);
      await writer.query("COMMIT"); locked=false;
      await expect(matching).rejects.toThrow("MATCHER_FINALITY_CHANGED");
      expect((await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1",[mutation.id])).rows).toEqual(before);
      expect((await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE id=$1",[candidate.id])).rows).toEqual(beforeCandidate);
      console.info("SC958_GLOBAL_CONCURRENT_ALLOCATION_ROLLBACK=PASS");
    } finally {
      if(locked)await writer.query("ROLLBACK");
      writer.release();
      if(matching)await matching.catch(()=>undefined);
    }
  },20000);

  test.each(["draft", "calculated", "bank_mutation_id", "canonical_bank_mutation_id"])(
    "SC957: standalone reconciliation-sync rejects protected evidence %s without writes",
    async (protection) => {
      const member = await seedMembershipDateReceipt("2026-11-01", "2026-12-01", "2026-11-03");
      const booking = await seedMembershipDateBooking(member.id, "ISOLATED-RESYNC-" + protection);
      const payment = await seedMembershipDateMirror(booking.id, member.id, "2026-11-03", "fixture-resync-" + protection);
      const mutation = (await pool.query(`INSERT INTO sport_center.bank_mutations
        (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id,matched_order_id)
        VALUES (1,'fixture-bank','2026-11-07','SYNTHETIC RESYNC',300000,0,300000,'IN',$1,'unmatched',$2,$3) RETURNING id`,
        ["SC-PAY-" + payment.id, payment.id, booking.id])).rows[0];
      await pool.query(`INSERT INTO sport_center.bank_reconciliation_matches
        (mutation_id,candidate_type,candidate_id,match_score,status)
        VALUES ($1,'payment',$2,60,'candidate')`, [mutation.id, payment.id]);
      if (protection === "draft" || protection === "calculated") {
        const batch = (await pool.query("INSERT INTO sport_center.payment_settlement_batches(status) VALUES ($1) RETURNING id", [protection])).rows[0];
        await pool.query("INSERT INTO sport_center.payment_settlement_items(settlement_id,payment_id,item_status) VALUES ($1,$2,'active')", [batch.id,payment.id]);
      } else {
        const column = protection === "bank_mutation_id" ? "bank_mutation_id" : "canonical_bank_mutation_id";
        await pool.query(`INSERT INTO sport_center.payment_settlement_batches(status,${column}) VALUES ('draft',$1)`, [mutation.id]);
      }
      const snapshot = async () => ({
        bank:(await pool.query("SELECT * FROM sport_center.bank_mutations ORDER BY id")).rows,
        matches:(await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches ORDER BY id")).rows,
        payments:(await pool.query("SELECT * FROM sport_center.sport_payments ORDER BY id")).rows,
        batches:(await pool.query("SELECT * FROM sport_center.payment_settlement_batches ORDER BY id")).rows,
        items:(await pool.query("SELECT * FROM sport_center.payment_settlement_items ORDER BY id")).rows,
      });
      const before = await snapshot();
      const response = await request.post("/api/payments/" + payment.id + "/reconciliation-sync")
        .set("Authorization", "Bearer " + rescheduleToken).send({});
      expect(response.status).toBe(423);
      expect(response.body.code).toBe("RECONCILIATION_LOCKED");
      expect(await snapshot()).toEqual(before);
    },
  );

  test("SC957: standalone reconciliation-sync matcher failure rolls back preparation and allows retry", async () => {
    const member = await seedMembershipDateReceipt("2026-11-01", "2026-12-01", "2026-11-03");
    const booking = await seedMembershipDateBooking(member.id, "ISOLATED-RESYNC-ATOMIC");
    const payment = await seedMembershipDateMirror(booking.id, member.id, "2026-11-03", "fixture-resync-atomic");
    const snapshot = async () => ({
      bank:(await pool.query("SELECT * FROM sport_center.bank_mutations ORDER BY id")).rows,
      matches:(await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches ORDER BY id")).rows,
      payments:(await pool.query("SELECT * FROM sport_center.sport_payments ORDER BY id")).rows,
    });
    const before = await snapshot();
    const sync = () => request.post("/api/payments/" + payment.id + "/reconciliation-sync")
      .set("Authorization", "Bearer " + rescheduleToken).send({});
    await pool.query(`CREATE FUNCTION sport_center.qa_fail_resync_matcher() RETURNS trigger LANGUAGE plpgsql AS $qa$
      BEGIN RAISE EXCEPTION 'ISOLATED_RESYNC_MATCHER_FAILURE'; END; $qa$;
      CREATE TRIGGER qa_fail_resync_matcher BEFORE UPDATE ON sport_center.bank_mutations
      FOR EACH ROW EXECUTE FUNCTION sport_center.qa_fail_resync_matcher();`);
    try {
      expect((await sync()).status).toBe(500);
      expect(await snapshot()).toEqual(before);
    } finally {
      await pool.query("DROP TRIGGER qa_fail_resync_matcher ON sport_center.bank_mutations; DROP FUNCTION sport_center.qa_fail_resync_matcher()");
    }
    const response = await sync();
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ok:true,paymentId:payment.id,created:true});
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.bank_mutations WHERE mutation_key=$1", ["SC-PAY-" + payment.id])).rows[0].n).toBe(1);
  });

  test("SC957: settled payment rejects date PATCH with no allocation and no date writes", async () => {
    const membership = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const booking = await seedMembershipDateBooking(membership.id, "ISOLATED-SC-SETTLED-DATE");
    const payment = await seedMembershipDateMirror(booking.id, membership.id, "2026-12-07", "fixture-settled");
    await pool.query("UPDATE sport_center.sport_payments SET settlement_status='settled' WHERE id=$1", [payment.id]);
    const snapshot = async () => ({
      booking: (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [booking.id])).rows,
      membership: (await pool.query("SELECT * FROM sport_center.sport_membership_payments WHERE id=$1", [membership.id])).rows,
      payment: (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [payment.id])).rows,
    });
    const before = await snapshot();
    const response = await correctMembershipDate(booking.id);
    expect(response.status).toBe(423);
    expect(response.body.code).toBe("RECONCILIATION_LOCKED");
    expect(await snapshot()).toEqual(before);
  });

  test("date correction and resync identify only the linked renewal when a newer receipt exists", async () => {
    const first = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const renewal = await seedMembershipDateReceipt("2027-01-11", "2027-02-11", "2027-01-10");
    const booking = await seedMembershipDateBooking(first.id, "ISOLATED-SC-LINKED-RENEWAL");
    const exact = await seedMembershipDateMirror(booking.id, first.id, "2026-12-07", "fixture-first");
    const other = await seedMembershipDateMirror(booking.id, renewal.id, "2027-01-10", "fixture-renewal");
    const unrelatedSnapshot = async () => ({
      payment: (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [other.id])).rows,
      membership: (await pool.query("SELECT * FROM sport_center.sport_membership_payments WHERE id=$1", [renewal.id])).rows,
    });
    const unrelatedBefore = await unrelatedSnapshot();

    const response = await correctMembershipDate(booking.id);
    expect(response.status).toBe(200);
    expect(response.body.dateCorrectionPaymentId).toBe(exact.id);
    const corrected = (await pool.query(`SELECT
      (p.paid_at AT TIME ZONE 'Asia/Jakarta')::date::text AS canonical_date,
      (p.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date::text AS canonical_confirmed_date,
      m.payment_date
      FROM sport_center.sport_payments p
      JOIN sport_center.sport_membership_payments m ON m.id=p.source_membership_payment_id
      WHERE p.id=$1`, [exact.id])).rows[0];
    expect(corrected).toMatchObject({
      canonical_date: "2026-12-08", canonical_confirmed_date: "2026-12-08", payment_date: "2026-12-08",
    });
    expect(await unrelatedSnapshot()).toEqual(unrelatedBefore);
  });

  test("missing membership receipt identity fails before writing either renewal or booking", async () => {
    await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    await seedMembershipDateReceipt("2027-01-11", "2027-02-11", "2027-01-10");
    const booking = await seedMembershipDateBooking(null, "ISOLATED-SC-MISSING-RECEIPT");
    const snapshot = async () => ({
      booking: (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [booking.id])).rows,
      memberships: (await pool.query("SELECT * FROM sport_center.sport_membership_payments ORDER BY id")).rows,
      payments: (await pool.query("SELECT * FROM sport_center.sport_payments ORDER BY id")).rows,
    });
    const before = await snapshot();
    const response = await correctMembershipDate(booking.id);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS");
    expect(await snapshot()).toEqual(before);
  });

  test("membership mirror on another booking fails closed without changing either receipt", async () => {
    const first = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const other = await seedMembershipDateReceipt("2027-01-11", "2027-02-11", "2027-01-10");
    const booking = await seedMembershipDateBooking(first.id, "ISOLATED-SC-WRONG-MIRROR");
    const otherBooking = await seedMembershipDateBooking(other.id, "ISOLATED-SC-OTHER-BOOKING");
    await seedMembershipDateMirror(otherBooking.id, first.id, "2026-12-07", "fixture-cross-booking");
    const snapshot = async () => ({
      bookings: (await pool.query("SELECT * FROM sport_center.sport_bookings ORDER BY id")).rows,
      memberships: (await pool.query("SELECT * FROM sport_center.sport_membership_payments ORDER BY id")).rows,
      payments: (await pool.query("SELECT * FROM sport_center.sport_payments ORDER BY id")).rows,
    });
    const before = await snapshot();
    const response = await correctMembershipDate(booking.id);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("MEMBERSHIP_PAYMENT_IDENTITY_AMBIGUOUS");
    expect(await snapshot()).toEqual(before);
  });

  test("explicit legacy-only membership can be corrected without inventing a sport receipt", async () => {
    const membership = await seedMembershipDateReceipt("2026-12-11", "2027-01-11", "2026-12-07");
    const booking = await seedMembershipDateBooking(membership.id, "ISOLATED-SC-LEGACY-ONLY");
    const response = await correctMembershipDate(booking.id);
    expect(response.status).toBe(200);
    expect(response.body.dateCorrectionPaymentId).toBeNull();
    const current = (await pool.query(`SELECT payment_date,
      (confirmed_at AT TIME ZONE 'Asia/Jakarta')::date::text AS confirmed_date
      FROM sport_center.sport_membership_payments WHERE id=$1`, [membership.id])).rows[0];
    expect(current).toMatchObject({ payment_date: "2026-12-08", confirmed_date: "2026-12-08" });
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.sport_payments")).rows[0].n).toBe(0);
  });

  test("blocks resync for an active posted settlement even when the payment status is stale", async () => {
    const f = await seedPaidRescheduleGroup();
    const batch = (await pool.query("INSERT INTO sport_center.payment_settlement_batches (status) VALUES ('posted') RETURNING id")).rows[0];
    await pool.query("INSERT INTO sport_center.payment_settlement_items (settlement_id,payment_id,item_status) VALUES ($1,$2,'active')", [batch.id, f.paymentId]);
    const snapshot = () => pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [f.paymentId]);
    const before = (await snapshot()).rows;
    expect(before[0].settlement_status).toBe("unsettled");
    const response = await request.post("/api/payments/" + f.paymentId + "/reconciliation-sync")
      .set("Authorization", "Bearer " + rescheduleToken).send({});
    expect(response.status).toBe(423);
    expect(response.body.code).toBe("RECONCILIATION_LOCKED");
    expect((await snapshot()).rows).toEqual(before);
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.bank_mutations WHERE matched_payment_id=$1", [f.paymentId])).rows[0].n).toBe(0);
  });

  test("PR937: real payment reconciliation-sync fails on the old enum, succeeds after exact migration, and is replay-safe", async () => {
    const f = await seedPaidRescheduleGroup();
    // Synthetic bank transfer: paid on 2 December, originally entered as 4 December.
    await pool.query(`UPDATE sport_center.sport_payments
      SET payment_method='Transfer Bank', provider_name='bank_transfer', company_id=1,
          paid_at='2026-12-04T05:00:00Z', confirmed_at='2026-12-04T05:00:00Z'
      WHERE id=$1`, [f.paymentId]);
    const stableKey = "SC-PAY-" + f.paymentId;
    const mutation = (await pool.query(`INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id,matched_order_id)
      VALUES (1,'fixture-bank','2026-12-04','ISOLATED TEST ONLY',1200000,0,1200000,'IN',$1,'unmatched',$2,$3)
      RETURNING id`, [stableKey, f.paymentId, f.bookingId])).rows[0];
    const mutationId = Number(mutation.id);
    const rejected = (await pool.query(`INSERT INTO sport_center.bank_reconciliation_matches
      (mutation_id,candidate_type,candidate_id,match_score,status)
      VALUES ($1,'payment',$2,50,'rejected') RETURNING *`, [mutationId, f.paymentId])).rows[0];
    // The source correction is fixture data; this test exercises the actual HTTP resync handler.
    await pool.query(`UPDATE sport_center.sport_payments
      SET paid_at='2026-12-02T05:00:00Z',confirmed_at='2026-12-02T05:00:00Z'
      WHERE id=$1`, [f.paymentId]);
    const paymentBefore = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [f.paymentId])).rows;
    const allocationsBefore = (await pool.query("SELECT * FROM sport_center.sport_payment_allocations WHERE payment_id=$1 ORDER BY id", [f.paymentId])).rows;
    const bookingBefore = (await groupSnapshot(f.groupRef)).rows;
    const sync = () => request.post("/api/payments/" + f.paymentId + "/reconciliation-sync")
      .set("Authorization", "Bearer " + rescheduleToken).send({});
    expect((await request.post("/api/payments/" + f.paymentId + "/reconciliation-sync").send({})).status).toBe(401);
    const enumLabels = async () => (await pool.query(`SELECT e.enumlabel FROM pg_enum e
      JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname='sport_center' AND t.typname='recon_candidate_type' ORDER BY e.enumsortorder`)).rows.map((row: any) => row.enumlabel);
    expect(await enumLabels()).toEqual(["payment","order","invoice","expense"]);
    const beforeFailedSync = (await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1", [mutationId])).rows;
    expect((await sync()).status).toBe(500);
    expect((await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1", [mutationId])).rows).toEqual(beforeFailedSync);
    const failedAudit = (await pool.query(`SELECT "after" FROM sport_center.audit_logs
      WHERE action='PAYMENT_RECONCILIATION_RESYNC' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [f.paymentId])).rows[0];
    expect(JSON.stringify(failedAudit)).toContain("group_payment");
    expect((await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1", [mutationId])).rows).toEqual([rejected]);
    const migration = readFileSync(new URL("../../../../../migrations/20261215_reconciliation_group_payment_candidate.sql", import.meta.url), "utf8");
    await pool.query(migration);
    expect(await enumLabels()).toEqual(["payment","order","invoice","expense","group_payment"]);
    const response = await sync();
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ok: true, paymentId: f.paymentId, mutationId, created: false, status: "auto_matched"});
    const candidates = async () => (await pool.query(`SELECT candidate_type,candidate_id,match_score,status
      FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1 ORDER BY candidate_type,candidate_id,match_score,status`, [mutationId])).rows;
    const first = await candidates();
    expect(first.filter((c: any) => c.candidate_type === "group_payment" && c.status === "candidate")).toHaveLength(1);
    expect(first.some((c: any) => c.candidate_type === "payment" && c.candidate_id === f.paymentId && c.status === "candidate")).toBe(true);
    const readMutation = async () => (await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1", [mutationId])).rows[0];
    const refreshed = await readMutation();
    expect(refreshed).toMatchObject({transaction_date:"2026-12-02",status:"auto_matched",matched_payment_id:f.paymentId,accounting_posted:false,journal_id:null});
    expect(Number(refreshed.amount)).toBe(1_200_000);
    await pool.query(migration); // exact additive migration is idempotent
    expect((await sync()).status).toBe(200);
    expect(await candidates()).toEqual(first);
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.bank_mutations WHERE mutation_key=$1", [stableKey])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE id=$1", [rejected.id])).rows).toEqual([rejected]);
    expect((await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [f.paymentId])).rows).toEqual(paymentBefore);
    expect((await pool.query("SELECT * FROM sport_center.sport_payment_allocations WHERE payment_id=$1 ORDER BY id", [f.paymentId])).rows).toEqual(allocationsBefore);
    expect((await groupSnapshot(f.groupRef)).rows).toEqual(bookingBefore);
    // A finalized bank posting is immutable, including on later sync attempts.
    await pool.query("UPDATE sport_center.bank_mutations SET accounting_posted=true,journal_id='ISOLATED-JOURNAL',status='approved' WHERE id=$1", [mutationId]);
    const locked = await readMutation();
    const lockedCandidates = await candidates();
    const denied = await sync();
    expect(denied.status).toBe(423);
    expect(denied.body.code).toBe("RECONCILIATION_LOCKED");
    expect(await readMutation()).toEqual(locked);
    expect(await candidates()).toEqual(lockedCandidates);
  });

  test("PR937: reschedule approval moves only one confirmed group session and preserves its payment and allocation", async () => {
    const f = await seedPaidRescheduleGroup();
    const before = (await groupSnapshot(f.groupRef)).rows;
    const paymentBefore = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [f.paymentId])).rows;
    const allocationsBefore = (await pool.query("SELECT * FROM sport_center.sport_payment_allocations WHERE payment_id=$1 ORDER BY id", [f.paymentId])).rows;
    const submitted = await requestNewSchedule(f.bookingId);
    expect(submitted.status).toBe(201);
    expect((await groupSnapshot(f.groupRef)).rows).toEqual(before);
    const reviewed = await reviewSchedule(Number(submitted.body.id));
    expect(reviewed.status).toBe(200);
    const after = (await groupSnapshot(f.groupRef)).rows;
    expect(after).toEqual(before.map((row: any) => Number(row.id) === f.bookingId ? {
      ...row, booking_date: "2099-05-01", start_time: "18:00", end_time: "20:00",
    } : row));
    expect((await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [f.paymentId])).rows).toEqual(paymentBefore);
    expect((await pool.query("SELECT * FROM sport_center.sport_payment_allocations WHERE payment_id=$1 ORDER BY id", [f.paymentId])).rows).toEqual(allocationsBefore);
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=$1 AND note LIKE 'Reschedule disetujui:%'", [f.bookingId])).rows[0].n).toBe(1);
    expect((await reviewSchedule(Number(submitted.body.id))).status).toBe(400);
    expect((await groupSnapshot(f.groupRef)).rows).toEqual(after);
  });
  test("PR937: approval rechecks a blocked slot created after the reschedule request", async () => {
    const f = await seedPaidRescheduleGroup();
    const before = (await groupSnapshot(f.groupRef)).rows;
    const submitted = await requestNewSchedule(f.bookingId);
    expect(submitted.status).toBe(201);
    await pool.query("INSERT INTO sport_center.blocked_schedules (facility_id,date,start_time,end_time,reason) VALUES ($1,'2099-05-01','18:30','19:30','ISOLATED BLOCK')", [f.facilityId]);
    expect((await reviewSchedule(Number(submitted.body.id))).status).toBe(409);
    expect((await groupSnapshot(f.groupRef)).rows).toEqual(before);
    expect((await pool.query("SELECT status FROM sport_center.reschedule_requests WHERE id=$1", [submitted.body.id])).rows[0].status).toBe("pending");
  });

  test("SC934: exact provisioning SQL preserves RLS and grants only the direct disposable writer read scope", async () => {
    // All roles and rows below are synthetic disposable-DB fixtures; rollback everything.
    const url = new URL(isolatedUrl!);
    if (url.hostname !== "127.0.0.1" || url.port !== "55444" ||
        url.pathname !== "/multifacility_checkout_isolated" || url.search || url.hash) {
      throw new Error("SC934_DISPOSABLE_TEST_URL_REQUIRED");
    }
    const sql = readFileSync(new URL("../../../../../scripts/sql/sc934-dev-blocked-schedules-read-scope.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    const statements = sql.replace(/^BEGIN;$/m, "").replace(/COMMIT;\s*$/, "");
    const client = await pool.connect();
    let transaction = false;
    try {
      const identity = (await client.query("SELECT current_database() AS db, current_user AS actor, session_user AS login")).rows[0];
      expect(identity).toEqual({ db: "multifacility_checkout_isolated", actor: "postgres", login: "postgres" });
      const preexisting = (await client.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1::text[])",
        [["sport_center_app", "sc_booking_dev_737", "sc_booking_dev_writer", "sc934_fixture_outsider"]])).rows[0].n;
      expect(preexisting).toBe(0);
      await client.query("BEGIN");
      transaction = true;
      await client.query("CREATE ROLE sport_center_app NOLOGIN; CREATE ROLE sc_booking_dev_737 LOGIN; CREATE ROLE sc_booking_dev_writer LOGIN; CREATE ROLE sc934_fixture_outsider NOLOGIN");
      await client.query("GRANT USAGE ON SCHEMA sport_center TO sc_booking_dev_writer, sc934_fixture_outsider");
      await client.query("ALTER TABLE sport_center.blocked_schedules ENABLE ROW LEVEL SECURITY");
      await client.query("INSERT INTO sport_center.blocked_schedules (facility_id,date,start_time,end_time,reason) VALUES (5,'2099-01-01','10:30','11:30','SC934 synthetic block')");
      await client.query("SAVEPOINT baseline_drift");
      await client.query("ALTER TABLE sport_center.blocked_schedules ADD COLUMN fixture_drift text");
      await expect(client.query(statements)).rejects.toMatchObject({ message: "SC934_REVIEW_BASELINE_CHANGED" });
      await client.query("ROLLBACK TO SAVEPOINT baseline_drift");
      await client.query("RELEASE SAVEPOINT baseline_drift");
      await client.query(statements);
      await client.query("SET LOCAL SESSION AUTHORIZATION sc_booking_dev_writer");
      const selected = "SELECT id,facility_id,date,start_time,end_time,reason,created_at FROM sport_center.blocked_schedules";
      const rows = (await client.query(selected)).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ facility_id: 5, reason: "SC934 synthetic block" });
      for (const denied of [
        "INSERT INTO sport_center.blocked_schedules (facility_id,date,start_time,end_time,reason) VALUES (5,'2099-01-01','12:00','13:00','denied')",
        "UPDATE sport_center.blocked_schedules SET reason='denied'",
        "DELETE FROM sport_center.blocked_schedules",
      ]) {
        await client.query("SAVEPOINT denied_write");
        await expect(client.query(denied)).rejects.toMatchObject({ code: "42501" });
        await client.query("ROLLBACK TO SAVEPOINT denied_write");
        await client.query("RELEASE SAVEPOINT denied_write");
      }
      await client.query("RESET SESSION AUTHORIZATION");
      await client.query("ALTER TABLE sport_center.blocked_schedules ADD COLUMN fixture_future text");
      await client.query("SET LOCAL SESSION AUTHORIZATION sc_booking_dev_writer");
      await client.query("SAVEPOINT future_column");
      await expect(client.query("SELECT fixture_future FROM sport_center.blocked_schedules")).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK TO SAVEPOINT future_column");
      await client.query("RELEASE SAVEPOINT future_column");
      await client.query("RESET SESSION AUTHORIZATION");
      // Inherited rights alone must not see the rows under another session identity.
      await client.query("GRANT sc_booking_dev_writer TO sc934_fixture_outsider");
      await client.query("SET LOCAL SESSION AUTHORIZATION sc934_fixture_outsider");
      await client.query("SET LOCAL ROLE sc_booking_dev_writer");
      expect((await client.query(selected)).rows).toEqual([]);
    } finally {
      if (transaction) await client.query("ROLLBACK");
      client.release(true);
    }
    const state = (await pool.query("SELECT (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('sport_center_app','sc_booking_dev_737','sc_booking_dev_writer','sc934_fixture_outsider')) AS roles, (SELECT count(*)::int FROM pg_policy WHERE polrelid='sport_center.blocked_schedules'::regclass) AS policies, (SELECT count(*)::int FROM sport_center.blocked_schedules) AS blocks")).rows[0];
    expect(state).toEqual({ roles: 0, policies: 0, blocks: 0 });
  });

  test("Corporate fee is rejected once any booking is billed, without partial writes", async () => {
    const created = await submit();
    expect(created.status).toBe(201);
    const groupRef = created.body.groupRef as string;
    await pool.query(`
      UPDATE sport_center.sport_bookings
      SET payer_type='company', company_customer_id=59,
          status='confirmed', billing_status='unbilled'
      WHERE group_ref=$1
    `, [groupRef]);
    await pool.query(`
      UPDATE sport_center.sport_bookings SET billing_status='billed'
      WHERE id=(SELECT min(id) FROM sport_center.sport_bookings WHERE group_ref=$1)
    `, [groupRef]);
    const rows = await pool.query(
      "SELECT max(id) AS id FROM sport_center.sport_bookings WHERE group_ref=$1", [groupRef],
    );
    const response = await request.patch("/api/bookings/" + rows.rows[0].id)
      .set("Authorization", "Bearer isolated-test")
      .send({additionalCharges:[{name:"Air Mineral",amount:133200}]});
    expect(response.status).toBe(409);
    const result = await pool.query(
      "SELECT sum(total_price)::numeric AS total,count(*) FILTER (WHERE jsonb_array_length(additional_charges)>0)::int AS charge_rows FROM sport_center.sport_bookings WHERE group_ref=$1",
      [groupRef],
    );
    expect(Number(result.rows[0].total)).toBe(1_200_000);
    expect(result.rows[0].charge_rows).toBe(0);
  });

});
