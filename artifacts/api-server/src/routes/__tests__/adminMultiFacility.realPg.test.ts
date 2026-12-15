import { jest, beforeAll, afterAll, beforeEach, describe, test, expect } from "@jest/globals";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { SQL } from "drizzle-orm";
import { readFileSync } from "node:fs";
import {
  pool, facilitiesTable, bookingsTable, bookingHistoryTable,
  bookingGroupsTable, blockedSchedulesTable, paymentsTable,
  paymentAllocationsTable, companyInvoiceItemsTable, companyInvoicesTable,
  usersTable, rescheduleRequestsTable, auditLogsTable,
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
        await pool.query(
          `DO $$ BEGIN CREATE TYPE ${name} AS ENUM (${en.enumValues.map(quote).join(",")}); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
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
      rescheduleRequestsTable, auditLogsTable,
    ]) {
      await makeTable(table);
    }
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
      adminMiddleware: (req: any, res: any, next: any) => req.path.startsWith("/reschedule-requests")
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
    const { default: express } = await import("express");
    const { default: supertest } = await import("supertest");
    const { default: router } = await import("../bookings.js");
    const { default: rescheduleRouter } = await import("../reschedule.js");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.log = { info: () => undefined, error: () => undefined };
      next();
    });
    app.use("/api", rescheduleRouter);
    app.use("/api", router);
    request = supertest(app);
  }, 30000);

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE sport_center.reschedule_requests, sport_center.audit_logs, sport_center.company_invoice_items, sport_center.company_invoices, sport_center.sport_payment_allocations, sport_center.sport_payments, sport_center.booking_history, sport_center.booking_groups, sport_center.sport_bookings, sport_center.blocked_schedules");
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
