import { jest, beforeAll, afterAll, beforeEach, describe, test, expect } from "@jest/globals";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { SQL } from "drizzle-orm";
import { readFileSync } from "node:fs";
import {
  pool, facilitiesTable, bookingsTable, bookingHistoryTable,
  bookingGroupsTable, blockedSchedulesTable, paymentsTable,
  paymentAllocationsTable, companyInvoiceItemsTable, companyInvoicesTable,
  usersTable, rescheduleRequestsTable, auditLogsTable,
  bankMutationsTable, bankReconciliationMatchesTable,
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
    ]) {
      await makeTable(table);
    }
    // Official bank provenance is synthetic fixture data in the disposable DB only.
    await pool.query(`ALTER TABLE sport_center.bank_mutations ADD COLUMN source_classification text,
      ADD COLUMN canonical_key text, ADD COLUMN source_id text, ADD COLUMN source_app text,
      ADD COLUMN source_table text, ADD COLUMN uat_marker text;
      CREATE TABLE public.company_bank_accounts(id integer PRIMARY KEY,company_id integer,account_number text,is_active boolean);
      INSERT INTO public.company_bank_accounts VALUES (17,1,'fixture-bank',true);
      CREATE TABLE public.bank_sheet_configs(id integer PRIMARY KEY,company_id integer,bank_account_id integer,is_active boolean,sheet_id text,tab_name text);
      INSERT INTO public.bank_sheet_configs VALUES (1,1,17,true,'fixture-bank-sheet','bank');
      CREATE TABLE sport_center.bank_import_source_mappings(source_type text,source_id text,worksheet_name text,company_id integer,bank_account_id text,is_active boolean);
      INSERT INTO sport_center.bank_import_source_mappings VALUES ('google_sheet','fixture-bank-sheet','bank',1,'fixture-bank',true);
      CREATE TABLE public.bank_mutations(id serial PRIMARY KEY,canonical_key text UNIQUE,source_classification text,source text,
        direction text,suspected_duplicate boolean,company_id integer,bank_account_id text,sheet_config_id integer,
        transaction_date text,amount numeric,credit_amount numeric,debit_amount numeric,accounting_posted boolean,
        linked_transaction_id integer,journal_entry_id integer);
      CREATE TABLE public.bank_reconciliation_matches(mutation_id integer,status text);`);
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
      req.log = { info: () => undefined, error: () => undefined };
      next();
    });
    app.use("/api", rescheduleRouter);
    app.use("/api", paymentsRouter);
    app.use("/api", router);
    request = supertest(app);
  }, 30000);

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE sport_center.bank_reconciliation_matches, sport_center.bank_mutations, sport_center.reschedule_requests, sport_center.audit_logs, sport_center.company_invoice_items, sport_center.company_invoices, sport_center.sport_payment_allocations, sport_center.sport_payments, sport_center.booking_history, sport_center.booking_groups, sport_center.sport_bookings, sport_center.blocked_schedules");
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
  test("PR937: resync refuses app-generated receipts, retains real enum migration coverage, preserves official bank facts and is replay-safe", async () => {
    const f = await seedPaidRescheduleGroup();
    // Synthetic bank transfer: paid on 2 December, originally entered as 4 December.
    await pool.query(`UPDATE sport_center.sport_payments
      SET payment_method='Transfer Bank', provider_name='bank_transfer', company_id=1,
          paid_at='2026-12-04T05:00:00Z', confirmed_at='2026-12-04T05:00:00Z'
      WHERE id=$1`, [f.paymentId]);
    const noImport = await request.post("/api/payments/" + f.paymentId + "/reconciliation-sync")
      .set("Authorization", "Bearer " + rescheduleToken).send({});
    expect(noImport.status).toBe(409);
    expect(noImport.body.code).toBe("BANK_OFFICIAL_SOURCE_NOT_VERIFIED");
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.bank_mutations WHERE matched_payment_id=$1",[f.paymentId])).rows[0].n).toBe(0);
    const stableKey = "SC-PAY-" + f.paymentId;
    const mutation = (await pool.query(`INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id,matched_order_id)
      VALUES (1,'fixture-bank','2026-12-04','ISOLATED TEST ONLY',1200000,0,1200000,'IN',$1,'unmatched',$2,$3)
      RETURNING id`, [stableKey, f.paymentId, f.bookingId])).rows[0];
    const legacyMutationId = Number(mutation.id);
    const rejected = (await pool.query(`INSERT INTO sport_center.bank_reconciliation_matches
      (mutation_id,candidate_type,candidate_id,match_score,status)
      VALUES ($1,'payment',$2,50,'rejected') RETURNING *`, [legacyMutationId, f.paymentId])).rows[0];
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
    const legacyBefore = (await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1", [legacyMutationId])).rows;
    // First prove a synthetic legacy row cannot create/refresh a bank receipt.
    const refused = await sync();
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("BANK_OFFICIAL_SOURCE_NOT_VERIFIED");
    expect((await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1", [legacyMutationId])).rows).toEqual(legacyBefore);
    expect((await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1", [legacyMutationId])).rows).toEqual([rejected]);
    // Now provide an independently imported bank receipt dated 2 December.
    const canonical = `fixture-bank-canonical-${f.paymentId}`;
    const central = (await pool.query(`INSERT INTO public.bank_mutations
      (canonical_key,source_classification,source,direction,suspected_duplicate,company_id,bank_account_id,sheet_config_id,transaction_date,amount,credit_amount,debit_amount,accounting_posted)
      VALUES ($1,'actual_bank_mutation','google_sheet','IN',false,1,'17',1,'2026-12-02',1200000,1200000,0,false) RETURNING id`, [canonical])).rows[0];
    const official = (await pool.query(`INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,status,matched_payment_id,matched_order_id,source_classification,canonical_key,source_app,source_table,source_id)
      VALUES (1,'fixture-bank','2026-12-02','ISOLATED INDEPENDENT BANK RECEIPT',1200000,0,1200000,'IN',$1,'unmatched',$2,$3,'bank_statement',$4,'bizportal','bank_mutations',$5) RETURNING id`,
      [`bank-fixture-${f.paymentId}`, f.paymentId, f.bookingId,canonical,String(central.id)])).rows[0];
    const mutationId = Number(official.id);
    const officialFacts = async () => (await pool.query(`SELECT transaction_date,amount,credit_amount,debit_amount,description,canonical_key,source_id FROM sport_center.bank_mutations WHERE id=$1`, [mutationId])).rows;
    const factsBefore = await officialFacts();
    const enumLabels = async () => (await pool.query(`SELECT e.enumlabel FROM pg_enum e
      JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname='sport_center' AND t.typname='recon_candidate_type' ORDER BY e.enumsortorder`)).rows.map((row: any) => row.enumlabel);
    expect(await enumLabels()).toEqual(["payment","order","invoice","expense"]);
    expect((await sync()).status).toBe(500);
    const failedAudit = (await pool.query(`SELECT "after" FROM sport_center.audit_logs
      WHERE action='PAYMENT_RECONCILIATION_RESYNC' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [f.paymentId])).rows[0];
    expect(JSON.stringify(failedAudit)).toContain("group_payment");
    expect((await pool.query("SELECT * FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1", [mutationId])).rows).toEqual([]);
    expect(await officialFacts()).toEqual(factsBefore);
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
    expect(await officialFacts()).toEqual(factsBefore);
    expect((await pool.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1", [legacyMutationId])).rows).toEqual(legacyBefore);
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
