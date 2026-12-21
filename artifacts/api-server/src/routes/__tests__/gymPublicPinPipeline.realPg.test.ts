import {
  jest,
  beforeAll,
  afterAll,
  afterEach,
  beforeEach,
  describe,
  test,
  expect,
} from "@jest/globals";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { SQL } from "drizzle-orm";
import pg from "pg";
import { readFileSync, writeFileSync } from "node:fs";
import { installIsolatedPostgresClock } from "../../test/isolatedPostgresClock.js";
import { randomUUID } from "node:crypto";
import { registerWaBookingApprovalRegressionTests } from "./waBookingApproval.regressions";
import { registerGymIdentityEntryRegressionTests } from "./gymIdentityEntry.regressions";
import { registerBookingPrivacyTests } from "./bookingPrivacy.regressions";
import { registerPaymentSubmissionRegressionTests } from "./paymentSubmission.regressions";
import { processX904NonmemberDailyAccess } from "../../services/x904NonmemberDailyAccessWorker";
import { waitForX904FastWakeIdle } from "../../services/x904PaidGymFastWake";
import {
  pool as appPool,
  db,
  usersTable,
  settingsTable,
  paymentSettlementConfigsTable,
  facilityCompanyMappingsTable,
  facilitiesTable,
  bookingsTable,
  paymentsTable,
  paymentAllocationsTable,
  bookingHistoryTable,
  bookingCancellationsTable,
  companyInvoiceItemsTable,
  companyInvoicesTable,
  membershipPaymentsTable,
  bookingGroupsTable,
  rescheduleRequestsTable,
  usageProofsTable,
  waActionTokensTable,
  auditLogsTable,
} from "@workspace/db";

// Real multipart checkout, identity lookup, payment enrichment, HTTP payment
// confirmation, payment-to-grant trigger, mandatory audit, PIN approval and worker.
// The application connects as sport_center_app (no superuser or RLS bypass).
// External OCR, blob storage, transport and original incoming accounting projection
// are stubs. Refund posting uses real PostgreSQL ledgers and production guards.
// Device ACKs and snapshots are simulated fixtures, never physical-device evidence.
// This suite refuses DEV/PROD: explicitly disposable localhost databases only.
const url = process.env.GYM_PIN_PIPELINE_PG_URL;
const suite = url ? describe : describe.skip;
if (
  url &&
  (!/^postgresql:\/\/postgres:[^@]+@127\.0\.0\.1:5544[45]\/pin700_pipeline_isolated$/.test(
    url,
  ) ||
    !/^postgresql:\/\/sport_center_app:[^@]+@127\.0\.0\.1:5544[45]\/pin700_pipeline_isolated$/.test(
      process.env.SUPABASE_DATABASE_URL_DEV || "",
    ) ||
    process.env.NODE_ENV !== "test")
)
  throw new Error("ISOLATED_PIN_PIPELINE_REQUIRED");
const pool = new pg.Pool({ connectionString: url, max: 3 });
suite(
  "PIN payment and access pipeline: real HTTP, triggers, RLS and worker",
  () => {
    let request: any;
    let browserApp: import("express").Express;
    registerWaBookingApprovalRegressionTests({ pool, request: () => request });
    registerGymIdentityEntryRegressionTests({ pool, request: () => request });
    registerPaymentSubmissionRegressionTests({ pool, request: () => request });
    registerBookingPrivacyTests({ pool, request: () => request, submitGuest: () => submit(),
      confirmPayment: (id: number) => confirm(id), setTestTime: (at: Date) => setTestTime(at) });
    let storageFailure = false;
    let scanAmount = 30000;
    let storageCalls = 0;
    const today = "2026-11-10";
    const clock = new Date("2026-11-10T01:00:00Z");
    let isolatedClock: Awaited<ReturnType<typeof installIsolatedPostgresClock>> | undefined;
    async function setTestTime(at: Date) {
      jest.setSystemTime(at);
      if (isolatedClock) await isolatedClock.set(at);
    }
    let token = "";
    let adminToken = "";
    let disabledToken = "";
    let demotedToken = "";
    const clockOptions = {
      doNotFake: [
        "nextTick",
        "performance",
        "hrtime",
        "queueMicrotask",
        "setImmediate",
        "clearImmediate",
        "setInterval",
        "clearInterval",
        "setTimeout",
        "clearTimeout",
      ] as any,
    };
    const quote = (v: unknown) => "'" + String(v).replace(/'/g, "''") + "'";
    const ident = (v: string) => '"' + v.replace(/"/g, '""') + '"';
    const dialect = new PgDialect();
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
          else if (
            typeof c.default === "boolean" ||
            typeof c.default === "number"
          )
            def = String(c.default);
          else if (typeof c.default === "object")
            def = quote(JSON.stringify(c.default)) + "::jsonb";
          else def = quote(c.default);
        }
        columns.push(
          `${ident(c.name)} ${type}${c.notNull ? " NOT NULL" : ""}${def ? " DEFAULT " + def : ""}${c.primary ? " PRIMARY KEY" : ""}${c.isUnique ? " UNIQUE" : ""}`,
        );
      }
      await pool.query(
        `CREATE TABLE ${ident(cfg.schema!)}.${ident(cfg.name)} (${columns.join(",")})`,
      );
    }
    async function ensureFixtureRole(name: string, login = false) {
      const existing = (await pool.query("SELECT rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,rolinherit FROM pg_roles WHERE rolname=$1", [name])).rows[0];
      if (existing) {
        if (existing.rolcanlogin !== login || existing.rolsuper || existing.rolbypassrls || existing.rolcreatedb || existing.rolcreaterole || existing.rolreplication || !existing.rolinherit) {
          throw new Error("ISOLATED_ROLE_ATTRIBUTES_UNSAFE:" + name);
        }
        return;
      }
      await pool.query(`CREATE ROLE ${ident(name)} ${login ? "LOGIN PASSWORD 'pipeline_local_only'" : "NOLOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT`);
    }
    beforeAll(async () => {
      const exists = await pool.query(
        "SELECT to_regnamespace('sport_center') AS existing",
      );
      if (exists.rows[0].existing)
        throw new Error("ISOLATED_CHECKOUT_DATABASE_MUST_BE_EMPTY");
      isolatedClock = await installIsolatedPostgresClock(pool, clock);
      await pool.query("CREATE SCHEMA sport_center");
      for (const t of [
        usersTable,
        settingsTable,
        paymentSettlementConfigsTable,
        facilityCompanyMappingsTable,
        facilitiesTable,
        bookingsTable,
        paymentsTable,
        paymentAllocationsTable,
        bookingHistoryTable,
        bookingCancellationsTable,
        companyInvoiceItemsTable,
        companyInvoicesTable,
        membershipPaymentsTable,
        bookingGroupsTable,
        rescheduleRequestsTable,
        usageProofsTable,
        waActionTokensTable,
        auditLogsTable,
      ])
        await makeTable(t);
      if (process.env.SC934_MANDIRI_BROWSER === "1") {
        await makeTable((await import("@workspace/db")).facilityImagesTable);
      }
      await ensureFixtureRole("anon");
      await ensureFixtureRole("authenticated");
      await ensureFixtureRole("sport_center_app", true);
      await pool.query(`CREATE TABLE public.companies(id int primary key,code text,name text,company_name text,is_active boolean);
      INSERT INTO public.companies VALUES(5,'CST','TEST MERCHANT','TEST MERCHANT',true);
      INSERT INTO sport_center.sport_settings(bank_account,app_url) VALUES('TEST-ACCOUNT','https://isolated.invalid');
      INSERT INTO sport_center.facility_company_mappings(facility_id,company_id,effective_from) VALUES(6,5,'2026-01-01');
      ALTER TABLE sport_center.payment_settlement_configs ADD COLUMN mdr_rate numeric DEFAULT 0, ADD COLUMN fixed_provider_fee numeric DEFAULT 0, ADD COLUMN fee_tax_rate numeric DEFAULT 0, ADD COLUMN rule_version text DEFAULT 'ISOLATED', ADD COLUMN calculation_method text DEFAULT 'percentage_of_gross';
      INSERT INTO sport_center.payment_settlement_configs(company_id,provider_code,bank_account_id,effective_from) VALUES(5,'mandiri_direct','TEST-ACCOUNT','2026-01-01');
      CREATE TABLE sport_center.payment_business_calendar(calendar_date date,is_business_day boolean);
      CREATE SEQUENCE sport_center.booking_order_no_seq START WITH 9000;
      CREATE TABLE sport_center.gym_x904_lan_logs(device_serial text,user_pin text,device_uid int,device_time text,event_id text,event_index int,last_seen_snapshot uuid DEFAULT '00000000-0000-4000-8000-000000000001',received_at timestamptz DEFAULT now());
      CREATE TABLE sport_center.gym_x904_lan_state(device_serial text,last_snapshot_id uuid,last_complete_at timestamptz,stored_log_count int DEFAULT 0,device_log_count int DEFAULT 0,user_count int DEFAULT 0);
      INSERT INTO sport_center.gym_x904_lan_state(device_serial,last_snapshot_id,last_complete_at) VALUES('TDBD234200545','00000000-0000-4000-8000-000000000001',now());
      CREATE TABLE sport_center.gym_x904_connector_heartbeats(device_serial text,connector_id text,last_seen timestamptz,reported_logs int,reported_users int,read_authenticated boolean);
      CREATE TABLE sport_center.gym_x904_verification_evidence(device_serial text,event_index int,user_pin text,source_event_id text,capture_source text,evidence_status text,verification_code int,raw_hex text);
      CREATE TABLE sport_center.gym_x904_raw_events(event_id text,device_serial text,user_pin text,device_time text,attendance_status int,verification_type int);
      CREATE TABLE sport_center.gym_vis_card_reservations(booking_id int,payment_id int,device_serial text,user_pin text,device_uid int,card_code text,state text,collected_at timestamptz,funds_verified_at timestamptz,funds_reference text,reserved_at timestamptz);
      CREATE TABLE sport_center.gym_x904_lan_users(device_serial text,user_pin text,device_uid int,display_name text,device_role int);
      INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','700',343,'TEST AUTO SUSPEND',0);
      CREATE TABLE sport_center.gym_x904_member_mapping(membership_id int,user_pin text,device_serial text,status text);
      CREATE TABLE sport_center.sport_memberships(id int,status text,start_date text,end_date text);
      CREATE TABLE sport_center.gym_x904_access_snapshots(snapshot_id bigserial primary key,device_serial text,observed_at timestamptz,user_count int,users jsonb);
      CREATE TABLE sport_center.x904_user_commands(command_id uuid primary key default gen_random_uuid(),device_serial text,command_type text,user_pin text,payload jsonb,requested_by bigint,idempotency_key text unique,attempts int default 0,state text default 'queued',result jsonb,created_at timestamptz default now(),completed_at timestamptz,lease_token uuid,leased_until timestamptz);
      CREATE UNIQUE INDEX one_active_command ON sport_center.x904_user_commands(device_serial,user_pin) WHERE state IN ('queued','claimed');
      ALTER TABLE sport_center.sport_payments ADD FOREIGN KEY(booking_id) REFERENCES sport_center.sport_bookings(id);
      INSERT INTO sport_center.sport_facilities(id,name,category,price_per_hour,open_time,close_time,min_duration,booking_mode,is_active) VALUES(6,'Gym / Fitness Center','Gym',30000,'06:00','23:00',1,'walk_in',true);
      INSERT INTO sport_center.users(id,name,role,account_status,registration_source) VALUES
        (301,'X904 AUTOMATION SERVICE','staff','inactive','system_x904_automation'),
        (302,'TEST OPERATOR','staff','active','test'),(303,'TEST FINANCE','finance','active','test'),
        (304,'TEST DISABLED','staff','inactive','test'),(305,'TEST DEMOTED','customer','active','test'),
        (306,'TEST BOOKING ADMIN','admin','active','test'),
        (307,'TEST FIELD BOOKING ADMIN','admin_booking','active','test');`);
      for (const file of [
        "20261031_x904_nonmember_daily_access.sql",
        "20261102_x904_nonmember_verified_activation_clock.sql",
        "20261105_x904_nonmember_2300_wib_cutoff.sql",
        "20261116_x904_gym_day_admission_clock.sql",
        "20261107_x904_review_required_not_live.sql",
        "20261106_x904_guest_pin_payment_review_guard.sql",
        "20261116_x904_verified_self_pin_auto_payment.sql",
        "20261209122440_x904_admin_vis_gate_after_verified_pin.sql",
      ]) {
        await pool.query(readFileSync("migrations/" + file, "utf8").replace(/\r\n/g, "\n"));
      }
      await pool.query(
        readFileSync(
          "sql/x904_verified_nonmember_identities.sql",
          "utf8",
        ).split("-- Preserve the three")[0],
      );
      await pool.query(`INSERT INTO sport_center.x904_verified_nonmember_identities(device_serial,user_pin,device_uid,display_name,verification_state,verified_by,verified_at) VALUES('TDBD234200545','700',343,'TEST AUTO SUSPEND','verified','isolated-fixture',now());
      GRANT USAGE ON SCHEMA sport_center,public TO sport_center_app;
      GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA sport_center TO sport_center_app;
      ALTER TABLE sport_center.gym_x904_lan_logs ENABLE ROW LEVEL SECURITY;
      CREATE POLICY x904_ci_app_read ON sport_center.gym_x904_lan_logs FOR SELECT TO sport_center_app USING(device_serial='TDBD234200545');
      ALTER TABLE sport_center.gym_x904_lan_state ENABLE ROW LEVEL SECURITY;
      CREATE POLICY x904_ci_state_read ON sport_center.gym_x904_lan_state FOR SELECT TO sport_center_app USING(device_serial='TDBD234200545');
      ALTER TABLE sport_center.gym_x904_connector_heartbeats ENABLE ROW LEVEL SECURITY;
      CREATE POLICY x904_ci_heartbeat_read ON sport_center.gym_x904_connector_heartbeats FOR SELECT TO sport_center_app USING(device_serial='TDBD234200545');
      ALTER TABLE sport_center.reschedule_requests ENABLE ROW LEVEL SECURITY;
      CREATE POLICY x904_ci_reschedule_read ON sport_center.reschedule_requests FOR SELECT TO sport_center_app USING(true);
      GRANT SELECT ON public.companies TO sport_center_app;
      GRANT USAGE,SELECT,UPDATE ON ALL SEQUENCES IN SCHEMA sport_center TO sport_center_app;
      REVOKE INSERT ON sport_center.x904_verified_nonmember_identities FROM sport_center_app;
      CREATE POLICY gym_nonmember_registry_backend_read ON sport_center.x904_verified_nonmember_identities FOR SELECT TO sport_center_app USING(true);
      CREATE POLICY x904_nonmember_app_select ON sport_center.x904_nonmember_daily_access FOR SELECT TO sport_center_app USING(device_serial='TDBD234200545');
      CREATE POLICY x904_nonmember_app_update ON sport_center.x904_nonmember_daily_access FOR UPDATE TO sport_center_app USING(device_serial='TDBD234200545') WITH CHECK(device_serial='TDBD234200545');`);
      for (const file of [
        "20261109_x904_verified_registry_for_share_rls.sql",
        "20261109_x904_public_pin_review_insert_rls.sql",
        "20261116_x904_paid_guest_pin_recovery_rls.sql",
        "20261116_x904_self_pin_insert_rls.sql",
      ])
        await pool.query(readFileSync("migrations/" + file, "utf8").replace(/\r\n/g, "\n"));
      for (const table of [
        "sport_bookings",
        "sport_payments",
        "users",
        "audit_logs",
        "booking_history",
        "booking_cancellations",
        "company_invoice_items",
        "company_invoices",
        "sport_membership_payments",
        "booking_groups",
        "wa_action_tokens",
      ]) {
        await pool.query(
          `ALTER TABLE sport_center.${table} ENABLE ROW LEVEL SECURITY; CREATE POLICY sport_center_app_backend ON sport_center.${table} FOR ALL TO sport_center_app USING(true) WITH CHECK(true)`,
        );
      }
      await pool.query(readFileSync("src/routes/__tests__/fixtures/refundAccounting.fixture.sql", "utf8"));
      for (const file of ["20261209_verified_booking_refunds.sql", "20261209_verified_booking_refunds_finality.sql", "20261209_verified_booking_refunds_ledger_rls.sql"]) {
        await pool.query(readFileSync("migrations/" + file, "utf8"));
      }
      jest.useFakeTimers(clockOptions);
      await setTestTime(clock);
      process.env.GYM_X904_NONMEMBER_ACCESS_ENABLED = "true";
      process.env.GYM_X904_MANUAL_ACCESS_ENABLED = "true";
      process.env.GYM_X904_USER_WRITE_ENABLED = "true";
      process.env.GYM_X904_AUTOMATIC_REQUESTED_BY = "301";
      process.env.GYM_X904_NONMEMBER_ONLY_PIN = "700";
      const notifications = await import("../../lib/notifications.js");
      jest.unstable_mockModule("../../lib/notifications.js", () =>
        Object.fromEntries(
          Object.entries(notifications).map(([k, v]) => [
            k,
            typeof v === "function" ? jest.fn(async () => undefined) : v,
          ]),
        ),
      );
      const ocr = await import("../../lib/paymentProofOcr.js");
      jest.unstable_mockModule("../../lib/paymentProofOcr.js", () => ({
        ...ocr,
        scanPaymentProof: jest.fn(async () => ({
          amount: scanAmount,
          name: "TEST PAYER",
          date: today,
          rawText: "ISOLATED TEST ONLY",
          paymentMethod: "QRIS",
          confidence: 1,
          signals: [],
          recipient: "TEST MERCHANT",
          engine: "isolated-stub",
          scannedAt: new Date().toISOString(),
        })),
      }));
      jest.unstable_mockModule("../../lib/paymentOcr.js", () => ({
        readPaymentProofOcr: jest.fn(async () => ({
          ocrName: null, ocrAmount: null, ocrDate: null, ocrRaw: null,
          paymentMethodDetection: { highConfidence: false, paymentMethod: null, confidence: 0, signals: [], matchedTerms: [] },
        })),
      }));
      const storage = await import("../storage.js");
      jest.unstable_mockModule("../storage.js", () => ({
        ...storage,
        uploadProofWithFallback: jest.fn(async () => {
          storageCalls++;
          if (storageFailure) throw new Error("INJECTED_BLOB_FAILURE");
          return "https://isolated.invalid/payment-proof.jpeg";
        }),
      }));
      const realtime = await import("../../lib/supabase.js");
      jest.unstable_mockModule("../../lib/supabase.js", () => ({
        ...realtime,
        broadcastAvailabilityChange: jest.fn(async () => undefined),
      }));
      // Boundary exclusions: canonical accounting startup/projection, transport and files.
      // Actual payment route, enrichment, booking update, payment->grant trigger, PIN approval and worker are NOT mocked.
      jest.unstable_mockModule("../../lib/paymentMirrorMigration.js", () => ({
        assertPaymentMirrorMigrationReady: () => undefined,
      }));
      const accounting = await import("../../lib/accounting.js");
      jest.unstable_mockModule("../../lib/accounting.js", () => ({
        ...accounting,
        postConfirmedPaymentAccounting: jest.fn(async () => undefined),
        reverseJournalEntry: jest.fn(async () => undefined),
        reversePublicAccountingEntry: jest.fn(async () => undefined),
      }));
      const tax = await import("../../lib/tax.js");
      jest.unstable_mockModule("../../lib/tax.js", () => ({
        ...tax,
        reverseTaxTransaction: jest.fn(async () => undefined),
      }));
      for (const module of [
        "../../lib/bizportalSync.js",
        "../../lib/invoiceDelivery.js",
        "../../lib/rekapPemakaian.js",
      ]) {
        const real = await import(module);
        jest.unstable_mockModule(module, () =>
          Object.fromEntries(
            Object.entries(real).map(([k, v]) => [
              k,
              typeof v === "function" ? jest.fn(async () => undefined) : v,
            ]),
          ),
        );
      }
      const { default: express } = await import("express");
      const { default: supertest } = await import("supertest");
      const { default: router } = await import("../whatsapp.js");
      const app = express();
      app.use(express.json());
      app.use((req: any, _res: any, next: any) => {
        req.log = { info: () => undefined, warn: () => undefined, error: (...details: unknown[]) => console.error("[isolated route error]", ...details) };
        next();
      });
      app.use("/api", router);
      const { default: payments } = await import("../payments.js");
      app.use("/api", payments);
      const { default: bookings } = await import("../bookings.js");
      app.use("/api", bookings);
      const { default: legacyBookings } = await import("../sportCenterBookings.js");
      app.use("/api", legacyBookings);
      const { default: bookingRefunds } = await import("../bookingRefunds.js");
      app.use("/api", bookingRefunds);
      const { default: cancellations } = await import("../cancellations.js");
      app.use("/api", cancellations);
      const { default: waBookingsAdmin } = await import("../waBookingsAdmin.js");
      app.use("/api", waBookingsAdmin);
      // Exercise the actual HTTP password-login endpoint in isolated Admin
      // Lapangan cases; the DEV read-only smoke uses signed test tokens only.
      const { default: authRoutes } = await import("../auth.js");
      app.use("/api", authRoutes);
      const { createToken } = await import("../../lib/auth.js");
      token = createToken(302, "staff");
      adminToken = createToken(303, "finance");
      disabledToken = createToken(304, "staff");
      demotedToken = createToken(305, "staff");
      if (process.env.SC934_MANDIRI_BROWSER === "1") {
        app.use("/api", (await import("../facilities.js")).default);
        app.use("/api", (await import("../settings.js")).default);
        browserApp = app;
      }
      request = supertest(app);
    }, 30000);
    afterAll(async () => {
      jest.useRealTimers();
      try { await waitForX904FastWakeIdle(); } finally {
        try { await appPool.end(); } finally {
          try {
            if (isolatedClock) {
              const proof = await isolatedClock.restore();
              console.info("ISOLATED_CLOCK_RESTORED", JSON.stringify(proof));
              if (process.env.GYM_PIN_PIPELINE_CLOCK_REPORT) writeFileSync(process.env.GYM_PIN_PIPELINE_CLOCK_REPORT,JSON.stringify(proof,null,2));
            }
          } finally { await pool.end(); }
        }
      }
    }, 30000);
    beforeEach(async () => {
      // Real post-commit worker tasks outlive the HTTP response. Do not
      // change the fixture clock or acquire TRUNCATE locks until they finish.
      await waitForX904FastWakeIdle();
      await setTestTime(clock);
      storageFailure = false;
      scanAmount = 30000;
      storageCalls = 0;
      await pool.query(
        "TRUNCATE sport_center.sport_bookings CASCADE; TRUNCATE sport_center.booking_history,sport_center.wa_action_tokens,sport_center.audit_logs,sport_center.x904_user_commands,sport_center.gym_x904_access_snapshots",
      );
      await pool.query(`TRUNCATE public.sport_refunds,public.sport_payments,public.sport_bookings,
        public.accounting_entries,public.accounting_entry_lines,public.gl_tax_lines,public.fleet_ledger_entries,
        public.bank_mutations,public.financial_periods,public.accounting_period_locks,public.financial_closings,
        sport_center.bank_mutations,sport_center.bank_journal_entries,sport_center.bank_account_balances,sport_center.bank_reconciliation_matches,
        sport_center.bank_reconciliation_closing,sport_center.accounting_period_locks,
        sport_center.accounting_journals,sport_center.accounting_journal_lines,sport_center.tax_transactions CASCADE`);
      await pool.query("TRUNCATE sport_center.gym_x904_connector_heartbeats,sport_center.booking_groups,sport_center.sport_payment_allocations");
      for (const table of [bookingCancellationsTable, companyInvoiceItemsTable, companyInvoicesTable, membershipPaymentsTable, bookingGroupsTable]) {
        const cfg = getTableConfig(table);
        await pool.query(`TRUNCATE ${ident(cfg.schema!)}.${ident(cfg.name)} CASCADE`);
      }
      await pool.query("UPDATE sport_center.gym_x904_lan_state SET last_complete_at=now(),stored_log_count=0,device_log_count=0,user_count=0");
    }, 30000);
    afterEach(async () => {
      await waitForX904FastWakeIdle();
    }, 30000);
    async function submit(attach = true, bookingDate = today, customerName = "TEST AUTO SUSPEND", machinePin = "", snapshotReady = true, customerPhone = "628111222333") {
      // The frontend only accepts booking when the inventory is freshly read.
      // Clear fixture afterward to exercise separate payment-time and worker
      // liveness gates independently (including collector interruption).
      if (snapshotReady) await snapshot(new Date(Date.now()-1000),2);
      let r = request
        .post("/api/wa/booking")
        .field("customerName", customerName)
        .field("customerPhone", customerPhone)
        .field("facilityId", "6")
        .field("bookingDate", bookingDate)
        .field("startTime", "08:00")
        .field("durationHours", "1")
        .field("publicGymGuest", "true")
        .field("paymentMethod", "qris");
      if (machinePin) r=r.field("requestedX904Pin",machinePin);
      if (attach)
        r = r.attach("proof", Buffer.from([255, 216, 255, 217]), {
          filename: "isolated.jpeg",
          contentType: "image/jpeg",
        });
      const result=await r;
      if(snapshotReady) await pool.query("TRUNCATE sport_center.gym_x904_access_snapshots");
      return result;
    }
    async function counts() {
      return (
        await pool.query(
          `SELECT (SELECT count(*)::int FROM sport_center.sport_bookings) bookings,(SELECT count(*)::int FROM sport_center.sport_payments) payments,(SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access) grants`,
        )
      ).rows[0];
    }
    const attest = {
      identityChecked: true,
      officialFundsChecked: true,
      officialBankReference: "ISOLATED-RECEIPT-700",
    };
    async function checkout() {
      const r = await submit();
      expect(r.status).toBe(201);
      return r.body.id as number;
    }
    async function payment(id: number) {
      return (
        await pool.query(
          "SELECT id,status FROM sport_center.sport_payments WHERE booking_id=$1",
          [id],
        )
      ).rows[0];
    }
    async function confirm(id: number) {
      const p = await payment(id);
      const r = await request
        .patch("/api/payments/" + p.id)
        .set("Authorization", "Bearer " + adminToken)
        .send({ status: "confirmed" });
      expect(r.status).toBe(200);
      return p.id;
    }
    async function approve(id: number, t = token) {
      return request
        .post(`/api/bookings/${id}/x904-guest-pin-approve`)
        .set("Authorization", "Bearer " + t)
        .send(attest);
    }
    async function grant(id: number) {
      return (
        await pool.query(
          "SELECT * FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",
          [id],
        )
      ).rows[0];
    }
    async function snapshot(at: Date, group: number, name = "TEST AUTO SUSPEND") {
      await pool.query(
        `INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users) VALUES('TDBD234200545',$1,1,$2)`,
        [
          at,
          JSON.stringify([
            {
              pin: "700",
              name,
              role: 0,
              group,
              enabled: true,
            },
          ]),
        ],
      );
    }
    async function commands() {
      return (
        await pool.query(
          "SELECT * FROM sport_center.x904_user_commands ORDER BY created_at,command_id",
        )
      ).rows;
    }
    const tick = async (at: Date) => { await setTestTime(at); return processX904NonmemberDailyAccess(db as any, at); };
    test("application role is not owner/superuser and registry UPDATE remains denied", async () => {
      const r = await appPool.query(
        "SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(r.rows[0]).toEqual({
        current_user: "sport_center_app",
        rolsuper: false,
        rolbypassrls: false,
      });
      await expect(
        appPool.query(
          "UPDATE sport_center.x904_verified_nonmember_identities SET display_name='FORBIDDEN' WHERE user_pin='700'",
        ),
      ).rejects.toHaveProperty("code", "42501");
    });
    test.each([
      "TEST AUTO SUSPEND AULIA",
      "TEST AUTO",
    ])("near-matching machine name %s cannot create a paid booking or silently use VIS",async enteredName=>{
      // Reproduce SC-1793's name-change timing: the user types a longer or
      // shorter name before the machine inventory has been renamed.
      const result=await submit(true,today,enteredName);
      expect(result.status).toBe(409);
      expect(String(result.body.error)).toContain("Nama mirip");
      expect(await counts()).toMatchObject({bookings:0,payments:0,grants:0});
      expect(await commands()).toHaveLength(0);
    });
    test("registered PIN absent from newest X904 snapshot cannot create a paid booking", async()=>{
      await pool.query("TRUNCATE sport_center.gym_x904_access_snapshots");
      const result=await submit(true,today,"TEST AUTO SUSPEND","700",false);
      expect(result.status).toBe(503);
      expect(result.body.error).toContain("Booking dan pembayaran belum dibuat");
      expect(await counts()).toMatchObject({bookings:0,payments:0,grants:0});
      expect(await commands()).toHaveLength(0);
    });
    test("registered PIN in stale X904 snapshot cannot create a paid booking", async()=>{
      await snapshot(new Date(clock.getTime()-6*60_000),2);
      const result=await submit(true,today,"TEST AUTO SUSPEND","700",false);
      expect(result.status).toBe(503);
      expect(await counts()).toMatchObject({bookings:0,payments:0,grants:0});
      expect(await commands()).toHaveLength(0);
    });
    test("machine-matched self PIN + canonical paid booking activates without second Admin approval",async()=>{
      const bad=await submit(true,today,"TEST AUTO SUSPEND","701");
      expect(bad.status).toBe(409);
      expect(await counts()).toMatchObject({bookings:0,payments:0,grants:0});
      const good=await submit(true,today,"TEST AUTO SUSPEND","700");
      expect(good.status).toBe(201);
      const id=Number(good.body.id);
      expect(await grant(id)).toMatchObject({user_pin:"700",device_uid:343,verification_state:"verified",access_state:"pending",payment_id:null});
      const paymentId=await confirm(id);
      expect(await grant(id)).toMatchObject({payment_id:paymentId,verification_state:"verified",access_state:"pending"});
      await snapshot(new Date(clock.getTime()-1000),2);
      await tick(clock);
      const all=await commands();
      const activate=all.filter((c:any)=>c.command_type==="ACTIVATE_USER");
      expect(activate).toHaveLength(1);
      expect(activate[0].payload).toMatchObject({expectedUid:343,source:"AUTO_NONMEMBER_GYM_12H"});
      expect((await pool.query("SELECT count(*)::int n FROM sport_center.audit_logs WHERE action='x904_guest_pin_staff_attestation' AND entity_id=$1",[id])).rows[0].n).toBe(0);
      expect(await counts()).toMatchObject({bookings:1,payments:1,grants:1});
      await tick(clock);
      expect((await commands()).filter((c:any)=>c.command_type==="ACTIVATE_USER")).toHaveLength(1);
      // Command queued != door opened: physical SDK ACK and group readback still mandatory.
    });

    test("unverified public Gym PIN cannot become live merely because funds were confirmed",async()=>{
      const result=await submit();
      expect(result.status).toBe(201);
      const id=Number(result.body.id);
      // Simulate a non-verified intermediate state on an otherwise valid public booking.
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='pending',access_state='pending' WHERE booking_id=$1",[id]);
      await confirm(id);
      expect(await grant(id)).toMatchObject({verification_state:"review_required",access_state:"review_required"});
      await snapshot(new Date(clock.getTime()-1000),2);
      await tick(clock);
      expect(await commands()).toHaveLength(0);
    });

    test("already-paid Gym guest with no grant is restored by staff without a second booking or payment",async()=>{
      const id=await checkout();
      const paid=await confirm(id);
      await pool.query("DELETE FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[id]);
      expect(await grant(id)).toBeUndefined();
      expect(await counts()).toMatchObject({bookings:1,payments:1,grants:0});
      await snapshot(new Date(clock.getTime()-1000),2);
      const anonymous=await request.post(`/api/bookings/${id}/x904-guest-pin-approve`).send(attest);
      expect(anonymous.status).toBe(401);
      const denied=await request.post(`/api/bookings/${id}/x904-guest-pin-approve`)
        .set("Authorization","Bearer "+token).send({...attest,officialFundsChecked:false});
      expect(denied.status).toBe(400);
      expect(await grant(id)).toBeUndefined();
      const approved=await approve(id);
      expect(approved.status).toBe(200);
      expect(approved.body).toMatchObject({success:true,accessState:"pending"});
      expect(await grant(id)).toMatchObject({payment_id:paid,verification_state:"verified",access_state:"pending",user_pin:"700",device_uid:343});
      expect(await counts()).toMatchObject({bookings:1,payments:1,grants:1});
      expect(await commands()).toHaveLength(0);
      const again=await approve(id);
      expect(again.status).toBe(200);
      expect(again.body.idempotent).toBe(true);
      expect((await pool.query("SELECT count(*)::int n FROM sport_center.audit_logs WHERE action='x904_guest_pin_staff_attestation' AND entity_id=$1",[id])).rows[0].n).toBe(1);
    });

    test("missing-grant recovery holds when the X904 device snapshot is stale",async()=>{
      const id=await checkout();
      await confirm(id);
      await pool.query("DELETE FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[id]);
      await snapshot(new Date(clock.getTime()-6*60_000),2);
      const result=await approve(id);
      expect(result.status).toBe(409);
      expect(result.body.code).toBe("snapshot_stale");
      expect(await grant(id)).toBeUndefined();
      expect(await counts()).toMatchObject({bookings:1,payments:1,grants:0});
      expect(await commands()).toHaveLength(0);
    });

    test("audit failure must roll back PIN authorization, not return success", async () => {
      const id = await checkout();
      await confirm(id);
      await pool.query(
        "ALTER TABLE sport_center.audit_logs ADD CONSTRAINT injected_audit_failure CHECK (action <> 'x904_guest_pin_staff_attestation')",
      );
      try {
        const r = await approve(id);
        expect(r.status).toBe(500);
        expect(await grant(id)).toMatchObject({
          verification_state: "review_required",
          access_state: "review_required",
        });
        expect(await commands()).toHaveLength(0);
      } finally {
        await pool.query(
          "ALTER TABLE sport_center.audit_logs DROP CONSTRAINT injected_audit_failure",
        );
      }
    });
    test.each(["disabled", "demoted"])(
      "%s operator token cannot authorize PIN",
      async (kind) => {
        const id = await checkout();
        await confirm(id);
        const r = await approve(
          id,
          kind === "disabled" ? disabledToken : demotedToken,
        );
        expect(r.status).toBe(401);
        expect(await grant(id)).toMatchObject({
          verification_state: "review_required",
        });
      },
    );
    test("retry after committed approval returns the same state and one audit", async () => {
      const id = await checkout();
      await confirm(id);
      expect((await approve(id)).status).toBe(200);
      const again = await approve(id);
      expect(again.status).toBe(200);
      expect(again.body.idempotent).toBe(true);
      expect(
        (
          await pool.query(
            "SELECT count(*)::int n FROM sport_center.audit_logs WHERE action='x904_guest_pin_staff_attestation' AND entity_id=$1",
            [id],
          )
        ).rows[0].n,
      ).toBe(1);
    });
    test.each(["2026-11-10T01:00:00Z", "2026-11-10T15:40:00Z"])(
      "complete pipeline from %s respects verified activation, expiry and wrong-UID rejection",
      async (start) => {
        const at = new Date(start);
        await setTestTime(at);
        const id = await checkout();
        expect(await grant(id)).toMatchObject({
          access_state: "review_required",
          payment_id: null,
        });
        await snapshot(new Date(at.getTime() - 1000), 2);
        await tick(at);
        expect(await commands()).toHaveLength(0);
        const pay = await confirm(id);
        // Confirmed full payment automatically authorizes an already verified
        // machine PIN; no second staff approval is needed.
        expect(await grant(id)).toMatchObject({
          payment_id: pay,
          access_state: "pending",
          verification_state: "verified",
        });
        await tick(at);
        await tick(at);
        const [activate] = await commands();
        expect(activate.command_type).toBe("ACTIVATE_USER");
        expect(activate.payload).toMatchObject({
          accessId: Number((await grant(id)).access_id),
          expectedUid: 343,
        });
        expect(await commands()).toHaveLength(1);
        expect((await grant(id)).access_state).not.toBe("active");
        // Hardware boundary: deliberately wrong UID must never open the application gate.
        const ackAt = new Date(at.getTime() + 10000);
        await pool.query(
          "UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
          [
            activate.command_id,
            ackAt,
            JSON.stringify({
              readBackConfirmed: true,
              deviceUid: 999,
              afterGroup: 1,
            }),
          ],
        );
        await snapshot(new Date(ackAt.getTime() + 1000), 1);
        await tick(new Date(ackAt.getTime() + 2000));
        expect((await grant(id)).access_state).not.toBe("active");
        await pool.query(
          "UPDATE sport_center.x904_user_commands SET result=$2 WHERE command_id=$1",
          [
            activate.command_id,
            JSON.stringify({
              readBackConfirmed: true,
              deviceUid: 343,
              afterGroup: 1,
            }),
          ],
        );
        await tick(new Date(ackAt.getTime() + 3000));
        expect(await grant(id)).toMatchObject({
          access_state: "active",
          activated_at: ackAt,
        });
        const expiry = new Date((await grant(id)).expires_at);
        expect(expiry.getTime()).toBe(
          Math.min(ackAt.getTime() + 12 * 3600000, Date.parse("2026-11-10T16:00:00Z")),
        );
        await snapshot(new Date(expiry.getTime() + 1000), 1);
        await tick(new Date(expiry.getTime() + 2000));
        await tick(new Date(expiry.getTime() + 2000));
        const susp = (await commands()).find(
          (c: any) => c.command_type === "SUSPEND_USER",
        );
        expect(susp).toBeDefined();
        expect(await commands()).toHaveLength(2);
        expect(susp.payload).toMatchObject({
          source: "AUTO_NONMEMBER_GYM_12H",
          accessId: Number((await grant(id)).access_id),
          expectedUid: 343,
        });
        // Even a fresh Group 2 snapshot cannot validate a suspend ACK for another UID.
        await pool.query(
          "UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
          [
            susp.command_id,
            new Date(expiry.getTime() + 3000),
            JSON.stringify({
              readBackConfirmed: true,
              deviceUid: 999,
              afterGroup: 2,
            }),
          ],
        );
        await snapshot(new Date(expiry.getTime() + 4000), 2);
        await tick(new Date(expiry.getTime() + 5000));
        expect((await grant(id)).access_state).toBe("review_required");
        expect(await commands()).toHaveLength(2);
        // Fixture-only repair of simulated device evidence; no hardware is connected.
        await pool.query(
          "UPDATE sport_center.x904_user_commands SET result=$2 WHERE command_id=$1",
          [
            susp.command_id,
            JSON.stringify({
              readBackConfirmed: true,
              deviceUid: 343,
              afterGroup: 2,
            }),
          ],
        );
        await tick(new Date(expiry.getTime() + 6000));
        expect((await grant(id)).access_state).toBe("expired");
      },
    );
    test("two concurrent staff approvals produce one authorization and one audit", async () => {
      const id = await checkout();
      await confirm(id);
      const responses = await Promise.all([approve(id), approve(id)]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      expect(responses.map((r) => r.body.idempotent).sort()).toEqual([
        false,
        true,
      ]);
      expect(
        (
          await pool.query(
            "SELECT count(*)::int n FROM sport_center.audit_logs WHERE action='x904_guest_pin_staff_attestation' AND entity_id=$1",
            [id],
          )
        ).rows[0].n,
      ).toBe(1);
      expect(await commands()).toHaveLength(0);
    });
    test.each([
      "missing_proof",
      "insufficient_amount",
      "rejected_payment",
      "missing_confirmation_time",
    ])("payment evidence %s cannot release a PIN", async (kind) => {
      const id = await checkout();
      await confirm(id);
      const pay = await payment(id);
      if (kind === "missing_proof")
        await pool.query(
          "UPDATE sport_center.sport_payments SET proof_url=NULL WHERE id=$1",
          [pay.id],
        );
      if (kind === "insufficient_amount")
        await pool.query(
          "UPDATE sport_center.sport_payments SET amount=1 WHERE id=$1",
          [pay.id],
        );
      if (kind === "rejected_payment")
        await pool.query(
          "UPDATE sport_center.sport_payments SET status='rejected' WHERE id=$1",
          [pay.id],
        );
      if (kind === "missing_confirmation_time")
        await pool.query(
          "UPDATE sport_center.sport_payments SET confirmed_at=NULL WHERE id=$1",
          [pay.id],
        );
      expect((await approve(id)).status).toBe(409);
      expect(await grant(id)).toMatchObject({
        verification_state: "review_required",
        access_state: "review_required",
        activated_at: null,
      });
      expect(await commands()).toHaveLength(0);
    });
    test("registered guest with lowercase name stores canonical name under RLS", async () => {
      const response = await submit(true, today, "test auto suspend");
      expect(response.status).toBe(201);
      expect(response.body.proofStatus).toBe("waiting_confirmation");
      const id = response.body.id;
      const saved = (await pool.query("SELECT customer_name,status FROM sport_center.sport_bookings WHERE id=$1", [id])).rows[0];
      expect(saved.customer_name).toBe("TEST AUTO SUSPEND");
      expect(saved.status).toBe("waiting_confirmation");
      const grantRow = await grant(id);
      expect(grantRow.verified_name).toBe("TEST AUTO SUSPEND");
      expect(grantRow.access_state).toBe("review_required");
      expect(grantRow.activated_at).toBeNull();
      const payment = await pool.query("SELECT status FROM sport_center.sport_payments WHERE booking_id=$1", [id]);
      expect(payment.rows).toHaveLength(1);
      expect(payment.rows[0].status).toBe("pending");
      expect(await commands()).toHaveLength(0);
    });
    test("pending receipt cannot be approved and field staff cannot confirm payment", async () => {
      const id = await checkout();
      const pay = await payment(id);
      const unauthorized = await request
        .patch("/api/payments/" + pay.id)
        .set("Authorization", "Bearer " + token)
        .send({ status: "confirmed" });
      expect(unauthorized.status).toBe(403);
      expect((await payment(id)).status).toBe("pending");
      expect((await approve(id)).status).toBe(409);
      expect((await grant(id)).activated_at).toBeNull();
      expect(await commands()).toHaveLength(0);
    });
    test("paid Gym fast wake queues one guarded activation without 60s timer wait", async () => {
      const oldFlag = process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
      try {
        const id = await checkout();
        await snapshot(new Date(clock.getTime() - 1000), 2);
        delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
        const wakeStart = performance.now();
        await confirm(id);
        // No test call to tick(): the committed payment calls the same existing
        // worker asynchronously. Never fake device ACK or grant active here.
        let queued: any[] = [];
        for (let i = 0; i < 45; i++) {
          queued = await commands();
          if (queued.length) break;
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        const wakeLatencyMs = performance.now() - wakeStart;
        console.info("ISOLATED_POSTCOMMIT_WAKE_MS", Math.round(wakeLatencyMs));
        expect(wakeLatencyMs).toBeLessThan(5000);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
          user_pin: "700", command_type: "ACTIVATE_USER", state: "queued",
          payload: { source: "AUTO_NONMEMBER_GYM_12H", expectedUid: 343 },
        });
        expect((await grant(id)).access_state).toBe("pending");
      } finally {
        if (oldFlag === undefined) delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
        else process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = oldFlag;
      }
    });
    test("verified X904 scan checks in once and existing lifecycle completes once (real PostgreSQL)", async () => {
      const {reconcileX904MissedNonmemberBookingCheckins} = await import("../../services/x904MissedCheckinReconcile.js");
      const {completeBooking} = await import("../../lib/bookingLifecycle.js");
      const id = await checkout();
      const payId = await confirm(id);
      // The existing staff attestation is mandatory; do not bypass identity review.
      expect((await approve(id)).status).toBe(200);
      const confirmedGrant = await grant(id);
      expect(confirmedGrant.payment_id).toBe(payId);
      expect(confirmedGrant.verification_state).toBe("verified");
      // Isolated fixture of a completed activation ACK; no physical device interaction.
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='active',activated_at=$2,expires_at=$3 WHERE booking_id=$1",
        [id,new Date("2026-11-10T01:00:20Z"),new Date("2026-11-10T13:00:20Z")]);
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs VALUES('TDBD234200545','700',999,'2026-11-10 08:15:00','wrong-uid')");
      process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED = "true";
      const evaluation = new Date("2026-11-10T01:16:00Z");
      try {
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        expect((await pool.query("SELECT checked_in_at FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0].checked_in_at).toBeNull();
        // SDK userSn is event sequence 101, not registered UID 343.
        await pool.query("INSERT INTO sport_center.gym_x904_lan_logs VALUES('TDBD234200545','700',101,'2026-11-10 08:15:00','valid-ordinal',100)");
        // A passive VMSC raw capture is still unverified: never use it as
        // check-in proof regardless of matching PIN and paid access.
        await pool.query("INSERT INTO sport_center.gym_x904_verification_evidence VALUES('TDBD234200545',100,'700','valid-ordinal','vmsc_automated','unverified',15,repeat('00',26)||'0f'||repeat('00',13))");
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        await pool.query("UPDATE sport_center.gym_x904_verification_evidence SET capture_source='trusted_vmsc_ingress',evidence_status='protocol_verified',raw_hex=$1 WHERE event_index=100",
          ["00".repeat(26)+"0f"+"00".repeat(4)+"ff"+"00".repeat(8)]);
        // A contradictory processed status must NOT override signed raw 255.
        // Punch 255 is legitimate "undefined" state, NOT unlock permission.
        await pool.query("INSERT INTO sport_center.gym_x904_raw_events VALUES('valid-ordinal','TDBD234200545','700','2026-11-10 08:15:00',0,15)");
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        // Once the independently signed proof and persisted raw event agree,
        // the canonical booking check-in may run exactly once.
        await pool.query("UPDATE sport_center.gym_x904_raw_events SET attendance_status=255 WHERE event_id='valid-ordinal'");
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(1);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        const check = (await pool.query("SELECT checked_in_at,status FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0];
        expect(check.status).toBe("confirmed");
        expect(check.checked_in_at).toEqual(new Date("2026-11-10T01:15:00Z"));
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=$1 AND note LIKE 'Check-in%'",[id])).rows[0].n).toBe(1);
        const finishedAt=new Date("2026-11-10T02:01:00Z");
        expect(await completeBooking(id,{userName:"isolated E2E",userRole:"system"},finishedAt)).toMatchObject({ok:true,alreadyCompleted:false});
        expect(await completeBooking(id,{userName:"isolated E2E",userRole:"system"},finishedAt)).toMatchObject({ok:true,alreadyCompleted:true});
        const done=(await pool.query("SELECT status,completed_at FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0];
        expect(done.status).toBe("completed");
        expect(done.completed_at).toEqual(finishedAt);
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=$1 AND to_status='completed'",[id])).rows[0].n).toBe(1);
      } finally {
        delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;
      }
    });
    test.each([
      {source:"admin",identity:"pin",pin:"700",uid:343},
      {source:"gym_public_guest",identity:"pin",pin:"700",uid:343},
      {source:"admin",identity:"card",pin:"78",uid:338},
      {source:"gym_public_guest",identity:"card",pin:"78",uid:338},
    ])("new paid Gym $source $identity: signed 19:10 scan after slot completes check-in exactly once without changing status", async s=>{
      const {reconcileX904MissedNonmemberBookingCheckins}=await import("../../services/x904MissedCheckinReconcile.js");
      const {checkInBooking}=await import("../../lib/bookingLifecycle.js");
      const id=await checkout();
      const paymentId=await confirm(id);
      expect((await approve(id)).status).toBe(200);
      const eventId="ci-gym-day-"+s.source+"-"+s.identity;
      const scanAt=new Date("2026-11-17T12:10:00Z");
      const evaluation=new Date("2026-11-17T12:11:00Z");
      await pool.query("UPDATE sport_center.sport_bookings SET source=$2,booking_date='2026-11-17',start_time='17:27',end_time='18:27',status='completed' WHERE id=$1",[id,s.source]);
      if(s.identity==="card"){
        await pool.query("INSERT INTO sport_center.gym_x904_lan_users VALUES ('TDBD234200545','78',338,'VIS 001',0)");
        await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET identity_type='card',identity_label='VIS001',user_pin='78',device_uid=338,verified_name='VIS 001' WHERE booking_id=$1",[id]);
        if(s.source==="gym_public_guest"){
          await pool.query("INSERT INTO sport_center.gym_vis_card_reservations(booking_id,payment_id,device_serial,user_pin,device_uid,card_code,state,collected_at) VALUES($1,$2,'TDBD234200545','78',338,'VIS001','collected','2026-11-17T11:15:00Z')",[id,paymentId]);
        }
      }
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='active',activated_at='2026-11-17T10:30:00Z',expires_at='2026-11-17T16:00:00Z' WHERE booking_id=$1",[id]);
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs VALUES('TDBD234200545',$1,101,'2026-11-17 19:10:00',$2,100)",[s.pin,eventId]);
      const raw="00".repeat(26)+"0f"+"00".repeat(4)+"ff"+"00".repeat(8);
      await pool.query("INSERT INTO sport_center.gym_x904_verification_evidence VALUES('TDBD234200545',100,$1,$2,'trusted_vmsc_ingress','protocol_verified',15,$3)",[s.pin,eventId,raw]);
      await pool.query("INSERT INTO sport_center.gym_x904_raw_events VALUES($1,'TDBD234200545',$2,'2026-11-17 19:10:00',255,15)",[eventId,s.pin]);
      const actor={userName:"X904 signed scan "+eventId,userRole:"system"};
      expect((await checkInBooking(id,actor,scanAt,{x904GymScanEventId:"forged"})).ok).toBe(false);
      expect((await checkInBooking(id,{userName:"operator",userRole:"staff"},scanAt)).ok).toBe(false);
      process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED="true";
      try{
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(1);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        const done=(await pool.query("SELECT status,checked_in_at FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0];
        expect(done.status).toBe("completed");
        expect(done.checked_in_at).toEqual(scanAt);
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=$1 AND note LIKE 'Check-in%' ",[id])).rows[0].n).toBe(1);
      } finally {delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;}
    });
    test("all six VIS preserve witnessed handover before signed booking check-in", async () => {
      const {reconcileX904MissedNonmemberBookingCheckins}=await import("../../services/x904MissedCheckinReconcile.js");
      const id=await checkout();
      const paymentId=await confirm(id);
      expect((await approve(id)).status).toBe(200);
      await pool.query("INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','78',338,'VIS 001',0)");
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET identity_type='card',identity_label='VIS001',user_pin='78',device_uid=338,verified_name='VIS 001',access_state='active',activated_at=$2,expires_at=$3 WHERE booking_id=$1",
        [id,new Date("2026-11-10T01:00:20Z"),new Date("2026-11-10T13:00:20Z")]);
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs VALUES('TDBD234200545','78',202,'2026-11-10 08:15:00','vis-signed',201)");
      await pool.query("INSERT INTO sport_center.gym_x904_verification_evidence VALUES('TDBD234200545',201,'78','vis-signed','trusted_vmsc_ingress','protocol_verified',4,$1)",
        ["00".repeat(26)+"04"+"00".repeat(4)+"ff"+"00".repeat(8)]);
      await pool.query("INSERT INTO sport_center.gym_x904_raw_events VALUES('vis-signed','TDBD234200545','78','2026-11-10 08:15:00',255,4)");
      process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED="true";
      const evaluation=new Date("2026-11-10T01:16:00Z");
      try {
        // Payment, verified card UID and signed scan alone cannot skip handover.
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        await pool.query("INSERT INTO sport_center.gym_vis_card_reservations(booking_id,payment_id,device_serial,user_pin,device_uid,card_code,state,collected_at) VALUES($1,$2,'TDBD234200545','78',338,'VIS001','collected','2026-11-10T01:16:00Z')",[id,paymentId]);
        // An earlier scan must never be attributed to a later card handover.
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        await pool.query("UPDATE sport_center.gym_vis_card_reservations SET collected_at='2026-11-10T01:10:00Z' WHERE booking_id=$1",[id]);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(1);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
        expect((await pool.query("SELECT checked_in_at FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0].checked_in_at)
          .toEqual(new Date("2026-11-10T01:15:00Z"));
      } finally {
        delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;
      }
    });
    test("future paid Gym check-in follows WhatsApp's durable LAN scan once without fake signed proof", async () => {
      const {reconcileX904MissedNonmemberBookingCheckins} = await import("../../services/x904MissedCheckinReconcile.js");
      const id=await checkout();
      await confirm(id);
      expect((await approve(id)).status).toBe(200);
      await pool.query("UPDATE sport_center.sport_bookings SET booking_date='2026-11-13',start_time='08:00',end_time='09:00' WHERE id=$1",[id]);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='active',activated_at='2026-11-13T01:00:00Z',expires_at='2026-11-13T13:00:00Z' WHERE booking_id=$1",[id]);
      await pool.query("UPDATE sport_center.gym_x904_lan_state SET last_complete_at='2026-11-13T01:15:30Z'");
      process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED="true";
      const now=new Date("2026-11-13T01:16:00Z");
      try {
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,now)).toBe(0);
        await pool.query("INSERT INTO sport_center.gym_x904_lan_logs(device_serial,user_pin,device_uid,device_time,event_id,event_index,received_at) VALUES('TDBD234200545','700',403,'2026-11-13 08:15:00',$1,401,'2026-11-13T01:15:00Z')",["e".repeat(64)]);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,now)).toBe(0);
        await pool.query("UPDATE sport_center.gym_x904_lan_logs SET device_uid=402 WHERE event_id=$1",["e".repeat(64)]);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,now)).toBe(1);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,now)).toBe(0);
        const check=(await pool.query("SELECT status,checked_in_at FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0];
        expect(check.status).toBe("confirmed");
        expect(check.checked_in_at).toEqual(new Date("2026-11-13T01:15:00Z"));
        const history=(await pool.query("SELECT changed_by_name FROM sport_center.booking_history WHERE booking_id=$1 AND note LIKE 'Check-in%' ORDER BY created_at DESC LIMIT 1",[id])).rows[0];
        expect(history.changed_by_name).toContain("LAN observed scan");
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.gym_x904_verification_evidence WHERE event_index=401")).rows[0].n).toBe(0);
      } finally {
        delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;
      }
    });
    test("old completed snapshot with current authenticated VMSC heartbeat still accepts its exact scan once", async () => {
      const {reconcileX904MissedNonmemberBookingCheckins}=await import("../../services/x904MissedCheckinReconcile.js");
      await pool.query("TRUNCATE sport_center.gym_x904_lan_logs");
      const id=await checkout();
      await confirm(id);
      expect((await approve(id)).status).toBe(200);
      await pool.query("UPDATE sport_center.sport_bookings SET booking_date='2026-11-13',start_time='08:00',end_time='11:00' WHERE id=$1",[id]);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='active',activated_at='2026-11-13T01:00:00Z',expires_at='2026-11-13T13:00:00Z' WHERE booking_id=$1",[id]);
      await pool.query("UPDATE sport_center.gym_x904_lan_state SET last_complete_at='2026-11-13T01:30:00Z',stored_log_count=1,device_log_count=1,user_count=1");
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs(device_serial,user_pin,device_uid,device_time,event_id,event_index,received_at) VALUES('TDBD234200545','700',402,'2026-11-13 08:15:00',$1,401,'2026-11-13T01:15:00Z')",["b".repeat(64)]);
      await pool.query("INSERT INTO sport_center.gym_x904_connector_heartbeats VALUES('TDBD234200545','VMSC','2026-11-13T03:15:00Z',1,1,true)");
      process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED="false";
      try {
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,new Date("2026-11-13T03:16:00Z"))).toBe(1);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db,new Date("2026-11-13T03:16:00Z"))).toBe(0);
      } finally {delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;}
    });
    test("heartbeat alone cannot bypass failed auth, mismatched inventory or stale liveness",async()=>{
      const {reconcileX904MissedNonmemberBookingCheckins}=await import("../../services/x904MissedCheckinReconcile.js");
      await pool.query("TRUNCATE sport_center.gym_x904_lan_logs");
      const id=await checkout(); await confirm(id); expect((await approve(id)).status).toBe(200);
      await pool.query("UPDATE sport_center.sport_bookings SET booking_date='2026-11-13',start_time='08:00',end_time='11:00' WHERE id=$1",[id]);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='active',activated_at='2026-11-13T01:00:00Z',expires_at='2026-11-13T13:00:00Z' WHERE booking_id=$1",[id]);
      await pool.query("UPDATE sport_center.gym_x904_lan_state SET last_complete_at='2026-11-13T01:30:00Z',stored_log_count=1,device_log_count=1,user_count=1");
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs(device_serial,user_pin,device_uid,device_time,event_id,event_index,received_at) VALUES('TDBD234200545','700',402,'2026-11-13 08:15:00',$1,401,'2026-11-13T01:15:00Z')",["c".repeat(64)]);
      await pool.query("INSERT INTO sport_center.gym_x904_connector_heartbeats VALUES('TDBD234200545','VMSC','2026-11-13T03:15:00Z',1,1,false)");
      process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED="false";
      try {
        const evaluate=()=>reconcileX904MissedNonmemberBookingCheckins(db,new Date("2026-11-13T03:16:00Z"));
        expect(await evaluate()).toBe(0);
        await pool.query("UPDATE sport_center.gym_x904_connector_heartbeats SET read_authenticated=true,reported_logs=2");
        expect(await evaluate()).toBe(0);
        await pool.query("UPDATE sport_center.gym_x904_connector_heartbeats SET reported_logs=1,last_seen='2026-11-13T03:00:00Z'");
        expect(await evaluate()).toBe(0);
        await pool.query("UPDATE sport_center.gym_x904_connector_heartbeats SET last_seen='2026-11-13T03:15:00Z'");
        await pool.query("UPDATE sport_center.gym_x904_lan_logs SET last_seen_snapshot='00000000-0000-4000-8000-000000000002' WHERE event_id=$1",["c".repeat(64)]);
        expect(await evaluate()).toBe(0);
      } finally {delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;}
    });
    test("future paid Gym session completes automatically without inventing attendance or requiring admin note",async()=>{
      const {completeBooking}=await import("../../lib/bookingLifecycle.js");
      const id=await checkout();
      await confirm(id);
      expect((await approve(id)).status).toBe(200);
      await pool.query("UPDATE sport_center.sport_bookings SET booking_date='2026-11-13',start_time='08:00',end_time='09:00' WHERE id=$1",[id]);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='expired',activated_at='2026-11-13T01:00:00Z',expires_at='2026-11-13T13:00:00Z' WHERE booking_id=$1",[id]);
      const ended=new Date("2026-11-13T02:01:00Z");
      expect(await completeBooking(id,{userName:"scheduler",userRole:"system"},ended)).toMatchObject({ok:true,alreadyCompleted:false,withoutCheckin:true});
      expect(await completeBooking(id,{userName:"scheduler",userRole:"system"},ended)).toMatchObject({ok:true,alreadyCompleted:true});
      const done=(await pool.query("SELECT status,checked_in_at,completed_at FROM sport_center.sport_bookings WHERE id=$1",[id])).rows[0];
      expect(done.status).toBe("completed");
      expect(done.checked_in_at).toBeNull();
      const note=(await pool.query("SELECT note FROM sport_center.booking_history WHERE booking_id=$1 AND to_status='completed'",[id])).rows[0].note;
      expect(note).toContain("bukan bukti kehadiran");
      expect(note).toContain("Sesi Gym mandiri");
    });
    test("stale snapshot holds activation until a fresh snapshot arrives", async () => {
      const id = await checkout();
      await confirm(id);
      expect((await approve(id)).status).toBe(200);
      await snapshot(new Date(clock.getTime() - 6 * 60000), 2);
      await tick(clock);
      expect(await commands()).toHaveLength(0);
      await snapshot(new Date(clock.getTime() - 1000), 2);
      await tick(clock);
      await tick(clock);
      expect(await commands()).toHaveLength(1);
      expect((await commands())[0].command_type).toBe("ACTIVATE_USER");
      expect((await grant(id)).access_state).toBe("pending");
    });


    // Execute the real audit query as the non-bypass application role inside
    // a PostgreSQL READ ONLY transaction. Fixtures below never contact X904.
    async function paidPendingForAudit() {
      const id = await checkout();
      const paymentId = await confirm(id);
      expect((await approve(id)).status).toBe(200);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET created_at=$1 WHERE booking_id=$2", [clock, id]);
      await pool.query(`UPDATE sport_center.audit_logs SET created_at=$1
        WHERE entity='booking' AND entity_id=$2
          AND action IN ('x904_guest_pin_staff_attestation','x904_guest_pin_payment_auto_authorized','x904_guest_pin_payment_auto_recovered')`, [clock, id]);
      return { id, paymentId, access: await grant(id) };
    }
    async function auditAt(at: Date) {
      const { auditPaidGymEntitlementConsistency } = await import("../../services/x904PaidGymConsistencyAudit.js");
      const client = await appPool.connect();
      const entries: string[] = [];
      try {
        await client.query("BEGIN READ ONLY");
        expect((await client.query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe("on");
        const store = { execute: async (query: SQL) => {
          const rendered = dialect.sqlToQuery(query);
          return client.query(rendered.sql, rendered.params);
        }};
        const count = await auditPaidGymEntitlementConsistency(store as any, at, entry => entries.push(entry));
        return { count, entries };
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }

    test("read-only watchdog detects name drift that leaves a paid grant pending without commands", async () => {
      const { id } = await paidPendingForAudit();
      // Insert negative evidence atomically: fast-wake must never observe a valid intermediate snapshot.
      await snapshot(clock, 2, "TEST RENAMED IDENTITY");
      await tick(new Date(clock.getTime() + 60_000));
      expect(await grant(id)).toMatchObject({ verification_state: "verified", access_state: "pending", activated_at: null });
      expect(await commands()).toHaveLength(0);
      const before = await counts();
      expect((await auditAt(new Date(clock.getTime() + 4 * 60_000))).count).toBe(0);
      const overdue = await auditAt(new Date(clock.getTime() + 6 * 60_000));
      expect(overdue.count).toBe(1);
      expect(overdue.entries).toHaveLength(1);
      expect(overdue.entries[0]).toContain('"issue":"PAID_PENDING_GRANT"');
      expect(overdue.entries[0]).not.toMatch(/TEST RENAMED|TEST AUTO|628111|proof|user_pin|device_uid/);
      expect(await auditAt(new Date(clock.getTime() + 7 * 60_000))).toEqual({ count: 1, entries: [] });
      expect(await counts()).toEqual(before);
      expect(await commands()).toHaveLength(0);
    });

    test.each(["queued", "claimed", "failed", "completed"])(
      "read-only watchdog includes a stalled %s command without an activated grant",
      async state => {
        const { access } = await paidPendingForAudit();
        await pool.query(`INSERT INTO sport_center.x904_user_commands
          (device_serial,command_type,user_pin,payload,requested_by,idempotency_key,state,result)
          VALUES('TDBD234200545','ACTIVATE_USER','700',$1,301,$2,$3,$4)`,
          [JSON.stringify({ source: "AUTO_NONMEMBER_GYM_12H", accessId: access.access_id }),
           "CI-AUDIT-" + access.access_id, state,
           JSON.stringify({ readBackConfirmed: false, errorCode: "GROUP_READ_FAILED" })]);
        const before = await commands();
        expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(1);
        expect(await commands()).toEqual(before);
      },
    );

    test("read-only watchdog ignores verified activation after matching ACK and fresh snapshot", async () => {
      const { id } = await paidPendingForAudit();
      await snapshot(new Date(clock.getTime() - 1000), 2);
      await tick(clock);
      const command = (await commands())[0];
      expect(command.command_type).toBe("ACTIVATE_USER");
      await pool.query(`UPDATE sport_center.x904_user_commands
        SET state='completed',completed_at=$1,result='{"readBackConfirmed":true,"deviceUid":343,"afterGroup":1}'::jsonb
        WHERE command_id=$2`, [new Date(clock.getTime() + 1000), command.command_id]);
      await snapshot(new Date(clock.getTime() + 2000), 1);
      await tick(new Date(clock.getTime() + 3000));
      expect((await grant(id)).access_state).toBe("active");
      expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(0);
    });

    test.each(["membership_id", "membership_payment_id", "source_membership_payment_id"])(
      "read-only watchdog excludes a membership payment identified by %s",
      async column => {
        const { id, paymentId } = await paidPendingForAudit();
        if (column === "source_membership_payment_id") {
          await pool.query("UPDATE sport_center.sport_payments SET source_membership_payment_id=901 WHERE id=$1", [paymentId]);
        } else {
          await pool.query(`UPDATE sport_center.sport_bookings SET ${column}=901 WHERE id=$1`, [id]);
        }
        // Membership payments never require a daily nonmember grant.
        await pool.query("DELETE FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1", [id]);
        expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(0);
      },
    );

    test("read-only watchdog preserves missing/held grant detection", async () => {
      const { id } = await paidPendingForAudit();
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='review_required' WHERE booking_id=$1", [id]);
      const held = await auditAt(new Date(clock.getTime() + 3 * 60_000));
      expect(held.count).toBe(1);
      expect(held.entries[0]).toContain("PAID_HELD_GRANT");
      await pool.query("DELETE FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1", [id]);
      const missing = await auditAt(new Date(clock.getTime() + 3 * 60_000));
      expect(missing.count).toBe(1);
      expect(missing.entries[0]).toContain("PAID_NO_GRANT");
    });

    test("read-only watchdog gives advance payments a grace period after 06:00 WIB", async () => {
      const { id, paymentId } = await paidPendingForAudit();
      await pool.query("UPDATE sport_center.sport_payments SET confirmed_at='2026-11-09T03:00:00Z' WHERE id=$1", [paymentId]);
      await pool.query(`UPDATE sport_center.x904_nonmember_daily_access
        SET created_at='2026-11-09T03:00:00Z',verification_state='verified',access_state='pending'
        WHERE booking_id=$1`, [id]);
      expect((await auditAt(new Date("2026-11-09T22:59:00Z"))).count).toBe(0);
      expect((await auditAt(new Date("2026-11-09T23:04:00Z"))).count).toBe(0);
      expect((await auditAt(new Date("2026-11-09T23:06:00Z"))).count).toBe(1);
    });

    test("read-only watchdog ignores future dates, legacy web handover, and closing time", async () => {
      const { id } = await paidPendingForAudit();
      await pool.query("UPDATE sport_center.sport_bookings SET booking_date='2026-11-11' WHERE id=$1", [id]);
      expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(0);
      await pool.query("UPDATE sport_center.sport_bookings SET booking_date=$1,source='web' WHERE id=$2", [today, id]);
      expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(0);
      await pool.query("UPDATE sport_center.sport_bookings SET source='gym_public_guest' WHERE id=$1", [id]);
      expect((await auditAt(new Date("2026-11-10T16:01:00Z"))).count).toBe(0);
    });

    test("read-only watchdog waits for a verified newly created grant before timing activation", async () => {
      const { id } = await paidPendingForAudit();
      const overdue = new Date(clock.getTime() + 6 * 60_000);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='review_required' WHERE booking_id=$1", [id]);
      expect((await auditAt(overdue)).count).toBe(0);
      await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='verified',created_at=$1 WHERE booking_id=$2", [new Date(clock.getTime() + 4 * 60_000), id]);
      expect((await auditAt(overdue)).count).toBe(0);
      expect((await auditAt(new Date(clock.getTime() + 10 * 60_000))).count).toBe(1);
    });

    test("read-only watchdog starts PIN grace after the matching staff attestation or recovery", async () => {
      const { id, access, paymentId } = await paidPendingForAudit();
      for (const action of ["x904_guest_pin_staff_attestation", "x904_guest_pin_payment_auto_authorized", "x904_guest_pin_payment_auto_recovered"]) {
        await pool.query(`DELETE FROM sport_center.audit_logs WHERE entity='booking' AND entity_id=$1
          AND action IN ('x904_guest_pin_staff_attestation','x904_guest_pin_payment_auto_authorized','x904_guest_pin_payment_auto_recovered')`, [id]);
        await pool.query(`INSERT INTO sport_center.audit_logs(action,entity,entity_id,"after",created_at)
          VALUES($1,'booking',$2,$3,$4)`, [action, id,
          JSON.stringify({ accessId: access.access_id, paymentId, accessState: "pending" }),
          new Date(clock.getTime() + 30 * 60_000)]);
        expect((await auditAt(new Date(clock.getTime() + 31 * 60_000))).count).toBe(0);
        expect((await auditAt(new Date(clock.getTime() + 36 * 60_000))).count).toBe(1);
      }
    });

    test("read-only watchdog does not reset PIN grace for unrelated or future audit records", async () => {
      const { id, access, paymentId } = await paidPendingForAudit();
      const cases = [
        { accessId: Number(access.access_id) + 1, paymentId, minutes: 30 },
        { accessId: access.access_id, paymentId: paymentId + 1, minutes: 30 },
        { accessId: access.access_id, paymentId, minutes: 60 },
      ];
      for (const row of cases) {
        await pool.query(`INSERT INTO sport_center.audit_logs(action,entity,entity_id,"after",created_at)
          VALUES('x904_guest_pin_payment_auto_recovered','booking',$1,$2,$3)`, [id,
          JSON.stringify({ accessId: row.accessId, paymentId: row.paymentId, accessState: "pending" }),
          new Date(clock.getTime() + row.minutes * 60_000)]);
      }
      expect((await auditAt(new Date(clock.getTime() + 31 * 60_000))).count).toBe(1);
    });

    test("read-only watchdog includes Admin PIN and card pending grants", async () => {
      const { id } = await paidPendingForAudit();
      await pool.query("UPDATE sport_center.sport_bookings SET source='admin' WHERE id=$1", [id]);
      expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(1);
      await pool.query(`UPDATE sport_center.x904_nonmember_daily_access
        SET identity_type='card',identity_label='VIS001',user_pin='78',device_uid=338,verified_name='VIS 001'
        WHERE booking_id=$1`, [id]);
      expect((await auditAt(new Date(clock.getTime() + 6 * 60_000))).count).toBe(1);
    });

    test("read-only watchdog includes ready public VIS without claiming handover and ignores unmatched reservations", async () => {
      const { id, paymentId } = await paidPendingForAudit();
      await pool.query("UPDATE sport_center.sport_bookings SET notes='Kartu VIS001–VIS006 menunggu pilihan' WHERE id=$1", [id]);
      await pool.query(`UPDATE sport_center.x904_nonmember_daily_access
        SET identity_type='card',identity_label='VIS001',user_pin='78',device_uid=338,verified_name='VIS 001'
        WHERE booking_id=$1`, [id]);
      const overdue = new Date(clock.getTime() + 6 * 60_000);
      expect((await auditAt(overdue)).count).toBe(0);
      await pool.query(`INSERT INTO sport_center.gym_vis_card_reservations
        (booking_id,payment_id,device_serial,user_pin,device_uid,card_code,state,collected_at,funds_verified_at,reserved_at)
        VALUES($1,$2,'TDBD234200545','90',338,'VIS001','reserved',NULL,$3,$3)`, [id, paymentId, clock]);
      expect((await auditAt(overdue)).count).toBe(0);
      await pool.query("UPDATE sport_center.gym_vis_card_reservations SET user_pin='78' WHERE booking_id=$1", [id]);
      const before = (await pool.query("SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1", [id])).rows;
      expect((await auditAt(overdue)).count).toBe(1);
      expect((await pool.query("SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1", [id])).rows).toEqual(before);
      expect(before[0]).toMatchObject({ state: "reserved", collected_at: null });
      await pool.query("UPDATE sport_center.gym_vis_card_reservations SET reserved_at=$1 WHERE booking_id=$2", [new Date(clock.getTime() + 4 * 60_000), id]);
      expect((await auditAt(overdue)).count).toBe(0);
      await pool.query("UPDATE sport_center.gym_vis_card_reservations SET state='collected',collected_at=$1 WHERE booking_id=$2", [new Date(clock.getTime() + 5 * 60_000), id]);
      expect((await auditAt(new Date(clock.getTime() + 11 * 60_000))).count).toBe(1);
    });


    describe("four entry points use the complete real booking/payment/access lifecycle", () => {
      type MatrixIdentity = { source: "admin" | "gym_public_guest"; identity: "pin" | "card"; pin: string; uid: number; name: string };
      const variants: MatrixIdentity[] = [
        { source: "admin", identity: "pin", pin: "700", uid: 343, name: "TEST AUTO SUSPEND" },
        { source: "admin", identity: "card", pin: "78", uid: 338, name: "VIS 001" },
        { source: "gym_public_guest", identity: "pin", pin: "700", uid: 343, name: "TEST AUTO SUSPEND" },
        { source: "gym_public_guest", identity: "card", pin: "78", uid: 338, name: "VIS 001" },
      ];
      let matrixDay = "";
      let matrixStart: Date;
      let oldOnlyPin: string | undefined;
      let oldFastWake: string | undefined;
      let oldCheckin: string | undefined;
      let previousTokens: { staff: string; finance: string };
      let matrixAdminToken = "";
      beforeAll(async () => {
        await waitForX904FastWakeIdle();
        // Previous focused tests intentionally use permissive/inconsistent VIS
        // fixtures. These new full-route cases use the actual existing schema,
        // constraints and application-role RLS instead of weakening those cases.
        // Canonical VIS SQL also reads this existing bank-reference column,
        // which the abbreviated Drizzle checkout fixture does not declare.
        await pool.query("ALTER TABLE sport_center.sport_payments ADD COLUMN reference_number text");
        await pool.query("ALTER TABLE sport_center.x904_nonmember_daily_access ADD COLUMN visitor_name text");
        await pool.query("ALTER TABLE sport_center.gym_vis_card_reservations RENAME TO gym_vis_card_reservations_focused_fixture");
        await pool.query(readFileSync("migrations/20261106_gym_vis_card_reservations.sql", "utf8"));
        // Install the historical baseline before its later additive PIN policies;
        // keep the baseline's exact policy-hash guard intact.
        for (const name of ["x904_nonmember_app_public_pin_review_insert", "x904_nonmember_app_paid_guest_pin_recovery_insert", "x904_nonmember_app_self_pin_insert"]) {
          await pool.query(`DROP POLICY ${ident(name)} ON sport_center.x904_nonmember_daily_access`);
        }
        await pool.query(readFileSync("migrations/20261107_gym_vis_app_role_rls.sql", "utf8"));
        // Only the disposable localhost fixture receives this test password.
        // This exercises production auth/login code without impersonating any
        // real DEV or PROD administrator.
        const { hashPassword } = await import("../../lib/auth.js");
        await pool.query("UPDATE sport_center.users SET email=$1,password_hash=$2 WHERE id=307", [
          "field-admin@isolated.invalid", await hashPassword("IsolatedFieldAdmin-905-Only"),
        ]);
        for (const file of ["20261109_x904_public_pin_review_insert_rls.sql", "20261116_x904_paid_guest_pin_recovery_rls.sql", "20261116_x904_self_pin_insert_rls.sql", "20261110_admin_booking_vis_initial_pending_rls.sql", "20261110_admin_vis_physical_handover_return_rls.sql", "20261110_admin_vis_rls_match_outer_booking.sql"]) {
          await pool.query(readFileSync("migrations/" + file, "utf8").replace(/\r\n/g, "\n"));
        }
        // Use a deterministic day after the signed reserved-card rollout.
        // Application time and the isolated SQL clock advance together.
        matrixDay = process.env.SC934_MANDIRI_BROWSER === "1"
          ? new Date(jest.getRealSystemTime() + 7 * 3600000).toISOString().slice(0,10) : "2026-11-20";
        matrixStart = new Date(matrixDay + "T08:00:00+07:00");
        oldOnlyPin = process.env.GYM_X904_NONMEMBER_ONLY_PIN;
        oldFastWake = process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
        oldCheckin = process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;
        previousTokens = { staff: token, finance: adminToken };
      });
      beforeEach(async () => {
        matrixStart = new Date(matrixDay + "T08:00:00+07:00");
        await setTestTime(matrixStart);
        const { createToken } = await import("../../lib/auth.js");
        token = createToken(302, "staff");
        adminToken = createToken(303, "finance");
        matrixAdminToken = createToken(306, "admin");
        delete process.env.GYM_X904_NONMEMBER_ONLY_PIN;
        process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = "false";
        process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED = "true";
        await pool.query(`TRUNCATE sport_center.gym_x904_lan_logs,
          sport_center.gym_x904_verification_evidence,sport_center.gym_x904_raw_events,
          sport_center.gym_x904_lan_users;
          INSERT INTO sport_center.gym_x904_lan_users VALUES
            ('TDBD234200545','700',343,'TEST AUTO SUSPEND',0),
            ('TDBD234200545','78',338,'VIS 001',0)`);
        await matrixSnapshot(new Date(matrixStart.getTime() - 1000));
      });
      afterEach(async () => {
        await waitForX904FastWakeIdle();
        if (previousTokens) { token = previousTokens.staff; adminToken = previousTokens.finance; }
        for (const [key, value] of [
          ["GYM_X904_NONMEMBER_ONLY_PIN", oldOnlyPin],
          ["GYM_X904_PAID_GYM_FAST_WAKE_ENABLED", oldFastWake],
          ["GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED", oldCheckin],
        ] as const) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
      }, 30000);
      afterAll(async () => {
        await waitForX904FastWakeIdle();
        await pool.query("DROP TABLE sport_center.gym_vis_card_reservations");
        await pool.query("ALTER TABLE sport_center.gym_vis_card_reservations_focused_fixture RENAME TO gym_vis_card_reservations");
      }, 30000);
      async function matrixSnapshot(at: Date, activePin = "", group = 2, nameOverride?: string) {
        const { rows } = await pool.query("SELECT user_pin,display_name,device_role FROM sport_center.gym_x904_lan_users ORDER BY user_pin");
        const users = rows.map(row => ({
          pin: String(row.user_pin), name: String(row.user_pin) === activePin && nameOverride ? nameOverride : row.display_name,
          role: Number(row.device_role), group: String(row.user_pin) === activePin ? group : 2, enabled: true,
        }));
        await pool.query("INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users) VALUES('TDBD234200545',$1,$2,$3)", [at, users.length, JSON.stringify(users)]);
      }
      async function currentHandoverReview(id: number) {
        const review=(await pool.query("SELECT identity_label,xmin::text AS revision FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[id])).rows[0];
        expect(review).toBeDefined();
        return {identityChecked:true,physicalCardHandedOver:true,expectedCardCode:String(review.identity_label),expectedGrantRevision:String(review.revision)};
      }
      async function matrixBooking(id: number) {
        return (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [id])).rows[0];
      }
      async function matrixConfirm(id: number) {
        const p = await payment(id);
        const response = await request.patch("/api/payments/" + p.id)
          .set("Authorization", "Bearer " + adminToken).send({ status: "confirmed" });
        expect({ status: response.status, error: response.body.error }).toEqual({ status: 200, error: undefined });
        return response;
      }
      async function matrixReadAccess(id: number) {
        const before = await counts();
        const beforeCommands = await commands();
        const response = await request.get(`/api/bookings/${id}/x904-paid-access`)
          .set("Authorization", "Bearer " + adminToken);
        expect({ status: response.status, error: response.body.error }).toEqual({ status: 200, error: undefined });
        expect(await counts()).toEqual(before);
        expect(await commands()).toEqual(beforeCommands);
        return response.body;
      }
      async function matrixCheckout(s: MatrixIdentity, confirmPayment = true, oneStep = false) {
        let response: any;
        if (s.source === "admin") {
          response = await request.post("/api/bookings").set("Authorization", "Bearer " + matrixAdminToken).send({
            customerName: s.identity === "pin" ? s.name : "MATRIX ADMIN VIS GUEST",
            customerPhone: "628111222333", customerId: null, facilityId: 6,
            bookingDate: matrixDay, startTime: "08:00", durationHours: 1, numberOfPeople: 1,
            source: "admin", payerType: "personal", adminPaymentChoice: oneStep ? "paid" : "unpaid",
            x904IdentityType: s.identity, x904IdentityValue: s.identity === "pin" ? s.pin : "VIS001",
            ...(s.identity === "card" ? { x904VisitorName: "MATRIX ADMIN VIS GUEST" } : {}),
          });
          expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
          const uploaded = await request.post("/api/payments").set("Authorization", "Bearer " + (oneStep ? matrixAdminToken : adminToken)).send({
            ...(oneStep ? { confirmAdminGymPayment: true } : {}),
            bookingId: response.body.id, amount: 30000, proofUrl: "https://isolated.invalid/payment-proof.jpeg",
            paymentMethod: "QRIS", paymentProvider: "mandiri_direct",
          });
          if (oneStep) {
            expect([200, 201]).toContain(uploaded.status);
            if (uploaded.body.status === "confirmed") {
              expect(uploaded.status).toBe(200);
              return Number(response.body.id);
            }
            expect(uploaded.status).toBe(201);
          } else expect({ status: uploaded.status, error: uploaded.body.error }).toEqual({ status: 201, error: undefined });
        } else {
          response = await submit(true, matrixDay,
            s.identity === "pin" ? s.name : "MATRIX PUBLIC VIS GUEST",
            s.identity === "pin" ? s.pin : "", false);
          expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
        }
        const id = Number(response.body.id);
        expect(await matrixBooking(id)).toMatchObject({ source: s.source, booking_date: matrixDay });
        await tick(matrixStart);
        expect(await commands()).toHaveLength(0); // Receipt/OCR is not confirmed money.
        if (confirmPayment) await matrixConfirm(id);
        return id;
      }
      async function matrixHandover(id: number) {
        expect(await grant(id)).toMatchObject({verification_state:"pending",access_state:"pending",activated_at:null});
        await tick(matrixStart);
        expect(await commands()).toHaveLength(0);
        const url="/api/bookings/"+id+"/x904-admin-card-handover";
        expect((await request.post(url).send({identityChecked:true,physicalCardHandedOver:true})).status).toBe(401);
        expect((await request.post(url).set("Authorization","Bearer "+matrixAdminToken).send({identityChecked:true})).status).toBe(400);
        const review=(await pool.query("SELECT identity_label,xmin::text AS revision FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[id])).rows[0];
        const handover={identityChecked:true,physicalCardHandedOver:true,expectedCardCode:String(review.identity_label),expectedGrantRevision:String(review.revision)};
        expect((await request.post(url).set("Authorization","Bearer "+matrixAdminToken).send({identityChecked:true,physicalCardHandedOver:true})).status).toBe(400);
        const result=await request.post(url).set("Authorization","Bearer "+matrixAdminToken).send(handover);
        expect({status:result.status,error:result.body.error,code:result.body.code}).toEqual({status:200,error:undefined,code:undefined});
        expect(await commands()).toHaveLength(0);
        expect((await pool.query("SELECT state,collected_at FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows[0]).toMatchObject({state:"collected",collected_at:expect.any(Date)});
        expect((await request.post(url).set("Authorization","Bearer "+matrixAdminToken).send(handover)).status).toBe(409);
        expect(await counts()).toEqual({bookings:1,payments:1,grants:1});
      }
      async function matrixLifecycle(id: number, s: MatrixIdentity, replayConfirmation = false, signedReservedCard = false,
        observe?: (step: "active" | "collected" | "checkin") => Promise<void>) {
        if(s.source === "admin" && s.identity === "card") await matrixHandover(id);
        const pay = await payment(id);
        const original = await grant(id);
        expect(original).toMatchObject({
          identity_type: s.identity, user_pin: s.pin, device_uid: s.uid,
          verified_name: s.name, payment_id: pay.id, verification_state: "verified", access_state: "pending",
        });
        expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 1 });
        expect(await matrixReadAccess(id)).toMatchObject({ paymentConfirmed: true, gymAccess: { state: "pending", action: "wait" } });
        if (replayConfirmation) {
          for (let i = 0; i < 2; i++) {
            const replay = await matrixConfirm(id);
            expect(replay.body.gymAccess).toMatchObject({ state: "pending", action: "wait" });
            expect(replay.body.visCard?.state).not.toBe("needs_review");
            expect((await grant(id)).access_id).toBe(original.access_id);
          }
        }
        await matrixSnapshot(new Date(matrixStart.getTime() + 1000));
        await tick(new Date(matrixStart.getTime() + 2000));
        await tick(new Date(matrixStart.getTime() + 2000));
        const [activate] = await commands();
        expect(await commands()).toHaveLength(1);
        expect(activate).toMatchObject({ user_pin: s.pin, command_type: "ACTIVATE_USER", state: "queued" });
        expect(activate.payload).toMatchObject({ accessId: Number(original.access_id), expectedUid: s.uid });
        expect((await grant(id)).access_state).toBe("pending");
        const ackAt = new Date(matrixStart.getTime() + 10_000);
        // External device boundary only: emulate its completed ACK and later
        // full snapshot; never set access_state/activated_at in test SQL.
        await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
          [activate.command_id, ackAt, JSON.stringify({ readBackConfirmed: true, deviceUid: replayConfirmation ? 999 : s.uid, afterGroup: 1 })]);
        await tick(new Date(ackAt.getTime() + 1000));
        expect((await grant(id)).access_state).not.toBe("active");
        await matrixSnapshot(new Date(ackAt.getTime() + 2000), s.pin, 1);
        await tick(new Date(ackAt.getTime() + 3000));
        if (replayConfirmation) {
          expect((await grant(id)).access_state).not.toBe("active");
          expect(await commands()).toHaveLength(1);
          // Repair only the simulated device ACK, never the application grant.
          await pool.query("UPDATE sport_center.x904_user_commands SET result=$2 WHERE command_id=$1",
            [activate.command_id, JSON.stringify({ readBackConfirmed: true, deviceUid: s.uid, afterGroup: 1 })]);
          await tick(new Date(ackAt.getTime() + 4000));
        }
        await setTestTime(new Date(ackAt.getTime() + 5000));
        expect(await grant(id)).toMatchObject({ access_state: "active", activated_at: ackAt });
        expect(await matrixReadAccess(id)).toMatchObject({ paymentConfirmed: true, gymAccess: { state: "active", action: "none" } });
        if (replayConfirmation) {
          for (let i = 0; i < 2; i++) {
            const replay = await matrixConfirm(id);
            expect(replay.body.gymAccess).toMatchObject({ state: "active", action: "none" });
            expect(replay.body.visCard?.state).not.toBe("needs_review");
          }
        }
        await observe?.("active");
        if (s.source === "gym_public_guest" && s.identity === "card") {
          const reservation = (await pool.query("SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1", [id])).rows[0];
          expect(reservation).toMatchObject({ state: "reserved", collected_at: null, payment_id: pay.id, user_pin: s.pin });
          if (!signedReservedCard) {
            const booked = await matrixBooking(id);
            const handover = await request.post(`/api/admin/wa-bookings/${booked.order_number}/collect-vis`)
              .set("Authorization", "Bearer " + matrixAdminToken).send({ physicalCardHandedOver: true });
            expect({ status: handover.status, error: handover.body.error }).toEqual({ status: 200, error: undefined });
            expect(handover.body).toMatchObject({ state: "collected", cardCode: "VIS001" });
            await observe?.("collected");
          }
        }
        if(s.source === "admin" && s.identity === "card") {
          const path="/api/bookings/"+id+"/x904-admin-card-return";
          expect((await request.post(path).set("Authorization","Bearer "+matrixAdminToken).send({})).status).toBe(400);
          expect((await request.post(path).set("Authorization","Bearer "+matrixAdminToken).send({physicalCardReturned:true})).status).toBe(409);
        }
        const { completeBooking } = await import("../../lib/bookingLifecycle.js");
        let completedAt = new Date(matrixDay + "T09:01:00+07:00");
        // The existing Admin Gym route stores openTime plus one hour;
        // public checkout stores its requested 08:00–09:00 display slot.
        expect((await matrixBooking(id)).end_time).toBe(s.source === "admin" ? "07:00" : "09:00");
        await setTestTime(completedAt);
        const earlyCompletion = await completeBooking(id, { userName: "isolated scheduler", userRole: "system" }, completedAt);
        if (s.source === "admin") {
          // The existing automatic close without attendance is public-Gym only.
          // Admin keeps its confirmed state until a real scan (or an explicit
          // reason); do not fabricate attendance or relax that policy here.
          expect(earlyCompletion).toEqual({ ok: false, reason: "Booking belum check-in. Gunakan Selesaikan tanpa check-in dengan alasan minimal 12 karakter." });
          expect(await matrixBooking(id)).toMatchObject({ status: "confirmed", checked_in_at: null, completed_at: null });
        } else {
          expect(earlyCompletion).toMatchObject({ ok: true, alreadyCompleted: false, withoutCheckin: true });
          expect(await completeBooking(id, { userName: "isolated scheduler", userRole: "system" }, completedAt))
            .toMatchObject({ ok: true, alreadyCompleted: true });
        }
        const { reconcileX904MissedNonmemberBookingCheckins } = await import("../../services/x904MissedCheckinReconcile.js");
        const scanAt = new Date(matrixDay + "T19:10:00+07:00");
        const evaluation = new Date(scanAt.getTime() + 60_000);
        await setTestTime(evaluation);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db, evaluation)).toBe(0);
        if (signedReservedCard) {
          // A real-shaped LAN observation alone is not proof of a reserved
          // visitor card. It cannot bypass the staff handover or signed scan.
          await pool.query("INSERT INTO sport_center.gym_x904_lan_logs(device_serial,user_pin,device_uid,device_time,event_id,event_index,received_at) VALUES('TDBD234200545',$1,700,$2,$3,699,$4)",
            [s.pin,matrixDay + " 19:08:00","f".repeat(64),evaluation]);
          expect(await reconcileX904MissedNonmemberBookingCheckins(db,evaluation)).toBe(0);
          expect((await matrixBooking(id)).checked_in_at).toBeNull();
        }
        const eventIndex = 700;
        const eventId = "full-route-" + s.source + "-" + s.identity + "-" + id;
        const deviceTime = matrixDay + " 19:10:00";
        const raw = Buffer.alloc(40); raw.writeUInt16LE(eventIndex + 1, 0); raw.write(s.pin, 2, "ascii");
        raw[26] = 15; raw[31] = 255;
        await pool.query("INSERT INTO sport_center.gym_x904_lan_logs(device_serial,user_pin,device_uid,device_time,event_id,event_index,received_at) VALUES('TDBD234200545',$1,$2,$3,$4,$5,$6)",
          [s.pin, eventIndex + 1, deviceTime, eventId, eventIndex, evaluation]);
        await pool.query("INSERT INTO sport_center.gym_x904_verification_evidence(device_serial,event_index,user_pin,source_event_id,capture_source,evidence_status,verification_code,raw_hex) VALUES('TDBD234200545',$1,$2,$3,'trusted_vmsc_ingress','protocol_verified',15,$4)",
          [eventIndex, s.pin, eventId, raw.toString("hex")]);
        await pool.query("INSERT INTO sport_center.gym_x904_raw_events VALUES($1,'TDBD234200545',$2,$3,255,15)", [eventId, s.pin, deviceTime]);
        if (signedReservedCard) {
          // Both explicit check-in switches OFF must reject even a valid signed
          // card scan. Restore the default LAN switch before the success path.
          process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED = "false";
          expect(await reconcileX904MissedNonmemberBookingCheckins(db, evaluation)).toBe(0);
          delete process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED;
        }
        expect(await reconcileX904MissedNonmemberBookingCheckins(db, evaluation)).toBe(1);
        expect(await reconcileX904MissedNonmemberBookingCheckins(db, evaluation)).toBe(0);
        expect(await matrixBooking(id)).toMatchObject({ source: s.source, status: s.source === "admin" ? "confirmed" : "completed", checked_in_at: scanAt, completed_at: s.source === "admin" ? null : completedAt });
        if (s.source === "admin") {
          completedAt = evaluation;
          expect(await completeBooking(id, { userName: "isolated scheduler", userRole: "system" }, completedAt))
            .toMatchObject({ ok: true, alreadyCompleted: false, withoutCheckin: false });
          expect(await completeBooking(id, { userName: "isolated scheduler", userRole: "system" }, completedAt))
            .toMatchObject({ ok: true, alreadyCompleted: true });
        }
        expect(await matrixBooking(id)).toMatchObject({ source: s.source, status: "completed", checked_in_at: scanAt, completed_at: completedAt });
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=$1 AND note LIKE 'Check-in%'", [id])).rows[0].n).toBe(1);
        expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=$1 AND to_status='completed' AND note NOT LIKE 'Check-in%'", [id])).rows[0].n).toBe(1);
        await observe?.("checkin");
        const expiry = new Date(Math.min(ackAt.getTime() + 12 * 3600000, Date.parse(matrixDay + "T23:00:00+07:00")));
        expect(new Date((await grant(id)).expires_at)).toEqual(expiry);
        await matrixSnapshot(new Date(expiry.getTime() + 1000), s.pin, 1);
        await tick(new Date(expiry.getTime() + 2000));
        await tick(new Date(expiry.getTime() + 2000));
        const all = await commands();
        expect(all).toHaveLength(2);
        const suspend = all.find((command: any) => command.command_type === "SUSPEND_USER");
        expect(suspend).toBeDefined();
        expect(suspend.payload).toMatchObject({ accessId: Number(original.access_id), expectedUid: s.uid });
        await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
          [suspend.command_id, new Date(expiry.getTime() + 3000), JSON.stringify({ readBackConfirmed: true, deviceUid: s.uid, afterGroup: 2 })]);
        await matrixSnapshot(new Date(expiry.getTime() + 4000), s.pin, 2);
        await tick(new Date(expiry.getTime() + 5000));
        await tick(new Date(expiry.getTime() + 6000));
        expect(await grant(id)).toMatchObject({ access_id: original.access_id, access_state: "expired", payment_id: pay.id, identity_type: s.identity, user_pin: s.pin, device_uid: s.uid });
        expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 1 });
        expect(await commands()).toHaveLength(2);
        await setTestTime(new Date(expiry.getTime() + 6000));
        expect(await matrixReadAccess(id)).toMatchObject({ paymentConfirmed: true, gymAccess: { state: "expired", action: "none" } });
        if(s.source === "admin" && s.identity === "card") {
          const path="/api/bookings/"+id+"/x904-admin-card-return";
          await pool.query("UPDATE sport_center.x904_user_commands SET result=$2 WHERE command_id=$1",[suspend.command_id,JSON.stringify({readBackConfirmed:true,deviceUid:999,afterGroup:2})]);
          expect((await request.post(path).set("Authorization","Bearer "+matrixAdminToken).send({physicalCardReturned:true})).status).toBe(409);
          expect((await pool.query("SELECT state FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows[0].state).toBe("collected");
          await pool.query("UPDATE sport_center.x904_user_commands SET result=$2 WHERE command_id=$1",[suspend.command_id,JSON.stringify({readBackConfirmed:true,deviceUid:s.uid,afterGroup:2})]);
          const returned=await request.post(path).set("Authorization","Bearer "+matrixAdminToken).send({physicalCardReturned:true});
          expect({status:returned.status,error:returned.body.error,code:returned.body.code}).toEqual({status:200,error:undefined,code:undefined});
          expect((await pool.query("SELECT state,returned_at FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows[0]).toMatchObject({state:"returned",returned_at:expect.any(Date)});
          expect((await request.post(path).set("Authorization","Bearer "+matrixAdminToken).send({physicalCardReturned:true})).status).toBe(200);
          expect(await counts()).toEqual({bookings:1,payments:1,grants:1});
          expect(await commands()).toHaveLength(2);
        }
      }


      // Opt-in only, on the same disposable SQL fixture as the HTTP matrix.
      if (process.env.SC934_MANDIRI_BROWSER === "1") {
        // Use the same Finance decision endpoints as the application. Each case
        // has an empty isolated fixture, even when the same PIN/card is used.
        const flows = [
          ...variants.slice(0, 2).map(s => ({ s, actor: "Admin" })),
          ...variants.slice(0, 2).map(s => ({ s, actor: "AdminLapangan" })),
          ...variants.slice(2).map(s => ({ s, actor: "Mandiri" })),
        ];
        async function setActor(actor: string) {
          if (actor !== "AdminLapangan") return;
          const login = await request.post("/api/auth/login").send({
            email: "field-admin@isolated.invalid", password: "IsolatedFieldAdmin-905-Only",
          });
          expect(login.status).toBe(200);
          expect(login.body.user).toMatchObject({ id: 307, role: "admin_booking" });
          matrixAdminToken = login.body.token;
        }
        const tryCancel = (id: number) => request.patch("/api/bookings/" + id)
          .set("Authorization", "Bearer " + adminToken)
          .send({ status: "cancelled", adminNotes: "SC934 ISOLATED CANCELLATION TEST" });
        test("SC934 guard cancellation rollback restores the rejected PIN hold", async () => {
          const s = variants[2];
          const id = await matrixCheckout(s, false);
          const receipt = await payment(id);
          const rejected = await request.patch("/api/payments/" + receipt.id)
            .set("Authorization", "Bearer " + adminToken)
            .send({status: "rejected", notes: "SC934 ROLLBACK RECEIPT"});
          expect(rejected.status).toBe(200);
          const before = await matrixCancellationState(id);
          expect(before.grants[0].access_state).toBe("pending");
          await pool.query("ALTER TABLE sport_center.booking_cancellations ADD CONSTRAINT sc934_injected_failure CHECK (reason <> 'SC934 ISOLATED CANCELLATION TEST') NOT VALID");
          try {
            expect((await tryCancel(id)).status).toBe(500);
            expect(await matrixCancellationState(id)).toEqual(before);
            expect(await commands()).toHaveLength(0);
          } finally {
            await pool.query("ALTER TABLE sport_center.booking_cancellations DROP CONSTRAINT sc934_injected_failure");
          }
          console.log("SC934 ROLLBACK_PASS");
        });
        test("SC934 guard rejected public PIN with existing command evidence stays held", async () => {
          const s = variants[2];
          const id = await matrixCheckout(s, false);
          const receipt = await payment(id);
          const rejected = await request.patch("/api/payments/" + receipt.id)
            .set("Authorization", "Bearer " + adminToken)
            .send({status: "rejected", notes: "SC934 HISTORY RECEIPT"});
          expect(rejected.status).toBe(200);
          const before = await grant(id);
          // Only test evidence in this disposable SQL cluster, no connected service.
          await pool.query("INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key,state) VALUES($1,'ACTIVATE_USER',$2,$3,301,$4,'completed')",
            [before.device_serial, s.pin, JSON.stringify({accessId:Number(before.access_id)}), "SC934-EXISTING-HISTORY"]);
          const previous = await commands();
          expect((await tryCancel(id)).status).toBe(200);
          expect(await grant(id)).toEqual(before);
          expect(await commands()).toEqual(previous);
          console.log("SC934 KEEP_HISTORY_PASS");
        });
        for (const { s, actor } of flows) {
          const label = actor + " " + (s.identity === "pin" ? "PIN" : "VIS");
          test("SC934 cancel " + label, async () => {
            await setActor(actor);
            const id = await matrixCheckout(s, false, actor === "AdminLapangan");
            const receipt = await payment(id);
            expect(receipt.status).toBe("pending");
            if (actor === "Admin" || actor === "AdminLapangan") {
              // Upload returns before its real asynchronous OCR write commits.
              // Establish the complete receipt baseline before testing that
              // cancellation itself cannot mutate any booking/payment data.
              let ocrCommitted = false;
              for (let attempt = 0; attempt < 100; attempt++) {
                const row = (await pool.query("SELECT ocr_data FROM sport_center.sport_payments WHERE id=$1", [receipt.id])).rows[0];
                if (row?.ocr_data?.paymentMethodDetection?.source === "ocr") {
                  ocrCommitted = true;
                  break;
                }
                await new Promise(resolve => setTimeout(resolve, 50));
              }
              expect(ocrCommitted).toBe(true);
              expect((await payment(id)).status).toBe("pending");
            }
            const before = await matrixCancellationState(id);
            const pending = await tryCancel(id);
            expect([pending.status, pending.body.code]).toEqual([409, "BOOKING_PAYMENT_PENDING"]);
            expect(await matrixCancellationState(id)).toEqual(before);
            const rejected = await request.patch("/api/payments/" + receipt.id)
              .set("Authorization", "Bearer " + adminToken)
              .send({ status: "rejected", notes: "SC934 SYNTHETIC RECEIPT REJECTED" });
            expect(rejected.status).toBe(200);
            const afterReject = await matrixCancellationState(id);
            expect(afterReject.payments).toEqual([expect.objectContaining({status:"rejected"})]);
            expect((await tryCancel(id)).status).toBe(200);
            await tick(new Date(matrixStart.getTime() + 2000));
            const after = await matrixCancellationState(id);
            expect(after.booking.status).toBe("cancelled");
            expect(after.payments).toEqual(afterReject.payments);
            expect(after.cancellations).toEqual([expect.objectContaining({refund_status:"none"})]);
            expect(Number(after.cancellations[0].refund_amount)).toBe(0);
            expect(after.commands).toHaveLength(0);
            if (actor === "Mandiri" && s.identity === "pin") {
              const retry = await submit(true, matrixDay, s.name, s.pin, false);
              console.log("SC934 Mandiri PIN cancelled, previous=" + after.grants[0]?.access_state +
                ", new checkout HTTP=" + retry.status);
              expect(retry.status).toBe(201);
              expect(retry.body.id).not.toBe(id);
              expect((await payment(retry.body.id)).status).toBe("pending");
              expect((await matrixCancellationState(id)).payments).toEqual(afterReject.payments);
              expect(await commands()).toHaveLength(0);
            }
            for (const g of after.grants) {
              expect(g.activated_at).toBeNull();
              expect(g.access_state).toBe("expired");
            }
            console.log("SC934 " + label + " CANCEL_PASS");
          });
          if (s.source !== "admin") continue;
          test("SC934 protected paid " + label, async () => {
            await setActor(actor);
            const id = await matrixCheckout(s, false, true);
            if (actor === "AdminLapangan") {
              expect((await payment(id)).status).toBe("pending");
              expect(await commands()).toHaveLength(0);
              await matrixConfirm(id);
            }
            expect((await payment(id)).status).toBe("confirmed");
            const before = await matrixCancellationState(id);
            const locked = await tryCancel(id);
            expect([locked.status, locked.body.code]).toEqual([409, "BOOKING_CANCELLATION_REQUIRES_REFUND"]);
            expect(await matrixCancellationState(id)).toEqual(before);
            await matrixLifecycle(id, s);
            expect((await payment(id)).status).toBe("confirmed");
            console.log("SC934 " + label + " PAID_LIFECYCLE_PASS");
          });
        }
        for (const s of variants.filter(v => v.source === "gym_public_guest")) {
          test("SC934 browser " + s.identity, async () => {
            const { runMandiriBrowser } = await import("./gymMandiriBrowser.regressions");
            await pool.query("UPDATE sport_center.sport_settings SET qris_image_url=$1", [
              "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwS9WQAAAABJRU5ErkJggg==",
            ]);
            await runMandiriBrowser({
              app: browserApp, day: matrixDay,
              customer: s.identity === "pin" ? s.name : "MATRIX PUBLIC VIS GUEST",
              pin: s.identity === "pin" ? s.pin : undefined,
              setAmount: value => { scanAmount = value; },
              checkEmpty: async () => {
                expect(await counts()).toEqual({ bookings: 0, payments: 0, grants: 0 });
                expect(await commands()).toHaveLength(0);
                expect(storageCalls).toBe(0);
              },
              confirm: async (id, orderNumber) => {
                expect(await matrixBooking(id)).toMatchObject({
                  order_number: orderNumber, source: s.source, status: "waiting_confirmation",
                  booking_date: matrixDay, checked_in_at: null,
                });
                expect((await payment(id)).status).toBe("pending");
                expect(storageCalls).toBe(1);
                await tick(matrixStart);
                expect(await commands()).toHaveLength(0);
                await matrixConfirm(id);
                expect((await payment(id)).status).toBe("confirmed");
                const protectedState = await matrixCancellationState(id);
                const refused = await tryCancel(id);
                expect([refused.status, refused.body.code]).toEqual([409, "BOOKING_CANCELLATION_REQUIRES_REFUND"]);
                expect(await matrixCancellationState(id)).toEqual(protectedState);
              },
              lifecycle: (id, observe) => matrixLifecycle(id, s, false, false, observe),
              finish: async id => {
                const booking = await matrixBooking(id);
                if (s.identity === "card") {
                  const returned = await request.post("/api/admin/wa-bookings/" + booking.order_number + "/return-vis")
                    .set("Authorization", "Bearer " + matrixAdminToken)
                    .send({ physicalCardReturned: true, x904ReadbackChecked: true });
                  expect(returned.status).toBe(200);
                  expect(returned.body.state).toBe("returned");
                  const result = await pool.query("SELECT state, collected_at, returned_at FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1", [id]);
                  expect(result.rows).toEqual([{ state: "returned", collected_at: expect.any(Date), returned_at: expect.any(Date) }]);
                }
                expect(booking).toMatchObject({ status: "completed", checked_in_at: expect.any(Date) });
                expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 1 });
                expect((await grant(id)).access_state).toBe("expired");
              },
            });
          }, 90000);
        }
      }

      async function matrixCreateUnpaidBooking(s: MatrixIdentity, actorToken = matrixAdminToken, groupRef?: string) {
        const response = await request.post("/api/bookings").set("Authorization", "Bearer " + actorToken).send({
          ...(groupRef ? {groupRef} : {}),
          customerName: s.identity === "pin" ? s.name : "HTTP CANCELLATION VIS GUEST",
          customerPhone: "628111222333", customerId: null, facilityId: 6,
          bookingDate: matrixDay, startTime: "08:00", durationHours: 1, numberOfPeople: 1,
          source: "admin", payerType: "personal", adminPaymentChoice: "unpaid",
          x904IdentityType: s.identity, x904IdentityValue: s.identity === "pin" ? s.pin : "VIS001",
          ...(s.identity === "card" ? { x904VisitorName: "HTTP CANCELLATION VIS GUEST" } : {}),
        });
        expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
        return Number(response.body.id);
      }
      async function matrixCancellationState(id: number) {
        return (await pool.query(`
          SELECT
            (SELECT to_jsonb(b) FROM sport_center.sport_bookings b WHERE b.id=$1) booking,
            COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM sport_center.sport_payments p WHERE p.booking_id=$1),'[]') payments,
            COALESCE((SELECT jsonb_agg(to_jsonb(g) ORDER BY g.access_id) FROM sport_center.x904_nonmember_daily_access g WHERE g.booking_id=$1),'[]') grants,
            COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id) FROM sport_center.booking_history h WHERE h.booking_id=$1),'[]') history,
            COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM sport_center.booking_cancellations c WHERE c.booking_id=$1),'[]') cancellations,
            COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at,c.command_id) FROM sport_center.x904_user_commands c),'[]') commands
        `, [id])).rows[0];
      }
      describe("isolated clock and booking capacity boundaries", () => {
        beforeAll(async () => {
          await pool.query("INSERT INTO sport_center.sport_facilities(id,name,category,price_per_hour,open_time,close_time,min_duration,booking_mode,is_active) VALUES(5,'Badminton Court A','Badminton',100000,'06:00','23:00',1,'time_slot',true),(2,'Badminton Court B','Badminton',100000,'06:00','23:00',1,'time_slot',true)");
        });
        function plainBooking(facilityId: number,startTime: string,durationHours: number,name: string,extra: Record<string,unknown>={}) {
          return request.post("/api/bookings").set("Authorization","Bearer "+matrixAdminToken).send({
            customerName:name,customerPhone:"628111222333",customerId:null,facilityId,
            bookingDate:matrixDay,startTime,durationHours,source:"admin",payerType:"personal",
            adminPaymentChoice:"unpaid",...extra,
          });
        }
        test("isolated SQL clock equals application time and cannot be changed by application role",async()=>{
          const role=(await appPool.query("SELECT current_user AS name,r.rolsuper,r.rolbypassrls,(SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='pg_catalog.now()'::regprocedure)=current_user AS owns_clock FROM pg_roles r WHERE r.rolname=current_user")).rows[0];
          expect(role).toEqual({name:"sport_center_app",rolsuper:false,rolbypassrls:false,owns_clock:false});
          expect((await appPool.query("SELECT now() AS at")).rows[0].at).toEqual(new Date());
          await expect(appPool.query("UPDATE isolated_clock.value SET at='2026-01-01'")) .rejects.toMatchObject({code:"42501"});
          await expect(appPool.query("ALTER FUNCTION pg_catalog.now() RENAME TO app_must_not_control_clock")) .rejects.toMatchObject({code:"42501"});
          expect((await appPool.query("SELECT now() AS at")).rows[0].at).toEqual(matrixStart);
          const configured=process.env.GYM_PIN_PIPELINE_PG_URL;
          try {
            for(const invalid of ["postgresql://postgres:fixture@example.invalid:55445/pin700_pipeline_isolated","postgresql://postgres:fixture@127.0.0.1:55445/not_the_disposable_database"]) {
              process.env.GYM_PIN_PIPELINE_PG_URL=invalid;
              await expect(installIsolatedPostgresClock(pool,matrixStart)).rejects.toThrow("ISOLATED_CLOCK_LOCAL_DATABASE_REQUIRED");
              expect((await appPool.query("SELECT now() AS at")).rows[0].at).toEqual(matrixStart);
            }
          } finally { process.env.GYM_PIN_PIPELINE_PG_URL=configured; }
        });
        test.each([
          {label:"before opening",time:"05:59:59",expected:409},
          {label:"opening boundary",time:"06:00:00",expected:200},
          {label:"last open minute",time:"22:59:00",expected:200},
          {label:"closing boundary",time:"23:00:00",expected:409},
        ])("Admin VIS handover $label preserves real opening-hours gate",async c=>{
          matrixStart=new Date(matrixDay+"T"+c.time+"+07:00");
          await setTestTime(matrixStart);
          await matrixSnapshot(new Date(matrixStart.getTime()-1000));
          const id=await matrixCheckout(variants[1]);
          const before=await grant(id);
          const r=await request.post("/api/bookings/"+id+"/x904-admin-card-handover").set("Authorization","Bearer "+matrixAdminToken).send(await currentHandoverReview(id));
          expect({status:r.status,code:r.body.code}).toEqual({status:c.expected,code:c.expected===200?undefined:"not_ready"});
          if(c.expected===409) expect(await grant(id)).toEqual(before);
          else expect(await grant(id)).toMatchObject({verification_state:"verified",access_state:"pending",activated_at:null});
          expect(await commands()).toHaveLength(0);
        });
        test("Admin VIS handover rolls back custody when grant verification UPDATE affects zero rows",async()=>{
          const id=await matrixCheckout(variants[1]);
          const before={
            booking:await matrixBooking(id),payment:await payment(id),access:await grant(id),
            commands:await commands(),counts:await counts(),
          };
          expect(before.access).toMatchObject({verification_state:"pending",access_state:"pending",activated_at:null});
          const custody=()=>pool.query("SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id]);
          expect((await custody()).rows).toHaveLength(0);
          // Reproduce a zero-row UPDATE after successful custody INSERT under
          // the real application role, without weakening any production RLS.
          await pool.query(`CREATE FUNCTION sport_center.isolated_suppress_admin_vis_handover()
            RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`);
          try {
            await pool.query(`CREATE TRIGGER isolated_suppress_admin_vis_handover
              BEFORE UPDATE OF verification_state ON sport_center.x904_nonmember_daily_access
              FOR EACH ROW WHEN (OLD.booking_id=${id}
                AND OLD.verification_state='pending' AND NEW.verification_state='verified')
              EXECUTE FUNCTION sport_center.isolated_suppress_admin_vis_handover()`);
            const response=await request.post("/api/bookings/"+id+"/x904-admin-card-handover")
              .set("Authorization","Bearer "+matrixAdminToken)
              .send(await currentHandoverReview(id));
            expect(response.status).toBe(503);
            expect(response.body.success).toBeUndefined();
            expect((await custody()).rows).toHaveLength(0);
            expect({
              booking:await matrixBooking(id),payment:await payment(id),access:await grant(id),
              commands:await commands(),counts:await counts(),
            }).toEqual(before);
            expect((await pool.query("SELECT count(*)::int AS n FROM sport_center.audit_logs WHERE entity='booking' AND entity_id=$1 AND action='GYM_ADMIN_BOOKING_CARD_PHYSICAL_HANDOVER'",[id])).rows[0].n).toBe(0);
          } finally {
            await pool.query("DROP TRIGGER IF EXISTS isolated_suppress_admin_vis_handover ON sport_center.x904_nonmember_daily_access");
            await pool.query("DROP FUNCTION IF EXISTS sport_center.isolated_suppress_admin_vis_handover()");
          }
          // The failed attempt leaves no false custody claim that could block
          // a legitimate retry after the database can authorize the transition.
          const retry=await request.post("/api/bookings/"+id+"/x904-admin-card-handover")
            .set("Authorization","Bearer "+matrixAdminToken)
            .send(await currentHandoverReview(id));
          expect({status:retry.status,error:retry.body.error}).toEqual({status:200,error:undefined});
          expect((await custody()).rows).toHaveLength(1);
          expect((await custody()).rows[0]).toMatchObject({state:"collected",collected_at:expect.any(Date)});
          expect(await grant(id)).toMatchObject({verification_state:"verified",access_state:"pending",activated_at:null});
          expect(await commands()).toHaveLength(0);
        });
        test("Admin VIS handover rejects a cross-day booking with otherwise fresh machine evidence",async()=>{
          const id=await matrixCheckout(variants[1]);
          const before=await grant(id);
          const nextDay=new Date(matrixStart.getTime()+24*3600000);
          await setTestTime(nextDay);
          await matrixSnapshot(new Date(nextDay.getTime()-1000));
          const r=await request.post("/api/bookings/"+id+"/x904-admin-card-handover").set("Authorization","Bearer "+matrixAdminToken).send(await currentHandoverReview(id));
          expect({status:r.status,code:r.body.code}).toEqual({status:409,code:"not_ready"});
          expect(await grant(id)).toEqual(before);
          expect(await commands()).toHaveLength(0);
        });
        test.each([
          {actor:"admin",mode:"walk_in"},{actor:"admin_booking",mode:"walk_in"},{actor:"gym_public_guest",mode:"walk_in"},
          {actor:"admin",mode:"time_slot"},{actor:"admin_booking",mode:"time_slot"},
        ])("Gym overlapping distinct visitors remain bookable through $actor with $mode metadata",async ({actor,mode})=>{
          await pool.query("UPDATE sport_center.sport_facilities SET booking_mode=$1 WHERE id=6",[mode]);
          try {
            if(actor==="gym_public_guest") {
              const a=await submit(true,matrixDay,variants[0].name,"700",false);
              const b=await submit(true,matrixDay,"ISOLATED SECOND GYM VISITOR","",false,"628111222334");
              expect({first:a.status,second:b.status,firstError:a.body.error,secondError:b.body.error}).toEqual({first:201,second:201,firstError:undefined,secondError:undefined});
              expect(await counts()).toEqual({bookings:2,payments:2,grants:1});
            } else {
              const {createToken}=await import("../../lib/auth.js");
              matrixAdminToken=createToken(actor==="admin"?306:307,actor);
              await matrixCreateUnpaidBooking(variants[0]);
              await matrixCreateUnpaidBooking(variants[1]);
              expect(await counts()).toEqual({bookings:2,payments:0,grants:2});
            }
            const rows=(await pool.query("SELECT start_time,end_time,total_price,number_of_people FROM sport_center.sport_bookings ORDER BY id")).rows;
            expect(new Set(rows.map(r=>r.start_time+"/"+r.end_time)).size).toBe(1);
            // Mandiri is one named visitor per booking; its route leaves optional headcount null.
            expect(rows.map(r=>({amount:Number(r.total_price),headcount:r.number_of_people}))).toEqual([
              {amount:30000,headcount:actor==="gym_public_guest"?null:1},
              {amount:30000,headcount:actor==="gym_public_guest"?null:1},
            ]);
            expect(await commands()).toHaveLength(0);
          } finally { await pool.query("UPDATE sport_center.sport_facilities SET booking_mode='walk_in' WHERE id=6"); }
        });
        test("Mandiri rejects unsupported time_slot Gym metadata without booking or receipt writes",async()=>{
          await pool.query("UPDATE sport_center.sport_facilities SET booking_mode='time_slot' WHERE id=6");
          try {
            for(const name of [variants[0].name,"ISOLATED SECOND GYM VISITOR"]) {
              const r=await submit(true,matrixDay,name,"",false);
              expect(r.status).toBe(400);
              expect(await counts()).toEqual({bookings:0,payments:0,grants:0});
            }
            expect(await commands()).toHaveLength(0);
          } finally { await pool.query("UPDATE sport_center.sport_facilities SET booking_mode='walk_in' WHERE id=6"); }
        });
        test("exclusive court rejects overlap, accepts adjacent time and allows another court",async()=>{
          const a=await plainBooking(5,"10:00",2,"ISOLATED COURT A FIRST");
          const conflict=await plainBooking(5,"11:00",2,"ISOLATED COURT A OVERLAP");
          const adjacent=await plainBooking(5,"12:00",1,"ISOLATED COURT A ADJACENT");
          const other=await plainBooking(2,"10:00",2,"ISOLATED COURT B SAME TIME");
          expect({first:a.status,overlap:conflict.status,adjacent:adjacent.status,otherCourt:other.status}).toEqual({first:201,overlap:409,adjacent:201,otherCourt:201});
          expect(await counts()).toEqual({bookings:3,payments:0,grants:0});
          const rows=(await pool.query("SELECT facility_id,start_time,end_time,total_price FROM sport_center.sport_bookings ORDER BY id")).rows;
          expect(rows.map(r=>[r.facility_id,r.start_time,r.end_time,Number(r.total_price)])).toEqual([[5,"10:00","12:00",200000],[5,"12:00","13:00",100000],[2,"10:00","12:00",200000]]);
        });
        test("exclusive court concurrency accepts exactly one request for a shared slot",async()=>{
          const responses=await Promise.all([
            plainBooking(5,"18:00",1,"ISOLATED COURT RACE A").timeout({response:5000,deadline:7000}),
            plainBooking(5,"18:00",1,"ISOLATED COURT RACE B").timeout({response:5000,deadline:7000}),
          ]);
          expect(responses.map(r=>r.status).sort()).toEqual([201,409]);
          expect(await counts()).toEqual({bookings:1,payments:0,grants:0});
        },10000);
        test.each(["canonical","legacy"].flatMap(method=>[variants[0],variants[1]].map(identity=>({method,identity}))))("$method unpaid cancelled $identity.identity releases its unactivated identity for real HTTP reuse",async ({method,identity})=>{
          const id=await matrixCreateUnpaidBooking(identity);
          const call=method==="canonical"?request.patch("/api/bookings/"+id):request.post("/api/bookings/"+id+"/cancel");
          const cancelled=await call.set("Authorization","Bearer "+matrixAdminToken).send({status:"cancelled",adminNotes:"ISOLATED UNPAID CANCEL AND REBOOK",reason:"ISOLATED UNPAID CANCEL AND REBOOK"});
          expect(cancelled.status).toBe(200);
          await tick(new Date(matrixStart.getTime()+2000));
          const held=await grant(id);
          const rebook=await plainBooking(6,"08:00",1,identity.identity==="pin"?identity.name:"ISOLATED VIS REBOOK",{
            numberOfPeople:1,x904IdentityType:identity.identity,x904IdentityValue:identity.identity==="pin"?identity.pin:"VIS001",
            ...(identity.identity==="card"?{x904VisitorName:"ISOLATED VIS REBOOK"}:{}),
          });
          expect({oldBooking:(await matrixBooking(id)).status,oldAccess:held.access_state,commands:(await commands()).length,rebookStatus:rebook.status,error:rebook.body.error}).toEqual({oldBooking:"cancelled",oldAccess:"expired",commands:0,rebookStatus:201,error:undefined});
          expect(await counts()).toEqual({bookings:2,payments:0,grants:2});
          const receipt=(await pool.query("SELECT refund_amount,refund_status FROM sport_center.booking_cancellations WHERE booking_id=$1",[id])).rows;
          expect(receipt).toHaveLength(1);
          expect(receipt[0].refund_status).toBe("none");
          expect(Number(receipt[0].refund_amount)).toBe(0);
        });
      });

      describe("bounded unpaid Gym cancellation release",()=>{
        const methods=["canonical","legacy"] as const;
        function cancelUnpaid(id:number,method:typeof methods[number],reason="ISOLATED GROUP CANCELLATION") {
          const call=method==="canonical"?request.patch("/api/bookings/"+id):request.post("/api/bookings/"+id+"/cancel");
          return call.set("Authorization","Bearer "+matrixAdminToken).send({status:"cancelled",adminNotes:reason,reason});
        }
        test.each(methods)("%s atomically cancels a real two-booking unpaid Gym group and releases both identities",async method=>{
          const ref="ISOLATED-GYM-CANCEL-"+method;
          const first=await matrixCreateUnpaidBooking(variants[0],matrixAdminToken,ref);
          const second=await matrixCreateUnpaidBooking(variants[1],matrixAdminToken,ref);
          expect(await counts()).toEqual({bookings:2,payments:0,grants:2});
          const cancelled=await cancelUnpaid(first,method);
          expect({status:cancelled.status,error:cancelled.body.error}).toEqual({status:200,error:undefined});
          const rows=(await pool.query("SELECT b.status,a.access_state,a.activated_at FROM sport_center.sport_bookings b JOIN sport_center.x904_nonmember_daily_access a ON a.booking_id=b.id WHERE b.group_ref=$1 ORDER BY b.id",[ref])).rows;
          expect(rows).toEqual([{status:"cancelled",access_state:"expired",activated_at:null},{status:"cancelled",access_state:"expired",activated_at:null}]);
          expect((await pool.query("SELECT status FROM sport_center.booking_groups WHERE group_ref=$1",[ref])).rows[0].status).toBe("cancelled");
          expect((await pool.query("SELECT count(*)::int n FROM sport_center.booking_history WHERE booking_id=ANY($1::int[]) AND to_status='cancelled'",[[first,second]])).rows[0].n).toBe(2);
          const receipts=(await pool.query("SELECT cancelled_by_user_id,refund_amount,refund_status FROM sport_center.booking_cancellations WHERE booking_id=ANY($1::int[])",[[first,second]])).rows;
          expect(receipts).toHaveLength(2);
          expect(receipts.every(r=>r.cancelled_by_user_id===306&&Number(r.refund_amount)===0&&r.refund_status==="none")).toBe(true);
          expect(await commands()).toHaveLength(0);
          expect((await pool.query("SELECT count(*)::int n FROM sport_center.gym_vis_card_reservations")).rows[0].n).toBe(0);
          expect((await cancelUnpaid(second,method)).status).toBe(409);
          await matrixCreateUnpaidBooking(variants[0]);
          await matrixCreateUnpaidBooking(variants[1]);
          expect(await counts()).toEqual({bookings:4,payments:0,grants:4});
        });
        test.each(methods)("%s rolls back every group booking and grant when cancellation history fails",async method=>{
          const ref="ISOLATED-GYM-ROLLBACK-"+method;
          const first=await matrixCreateUnpaidBooking(variants[0],matrixAdminToken,ref);
          const second=await matrixCreateUnpaidBooking(variants[1],matrixAdminToken,ref);
          const before=[await matrixCancellationState(first),await matrixCancellationState(second)];
          await pool.query("ALTER TABLE sport_center.booking_history ADD CONSTRAINT isolated_group_cancel_failure CHECK(note <> 'ISOLATED GROUP HISTORY FAILURE') NOT VALID");
          try {
            expect((await cancelUnpaid(first,method,"ISOLATED GROUP HISTORY FAILURE")).status).toBe(500);
            expect([await matrixCancellationState(first),await matrixCancellationState(second)]).toEqual(before);
            expect((await pool.query("SELECT status FROM sport_center.booking_groups WHERE group_ref=$1",[ref])).rows[0].status).toBe("pending");
          } finally { await pool.query("ALTER TABLE sport_center.booking_history DROP CONSTRAINT isolated_group_cancel_failure"); }
        });
        test.each(methods)("%s cannot release an unpaid group sibling when another group booking has confirmed funds",async method=>{
          const ref="ISOLATED-GYM-PAID-GROUP-"+method;
          const first=await matrixCreateUnpaidBooking(variants[0],matrixAdminToken,ref);
          const second=await matrixCreateUnpaidBooking(variants[1],matrixAdminToken,ref);
          const paid=await request.post("/api/payments").set("Authorization","Bearer "+adminToken).send({bookingId:first,amount:60000,proofUrl:"https://isolated.invalid/group-proof.jpeg",paymentMethod:"QRIS",paymentProvider:"mandiri_direct"});
          expect({status:paid.status,error:paid.body.error}).toEqual({status:201,error:undefined});
          await matrixConfirm(first);
          const before=[await matrixCancellationState(first),await matrixCancellationState(second)];
          const denied=await cancelUnpaid(second,method);
          expect({status:denied.status,code:denied.body.code}).toEqual({status:409,code:"BOOKING_CANCELLATION_REQUIRES_REFUND"});
          expect([await matrixCancellationState(first),await matrixCancellationState(second)]).toEqual(before);
          expect(await commands()).toHaveLength(0);
        });
        test.each(methods.flatMap(method=>[variants[0],variants[1]].map(identity=>({method,identity}))))("$method preserves genuinely activated paid $identity.identity and any collected VIS",async ({method,identity})=>{
          const id=await matrixCheckout(identity);
          if(identity.identity==="card") await matrixHandover(id);
          await matrixSnapshot(new Date(matrixStart.getTime()+1000));
          await tick(new Date(matrixStart.getTime()+2000));
          const issued=await commands();expect(issued).toHaveLength(1);
          const ackAt=new Date(matrixStart.getTime()+3000);
          await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",[issued[0].command_id,ackAt,JSON.stringify({readBackConfirmed:true,deviceUid:identity.uid,afterGroup:1})]);
          await matrixSnapshot(new Date(matrixStart.getTime()+4000),identity.pin,1);
          await tick(new Date(matrixStart.getTime()+5000));
          expect(await grant(id)).toMatchObject({access_state:"active",activated_at:ackAt});
          const before=await matrixCancellationState(id);
          const reservations=(await pool.query("SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows;
          const denied=await cancelUnpaid(id,method);
          expect({status:denied.status,code:denied.body.code}).toEqual({status:409,code:"BOOKING_CANCELLATION_REQUIRES_REFUND"});
          expect(await matrixCancellationState(id)).toEqual(before);
          expect((await pool.query("SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows).toEqual(reservations);
          if(identity.identity==="card") expect(reservations[0].state).toBe("collected");
        });
        test.each(methods)("%s cancellation and VIS allocation use one lock order without deadlock",async method=>{
          const id=await matrixCreateUnpaidBooking(variants[1]);
          const booked=await matrixBooking(id);
          const blocker=await pool.connect();
          const pending:Promise<any>[]=[];
          let allocatorWaiting=false,bothWaiting=false;
          let responses:any[]=[];
          async function waitForCount(expected:number) {
            for(let attempt=0;attempt<100;attempt++) {
              const q=await pool.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND usename='sport_center_app' AND wait_event_type='Lock' AND wait_event='advisory' AND position('90400661' IN query)>0");
              if(q.rows[0].n>=expected)return true;
              await new Promise(resolve=>setTimeout(resolve,20));
            }
            return false;
          }
          try {
            // Hold only a lock, with no booking/payment/grant fixture mutation.
            // Queue allocation first so it receives the common VIS lock first.
            await blocker.query("SELECT pg_advisory_lock(90400661)");
            pending.push(request.post("/api/admin/wa-bookings/"+booked.order_number+"/auto-allocate-vis")
              .set("Authorization","Bearer "+matrixAdminToken)
              .send({officialFundsChecked:true,officialBankReference:"ISOLATED-CONCURRENT-ALLOCATION"})
              .then((r:any)=>r));
            allocatorWaiting=await waitForCount(1);
            pending.push(cancelUnpaid(id,method).then((r:any)=>r));
            bothWaiting=await waitForCount(2);
          } finally {
            await blocker.query("SELECT pg_advisory_unlock(90400661)");
            blocker.release();
            responses=await Promise.all(pending);
          }
          expect({allocatorWaiting,bothWaiting}).toEqual({allocatorWaiting:true,bothWaiting:true});
          expect(responses.map(r=>({status:r.status,code:r.body.code}))).toEqual([
            {status:409,code:"booking_not_confirmed"},{status:200,code:undefined},
          ]);
          expect((await matrixBooking(id)).status).toBe("cancelled");
          expect(await grant(id)).toMatchObject({access_state:"expired",activated_at:null,payment_id:null});
          expect(await counts()).toEqual({bookings:1,payments:0,grants:1});
          expect(await commands()).toHaveLength(0);
          expect((await pool.query("SELECT count(*)::int n FROM sport_center.gym_vis_card_reservations")).rows[0].n).toBe(0);
        },15000);
        test.each(["queued","completed"])("unpaid cancellation preserves a grant with %s external command history",async state=>{
          const id=await matrixCreateUnpaidBooking(variants[0]);
          const before=await grant(id);
          // Adversarial external-boundary evidence, not a claim that unpaid
          // checkout is allowed to create a device command.
          await pool.query("INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key,state) VALUES('TDBD234200545','ACTIVATE_USER','700',$1,301,$2,$3)",[JSON.stringify({source:"AUTO_NONMEMBER_GYM_12H",accessId:Number(before.access_id),expectedUid:343}),"ISOLATED-UNKNOWN-COMMAND-"+state,state]);
          const existing=await commands();
          expect((await cancelUnpaid(id,"canonical")).status).toBe(200);
          expect(await grant(id)).toEqual(before);
          expect(await commands()).toEqual(existing);
        });
      });

      describe("refund revocation uses the existing verified X904 worker", () => {
        async function activatedForRefund(s: MatrixIdentity, consumeAck = true, wrongUid = false) {
          const id = await matrixCheckout(s);
          if (s.source === "admin" && s.identity === "card") await matrixHandover(id);
          await tick(new Date(matrixStart.getTime() + 2000));
          const activate = (await commands()).find((c: any) => c.command_type === "ACTIVATE_USER");
          expect(activate).toBeDefined();
          const ackAt = new Date(matrixStart.getTime() + 10000);
          await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
            [activate.command_id, ackAt, JSON.stringify({ readBackConfirmed: true, deviceUid: wrongUid ? 999 : s.uid, afterGroup: 1 })]);
          await matrixSnapshot(new Date(matrixStart.getTime() + 11000), s.pin, 1);
          if (consumeAck) {
            await tick(new Date(matrixStart.getTime() + 12000));
            expect((await grant(id)).access_state).toBe("active");
          }
          return { id, activate, ackAt };
        }

        test.each([variants[0], variants[1]])("full refund closes active $identity on the fast expiry sweep before its original expiry", async s => {
          const { id, ackAt } = await activatedForRefund(s);
          // Only the financial outcome is a fixture in these worker-specific
          // cases. The refund HTTP suite below covers that actual transaction.
          await pool.query("UPDATE sport_center.sport_bookings SET status='refunded' WHERE id=$1", [id]);
          const at = new Date(matrixStart.getTime() + 14000);
          await processX904NonmemberDailyAccess(db as any, at, true);
          const suspend = (await commands()).find((c: any) => c.command_type === "SUSPEND_USER");
          expect(suspend).toMatchObject({ state: "queued", user_pin: s.pin });
          expect((await payment(id)).status).toBe("confirmed");
          expect((await grant(id)).activated_at).toEqual(ackAt);
          expect((await grant(id)).access_state).not.toBe("expired");
          await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
            [suspend.command_id, new Date(at.getTime() + 1000), JSON.stringify({ readBackConfirmed: true, deviceUid: s.uid, afterGroup: 2 })]);
          await matrixSnapshot(new Date(at.getTime() + 2000), s.pin, 2);
          await processX904NonmemberDailyAccess(db as any, new Date(at.getTime() + 3000), true);
          expect((await grant(id)).access_state).toBe("expired");
          await processX904NonmemberDailyAccess(db as any, new Date(at.getTime() + 4000), true);
          expect(await commands()).toHaveLength(2);
        });

        test("refund cancels an unclaimed activation without inventing a device transition", async () => {
          const id = await matrixCheckout(variants[0]);
          await tick(new Date(matrixStart.getTime() + 2000));
          await pool.query("UPDATE sport_center.sport_bookings SET status='refunded' WHERE id=$1", [id]);
          await processX904NonmemberDailyAccess(db as any, new Date(matrixStart.getTime() + 3000), true);
          expect(await commands()).toEqual([expect.objectContaining({ command_type: "ACTIVATE_USER", state: "cancelled" })]);
          expect((await grant(id)).activated_at).toBeNull();
          expect((await payment(id)).status).toBe("confirmed");
        });

        test("refund consumes a late correct-UID activation ACK and queues the verified suspension", async () => {
          const { id, ackAt } = await activatedForRefund(variants[0], false);
          expect((await grant(id)).activated_at).toBeNull();
          await pool.query("UPDATE sport_center.sport_bookings SET status='refunded' WHERE id=$1", [id]);
          await processX904NonmemberDailyAccess(db as any, new Date(matrixStart.getTime() + 14000), true);
          expect((await grant(id)).activated_at).toEqual(ackAt);
          expect((await commands()).filter((c: any) => c.command_type === "SUSPEND_USER"))
            .toEqual([expect.objectContaining({ state: "queued", user_pin: "700" })]);
        });

        test("a late wrong-UID ACK cannot claim activation ownership or suspend another identity", async () => {
          const { id } = await activatedForRefund(variants[0], false, true);
          await pool.query("UPDATE sport_center.sport_bookings SET status='refunded' WHERE id=$1", [id]);
          await processX904NonmemberDailyAccess(db as any, new Date(matrixStart.getTime() + 14000), true);
          expect((await grant(id)).activated_at).toBeNull();
          expect((await commands()).filter((c: any) => c.command_type === "SUSPEND_USER")).toHaveLength(0);
        });

        test.each(["confirmed", "refunded"])("a shared PIN protects only a still-entitled other booking (%s)", async otherStatus => {
          const { id } = await activatedForRefund(variants[0]);
          // Historical grants awaiting verified closure can coexist with a new
          // live grant under the real partial unique index. Keep that index.
          await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='review_required' WHERE booking_id=$1", [id]);
          const first = await matrixBooking(id);
          const sourcePayment = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE booking_id=$1", [id])).rows[0];
          const copy = async (table: any, row: any, overrides: any) => {
            const cfg = getTableConfig(table);
            const names = cfg.columns.map(c => c.name).filter(n => n !== "id");
            const values = names.map(n => Object.hasOwn(overrides, n) ? overrides[n] : row[n]);
            return (await pool.query(`INSERT INTO ${ident(cfg.schema!)}.${ident(cfg.name)} (${names.map(ident).join(",")}) VALUES (${names.map((_,i)=>"$"+(i+1)).join(",")}) RETURNING id`, values)).rows[0].id;
          };
          const secondId = await copy(bookingsTable, first, { order_number: first.order_number + "-OTHER", status: "confirmed" });
          const secondPayment = await copy(paymentsTable, sourcePayment, { booking_id: secondId, provider_id: "overlap-" + secondId, provider_order_id: "overlap-order-" + secondId });
          await pool.query(`INSERT INTO sport_center.x904_nonmember_daily_access
            (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,payment_id,confirmed_at,expires_at,activated_at,verification_state,access_state)
            SELECT device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,$2,$3,confirmed_at,expires_at,activated_at,verification_state,CASE WHEN $4::text='confirmed' THEN 'active' ELSE 'review_required' END
            FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1
            ON CONFLICT (booking_id) DO UPDATE SET activated_at=EXCLUDED.activated_at,expires_at=EXCLUDED.expires_at,access_state=EXCLUDED.access_state`, [id, secondId, secondPayment, otherStatus]);
          if (otherStatus === "refunded") await pool.query("UPDATE sport_center.sport_bookings SET status='refunded' WHERE id=$1", [secondId]);
          await pool.query("UPDATE sport_center.sport_bookings SET status='refunded' WHERE id=$1", [id]);
          await processX904NonmemberDailyAccess(db as any, new Date(matrixStart.getTime() + 14000), true);
          expect((await commands()).filter((c: any) => c.command_type === "SUSPEND_USER")).toHaveLength(otherStatus === "confirmed" ? 0 : 1);
        });
      });

      describe("HTTP cancellation and refund boundaries", () => {
        const methods = ["canonical", "legacy"] as const;
        function cancel(id: number, method: typeof methods[number], actorToken: string | null = matrixAdminToken, reason: unknown = "ISOLATED HTTP CANCELLATION") {
          let call = method === "canonical" ? request.patch("/api/bookings/" + id) : request.post("/api/bookings/" + id + "/cancel");
          if (actorToken) call = call.set("Authorization", "Bearer " + actorToken);
          return call.send(method === "canonical"
            ? { status: "cancelled", adminNotes: reason }
            : { reason, cancelledBy: "SPOOFED BODY ACTOR" });
        }
        test.each(methods)("%s rejects anonymous cancellation without any business mutation", async method => {
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const before = await matrixCancellationState(id);
          const response = await cancel(id, method, null);
          const after = await matrixCancellationState(id);
          expect({ status: response.status, unchanged: JSON.stringify(after) === JSON.stringify(before) })
            .toEqual({ status: 401, unchanged: true });
        });
        test.each(methods)("%s rejects customer, inactive and stale-role sessions", async method => {
          const { createToken } = await import("../../lib/auth.js");
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const before = await matrixCancellationState(id);
          for (const [actorToken, status] of [
            [createToken(305, "customer"), 403],
            [createToken(304, "staff"), 401],
            [createToken(305, "staff"), 401],
          ] as const) {
            const response = await cancel(id, method, actorToken);
            expect(response.status).toBe(status);
            expect(await matrixCancellationState(id)).toEqual(before);
          }
        });
        test.each(methods)("%s requires a cancellation reason", async method => {
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const before = await matrixCancellationState(id);
          const response = await cancel(id, method, matrixAdminToken, "   ");
          expect(response.status).toBe(400);
          expect(response.body.code).toBe("BOOKING_CANCELLATION_REASON_REQUIRED");
          expect(await matrixCancellationState(id)).toEqual(before);
        });
        test.each(methods)("%s preserves confirmed money and the corresponding access grant", async method => {
          const id = await matrixCheckout(variants[0]);
          const before = await matrixCancellationState(id);
          const response = await cancel(id, method);
          expect({ status: response.status, code: response.body.code })
            .toEqual({ status: 409, code: "BOOKING_CANCELLATION_REQUIRES_REFUND" });
          expect(await matrixCancellationState(id)).toEqual(before);
          expect(await commands()).toHaveLength(0);
        });
        test.each(methods)("%s preserves a receipt awaiting financial verification", async method => {
          const id = await matrixCheckout(variants[0], false);
          const before = await matrixCancellationState(id);
          const response = await cancel(id, method);
          expect({ status: response.status, code: response.body.code })
            .toEqual({ status: 409, code: "BOOKING_PAYMENT_PENDING" });
          expect(await matrixCancellationState(id)).toEqual(before);
        });
        test.each(methods.flatMap(method => [variants[0], variants[1]].map(identity => ({ method, identity }))))
          ("$method cancels unpaid $identity.identity atomically and attributes the real session", async ({ method, identity }) => {
            const id = await matrixCreateUnpaidBooking(identity);
            const before = await matrixCancellationState(id);
            const response = await cancel(id, method);
            expect({ status: response.status, error: response.body.error }).toEqual({ status: 200, error: undefined });
            if (method === "legacy") expect(response.body.success).toBe(true);
            const after = await matrixCancellationState(id);
            expect(after.booking.status).toBe("cancelled");
            expect(after.payments).toEqual(before.payments);
            expect(after.commands).toEqual(before.commands);
            const history = after.history.filter((row: any) => row.to_status === "cancelled");
            expect(history).toHaveLength(1);
            expect(history[0]).toMatchObject({ changed_by: 306, changed_by_name: "TEST BOOKING ADMIN", note: "ISOLATED HTTP CANCELLATION" });
            expect(after.cancellations).toHaveLength(1);
            expect(after.cancellations[0]).toMatchObject({ cancelled_by: "admin", cancelled_by_user_id: 306, reason: "ISOLATED HTTP CANCELLATION", refund_status: "none" });
            expect(Number(after.cancellations[0].refund_amount)).toBe(0);
            const audit = (await pool.query("SELECT user_id,user_name,user_role FROM sport_center.audit_logs WHERE entity_id=$1 AND action='BOOKING_CANCELLED'", [id])).rows;
            expect(audit).toEqual([{ user_id: 306, user_name: "TEST BOOKING ADMIN", user_role: "admin" }]);
            const replay = await cancel(id, method);
            expect(replay.status).toBe(409);
            expect(await matrixCancellationState(id)).toEqual(after);
          });
        test.each(methods)("%s serializes concurrent cancellations into one transition", async method => {
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const results = await Promise.all([cancel(id, method), cancel(id, method)]);
          expect(results.map(r => r.status).sort()).toEqual([200, 409]);
          const state = await matrixCancellationState(id);
          expect(state.booking.status).toBe("cancelled");
          expect(state.history.filter((row: any) => row.to_status === "cancelled")).toHaveLength(1);
          expect(state.cancellations).toHaveLength(1);
        });
        test.each(methods)("%s rolls back booking and cancellation detail when history insert fails", async method => {
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const before = await matrixCancellationState(id);
          await pool.query("ALTER TABLE sport_center.booking_history ADD CONSTRAINT isolated_cancel_history_failure CHECK (note <> 'INJECTED CANCELLATION HISTORY FAILURE') NOT VALID");
          try {
            const response = await cancel(id, method, matrixAdminToken, "INJECTED CANCELLATION HISTORY FAILURE");
            expect(response.status).toBe(500);
            expect(await matrixCancellationState(id)).toEqual(before);
          } finally {
            await pool.query("ALTER TABLE sport_center.booking_history DROP CONSTRAINT isolated_cancel_history_failure");
          }
        });
        test.each(methods)("%s rolls back booking and history when cancellation receipt insert fails", async method => {
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const before = await matrixCancellationState(id);
          await pool.query("ALTER TABLE sport_center.booking_cancellations ADD CONSTRAINT isolated_cancel_receipt_failure CHECK (reason <> 'INJECTED CANCELLATION RECEIPT FAILURE') NOT VALID");
          try {
            const response = await cancel(id, method, matrixAdminToken, "INJECTED CANCELLATION RECEIPT FAILURE");
            expect(response.status).toBe(500);
            expect(await matrixCancellationState(id)).toEqual(before);
          } finally {
            await pool.query("ALTER TABLE sport_center.booking_cancellations DROP CONSTRAINT isolated_cancel_receipt_failure");
          }
        });
        test("rejects refund status shortcuts without claiming money was returned", async () => {
          const id = await matrixCheckout(variants[0]);
          const before = await matrixCancellationState(id);
          const bookingResponse = await request.patch("/api/bookings/" + id)
            .set("Authorization", "Bearer " + adminToken).send({ status: "refunded" });
          expect({ status: bookingResponse.status, code: bookingResponse.body.code })
            .toEqual({ status: 409, code: "REFUND_REQUIRES_VERIFIED_FINANCIAL_WORKFLOW" });
          const p = await payment(id);
          const paymentResponse = await request.patch("/api/payments/" + p.id)
            .set("Authorization", "Bearer " + adminToken).send({ status: "refunded" });
          expect(paymentResponse.status).toBe(400);
          expect(await matrixCancellationState(id)).toEqual(before);
        });
        test("legacy cancellation detail requires an authenticated administrative session", async () => {
          const id = await matrixCreateUnpaidBooking(variants[0]);
          const cancelled = await cancel(id, "canonical");
          expect(cancelled.status).toBe(200);
          expect((await request.get("/api/bookings/" + id + "/cancellation")).status).toBe(401);
          const { createToken } = await import("../../lib/auth.js");
          expect((await request.get("/api/bookings/" + id + "/cancellation").set("Authorization", "Bearer " + createToken(305, "customer"))).status).toBe(403);
          const detail = await request.get("/api/bookings/" + id + "/cancellation").set("Authorization", "Bearer " + token);
          expect(detail.status).toBe(200);
          expect(detail.body).toMatchObject({ bookingId: id, cancelledByUserId: 306, refundAmount: 0, refundStatus: "none" });
        });
      });

      describe("payment decision transitions preserve final payments", () => {
        async function rejectPayment(id: number, bearer = adminToken, notes = "Isolated proof review rejected") {
          const p = await payment(id);
          return request.patch("/api/payments/" + p.id)
            .set("Authorization", "Bearer " + bearer).send({ status: "rejected", notes });
        }

        const paymentDecisionRoles = [
          { actorId: 302, role: "staff", expected: 403 },
          { actorId: 307, role: "admin_booking", expected: 403 },
          { actorId: 303, role: "finance", expected: 409 },
          { actorId: 306, role: "admin", expected: 409 },
        ];

        test.each(paymentDecisionRoles)(
          "confirmed payment cannot be rejected by $role",
          async ({ actorId, role, expected }) => {
            const id = await matrixCheckout(variants[2]); // Real Mandiri PIN checkout + HTTP confirmation.
            const before = await matrixCancellationState(id);
            const { createToken } = await import("../../lib/auth.js");
            const response = await rejectPayment(id, createToken(actorId, role));
            expect(response.status).toBe(expected);
            if (expected === 409)
              expect(response.body.code).toBe("PAYMENT_REJECTION_REQUIRES_PENDING");
            expect(await matrixCancellationState(id)).toEqual(before);
            expect((await payment(id)).status).toBe("confirmed");
          },
        );

        test.each([
          { actorId: 302, role: "staff" },
          { actorId: 307, role: "admin_booking" },
        ])("pending receipt rejection remains restricted to finance-capable roles: $role", async ({ actorId, role }) => {
          const id = await matrixCheckout(variants[2], false);
          const before = await matrixCancellationState(id);
          const { createToken } = await import("../../lib/auth.js");
          expect((await rejectPayment(id, createToken(actorId, role))).status).toBe(403);
          expect(await matrixCancellationState(id)).toEqual(before);
        });

        test.each([
          { actorId: 303, role: "finance" },
          { actorId: 306, role: "admin" },
        ])("$role can reject an unresolved receipt once; replay preserves evidence", async ({ actorId, role }) => {
          const id = await matrixCheckout(variants[2], false);
          const { createToken } = await import("../../lib/auth.js");
          const bearer = createToken(actorId, role);
          const response = await rejectPayment(id, bearer);
          expect(response.status).toBe(200);
          expect(response.body.status).toBe("rejected");
          expect((await matrixBooking(id)).status).toBe("pending_payment");
          expect((await grant(id)).access_state).not.toBe("active");
          expect(await commands()).toHaveLength(0);
          const p = await payment(id);
          const audit = await pool.query(
            "SELECT user_id,user_role FROM sport_center.audit_logs WHERE entity='payment' AND entity_id=$1 AND action='FINAL_PAYMENT_REJECTED'",
            [p.id],
          );
          expect(audit.rows).toEqual([{ user_id: actorId, user_role: role }]);
          const committed = await matrixCancellationState(id);
          // A resubmitted status decision cannot overwrite the first rejection reason.
          const replay = await rejectPayment(id, bearer, "Different retry text must not overwrite original evidence");
          expect(replay.status).toBe(200);
          expect(replay.body.status).toBe("rejected");
          expect(await matrixCancellationState(id)).toEqual(committed);
          const replayAudit = await pool.query(
            "SELECT count(*)::int AS n FROM sport_center.audit_logs WHERE entity='payment' AND entity_id=$1 AND action='FINAL_PAYMENT_REJECTED'", [p.id],
          );
          expect(replayAudit.rows[0].n).toBe(1);
        });

        test("finance-rejected receipt can subsequently be cancelled without refund or a device command", async () => {
          const id = await matrixCheckout(variants[2], false);
          expect((await rejectPayment(id)).status).toBe(200);
          const rejectedPayment = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE booking_id=$1", [id])).rows;
          const cancelled = await request.patch("/api/bookings/" + id)
            .set("Authorization", "Bearer " + adminToken)
            .send({ status: "cancelled", adminNotes: "Receipt rejected by Finance; unpaid booking cancelled" });
          expect({ status: cancelled.status, error: cancelled.body.error }).toEqual({ status: 200, error: undefined });
          expect((await matrixBooking(id)).status).toBe("cancelled");
          expect((await pool.query("SELECT * FROM sport_center.sport_payments WHERE booking_id=$1", [id])).rows).toEqual(rejectedPayment);
          expect((await pool.query("SELECT refund_status,cancelled_by_user_id FROM sport_center.booking_cancellations WHERE booking_id=$1", [id])).rows)
            .toEqual([{ refund_status: "none", cancelled_by_user_id: 303 }]);
          await tick(new Date(matrixStart.getTime() + 2000));
          expect(await commands()).toHaveLength(0);
          expect(await grant(id)).toMatchObject({ activated_at: null, access_state: "expired" });
          const retry = await submit(true, matrixDay, variants[2].name, variants[2].pin, false);
          expect(retry.status).toBe(201);
          expect(retry.body.id).not.toBe(id);
          expect((await payment(retry.body.id)).status).toBe("pending");
          expect(await commands()).toHaveLength(0);
        });

        test("a rejected receipt cannot be confirmed later through the original payment row", async () => {
          const id = await matrixCheckout(variants[2], false);
          expect((await rejectPayment(id)).status).toBe(200);
          const before = await matrixCancellationState(id);
          const p = await payment(id);
          const response = await request.patch("/api/payments/" + p.id)
            .set("Authorization", "Bearer " + adminToken).send({ status: "confirmed" });
          expect(response.status).toBe(409);
          expect(await matrixCancellationState(id)).toEqual(before);
        });

        test("plain confirmation replay keeps the existing success and no duplicate transition", async () => {
          const id = await matrixCheckout(variants[2]);
          const before = await matrixCancellationState(id);
          expect((await matrixConfirm(id)).status).toBe(200);
          expect(await matrixCancellationState(id)).toEqual(before);
        });

        test("two concurrent rejections return the same terminal state with one history and one audit", async () => {
          const id = await matrixCheckout(variants[2], false);
          const responses = await Promise.all([
            rejectPayment(id, adminToken, "First concurrent proof review"),
            rejectPayment(id, adminToken, "Second concurrent proof review"),
          ]);
          expect(responses.map(r => r.status)).toEqual([200, 200]);
          const p = await payment(id);
          expect(p.status).toBe("rejected");
          const history = await pool.query(
            "SELECT count(*)::int AS n FROM sport_center.booking_history WHERE booking_id=$1 AND note LIKE 'Pembayaran ditolak:%'", [id],
          );
          const audit = await pool.query(
            "SELECT count(*)::int AS n FROM sport_center.audit_logs WHERE entity='payment' AND entity_id=$1 AND action='FINAL_PAYMENT_REJECTED'", [p.id],
          );
          expect(history.rows[0].n).toBe(1);
          expect(audit.rows[0].n).toBe(1);
          expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 1 });
          expect(await commands()).toHaveLength(0);
        });

        test("confirmation and rejection both pass their initial read, but only one atomic claim wins", async () => {
          const id = await matrixCheckout(variants[2], false);
          const p = await payment(id);
          const beforeHistory = (await pool.query(
            "SELECT count(*)::int AS n FROM sport_center.booking_history WHERE booking_id=$1", [id],
          )).rows[0].n;

          // Hold only a row lock, with no fixture state update. Both HTTP handlers can
          // read pending, then must wait at their real PostgreSQL UPDATE statement.
          const blocker = await pool.connect();
          const pending: Promise<any>[] = [];
          let reachedBothUpdates = false;
          let responses: any[] = [];
          try {
            await blocker.query("BEGIN");
            await blocker.query("SELECT id FROM sport_center.sport_payments WHERE id=$1 FOR UPDATE", [p.id]);
            pending.push(request.patch("/api/payments/" + p.id)
              .set("Authorization", "Bearer " + adminToken).send({ status: "confirmed" }).then((r: any) => r));
            pending.push(request.patch("/api/payments/" + p.id)
              .set("Authorization", "Bearer " + adminToken)
              .send({ status: "rejected", notes: "Concurrent isolated review" }).then((r: any) => r));
            for (let attempt = 0; attempt < 100; attempt++) {
              const waiting = await pool.query(`
                SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname=current_database() AND usename='sport_center_app'
                  AND wait_event_type='Lock'
                  AND lower(query) LIKE 'update%'
                  AND position('sport_payments' IN query)>0`);
              if (waiting.rows[0].n >= 2) { reachedBothUpdates = true; break; }
              await new Promise(resolve => setTimeout(resolve, 25));
            }
          } finally {
            await blocker.query("ROLLBACK");
            blocker.release();
            // Always finish launched HTTP requests before the next fixture reset.
            responses = await Promise.all(pending);
          }
          expect(reachedBothUpdates).toBe(true);
          expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
          const finalPayment = await payment(id);
          const winning = responses.find(r => r.status === 200);
          expect(finalPayment.status).toBe(winning.body.status);
          expect((await matrixBooking(id)).status)
            .toBe(finalPayment.status === "confirmed" ? "confirmed" : "pending_payment");
          const historyCount = (await pool.query(
            "SELECT count(*)::int AS n FROM sport_center.booking_history WHERE booking_id=$1", [id],
          )).rows[0].n;
          expect(historyCount).toBe(beforeHistory + 1);
          const decisions = (await pool.query(
            "SELECT count(*)::int AS n FROM sport_center.audit_logs WHERE entity='payment' AND entity_id=$1 AND action IN ('FINAL_PAYMENT_APPROVED','FINAL_PAYMENT_REJECTED')",
            [p.id],
          )).rows[0].n;
          expect(decisions).toBe(1);
          expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 1 });
          expect(await commands()).toHaveLength(0);
        }, 15000);
      });


      describe("VIS return HTTP: witnessed return, read-back and reuse", () => {
        const returnIdentity: MatrixIdentity = {
          source: "gym_public_guest", identity: "card", pin: "78", uid: 338, name: "VIS 001",
        };
        const returnChecks = { physicalCardReturned: true, x904ReadbackChecked: true };

        async function returnReservation(bookingId: number) {
          return (await pool.query(
            "SELECT * FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1", [bookingId],
          )).rows[0];
        }

        async function returnUnchangedState(bookingId: number) {
          return {
            reservation: await returnReservation(bookingId),
            booking: await matrixBooking(bookingId),
            payment: (await pool.query(
              "SELECT * FROM sport_center.sport_payments WHERE booking_id=$1 ORDER BY id", [bookingId],
            )).rows,
            access: await grant(bookingId),
            commands: await commands(),
            counts: await counts(),
            audits: (await pool.query(
              "SELECT * FROM sport_center.audit_logs WHERE entity_id=$1 AND action='gym_guest_vis_card_returned' ORDER BY id",
              [bookingId],
            )).rows,
          };
        }

        async function returnViaHttp(bookingId: number, body: unknown = returnChecks, actorToken: string | null = matrixAdminToken) {
          const booked = await matrixBooking(bookingId);
          let call = request.post(`/api/admin/wa-bookings/${booked.order_number}/return-vis`);
          if (actorToken) call = call.set("Authorization", "Bearer " + actorToken);
          return call.send(body);
        }

        async function expiredVisForReturn(uncollected = false) {
          const id = await matrixCheckout(returnIdentity);
          // Actual booking, payment, worker, completion, check-in and expiry paths.
          // Only external ACK/snapshot/scan boundaries are simulated by this helper.
          const priorSignedCheckin = process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;
          const priorLanCheckin = process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED;
          try {
            if (uncollected) {
              // Match the existing signed-reserved lifecycle fixture: its
              // explicit both-switches-OFF assertion needs the signed flag OFF.
              process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED = "false";
              delete process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED;
            }
            await matrixLifecycle(id, returnIdentity, false, uncollected);
          } finally {
            if (priorSignedCheckin === undefined) delete process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED;
            else process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED = priorSignedCheckin;
            if (priorLanCheckin === undefined) delete process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED;
            else process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED = priorLanCheckin;
          }
          expect(await grant(id)).toMatchObject({ access_state: "expired", user_pin: "78", device_uid: 338 });
          expect(await matrixBooking(id)).toMatchObject({ status: "completed" });
          expect(await returnReservation(id)).toMatchObject({
            state: uncollected ? "reserved" : "collected", returned_at: null,
          });
          return id;
        }

        test("return VIS rejects anonymous and real customer actors before changing any state", async () => {
          const id = await matrixCheckout(returnIdentity);
          const { createToken } = await import("../../lib/auth.js");
          const customerToken = createToken(305, "customer"); // Actual active customer fixture.
          const before = await returnUnchangedState(id);
          const anonymous = await returnViaHttp(id, returnChecks, null);
          expect(anonymous.status).toBe(401);
          const customer = await returnViaHttp(id, returnChecks, customerToken);
          expect(customer.status).toBe(403);
          for (const staleToken of [createToken(304, "staff"), createToken(305, "staff")]) {
            expect((await returnViaHttp(id, returnChecks, staleToken)).status).toBe(401);
          }
          expect(await returnUnchangedState(id)).toEqual(before);
        });

        test("return VIS requires both explicit boolean confirmations and changes nothing on rejection", async () => {
          const id = await matrixCheckout(returnIdentity);
          const before = await returnUnchangedState(id);
          for (const body of [
            {},
            { physicalCardReturned: true },
            { x904ReadbackChecked: true },
            { physicalCardReturned: "true", x904ReadbackChecked: true },
            { physicalCardReturned: true, x904ReadbackChecked: false },
          ]) {
            const response = await returnViaHttp(id, body);
            expect({ status: response.status, code: response.body.code })
              .toEqual({ status: 400, code: "return_verification_required" });
            expect(await returnUnchangedState(id)).toEqual(before);
          }
        });

        test("return VIS holds an open booking and also a completed booking whose real worker grant remains active", async () => {
          const id = await matrixCheckout(returnIdentity);
          await matrixSnapshot(new Date(matrixStart.getTime() + 1000));
          await tick(new Date(matrixStart.getTime() + 2000));
          const issued = await commands();
          expect(issued).toHaveLength(1);
          const activate = issued[0];
          expect(activate).toMatchObject({ command_type: "ACTIVATE_USER", state: "queued", user_pin: "78" });
          const ackAt = new Date(matrixStart.getTime() + 10_000);
          await pool.query(
            "UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
            [activate.command_id, ackAt, JSON.stringify({ readBackConfirmed: true, deviceUid: 338, afterGroup: 1 })],
          );
          await matrixSnapshot(new Date(ackAt.getTime() + 1000), "78", 1);
          await tick(new Date(ackAt.getTime() + 2000));
          await setTestTime(new Date(ackAt.getTime() + 3000));
          expect(await grant(id)).toMatchObject({ access_state: "active", activated_at: ackAt });
          const booked = await matrixBooking(id);
          const collected = await request.post(`/api/admin/wa-bookings/${booked.order_number}/collect-vis`)
            .set("Authorization", "Bearer " + matrixAdminToken).send({ physicalCardHandedOver: true });
          expect({ status: collected.status, error: collected.body.error })
            .toEqual({ status: 200, error: undefined });
          const openBefore = await returnUnchangedState(id);
          const open = await returnViaHttp(id);
          expect({ status: open.status, code: open.body.code })
            .toEqual({ status: 409, code: "booking_still_open" });
          expect(await returnUnchangedState(id)).toEqual(openBefore);

          const completedAt = new Date(matrixDay + "T09:01:00+07:00");
          await setTestTime(completedAt);
          const { completeBooking } = await import("../../lib/bookingLifecycle.js");
          expect(await completeBooking(id, { userName: "isolated scheduler", userRole: "system" }, completedAt))
            .toMatchObject({ ok: true, withoutCheckin: true });
          expect(await grant(id)).toMatchObject({ access_state: "active" });
          const activeBefore = await returnUnchangedState(id);
          const active = await returnViaHttp(id);
          expect({ status: active.status, code: active.body.code })
            .toEqual({ status: 409, code: "access_still_pending" });
          expect(await returnUnchangedState(id)).toEqual(activeBefore);
        });

        test("return VIS rejects stale Group 2 evidence even when handover and the last valid suspend ACK precede it", async () => {
          const id = await expiredVisForReturn();
          // Advance both clocks; keep original handover, command and snapshot
          // timestamps intact so freshness is the only failed read-back guard.
          await setTestTime(new Date(Date.now()+11*60_000));
          const proof = (await pool.query(
            `SELECT s.observed_at, now()-s.observed_at > interval '10 minutes' AS stale,
                    s.observed_at > r.collected_at AS after_handover,
                    c.completed_at <= s.observed_at AS after_ack,
                    c.command_type,c.state,c.result,
                    (SELECT u FROM jsonb_array_elements(s.users) u WHERE u->>'pin'='78') AS machine
               FROM sport_center.gym_vis_card_reservations r
               CROSS JOIN LATERAL (SELECT * FROM sport_center.gym_x904_access_snapshots WHERE device_serial=r.device_serial ORDER BY observed_at DESC LIMIT 1) s
               CROSS JOIN LATERAL (SELECT * FROM sport_center.x904_user_commands WHERE device_serial=r.device_serial AND user_pin=r.user_pin ORDER BY created_at DESC,command_id DESC LIMIT 1) c
               WHERE r.booking_id=$1`, [id],
          )).rows[0];
          expect(proof).toMatchObject({
            stale: true, after_handover: true, after_ack: true,
            command_type: "SUSPEND_USER", state: "completed",
            result: { readBackConfirmed: true, deviceUid: 338, afterGroup: 2 },
            machine: { pin: "78", group: 2, role: 0 },
          });
          const before = await returnUnchangedState(id);
          const response = await returnViaHttp(id);
          expect({ status: response.status, code: response.body.code })
            .toEqual({ status: 409, code: "x904_readback_missing" });
          expect(await returnUnchangedState(id)).toEqual(before);
        });

        test.each(["newest Group 1 snapshot", "wrong device UID in suspend ACK"])("return VIS rejects %s without releasing the card", async invalidProof => {
          const id = await expiredVisForReturn();
          if (invalidProof === "newest Group 1 snapshot") {
            await matrixSnapshot(new Date(Date.now() + 1000), "78", 1);
          } else {
            await pool.query("UPDATE sport_center.x904_user_commands SET result=jsonb_set(result,'{deviceUid}','999'::jsonb) WHERE user_pin='78' AND command_type='SUSPEND_USER'");
          }
          const before = await returnUnchangedState(id);
          const response = await returnViaHttp(id);
          expect({ status: response.status, code: response.body.code })
            .toEqual({ status: 409, code: "x904_readback_missing" });
          expect(await returnUnchangedState(id)).toEqual(before);
        });

        test("return of an uncollected auto-activated VIS requires suspend proof for the same access grant", async () => {
          const id = await expiredVisForReturn(true);
          // Corrupt only the simulated external-command association. A safe Group 2
          // snapshot and UID alone must not replace the same-grant suspend proof.
          await pool.query(
            "UPDATE sport_center.x904_user_commands SET payload=jsonb_set(payload,'{accessId}',to_jsonb('another-grant'::text)) WHERE user_pin='78' AND command_type='SUSPEND_USER'",
          );
          const before = await returnUnchangedState(id);
          const response = await returnViaHttp(id);
          expect({ status: response.status, code: response.body.code })
            .toEqual({ status: 409, code: "vis_suspend_proof_missing" });
          expect(await returnUnchangedState(id)).toEqual(before);
        });

        test.each([false, true])("expired VIS return is state-idempotent, records the server actor and permits real HTTP reuse (uncollected=%s)", async uncollected => {
          const id = await expiredVisForReturn(uncollected);
          const before = await returnUnchangedState(id);
          const expectedSnapshot = (await pool.query(
            "SELECT observed_at FROM sport_center.gym_x904_access_snapshots WHERE device_serial='TDBD234200545' ORDER BY observed_at DESC LIMIT 1",
          )).rows[0].observed_at as Date;
          const accepted = await returnViaHttp(id, { ...returnChecks, returnedBy: "FORGED CLIENT ACTOR" });
          expect({ status: accepted.status, error: accepted.body.error })
            .toEqual({ status: 200, error: undefined });
          expect(accepted.body).toMatchObject({ success: true, cardCode: "VIS001", state: "returned", deviceSnapshotAt: expectedSnapshot.toISOString() });
          const returned = await returnUnchangedState(id);
          expect(returned.reservation).toMatchObject({
            id: before.reservation.id, state: "returned", returned_at: expect.any(Date),
            collected_at: before.reservation.collected_at,
            booking_id: id, payment_id: before.reservation.payment_id,
          });
          expect(returned.booking).toEqual(before.booking);
          expect(returned.payment).toEqual(before.payment);
          expect(returned.access).toEqual(before.access);
          expect(returned.commands).toEqual(before.commands);
          expect(returned.counts).toEqual(before.counts);
          expect(returned.audits).toHaveLength(1);
          expect(returned.audits[0]).toMatchObject({
            user_name: "TEST BOOKING ADMIN", action: "gym_guest_vis_card_returned", entity_id: id,
            after: { cardCode: "VIS001", returnState: "returned", deviceSnapshotAt: expectedSnapshot.toISOString() },
          });

          const replay = await returnViaHttp(id);
          expect(replay.status).toBe(200);
          expect(replay.body).toMatchObject({ success: true, state: "returned", deviceSnapshotAt: null });
          const replayed = await returnUnchangedState(id);
          expect(replayed.reservation).toEqual(returned.reservation); // No timestamp rewrite.
          expect(replayed.booking).toEqual(returned.booking);
          expect(replayed.payment).toEqual(returned.payment);
          expect(replayed.access).toEqual(returned.access);
          expect(replayed.commands).toEqual(returned.commands);
          expect(replayed.counts).toEqual(returned.counts);
          // Existing route audits each successful attempt, after the state transaction.
          // Do not falsely claim exactly-once or transactional audit semantics.
          expect(replayed.audits).toHaveLength(2);
          expect(replayed.audits.every((row: any) => row.user_name === "TEST BOOKING ADMIN")).toBe(true);

          const reuseAt = new Date(matrixStart.getTime() + 24 * 3600000);
          const reuseDay = reuseAt.toISOString().slice(0, 10); // matrixStart is 08:00 WIB.
          await setTestTime(reuseAt);
          const { createToken } = await import("../../lib/auth.js");
          matrixAdminToken = createToken(306, "admin");
          adminToken = createToken(303, "finance");
          await matrixSnapshot(new Date(reuseAt.getTime() - 1000));
          const secondBooking = await submit(true, reuseDay, "MATRIX RETURNED VIS NEXT GUEST", "", false);
          expect({ status: secondBooking.status, error: secondBooking.body.error })
            .toEqual({ status: 201, error: undefined });
          const secondId = Number(secondBooking.body.id);
          await matrixConfirm(secondId);
          const reused = await returnReservation(secondId);
          expect(reused).toMatchObject({
            state: "reserved", card_code: "VIS001", user_pin: "78", device_uid: 338,
            booking_id: secondId, returned_at: null, collected_at: null,
          });
          expect(reused.id).not.toBe(returned.reservation.id);
          expect(reused.payment_id).not.toBe(returned.reservation.payment_id);
          expect(await returnReservation(id)).toEqual(returned.reservation);
          const secondAccess = await grant(secondId);
          expect(secondAccess).toMatchObject({ user_pin: "78", device_uid: 338, access_state: "pending", activated_at: null });
          expect(secondAccess.access_id).not.toBe(returned.access.access_id);
          expect(await grant(id)).toEqual(returned.access);
          expect(await counts()).toEqual({ bookings: 2, payments: 2, grants: 2 });
          expect(await commands()).toEqual(returned.commands); // Reuse is not a new device ACK.
        });
      });

      test.each([variants[0], variants[1]])("field booking admin: $identity booking, one paid confirmation and complete guarded X904 lifecycle", async s => {
        const badLogin = await request.post("/api/auth/login").send({
          email: "field-admin@isolated.invalid", password: "NotTheIsolatedTestPassword",
        });
        expect(badLogin.status).toBe(401);
        const loggedIn = await request.post("/api/auth/login").send({
          email: "field-admin@isolated.invalid", password: "IsolatedFieldAdmin-905-Only",
        });
        expect(loggedIn.status).toBe(200);
        expect(loggedIn.body.user).toMatchObject({ id: 307, role: "admin_booking" });
        const fieldAdminToken = String(loggedIn.body.token);
        expect(fieldAdminToken.length).toBeGreaterThan(20);
        matrixAdminToken = fieldAdminToken;
        const id = await matrixCheckout(s, false, true);
        const p = await payment(id);
        expect(p.status).not.toBe("confirmed");
        const denied = await request.patch("/api/payments/" + p.id)
          .set("Authorization", "Bearer " + fieldAdminToken).send({ status: "confirmed" });
        expect(denied.status).toBe(403);
        expect((await payment(id)).status).not.toBe("confirmed");
        expect(await commands()).toHaveLength(0);
        await matrixConfirm(id);
        await matrixLifecycle(id, s);
      });
      test("adjacent Admin PIN payment and witnessed VIS handover create two distinct activation commands", async () => {
        delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
        const adminPin = variants[0];
        const adminCard = variants[1];
        const pinBookingId = await matrixCheckout(adminPin, false);
        const cardBookingId = await matrixCheckout(adminCard, false);
        expect(await counts()).toEqual({ bookings: 2, payments: 2, grants: 2 });
        await matrixSnapshot(new Date(matrixStart.getTime() - 1000));
        const started = performance.now();
        await Promise.all([matrixConfirm(pinBookingId), matrixConfirm(cardBookingId)]);
        expect(await grant(cardBookingId)).toMatchObject({verification_state:"pending",access_state:"pending"});
        expect((await commands()).filter((c:any)=>c.user_pin===adminCard.pin)).toHaveLength(0);
        const handed=await request.post("/api/bookings/"+cardBookingId+"/x904-admin-card-handover").set("Authorization","Bearer "+matrixAdminToken).send(await currentHandoverReview(cardBookingId));
        expect({status:handed.status,error:handed.body.error}).toEqual({status:200,error:undefined});
        await tick(new Date(matrixStart.getTime()+2000));
        let queued: any[] = [];
        for (let i = 0; i < 120; i++) {
          queued = (await commands()).filter((c: any) => c.command_type === "ACTIVATE_USER");
          if (queued.length >= 2) break;
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        const elapsed = performance.now() - started;
        console.info("ISOLATED_TWO_BOOKINGS_WAKE_MS", Math.round(elapsed));
        expect(elapsed).toBeLessThan(5000);
        expect(queued).toHaveLength(2);
        expect(new Set(queued.map((c: any) => c.user_pin))).toEqual(new Set([adminPin.pin, adminCard.pin]));
        expect(new Set(queued.map((c: any) => Number(c.payload.expectedUid)))).toEqual(new Set([adminPin.uid, adminCard.uid]));
        expect(new Set(queued.map((c: any) => Number(c.payload.accessId))).size).toBe(2);
        expect(await grant(pinBookingId)).toMatchObject({ access_state: "pending", verification_state: "verified" });
        expect(await grant(cardBookingId)).toMatchObject({ access_state: "pending", verification_state: "verified" });
        expect(await counts()).toEqual({ bookings: 2, payments: 2, grants: 2 });
      });
      test("future public VIS signed scan works with default LAN check-in enabled and signed-only flag OFF", async () => {
        const publicCard = variants.find(s => s.source === "gym_public_guest" && s.identity === "card")!;
        const id = await matrixCheckout(publicCard);
        // This is the actual DEV default: no separate signed-only flag, while
        // the normal authenticated LAN check-in path remains on by default.
        process.env.GYM_X904_NONMEMBER_BOOKING_CHECKIN_ENABLED = "false";
        delete process.env.GYM_X904_PAID_GUEST_LAN_CHECKIN_ENABLED;
        await matrixLifecycle(id, publicCard, false, true);
        const reservation = (await pool.query("SELECT state,collected_at FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows[0];
        expect(reservation).toMatchObject({ state: "reserved", collected_at: null });
        expect((await matrixBooking(id)).checked_in_at).not.toBeNull();
      });
      test("SC-1801: previously held paid VIS is revalidated on witnessed handover only with fresh Group 2, no new payment or ACK", async () => {
        const entry: MatrixIdentity={source:"gym_public_guest",identity:"card",pin:"78",uid:338,name:"VIS 001"};
        const id=await matrixCheckout(entry);
        const booking=await matrixBooking(id), paid=await payment(id);
        expect(await grant(id)).toMatchObject({identity_type:"card",access_state:"pending",verification_state:"verified"});
        const realNow=new Date((await pool.query("SELECT now() AS time")).rows[0].time);
        const todayWib=new Intl.DateTimeFormat("en-CA",{
          timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit",
        }).format(realNow);
        const closeAt=new Date(todayWib+"T23:00:00+07:00");
        // Real DB clock for the source parity check, while the test still
        // uses only its disposable local PostgreSQL and synthetic booking.
        if (realNow >= closeAt) {
          expect(closeAt.getTime()).toBeLessThanOrEqual(realNow.getTime());
          return;
        }
        const approvedAt=new Date(realNow.getTime()-60_000);
        await pool.query("UPDATE sport_center.sport_bookings SET booking_date=$2 WHERE id=$1",[id,todayWib]);
        await pool.query("UPDATE sport_center.sport_payments SET confirmed_at=$2 WHERE id=$1",[paid.id,approvedAt]);
        await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='review_required',confirmed_at=$2,expires_at=$3 WHERE booking_id=$1",
          [id,approvedAt,closeAt]);
        await matrixSnapshot(new Date(realNow.getTime()-11*60_000));
        const denied=await request.post(`/api/admin/wa-bookings/${booking.order_number}/collect-vis`)
          .set("Authorization","Bearer "+matrixAdminToken).send({physicalCardHandedOver:true});
        expect(denied.status).toBe(409);
        expect(await grant(id)).toMatchObject({access_state:"review_required",activated_at:null});
        await matrixSnapshot(new Date(realNow.getTime()-1000));
        // Even an old completed command for THIS grant makes automatic
        // recovery unsafe; no replay of an unknown device transition.
        const heldGrant=await grant(id);
        await pool.query(
          "INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key,state,created_at) VALUES('TDBD234200545','ACTIVATE_USER','78',$1,301,$2,'completed',$3)",
          [JSON.stringify({source:"AUTO_NONMEMBER_GYM_12H",accessId:Number(heldGrant.access_id),expectedUid:338}),
           "SC1801-UNATTRIBUTED-COMMAND-"+String(id),new Date(realNow.getTime()-3000)]);
        const commandDenied=await request.post(`/api/admin/wa-bookings/${booking.order_number}/collect-vis`)
          .set("Authorization","Bearer "+matrixAdminToken).send({physicalCardHandedOver:true});
        expect(commandDenied.status).toBe(409);
        expect(await grant(id)).toMatchObject({access_state:"review_required",activated_at:null});
        await pool.query("DELETE FROM sport_center.x904_user_commands WHERE idempotency_key=$1",["SC1801-UNATTRIBUTED-COMMAND-"+String(id)]);
        const accepted=await request.post(`/api/admin/wa-bookings/${booking.order_number}/collect-vis`)
          .set("Authorization","Bearer "+matrixAdminToken).send({physicalCardHandedOver:true});
        expect({status:accepted.status,error:accepted.body.error}).toEqual({status:200,error:undefined});
        expect(accepted.body).toMatchObject({cardCode:"VIS001",state:"collected"});
        expect(await grant(id)).toMatchObject({access_state:"pending",verification_state:"verified",activated_at:null});
        expect((await pool.query("SELECT state,collected_at FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows[0])
          .toMatchObject({state:"collected",collected_at:expect.any(Date)});
        expect(await counts()).toEqual({bookings:1,payments:1,grants:1});
        expect(await commands()).toHaveLength(0); // Handover never claims a device ACK.
        // Existing worker must pick up the same recovered grant automatically.
        await tick(new Date(realNow.getTime()+2000));
        const queued=await commands();
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({command_type:"ACTIVATE_USER",state:"queued",user_pin:"78"});
        const ackAt=new Date(realNow.getTime()+4000);
        await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$2,result=$3 WHERE command_id=$1",
          [queued[0].command_id,ackAt,JSON.stringify({readBackConfirmed:true,deviceUid:338,afterGroup:1})]);
        await matrixSnapshot(new Date(realNow.getTime()+5000),"78",1);
        await tick(new Date(realNow.getTime()+6000));
        expect(await grant(id)).toMatchObject({access_state:"active",activated_at:ackAt});
        const replay=await request.post(`/api/admin/wa-bookings/${booking.order_number}/collect-vis`)
          .set("Authorization","Bearer "+matrixAdminToken).send({physicalCardHandedOver:true});
        expect(replay.status).toBe(200);
        expect(await counts()).toEqual({bookings:1,payments:1,grants:1});
      });
      test.each([variants[0], variants[1]])("authorized Admin $identity checkout confirms in one payment request and completes lifecycle", async s => {
        const id = await matrixCheckout(s, false, true);
        expect((await payment(id)).status).toBe("confirmed");
        await matrixLifecycle(id, s);
      });
      test.each([variants[0], variants[1]])("field staff $identity checkout holds payment until one authorized confirmation", async s => {
        const { createToken } = await import("../../lib/auth.js");
        matrixAdminToken = createToken(302, "staff");
        const id = await matrixCheckout(s, false, true);
        expect((await payment(id)).status).not.toBe("confirmed");
        expect(await commands()).toHaveLength(0);
        await matrixConfirm(id);
        await matrixLifecycle(id, s);
      });
      test.each(variants)("full real route $source $identity: booking to payment, ACK, daily check-in and expiry without rewriting grant state", async s => {
        const id = await matrixCheckout(s);
        await matrixLifecycle(id, s);
      });
      test("mid-process newly registered public VIS guest retains payment and recovers through existing staff PIN approval", async () => {
        const visitor = "MATRIX NEWLY REGISTERED VISITOR";
        const response = await submit(true, matrixDay, visitor, "", false);
        expect(response.status).toBe(201);
        const id = Number(response.body.id);
        expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 0 });
        // An independent on-device enrollment and approved registry appears
        // after real checkout. No booking/payment/grant identity is rewritten.
        await pool.query("INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','701',344,$1,0)", [visitor]);
        await pool.query("INSERT INTO sport_center.x904_verified_nonmember_identities(device_serial,user_pin,device_uid,display_name,verification_state,verified_by,verified_at) VALUES('TDBD234200545','701',344,$1,'verified','isolated-enrollment-fixture',now())", [visitor]);
        await matrixSnapshot(new Date(matrixStart.getTime() - 500));
        const confirmed = await matrixConfirm(id);
        expect(confirmed.body.gymAccess).toMatchObject({ state: "identity_review_required", action: "verify_pin_identity" });
        expect(await matrixReadAccess(id)).toMatchObject({ paymentConfirmed: true, gymAccess: { state: "identity_review_required", action: "verify_pin_identity" } });
        const { createToken } = await import("../../lib/auth.js");
        expect((await request.get(`/api/bookings/${id}/x904-paid-access`)).status).toBe(401);
        for (const [actorId, role, expectedStatus] of [[305, "customer", 403], [304, "staff", 401], [305, "staff", 401]] as const) {
          const denied = await request.get(`/api/bookings/${id}/x904-paid-access`)
            .set("Authorization", "Bearer " + createToken(actorId, role));
          expect(denied.status).toBe(expectedStatus);
        }
        const originalPayment = await payment(id);
        expect(originalPayment.status).toBe("confirmed");
        expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 0 });
        expect(await commands()).toHaveLength(0);
        await matrixSnapshot(new Date(matrixStart.getTime() - 200), "701", 2, "WRONG SNAPSHOT PERSON");
        expect((await approve(id)).status).toBe(409);
        expect(await grant(id)).toBeUndefined();
        expect(await commands()).toHaveLength(0);
        await matrixSnapshot(new Date(matrixStart.getTime() - 100));
        const expectedIdentity = { expectedUserPin: "701", expectedDeviceUid: 344, expectedDisplayName: visitor };
        // Finance may read the result of its payment confirmation, but its
        // authority never becomes permission to attest a customer's PIN.
        const financeApproval = await request.post(`/api/bookings/${id}/x904-guest-pin-approve`)
          .set("Authorization", "Bearer " + adminToken).send({ ...attest, ...expectedIdentity });
        expect(financeApproval.status).toBe(403);
        expect(await grant(id)).toBeUndefined();
        const attestIdentity = (expected: Record<string, unknown>) => request
          .post(`/api/bookings/${id}/x904-guest-pin-approve`)
          .set("Authorization", "Bearer " + token).send({ ...attest, ...expected });
        expect((await attestIdentity({ expectedUserPin: "701" })).status).toBe(400);
        for (const stale of [
          { ...expectedIdentity, expectedUserPin: "702" },
          { ...expectedIdentity, expectedDeviceUid: 999 },
          { ...expectedIdentity, expectedDisplayName: "STALE DISPLAYED IDENTITY" },
        ]) {
          const denied = await attestIdentity(stale);
          expect(denied.status).toBe(409);
          expect(denied.body.code).toBe("identity_changed_since_review");
          expect(await grant(id)).toBeUndefined();
          expect(await commands()).toHaveLength(0);
        }
        expect((await attestIdentity(expectedIdentity)).status).toBe(200);
        const approvedGrant = await grant(id);
        // A later independent device inventory change must invalidate the
        // old review even when its grant/audit already exists.
        await pool.query("UPDATE sport_center.gym_x904_lan_users SET device_uid=999 WHERE user_pin='701'");
        const staleReplay = await attestIdentity(expectedIdentity);
        expect(staleReplay.status).toBe(409);
        expect(staleReplay.body.code).toBe("identity_changed_since_review");
        expect(await grant(id)).toEqual(approvedGrant);
        expect(await commands()).toHaveLength(0);
        expect(await matrixReadAccess(id)).toMatchObject({ paymentConfirmed: true, gymAccess: { state: "identity_review_required", action: "review" } });
        expect((await matrixConfirm(id)).body.gymAccess).toMatchObject({ state: "identity_review_required", action: "review" });
        expect(await counts()).toEqual({ bookings: 1, payments: 1, grants: 1 });
        await pool.query("UPDATE sport_center.gym_x904_lan_users SET device_uid=344 WHERE user_pin='701'");
        await matrixSnapshot(new Date(matrixStart.getTime() - 100));
        expect((await attestIdentity(expectedIdentity)).status).toBe(200);
        expect((await payment(id)).id).toBe(originalPayment.id);
        const identity: MatrixIdentity = { source: "gym_public_guest", identity: "pin", pin: "701", uid: 344, name: visitor };
        await matrixLifecycle(id, identity, true);
      });
      describe("verified refund HTTP and real financial ledgers", () => {
        const recipient = { name: "TEST REFUND CUSTOMER", bankName: "TEST BANK", accountNumber: "1234567890" };
        let savedMatrixDay = "";
        let financialDay = "";
        let savedMatrixStart: Date;
        const commandCancellationMigration = "migrations/20261209_verified_booking_refunds_command_cancellation.sql";
        beforeAll(async () => {
          await waitForX904FastWakeIdle();
          // The financial suite intentionally uses historical JS booking time
          // and the real SQL transaction clock. Its genuine command RLS needs
          // now()=transaction_timestamp(); preserve all fixture dependencies.
          expect(await isolatedClock!.useTransactionClock()).toEqual({
            oidPreserved: true, sameTransactionClock: true,
          });
          // Match production SELECT visibility and its lack of a general UPDATE
          // policy. INSERT keeps this suite's historical snapshot-clock boundary;
          // the refund cancellation policy and restricted app role are real.
          await pool.query(`ALTER TABLE sport_center.x904_user_commands ENABLE ROW LEVEL SECURITY;
            CREATE POLICY x904_ci_command_read ON sport_center.x904_user_commands FOR SELECT TO sport_center_app
              USING(device_serial='TDBD234200545');
            CREATE POLICY x904_ci_command_insert ON sport_center.x904_user_commands FOR INSERT TO sport_center_app
              WITH CHECK(device_serial='TDBD234200545' AND state='queued' AND attempts=0
                AND lease_token IS NULL AND leased_until IS NULL AND requested_by=301
                AND command_type IN ('ACTIVATE_USER','SUSPEND_USER')
                AND payload->>'source'='AUTO_NONMEMBER_GYM_12H');`);
          await pool.query(readFileSync(commandCancellationMigration, "utf8"));
          // Model another application writer with existing source/mirror access,
          // but no access to private refund requests or recipient account data.
          await ensureFixtureRole("isolated_refund_legacy_writer");
          await pool.query("GRANT USAGE ON SCHEMA sport_center,public TO isolated_refund_legacy_writer");
          for (const table of ["sport_center.sport_bookings", "sport_center.sport_payments", "sport_center.bank_mutations",
            "sport_center.booking_groups", "public.sport_bookings", "public.sport_payments"]) {
            await pool.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ${table} TO isolated_refund_legacy_writer`);
            await pool.query(`CREATE POLICY isolated_refund_legacy_writer ON ${table} FOR ALL TO isolated_refund_legacy_writer USING(true) WITH CHECK(true)`);
          }
          await pool.query("GRANT USAGE,SELECT ON SEQUENCE sport_center.sport_bookings_id_seq,sport_center.sport_payments_id_seq TO isolated_refund_legacy_writer");
        });
        async function legacyWrite(statement: string, args: unknown[] = [], hiddenByRls = false) {
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            if (hiddenByRls) await client.query("GRANT SELECT ON sport_center.booking_refund_requests,sport_center.booking_refund_scope,sport_center.booking_refund_payments TO isolated_refund_legacy_writer");
            await client.query("SET LOCAL ROLE isolated_refund_legacy_writer");
            return await client.query(statement, args);
          } finally {
            await client.query("ROLLBACK");
            client.release();
          }
        }
        beforeEach(async () => {
          savedMatrixDay = matrixDay; savedMatrixStart = matrixStart;
          const now = (await pool.query("SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date::text AS day,((now() AT TIME ZONE 'Asia/Jakarta')::date-1)::text AS booking_day")).rows[0];
          // Exercise booking/activation on a past open business day; bank
          // evidence and delayed ACK delivery use the real DB clock. The VIS
          // fixture below translates its SQL snapshot clock at confirmation.
          // CI therefore also works outside 06:00–23:00 WIB.
          financialDay = now.day; matrixDay = now.booking_day;
          matrixStart = new Date(matrixDay + "T08:00:00+07:00");
          jest.setSystemTime(matrixStart);
          const { createToken } = await import("../../lib/auth.js");
          token = createToken(302, "staff"); adminToken = createToken(303, "finance"); matrixAdminToken = createToken(306, "admin");
          await pool.query("TRUNCATE sport_center.gym_x904_access_snapshots");
          await matrixSnapshot(new Date(matrixStart.getTime() - 1000));
        });
        afterEach(() => { matrixDay = savedMatrixDay; matrixStart = savedMatrixStart; });

        function requestBody(id: number, suffix = "one") {
          return { idempotencyKey: `isolated-refund-${id}-${suffix}`, reason: "ISOLATED CUSTOMER REFUND", recipient };
        }
        function askRefund(id: number, body: any = requestBody(id), actorToken: string | null = token) {
          let call = request.post(`/api/bookings/${id}/refunds`);
          if (actorToken) call = call.set("Authorization", "Bearer " + actorToken);
          return call.send(body);
        }
        async function makeRefund(id: number) {
          const response = await askRefund(id);
          expect({ status: response.status, code: response.body.code, error: response.body.error }).toEqual({ status: 201, code: undefined, error: undefined });
          return response.body.request;
        }
        async function original(id: number, taxAmount = 0) {
          const p = await payment(id);
          await pool.query("SELECT sport_center.test_seed_refund_original($1,$2)", [p.id, taxAmount]);
          return p;
        }
        async function bankOut(amount = "30000.00", overrides: Record<string, unknown> = {}) {
          const row: Record<string, unknown> = {
            company_id: 5, bank_account_id: "TEST-ACCOUNT", transaction_date: financialDay,
            description: "BANK TRANSFER TO TEST REFUND CUSTOMER", credit_amount: "0.00", debit_amount: amount,
            amount, direction: "OUT", mutation_key: "isolated-bank-" + randomUUID(),
            source_classification: "bank_statement", status: "unmatched", ...overrides,
          };
          const columns = Object.keys(row);
          const inserted = (await pool.query(`INSERT INTO sport_center.bank_mutations (${columns.map(ident).join(",")}) VALUES (${columns.map((_, i) => "$" + (i + 1)).join(",")}) RETURNING id`, Object.values(row))).rows[0];
          const reference = "TEST-REFUND-" + inserted.id;
          await pool.query("UPDATE sport_center.bank_mutations SET raw_payload=$2::jsonb WHERE id=$1", [inserted.id, JSON.stringify({ bank_reference: reference })]);
          return { id: Number(inserted.id), reference };
        }
        function verifyRefund(id: number, evidence: { id: number; reference: string }, extra: Record<string, unknown> = {}, actorToken: string | null = adminToken) {
          let call = request.post(`/api/booking-refunds/${id}/verify`);
          if (actorToken) call = call.set("Authorization", "Bearer " + actorToken);
          return call.send({ bankMutationId: evidence.id, transferReference: evidence.reference,
            proofUrl: "https://isolated.invalid/refund-proof.png", recipientConfirmed: true, ...extra });
        }
        async function financeState() {
          const tableNames = ["sport_center.booking_refund_requests", "sport_center.booking_refund_payments",
            "sport_center.booking_refund_scope", "public.sport_refunds", "public.sport_bookings", "public.sport_payments",
            "public.accounting_entries", "public.accounting_entry_lines", "public.fleet_ledger_entries", "public.gl_tax_lines",
            "sport_center.bank_mutations", "sport_center.bank_journal_entries", "sport_center.bank_account_balances", "sport_center.tax_transactions",
            "sport_center.accounting_journals", "sport_center.accounting_journal_lines", "sport_center.booking_history",
            "sport_center.booking_cancellations", "sport_center.audit_logs"];
          const values: Record<string, unknown> = {};
          for (const name of tableNames) values[name] = (await pool.query(`SELECT to_jsonb(t) AS row FROM ${name} t ORDER BY to_jsonb(t)::text`)).rows;
          values.bookings = (await pool.query("SELECT * FROM sport_center.sport_bookings ORDER BY id")).rows;
          values.payments = (await pool.query("SELECT * FROM sport_center.sport_payments ORDER BY id")).rows;
          values.commands = await commands();
          return values;
        }
        async function prepared(taxAmount = 0, identity = variants[0]) {
          const historicalVis = identity.source === "gym_public_guest" && identity.identity === "card";
          const id = await matrixCheckout(identity, !historicalVis);
          if (historicalVis) {
            // The real VIS allocator uses PostgreSQL now() for inventory age,
            // while the worker accepts the historical test clock. Supply its
            // actual SQL-clock snapshot, then translate fixture timestamps back
            // before simulating that day's worker. Do not create/verify a grant
            // or record a handover through test SQL.
            await matrixSnapshot((await pool.query("SELECT clock_timestamp() AS at")).rows[0].at);
            await matrixConfirm(id);
            const reserved = await pool.query(`UPDATE sport_center.gym_vis_card_reservations r
              SET reserved_at=p.confirmed_at,funds_verified_at=p.confirmed_at
              FROM sport_center.sport_payments p
              WHERE r.booking_id=$1 AND p.id=r.payment_id RETURNING r.id`, [id]);
            expect(reserved.rows).toHaveLength(1);
            expect(await grant(id)).toMatchObject({ identity_type: "card", verification_state: "verified", access_state: "pending", activated_at: null });
            await matrixSnapshot(new Date(matrixStart.getTime() - 1000));
          }
          const p = await original(id, taxAmount);
          const refund = await makeRefund(id); const evidence = await bankOut();
          return { id, p, refund, evidence };
        }

        test("administrative sessions are required and staff cannot approve financial refunds", async () => {
          const id = await matrixCheckout(variants[0]); await original(id);
          const { createToken } = await import("../../lib/auth.js");
          const before = await financeState();
          for (const [actorToken, status] of [[null, 401], [createToken(305, "customer"), 403], [createToken(304, "staff"), 401], [createToken(305, "staff"), 401]] as const) {
            expect((await askRefund(id, requestBody(id), actorToken)).status).toBe(status);
            expect(await financeState()).toEqual(before);
          }
          const refund = await makeRefund(id); const evidence = await bankOut();
          const pending = await financeState();
          expect((await verifyRefund(refund.id, evidence, {}, token)).status).toBe(403);
          expect((await request.get(`/api/booking-refunds/${refund.id}/bank-candidates`).set("Authorization", "Bearer " + token)).status).toBe(403);
          expect(await financeState()).toEqual(pending);
          const summary = await request.get(`/api/bookings/${id}/refunds`).set("Authorization", "Bearer " + token);
          expect(summary.body.capabilities).toEqual({ canRequest: true, canVerify: false });
        });

        test.each(["unpaid", "unverified"])("%s funds cannot become a refund request", async mode => {
          const id = mode === "unpaid" ? await matrixCreateUnpaidBooking(variants[0]) : await matrixCheckout(variants[0], false);
          const before = await financeState();
          const result = await askRefund(id);
          expect(result.status).toBe(409); expect(await financeState()).toEqual(before);
        });

        test("amount and group scope are server fixed; requests preserve money and are idempotent", async () => {
          const id = await matrixCheckout(variants[0]); const p = await original(id);
          const paymentBefore = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [p.id])).rows[0];
          const bookingBefore = await matrixBooking(id);
          expect((await askRefund(id, { ...requestBody(id), amount: "1.00" })).body.code).toBe("REFUND_AMOUNT_SERVER_FIXED");
          const refund = await makeRefund(id);
          expect(refund).toMatchObject({ status: "pending", amount: "30000.00", bookingIds: [id], requestedBy: { id: 302, name: "TEST OPERATOR", role: "staff" } });
          expect(await matrixBooking(id)).toEqual(bookingBefore);
          expect((await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [p.id])).rows[0]).toEqual(paymentBefore);
          const beforeReplay = await financeState();
          const replay = await askRefund(id);
          expect(replay.status).toBe(200); expect(replay.body.alreadyExists).toBe(true);
          expect((await askRefund(id, { ...requestBody(id), reason: "DIFFERENT REQUEST" })).status).toBe(409);
          expect((await askRefund(id, requestBody(id, "second"))).status).toBe(409);
          expect(await financeState()).toEqual(beforeReplay);
          const cancel = await request.patch(`/api/bookings/${id}`).set("Authorization", "Bearer " + matrixAdminToken).send({ status: "cancelled", adminNotes: "direct cancellation" });
          expect(cancel.status).toBe(409);
        });

        test("void requires finance, releases the payment reservation, and keeps its immutable audit", async () => {
          const { id, refund } = await prepared();
          const call = (bearer: string) => request.post(`/api/booking-refunds/${refund.id}/void`).set("Authorization", "Bearer " + bearer).send({ reason: "CUSTOMER RETAINS BOOKING" });
          expect((await call(token)).status).toBe(403);
          expect((await call(adminToken)).body.request.status).toBe("voided");
          expect((await payment(id)).status).toBe("confirmed"); expect((await matrixBooking(id)).status).toBe("confirmed");
          expect((await pool.query("SELECT reserved FROM sport_center.booking_refund_payments WHERE request_id=$1", [refund.id])).rows).toEqual([{ reserved: false }]);
          expect((await askRefund(id, requestBody(id, "after-void"))).status).toBe(201);
          await expect(appPool.query("UPDATE sport_center.booking_refund_requests SET reason='TAMPER' WHERE id=$1", [refund.id])).rejects.toHaveProperty("code", "23514");
        });

        test.each([0, 3000])("verified OUT posts an exact balanced refund including tax %i and preserves original confirmed receipts", async taxAmount => {
          const { id, p, refund, evidence } = await prepared(taxAmount);
          const candidates = await request.get(`/api/booking-refunds/${refund.id}/bank-candidates`).set("Authorization", "Bearer " + adminToken);
          expect(candidates.status).toBe(200);
          expect(candidates.body.candidates).toContainEqual(expect.objectContaining({ id: evidence.id, approvedAt: null }));
          const result = await verifyRefund(refund.id, evidence);
          expect({ status: result.status, code: result.body.code, error: result.body.error }).toEqual({ status: 200, code: undefined, error: undefined });
          expect(result.body.request).toMatchObject({ id: refund.id, status: "completed", amount: "30000.00", bankMutationId: evidence.id,
            verifiedBy: { id: 303, name: "TEST FINANCE", role: "finance" }, access: { state: "not_activated" } });
          expect((await matrixBooking(id)).status).toBe("refunded"); expect((await payment(id)).status).toBe("confirmed");
          const receipt = (await pool.query("SELECT * FROM public.sport_refunds WHERE sc_refund_request_id=$1", [refund.id])).rows[0];
          const mirrors = (await pool.query("SELECT p.id AS payment_id,b.id AS booking_id,p.status,p.source_payment_id,b.status AS booking_status FROM public.sport_payments p JOIN public.sport_bookings b ON b.id=p.booking_id WHERE p.source_payment_id=$1", [p.id])).rows[0];
          expect(receipt).toMatchObject({ status: "completed", payment_id: mirrors.payment_id, booking_id: mirrors.booking_id, bank_mutation_id: evidence.id, source_payment_ids: [p.id], source_booking_ids: [id] });
          expect(mirrors).toMatchObject({ status: "paid", booking_status: "refunded" });
          expect(Number(mirrors.source_payment_id)).toBe(p.id);
          const entries = (await pool.query("SELECT e.id,e.status,sum(l.debit)::text AS debit,sum(l.credit)::text AS credit FROM public.accounting_entries e JOIN public.accounting_entry_lines l ON l.entry_id=e.id WHERE e.id=ANY($1::int[]) GROUP BY e.id ORDER BY e.id", [[receipt.recognition_entry_id, receipt.outflow_entry_id]])).rows;
          expect(entries).toHaveLength(2);
          for (const entry of entries) { expect(entry.status).toBe("posted"); expect(Number(entry.debit)).toBe(30000); expect(Number(entry.credit)).toBe(30000); }
          const cash = (await pool.query("SELECT account_id,debit::text,credit::text FROM public.accounting_entry_lines WHERE entry_id=$1 ORDER BY id", [receipt.outflow_entry_id])).rows;
          expect(cash.map(row => [row.account_id, Number(row.debit), Number(row.credit)])).toEqual([[950003, 30000, 0], [950001, 0, 30000]]);
          expect((await pool.query("SELECT status,accounting_posted FROM sport_center.bank_mutations WHERE id=$1", [evidence.id])).rows[0]).toEqual({ status: "approved", accounting_posted: true });
          expect((await pool.query("SELECT count(*)::int AS n FROM sport_center.bank_journal_entries WHERE mutation_id=$1", [evidence.id])).rows[0].n).toBe(1);
          expect(Number((await pool.query("SELECT current_balance FROM sport_center.bank_account_balances WHERE bank_account_id='TEST-ACCOUNT' AND company_id=5")).rows[0].current_balance)).toBe(-30000);
          expect((await pool.query("SELECT count(*)::int AS n FROM sport_center.booking_history WHERE booking_id=$1 AND to_status='refunded'", [id])).rows[0].n).toBe(1);
          expect((await pool.query("SELECT refund_status,refund_amount FROM sport_center.booking_cancellations WHERE booking_id=$1", [id])).rows[0]).toMatchObject({ refund_status: "completed", refund_amount: "30000.00" });
          if (taxAmount) {
            expect(Number((await pool.query("SELECT sum(tax_amount)::text AS n FROM public.gl_tax_lines WHERE accounting_entry_id=$1", [receipt.recognition_entry_id])).rows[0].n)).toBe(-taxAmount);
            expect(Number((await pool.query("SELECT sum(tax_amount)::text AS n FROM sport_center.tax_transactions WHERE transaction_type='reversal'")).rows[0].n)).toBe(-taxAmount);
          }
        });

        test.each(["need_review", "auto_matched"])("import matcher state %s remains selectable and completes exactly one refund", async status => {
          const { id, p, refund, evidence } = await prepared();
          await pool.query("UPDATE sport_center.bank_mutations SET status=$2,transaction_type='REFUND' WHERE id=$1", [evidence.id, status]);
          const candidates = await request.get(`/api/booking-refunds/${refund.id}/bank-candidates`).set("Authorization", "Bearer " + adminToken);
          expect(candidates.status).toBe(200);
          expect(candidates.body.candidates).toContainEqual(expect.objectContaining({ id: evidence.id, status, approvedAt: null }));
          const result = await verifyRefund(refund.id, evidence);
          expect({ status: result.status, code: result.body.code, error: result.body.error }).toEqual({ status: 200, code: undefined, error: undefined });
          expect(result.body.request).toMatchObject({ status: "completed", bankMutationId: evidence.id });
          expect((await matrixBooking(id)).status).toBe("refunded");
          expect((await pool.query("SELECT status FROM sport_center.sport_payments WHERE id=$1", [p.id])).rows[0].status).toBe("confirmed");
          expect((await pool.query("SELECT status,accounting_posted FROM sport_center.bank_mutations WHERE id=$1", [evidence.id])).rows[0])
            .toEqual({ status: "approved", accounting_posted: true });
          expect((await pool.query("SELECT count(*)::int AS n FROM public.sport_refunds WHERE bank_mutation_id=$1", [evidence.id])).rows[0].n).toBe(1);
          expect((await pool.query("SELECT count(*)::int AS n FROM sport_center.bank_journal_entries WHERE mutation_id=$1", [evidence.id])).rows[0].n).toBe(1);
          expect(Number((await pool.query("SELECT current_balance FROM sport_center.bank_account_balances WHERE bank_account_id='TEST-ACCOUNT' AND company_id=5")).rows[0].current_balance)).toBe(-30000);
          const completed = await financeState();
          expect((await verifyRefund(refund.id, evidence)).status).toBe(200);
          expect(await financeState()).toEqual(completed);
        });

        test.each([
          ["wrong amount", { amount: "29999.00", debit_amount: "29999.00" }],
          ["incoming money", { direction: "IN", debit_amount: "0.00", credit_amount: "30000.00" }],
          ["other company", { company_id: 6 }],
          ["other bank", { bank_account_id: "WRONG-ACCOUNT" }],
          ["synthetic evidence", { source_classification: "synthetic", uat_marker: "fixture" }],
          ["already rejected", { status: "rejected" }],
          ["possible duplicate", { status: "duplicate_need_review" }],
        ] as const)("%s is rejected with no financial, booking, audit or bank approval change", async (_name, override) => {
          const id = await matrixCheckout(variants[0]); await original(id); const refund = await makeRefund(id);
          const evidence = await bankOut("30000.00", override); const before = await financeState();
          expect((await verifyRefund(refund.id, evidence)).status).toBe(409);
          expect(await financeState()).toEqual(before);
        });

        test.each([
          ["recipient not verified", { recipientConfirmed: false }, 400],
          ["insecure proof", { proofUrl: "http://isolated.invalid/proof.png" }, 400],
          ["different bank reference", { transferReference: "WRONG-REFERENCE" }, 409],
          ["client amount", { amount: "30000" }, 400],
        ] as const)("%s cannot mark a refund complete", async (_name, override, status) => {
          const { refund, evidence } = await prepared(); const before = await financeState();
          expect((await verifyRefund(refund.id, evidence, override)).status).toBe(status);
          expect(await financeState()).toEqual(before);
        });

        test("changed source payment is detected before bank approval or posting", async () => {
          const { p, refund, evidence } = await prepared();
          await pool.query("UPDATE sport_center.sport_payments SET provider_reference='CHANGED AFTER REQUEST' WHERE id=$1", [p.id]);
          const before = await financeState();
          const result = await verifyRefund(refund.id, evidence);
          expect(result.status).toBe(409); expect(result.body.code).toBe("REFUND_SCOPE_CHANGED");
          expect(await financeState()).toEqual(before);
        });

        test("new unverified receipt after request prevents stale full refund", async () => {
          const { id, refund, evidence } = await prepared();
          const cfg = getTableConfig(paymentsTable); const source = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE booking_id=$1", [id])).rows[0];
          const names = cfg.columns.map(c => c.name).filter(n => n !== "id");
          const row = { ...source, status: "waiting_confirmation", provider_id: "new-after-request", provider_order_id: "new-after-request", confirmed_at: null };
          await pool.query(`INSERT INTO sport_center.sport_payments (${names.map(ident).join(",")}) VALUES (${names.map((_, i) => "$" + (i + 1)).join(",")})`, names.map(n => row[n]));
          const before = await financeState();
          expect((await verifyRefund(refund.id, evidence)).status).toBe(409); expect(await financeState()).toEqual(before);
        });

        test.each(["need_review", "auto_matched"])("matcher state %s cannot reuse an OUT already approved for another transaction", async status => {
          const { refund, evidence } = await prepared();
          await pool.query("UPDATE sport_center.bank_mutations SET status=$2 WHERE id=$1", [evidence.id, status]);
          await pool.query("INSERT INTO sport_center.bank_reconciliation_matches(mutation_id,candidate_type,candidate_id,status) VALUES($1,'expense',777777,'approved')", [evidence.id]);
          const before = await financeState();
          const candidates = await request.get(`/api/booking-refunds/${refund.id}/bank-candidates`).set("Authorization", "Bearer " + adminToken);
          expect(candidates.status).toBe(200);
          expect(candidates.body.candidates).not.toContainEqual(expect.objectContaining({ id: evidence.id }));
          const result = await verifyRefund(refund.id, evidence);
          expect(result.status).toBe(409); expect(result.body.code).toBe("REFUND_BANK_MATCH_CONFLICT");
          expect(await financeState()).toEqual(before);
        });

        test.each(["unmatched", "need_review", "auto_matched"])("missing original journals roll back %s evidence approval", async status => {
          const id = await matrixCheckout(variants[0]); const refund = await makeRefund(id); const evidence = await bankOut("30000.00", { status });
          const before = await financeState();
          expect((await verifyRefund(refund.id, evidence)).status).toBe(409); expect(await financeState()).toEqual(before);
        });

        test("closed financial period rejects and rolls back the OUT approval", async () => {
          const { refund, evidence } = await prepared();
          await pool.query("INSERT INTO public.financial_periods(company_id,year,month,is_closed) VALUES(5,EXTRACT(YEAR FROM $1::date),EXTRACT(MONTH FROM $1::date),true)", [financialDay]);
          const before = await financeState(); const result = await verifyRefund(refund.id, evidence);
          expect(result.status).toBe(423); expect(result.body.code).toBe("REFUND_PERIOD_CLOSED"); expect(await financeState()).toEqual(before);
        });

        test.each([
          ["mandatory audit", "sport_center.audit_logs", "action <> 'BOOKING_REFUND_VERIFIED'"],
          ["booking history", "sport_center.booking_history", "to_status::text <> 'refunded'"],
          ["refund receipt", "sport_center.booking_cancellations", "refund_status <> 'completed'"],
          ["canonical journal", "public.accounting_entry_lines", "source_module IS DISTINCT FROM 'booking_refund'"],
        ] as const)("%s failure rolls back the entire verification", async (_name, tableName, predicate) => {
          const { refund, evidence } = await prepared(); const before = await financeState();
          await pool.query(`ALTER TABLE ${tableName} ADD CONSTRAINT isolated_refund_failure CHECK (${predicate}) NOT VALID`);
          try {
            expect((await verifyRefund(refund.id, evidence)).status).toBe(503); expect(await financeState()).toEqual(before);
          } finally { await pool.query(`ALTER TABLE ${tableName} DROP CONSTRAINT isolated_refund_failure`); }
        });

        test("concurrent retries produce one refund and reject replacement evidence", async () => {
          const { id, refund, evidence } = await prepared();
          const results = await Promise.all([verifyRefund(refund.id, evidence), verifyRefund(refund.id, evidence)]);
          expect(results.map(r => r.status)).toEqual([200, 200]); expect(results.filter(r => r.body.alreadyCompleted)).toHaveLength(1);
          expect((await pool.query("SELECT count(*)::int AS n FROM public.sport_refunds")).rows[0].n).toBe(1);
          expect((await pool.query("SELECT count(*)::int AS n FROM public.accounting_entries WHERE source::text IN ('sport_center_refund','sport_center_booking_refund')")).rows[0].n).toBe(2);
          const other = await bankOut(); const before = await financeState();
          expect((await verifyRefund(refund.id, other)).status).toBe(409); expect((await askRefund(id, requestBody(id, "again"))).status).toBe(409);
          expect(await financeState()).toEqual(before);
        });

        test("one OUT transfer cannot settle a second unrelated booking", async () => {
          const first = await prepared(); expect((await verifyRefund(first.refund.id, first.evidence)).status).toBe(200);
          // The unrelated Admin VIS booking must satisfy the SQL current-day INSERT policy.
          matrixDay = financialDay;
          // The refund suite uses the real SQL transaction clock. Refresh the
          // synthetic machine observation against that clock before selecting VIS.
          const sqlObservation = (await pool.query("SELECT now() AS at")).rows[0].at;
          await matrixSnapshot(new Date(sqlObservation.getTime() - 1000));
          const id = await matrixCheckout(variants[1]); await original(id); const refund = await makeRefund(id); const before = await financeState();
          expect((await verifyRefund(refund.id, first.evidence)).status).toBe(409); expect(await financeState()).toEqual(before);
        });

        test("group DP and settlement refund only the confirmed total once, with exact allocations", async () => {
          const first = await matrixCheckout(variants[0], false);
          // Admin VIS cannot be booked retroactively under its real INSERT policy.
          matrixDay = financialDay;
          // The refund suite uses the real SQL transaction clock. Refresh the
          // synthetic machine observation against that clock before selecting VIS.
          const sqlObservation = (await pool.query("SELECT now() AS at")).rows[0].at;
          await matrixSnapshot(new Date(sqlObservation.getTime() - 1000));
          const second = await matrixCheckout(variants[1], false);
          await matrixConfirm(first); await matrixConfirm(second);
          const one = await payment(first), two = await payment(second); const groupRef = "TEST-GROUP-" + first;
          await pool.query("INSERT INTO sport_center.booking_groups(group_ref,customer_phone,customer_name,total_payment,down_payment,is_dp_paid,status) VALUES($1,'628111222333','TEST REFUND CUSTOMER',60000,10000,true,'paid')", [groupRef]);
          await pool.query("UPDATE sport_center.sport_bookings SET group_ref=$2 WHERE id=ANY($1::int[])", [[first, second], groupRef]);
          await pool.query("UPDATE sport_center.sport_payments SET payment_type=CASE WHEN id=$1 THEN 'dp'::sport_center.payment_type ELSE 'pelunasan'::sport_center.payment_type END,amount=CASE WHEN id=$1 THEN 10000 ELSE 20000 END,net_amount=CASE WHEN id=$1 THEN 10000 ELSE 20000 END WHERE id=ANY($2::int[])", [one.id, [one.id, two.id]]);
          await pool.query("UPDATE sport_center.sport_payments SET bank_account_id='TEST-SECOND-INCOMING' WHERE id=$1", [two.id]);
          await original(first); await original(second);
          const refund = await makeRefund(second);
          expect(refund).toMatchObject({ bookingIds: [first, second], groupRef, amount: "30000.00" });
          const evidence = await bankOut(); const result = await verifyRefund(refund.id, evidence);
          expect({ status: result.status, code: result.body.code }).toEqual({ status: 200, code: undefined });
          expect((await matrixBooking(first)).status).toBe("refunded"); expect((await matrixBooking(second)).status).toBe("refunded");
          expect((await pool.query("SELECT status FROM sport_center.booking_groups WHERE group_ref=$1", [groupRef])).rows[0].status).toBe("cancelled");
          const receipt = (await pool.query("SELECT payment_id,source_payment_ids,refund_amount FROM public.sport_refunds")).rows[0];
          expect(receipt.payment_id).toBeNull(); expect(receipt.source_payment_ids).toEqual([one.id, two.id]); expect(Number(receipt.refund_amount)).toBe(30000);
          const cancellations = (await pool.query("SELECT refund_amount FROM sport_center.booking_cancellations ORDER BY booking_id")).rows;
          expect(cancellations.map(row => Number(row.refund_amount))).toEqual([15000, 15000]);
          // Existing merge/group endpoints must not reopen or redefine a
          // completed refund, even though they bypass the booking status API.
          for (const [statement, args] of [
            ["UPDATE sport_center.booking_groups SET status='paid' WHERE group_ref=$1", [groupRef]],
            ["UPDATE sport_center.booking_groups SET total_payment=1 WHERE group_ref=$1", [groupRef]],
            ["UPDATE sport_center.sport_bookings SET group_ref=NULL WHERE id=$1", [first]],
            ["UPDATE sport_center.sport_bookings SET group_ref='OTHER-GROUP' WHERE id=$1", [second]],
          ] as const) await expect(appPool.query(statement, [...args])).rejects.toHaveProperty("code", "23514");
          await expect(pool.query("DELETE FROM sport_center.booking_groups WHERE group_ref=$1", [groupRef])).rejects.toHaveProperty("code", "23514");
          const source = await matrixBooking(first), cfg = getTableConfig(bookingsTable);
          const columns = cfg.columns.map(column => column.name).filter(name => name !== "id");
          const clone = { ...source, status: "pending_payment", order_number: source.order_number + "-REFUND-GROUP-INSERT" };
          const insertSql = `INSERT INTO sport_center.sport_bookings (${columns.map(ident).join(",")}) VALUES (${columns.map((_, i) => "$" + (i + 1)).join(",")}) RETURNING id`;
          await expect(appPool.query(insertSql, columns.map(name => clone[name]))).rejects.toHaveProperty("code", "23514");
          const outside = (await appPool.query(insertSql, columns.map(name => name === "group_ref" ? null : clone[name]))).rows[0];
          await expect(appPool.query("UPDATE sport_center.sport_bookings SET group_ref=$2 WHERE id=$1", [outside.id, groupRef])).rejects.toHaveProperty("code", "23514");
          await appPool.query("UPDATE sport_center.booking_groups SET notes='Administrative follow-up only' WHERE group_ref=$1", [groupRef]);
          expect((await pool.query("SELECT status FROM sport_center.booking_groups WHERE group_ref=$1", [groupRef])).rows[0].status).toBe("cancelled");
        });

        test("a prior-day transfer uses its statement date while verification is recorded today", async () => {
          const id = await matrixCheckout(variants[0]); const p = await payment(id);
          await pool.query("UPDATE sport_center.sport_payments SET paid_at=now()-interval '2 days',confirmed_at=now()-interval '2 days' WHERE id=$1", [p.id]);
          await original(id); const refund = await makeRefund(id);
          const yesterday = (await pool.query("SELECT ((now() AT TIME ZONE 'Asia/Jakarta')::date-1)::text AS day")).rows[0].day;
          const evidence = await bankOut("30000.00", { transaction_date: yesterday });
          const result = await verifyRefund(refund.id, evidence);
          expect({ status: result.status, code: result.body.code }).toEqual({ status: 200, code: undefined });
          const row = (await pool.query("SELECT (refunded_at AT TIME ZONE 'Asia/Jakarta')::date::text AS refunded_day,(verified_at AT TIME ZONE 'Asia/Jakarta')::date::text AS verified_day FROM public.sport_refunds")).rows[0];
          expect(row).toEqual({ refunded_day: yesterday, verified_day: financialDay });
        });

        test("a legacy refund receipt stays visible to the unprivileged duplicate guard", async () => {
          const { id, p, refund, evidence } = await prepared();
          const mirror = (await pool.query("SELECT id,booking_id FROM public.sport_payments WHERE source_payment_id=$1", [p.id])).rows[0];
          await pool.query("INSERT INTO public.sport_refunds(company_id,booking_id,payment_id,refund_number,refund_amount,refund_reason,status) VALUES(5,$1,$2,'LEGACY-REFUND',30000,'EARLIER REFUND','completed')", [mirror.booking_id, mirror.id]);
          const before = await financeState();
          expect((await verifyRefund(refund.id, evidence)).status).toBe(409); expect(await financeState()).toEqual(before);
          expect((await matrixBooking(id)).status).toBe("confirmed");
        });

        test("a compatible already posted OUT is adopted without a second bank debit", async () => {
          const { refund, evidence } = await prepared();
          const entry = (await pool.query(`INSERT INTO public.accounting_entries
            (entry_number,journal_id,date,ref,status,entry_status,source,source_id,total_debit,total_credit,company_id,provider_reference,created_by_id)
            VALUES($1,951002,$2::date,$1,'draft','DRAFT','bank_reconciliation',$3,30000,30000,5,$4,'isolated-test-fixture') RETURNING id`,
            ["ADOPT-OUT-" + evidence.id, financialDay, evidence.id, evidence.reference])).rows[0];
          await pool.query("INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit,company_id) VALUES($1,950003,30000,0,5),($1,950001,0,30000,5)", [entry.id]);
          await pool.query("UPDATE public.accounting_entries SET status='posted',entry_status='POSTED' WHERE id=$1", [entry.id]);
          await pool.query(`INSERT INTO public.bank_mutations(bank_account_id,transaction_date,amount,direction,mutation_key,company_id,
            status,accounting_posted,journal_entry_id,bank_reference,source_app,source_table,source_id,source_classification)
            VALUES('952001',$1::date,30000,'OUT',$2,5,'approved',true,$3,$4,'sport_center','bank_mutations',$5,'bank_statement')`,
            [financialDay,"public-out-"+evidence.id,entry.id,evidence.reference,evidence.id]);
          const journalId = "ADOPT-SC-" + evidence.id;
          await pool.query(`UPDATE sport_center.bank_mutations SET status='approved',transaction_type='REFUND',approved_by='TEST IMPORT',
            approved_at=now(),accounting_posted=true,journal_id=$2 WHERE id=$1`, [evidence.id,journalId]);
          await pool.query(`INSERT INTO sport_center.bank_journal_entries(company_id,journal_id,mutation_id,direction,amount,
            debit_account_code,debit_account_name,credit_account_code,credit_account_name,memo,candidate_type,candidate_id)
            VALUES(5,$1,$2,'OUT',30000,'2002','LEGACY REFUND','1104','LEGACY BANK','EXISTING APPROVED OUT','expense',900002)`, [journalId,evidence.id]);
          const result = await verifyRefund(refund.id, evidence);
          expect({ status: result.status, code: result.body.code }).toEqual({ status: 200, code: undefined });
          const receipt = (await pool.query("SELECT outflow_entry_id FROM public.sport_refunds WHERE sc_refund_request_id=$1", [refund.id])).rows[0];
          expect(receipt.outflow_entry_id).toBe(entry.id);
          expect((await pool.query("SELECT count(*)::int AS n FROM public.accounting_entries")).rows[0].n).toBe(3);
          expect((await pool.query("SELECT count(*)::int AS n FROM sport_center.bank_journal_entries WHERE mutation_id=$1", [evidence.id])).rows[0].n).toBe(1);
          expect(Number((await pool.query("SELECT current_balance FROM sport_center.bank_account_balances WHERE bank_account_id='TEST-ACCOUNT' AND company_id=5")).rows[0].current_balance)).toBe(-30000);
          expect(Number((await pool.query("SELECT sum(credit)::text AS credit FROM public.accounting_entry_lines WHERE account_id=950001")).rows[0].credit)).toBe(30000);
        });

        test("completed refund stays final across legacy booking, payment and bank updates", async () => {
          const { id, p, refund, evidence } = await prepared(); expect((await verifyRefund(refund.id, evidence)).status).toBe(200);
          const before = await financeState();
          for (const status of ["confirmed", "refunded"]) {
            const response = await request.patch(`/api/bookings/${id}`).set("Authorization", "Bearer " + adminToken).send({ status });
            expect(response.status).toBe(409); expect(response.body.code).toBe("BOOKING_REFUND_FINAL");
          }
          for (const [sql, args] of [
            ["UPDATE sport_center.sport_payments SET amount=1 WHERE id=$1", [p.id]],
            ["UPDATE sport_center.sport_bookings SET status='confirmed' WHERE id=$1", [id]],
            ["UPDATE public.sport_bookings SET status='confirmed' WHERE sc_booking_id=$1", [id]],
            ["UPDATE public.sport_payments SET amount=1 WHERE source_payment_id=$1", [p.id]],
            ["UPDATE sport_center.bank_mutations SET amount=1 WHERE id=$1", [evidence.id]],
            ["UPDATE sport_center.bank_mutations SET debit_amount=1 WHERE id=$1", [evidence.id]],
            ["UPDATE sport_center.bank_mutations SET matched_payment_id=999 WHERE id=$1", [evidence.id]],
            ["UPDATE sport_center.booking_refund_requests SET amount=1 WHERE id=$1", [refund.id]],
            ["UPDATE public.sport_refunds SET refund_amount=1 WHERE sc_refund_request_id=$1", [refund.id]],
          ] as const) await expect(appPool.query(sql, [...args])).rejects.toThrow();
          await expect(pool.query("DELETE FROM sport_center.sport_payments WHERE id=$1", [p.id])).rejects.toHaveProperty("code", "23514");
          expect(await financeState()).toEqual(before);
        });

        test.each([false, true])("legacy writer preserves refund finality without refund visibility (SELECT granted: %s)", async hiddenByRls => {
          const { id, p, refund, evidence } = await prepared();
          const ordinary = [
            ["UPDATE sport_center.sport_payments SET amount=amount WHERE id=$1 RETURNING id", [p.id]],
            ["UPDATE public.sport_bookings SET status=status WHERE sc_booking_id=$1 RETURNING id", [id]],
            ["UPDATE public.sport_payments SET amount=amount WHERE source_payment_id=$1 RETURNING id", [p.id]],
            ["UPDATE sport_center.bank_mutations SET description=description WHERE id=$1 RETURNING id", [evidence.id]],
          ] as const;
          for (const [statement, args] of ordinary) expect((await legacyWrite(statement, [...args], hiddenByRls)).rowCount).toBe(1);
          expect((await verifyRefund(refund.id, evidence)).status).toBe(200);
          const before = await financeState();
          for (const [statement, args] of [
            ["UPDATE sport_center.sport_payments SET amount=1 WHERE id=$1", [p.id]],
            ["DELETE FROM sport_center.sport_payments WHERE id=$1", [p.id]],
            ["UPDATE public.sport_bookings SET status='confirmed' WHERE sc_booking_id=$1", [id]],
            ["UPDATE public.sport_payments SET amount=1 WHERE source_payment_id=$1", [p.id]],
            ["UPDATE sport_center.bank_mutations SET amount=1 WHERE id=$1", [evidence.id]],
          ] as const) await expect(legacyWrite(statement, [...args], hiddenByRls)).rejects.toHaveProperty("code", "23514");
          // These are guard-only privileges; recipient data stays inaccessible.
          if (hiddenByRls) expect((await legacyWrite("SELECT id FROM sport_center.booking_refund_requests", [], true)).rows).toEqual([]);
          else await expect(legacyWrite("SELECT id FROM sport_center.booking_refund_requests")).rejects.toHaveProperty("code", "42501");
          expect(await financeState()).toEqual(before);
        });

        test("legacy writer cannot reopen a refunded group or attach another booking", async () => {
          const id = await matrixCheckout(variants[0]); const groupRef = "LEGACY-REFUND-GROUP-" + id;
          await pool.query("INSERT INTO sport_center.booking_groups(group_ref,customer_phone,customer_name,total_payment,down_payment,is_dp_paid,status) VALUES($1,'628111222333','TEST REFUND CUSTOMER',30000,0,true,'paid')", [groupRef]);
          await pool.query("UPDATE sport_center.sport_bookings SET group_ref=$2 WHERE id=$1", [id, groupRef]);
          await original(id); const refund = await makeRefund(id), evidence = await bankOut();
          expect((await legacyWrite("UPDATE sport_center.booking_groups SET notes='FOLLOW UP' WHERE group_ref=$1", [groupRef])).rowCount).toBe(1);
          expect((await verifyRefund(refund.id, evidence)).status).toBe(200);
          expect((await legacyWrite("UPDATE sport_center.booking_groups SET notes='FOLLOW UP' WHERE group_ref=$1", [groupRef])).rowCount).toBe(1);
          // This outside Admin VIS booking is current-day; the refunded booking remains historical.
          matrixDay = financialDay;
          // The refund suite uses the real SQL transaction clock. Refresh the
          // synthetic machine observation against that clock before selecting VIS.
          const sqlObservation = (await pool.query("SELECT now() AS at")).rows[0].at;
          await matrixSnapshot(new Date(sqlObservation.getTime() - 1000));
          const outside = await matrixCreateUnpaidBooking(variants[1]);
          const before = await financeState();
          for (const [statement, args] of [
            ["UPDATE sport_center.booking_groups SET total_payment=1 WHERE group_ref=$1", [groupRef]],
            ["DELETE FROM sport_center.booking_groups WHERE group_ref=$1", [groupRef]],
            ["UPDATE sport_center.sport_bookings SET group_ref=NULL WHERE id=$1", [id]],
            ["UPDATE sport_center.sport_bookings SET group_ref=$2 WHERE id=$1", [outside, groupRef]],
          ] as const) await expect(legacyWrite(statement, [...args])).rejects.toHaveProperty("code", "23514");
          const cfg = getTableConfig(bookingsTable), source = await matrixBooking(outside);
          const columns = cfg.columns.map(column => column.name).filter(name => name !== "id");
          const clone = { ...source, group_ref: groupRef, order_number: source.order_number + "-LEGACY-INSERT" };
          await expect(legacyWrite(`INSERT INTO sport_center.sport_bookings (${columns.map(ident).join(",")}) VALUES (${columns.map((_, i) => "$" + (i + 1)).join(",")})`, columns.map(name => clone[name]))).rejects.toHaveProperty("code", "23514");
          const p = await payment(id), paymentCfg = getTableConfig(paymentsTable);
          const receipt = (await pool.query("SELECT * FROM sport_center.sport_payments WHERE id=$1", [p.id])).rows[0];
          const paymentColumns = paymentCfg.columns.map(column => column.name).filter(name => name !== "id");
          const newReceipt = { ...receipt, provider_id: "LEGACY-AFTER-REFUND", provider_order_id: "LEGACY-AFTER-REFUND" };
          await expect(legacyWrite(`INSERT INTO sport_center.sport_payments (${paymentColumns.map(ident).join(",")}) VALUES (${paymentColumns.map((_, i) => "$" + (i + 1)).join(",")})`, paymentColumns.map(name => newReceipt[name]))).rejects.toHaveProperty("code", "23514");
          expect(await financeState()).toEqual(before);
        });

        test.each(["claimed", "failed", "wrong_uid"])("%s activation evidence never claims a completed physical closure", async commandState => {
          const { id, refund, evidence } = await prepared();
          await tick(new Date(matrixStart.getTime() + 2000));
          const activate = (await commands())[0];
          expect(activate.command_type).toBe("ACTIVATE_USER");
          await pool.query("UPDATE sport_center.x904_user_commands SET state=$2,attempts=1,completed_at=CASE WHEN $2='claimed' THEN NULL ELSE now() END,result=$3::jsonb WHERE command_id=$1",
            [activate.command_id, commandState === "wrong_uid" ? "completed" : commandState,
              JSON.stringify(commandState === "wrong_uid" ? { readBackConfirmed: true, deviceUid: 999, afterGroup: 1 } : { readBackConfirmed: false, errorCode: "NO_VERIFIED_ACK" })]);
          if (commandState !== "claimed") await pool.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='review_required' WHERE booking_id=$1", [id]);
          const result = await verifyRefund(refund.id, evidence);
          expect(result.status).toBe(200);
          expect(result.body.request.access.state).toBe(commandState === "claimed" ? "closing_pending" : "review_required");
          const details = await request.get(`/api/bookings/${id}/refunds`).set("Authorization", "Bearer " + adminToken);
          expect(details.body.requests[0].access.state).toBe(commandState === "claimed" ? "closing_pending" : "review_required");
          expect((await commands())[0].state).toBe(commandState === "wrong_uid" ? "completed" : commandState);
        });

        test.each([variants[0], variants[3]])("a claimed $identity activation is closed only after its late ACK and a verified suspension", async identity => {
          const { id, refund, evidence } = await prepared(0, identity);
          const sentAt = new Date(matrixStart.getTime() + 2000);
          const activatedAt = new Date(matrixStart.getTime() + 10000);
          await tick(sentAt);
          const activate = (await commands())[0];
          // Only external command-fixture timestamps are translated. Its
          // physical action happened on the booking day, but its ACK is not
          // delivered until today's refund/expiry sweep.
          await pool.query("UPDATE sport_center.x904_user_commands SET state='claimed',attempts=1,created_at=$2 WHERE command_id=$1", [activate.command_id,sentAt]);
          const result = await verifyRefund(refund.id, evidence);
          expect(result.status).toBe(200); expect(result.body.request.access.state).toBe("closing_pending");
          await processX904NonmemberDailyAccess(db as any,(await pool.query("SELECT clock_timestamp() AS at")).rows[0].at,true);
          expect(await commands()).toEqual([expect.objectContaining({command_id:activate.command_id,state:"claimed"})]);
          await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=$3,result=$2::jsonb WHERE command_id=$1",
            [activate.command_id,JSON.stringify({readBackConfirmed:true,deviceUid:identity.uid,afterGroup:1}),activatedAt]);
          // This fresh SQL-clock snapshot follows both the historical action
          // and its delayed report; it cannot backdate a physical suspension.
          const observed = (await pool.query("SELECT clock_timestamp() AS at")).rows[0].at;
          await matrixSnapshot(observed,identity.pin,1);
          await processX904NonmemberDailyAccess(db as any,(await pool.query("SELECT clock_timestamp() AS at")).rows[0].at,true);
          expect((await grant(id)).activated_at).toEqual(activatedAt);
          const suspend = (await commands()).find((command:any)=>command.command_type==="SUSPEND_USER");
          expect(suspend).toMatchObject({state:"queued",user_pin:identity.pin});
          const waiting = await request.get(`/api/bookings/${id}/refunds`).set("Authorization","Bearer "+adminToken);
          expect(["closing_pending","review_required"]).toContain(waiting.body.requests[0].access.state);
          await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=clock_timestamp(),result=$2::jsonb WHERE command_id=$1",
            [suspend.command_id,JSON.stringify({readBackConfirmed:true,deviceUid:identity.uid,afterGroup:2})]);
          await new Promise(resolve => setTimeout(resolve, 5));
          const closedObservation = (await pool.query("SELECT clock_timestamp() AS at")).rows[0].at;
          await matrixSnapshot(closedObservation,identity.pin,2);
          await processX904NonmemberDailyAccess(db as any,(await pool.query("SELECT clock_timestamp() AS at")).rows[0].at,true);
          const closed = await request.get(`/api/bookings/${id}/refunds`).set("Authorization","Bearer "+adminToken);
          expect(closed.body.requests[0].access.state).toBe("closed");
          expect((await commands()).filter((command:any)=>command.command_type==="SUSPEND_USER")).toHaveLength(1);
          expect((await payment(id)).status).toBe("confirmed");
        });

        test("command RLS exposes no general update authority and needs a posted refund receipt", async () => {
          const policies = await pool.query(`SELECT policyname,cmd,qual,with_check FROM pg_policies
            WHERE schemaname='sport_center' AND tablename='x904_user_commands'
              AND 'sport_center_app'=ANY(roles) AND cmd IN ('ALL','UPDATE')`);
          expect(policies.rows).toEqual([expect.objectContaining({
            policyname: "booking_refund_cancel_queued_activation", cmd: "UPDATE",
          })]);
          expect(policies.rows[0].qual).not.toBe("true");
          expect(policies.rows[0].with_check).not.toBe("true");
          const role = (await appPool.query("SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
          expect(role).toEqual({ current_user: "sport_center_app", rolsuper: false, rolbypassrls: false });
          const { refund } = await prepared();
          await tick(new Date(matrixStart.getTime() + 2000));
          const activate = (await commands())[0];
          const before = await financeState();
          const denied = await appPool.query(`UPDATE sport_center.x904_user_commands
            SET state='cancelled',completed_at=now(),
              result=jsonb_build_object('readBackConfirmed',false,'errorCode','BOOKING_REFUNDED','refundRequestId',$2::int)
            WHERE command_id=$1`, [activate.command_id, refund.id]);
          expect(denied.rowCount).toBe(0);
          expect(await financeState()).toEqual(before);
        });

        test("missing command UPDATE policy fails closed and rolls back all refund effects", async () => {
          const { refund, evidence } = await prepared();
          await tick(new Date(matrixStart.getTime() + 2000));
          const activate = (await commands())[0];
          expect(activate).toMatchObject({ command_type: "ACTIVATE_USER", state: "queued" });
          const before = await financeState();
          await pool.query("DROP POLICY booking_refund_cancel_queued_activation ON sport_center.x904_user_commands");
          try {
            // SELECT must keep seeing this row even when UPDATE silently sees none.
            expect((await appPool.query("SELECT command_id,state FROM sport_center.x904_user_commands WHERE command_id=$1", [activate.command_id])).rows)
              .toEqual([{ command_id: activate.command_id, state: "queued" }]);
            const response = await verifyRefund(refund.id, evidence);
            expect(response.status).toBe(409);
            expect(response.body.code).toBe("REFUND_ACCESS_QUEUE_NOT_CANCELLED");
            expect(await financeState()).toEqual(before);
          } finally {
            await pool.query(readFileSync(commandCancellationMigration, "utf8"));
          }
        });

        test.each([
          ["result", `NEW.result=NEW.result || '{"unverifiedExtra":true}'::jsonb;`],
          ["timestamp", "NEW.completed_at=NEW.completed_at-interval '1 second';"],
          ["identity payload", `NEW.payload=jsonb_set(NEW.payload,'{expectedUid}','999'::jsonb);`],
          ["attempt counter", "NEW.attempts=OLD.attempts+1;"],
        ])("command cancellation rejects altered %s inside the real refund transaction", async (_field, mutate) => {
          const { refund, evidence } = await prepared();
          await tick(new Date(matrixStart.getTime() + 2000));
          const before = await financeState();
          // Inject only an unintended NEW-row change at the command boundary.
          // The normal HTTP transaction creates its genuine receipt authority.
          await pool.query(`CREATE FUNCTION sport_center.test_refund_command_fault() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF NEW.result->>'errorCode'='BOOKING_REFUNDED' THEN ${mutate} END IF;
              RETURN NEW;
            END $$;
            CREATE TRIGGER aaa_test_refund_command_fault BEFORE UPDATE ON sport_center.x904_user_commands
              FOR EACH ROW EXECUTE FUNCTION sport_center.test_refund_command_fault();`);
          try {
            const response = await verifyRefund(refund.id, evidence);
            expect(response.status).toBe(503);
            expect(response.body.code).toBe("REFUND_UNAVAILABLE");
            expect(await financeState()).toEqual(before);
          } finally {
            await pool.query(`DROP TRIGGER aaa_test_refund_command_fault ON sport_center.x904_user_commands;
              DROP FUNCTION sport_center.test_refund_command_fault();`);
          }
        });

        test.each([
          ["source", "MANUAL_OPERATOR"],
          ["accessId", "another-access"],
          ["expectedUid", "999"],
        ])("refund preserves an unrelated queued command with different %s", async (key, value) => {
          const { refund, evidence } = await prepared();
          await tick(new Date(matrixStart.getTime() + 2000));
          const activate = (await commands())[0];
          await pool.query("UPDATE sport_center.x904_user_commands SET payload=jsonb_set(payload,ARRAY[$2::text],to_jsonb($3::text)) WHERE command_id=$1",
            [activate.command_id, key, value]);
          const unrelated = await commands();
          const response = await verifyRefund(refund.id, evidence);
          expect(response.status).toBe(200);
          expect(await commands()).toEqual(unrelated);
        });

        test.each(["DEV column grants", "PROD table grants"])("refund cancels queued activation under %s without inventing a physical transition", async grantProfile => {
          if (grantProfile === "DEV column grants") {
            // Table-level REVOKE also removes grants on its columns. Recreate
            // DEV's actual profile: only the migration's three UPDATE columns.
            await pool.query("REVOKE UPDATE ON sport_center.x904_user_commands FROM sport_center_app");
            await pool.query("GRANT UPDATE(state,completed_at,result) ON sport_center.x904_user_commands TO sport_center_app");
          }
          try {
            const privileges = (await appPool.query(`SELECT
              has_table_privilege(current_user,'sport_center.x904_user_commands','UPDATE') AS table_update,
              has_column_privilege(current_user,'sport_center.x904_user_commands','state','UPDATE') AS state_update,
              has_column_privilege(current_user,'sport_center.x904_user_commands','payload','UPDATE') AS payload_update`)).rows[0];
            expect(privileges).toEqual({
              table_update: grantProfile === "PROD table grants", state_update: true,
              payload_update: grantProfile === "PROD table grants",
            });
            const { id, refund, evidence } = await prepared(0, variants[3]);
            await tick(new Date(matrixStart.getTime() + 2000));
            const activate = (await commands())[0];
            expect(activate).toMatchObject({ command_type: "ACTIVATE_USER", state: "queued" });
            const result = await verifyRefund(refund.id, evidence);
            expect(result.status).toBe(200); expect(result.body.request.access.state).toBe("not_activated");
            expect(await commands()).toEqual([{
              ...activate, state: "cancelled", completed_at: expect.any(Date),
              result: { readBackConfirmed: false, errorCode: "BOOKING_REFUNDED", refundRequestId: refund.id },
            }]);
            const reservation = (await pool.query("SELECT returned_at FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1", [id])).rows[0];
            expect(reservation.returned_at).toBeNull();
            expect((await payment(id)).status).toBe("confirmed");
            const completed = await financeState();
            expect((await appPool.query("UPDATE sport_center.x904_user_commands SET state='queued' WHERE command_id=$1", [activate.command_id])).rowCount).toBe(0);
            const replay = await verifyRefund(refund.id, evidence);
            expect(replay.status).toBe(200); expect(replay.body.alreadyCompleted).toBe(true);
            expect(await financeState()).toEqual(completed);
          } finally {
            await pool.query("GRANT UPDATE ON sport_center.x904_user_commands TO sport_center_app");
          }
        });
      });
    });

    test("real PostgreSQL RLS allows only matching signed X904 evidence writes", async()=>{
      // Staged migration is evaluated against the same non-bypass application
      // role as the actual Express runtime, not a mocked privileged client.
      await pool.query("ALTER TABLE sport_center.gym_x904_verification_evidence ADD COLUMN verification_method text");
      await pool.query("ALTER TABLE sport_center.gym_x904_raw_events ENABLE ROW LEVEL SECURITY");
      await pool.query("ALTER TABLE sport_center.gym_x904_verification_evidence ENABLE ROW LEVEL SECURITY");
      await pool.query(readFileSync("migrations/20261112_x904_attested_ingress_backend_rls.sql","utf8"));
      const serial="TDBD234200545", pin="700", index=301, id="a".repeat(64);
      const raw=Buffer.alloc(40);
      raw.writeUInt16LE(index+1,0);raw.write(pin,2,"ascii");
      raw[26]=15;raw[31]=255;
      const rawHex=raw.toString("hex");
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs VALUES($1,$2,302,'2026-11-12 20:15:00',$3,$4)",
        [serial,pin,id,index]);
      await appPool.query("INSERT INTO sport_center.gym_x904_raw_events(event_id,device_serial,user_pin,device_time,attendance_status,verification_type) VALUES($1,$2,$3,'2026-11-12 20:15:00',255,15)",
        [id,serial,pin]);
      await appPool.query("INSERT INTO sport_center.gym_x904_verification_evidence(device_serial,event_index,user_pin,source_event_id,capture_source,evidence_status,verification_code,verification_method,raw_hex) VALUES($1,$2,$3,$4,'trusted_vmsc_ingress','protocol_verified',15,'face',$5)",
        [serial,index,pin,id,rawHex]);
      const present=await appPool.query("SELECT event_index FROM sport_center.gym_x904_verification_evidence WHERE event_index=$1",[index]);
      expect(present.rows).toHaveLength(1);
      const invalidId="f".repeat(64);
      await expect(appPool.query("INSERT INTO sport_center.gym_x904_raw_events(event_id,device_serial,user_pin,device_time,attendance_status,verification_type) VALUES($1,$2,$3,'2026-11-12 20:16:00',255,15)",
        [invalidId,serial,pin])).rejects.toThrow();
      const badRaw=Buffer.from(raw);
      badRaw[31]=2;
      await expect(appPool.query("INSERT INTO sport_center.gym_x904_verification_evidence(device_serial,event_index,user_pin,source_event_id,capture_source,evidence_status,verification_code,verification_method,raw_hex) VALUES($1,302,$2,$3,'trusted_vmsc_ingress','protocol_verified',15,'face',$4)",
        [serial,pin,id,badRaw.toString("hex")])).rejects.toThrow();
      // An existing unverified raw capture can be promoted only when the
      // verified immutable log still ties the PIN, serial and event together.
      const legacyId="c".repeat(64),legacyIndex=303;
      const old=Buffer.alloc(40);
      old.writeUInt16LE(legacyIndex+1,0);old.write(pin,2,"ascii");
      old[26]=15;old[31]=255;
      await pool.query("INSERT INTO sport_center.gym_x904_lan_logs VALUES($1,$2,304,'2026-11-12 20:20:00',$3,$4)",
        [serial,pin,legacyId,legacyIndex]);
      await pool.query("INSERT INTO sport_center.gym_x904_verification_evidence(device_serial,event_index,user_pin,source_event_id,capture_source,evidence_status,verification_code,verification_method,raw_hex) VALUES($1,$2,$3,$4,'vmsc_automated','unverified',15,'unknown',$5)",
        [serial,legacyIndex,pin,legacyId,old.toString("hex")]);
      const promoted=await appPool.query("UPDATE sport_center.gym_x904_verification_evidence SET capture_source='trusted_vmsc_ingress',evidence_status='protocol_verified',verification_method='face' WHERE event_index=$1 RETURNING event_index",[legacyIndex]);
      expect(promoted.rows).toHaveLength(1);
      await expect(appPool.query("UPDATE sport_center.gym_x904_verification_evidence SET raw_hex=$1 WHERE event_index=$2",
        [badRaw.toString("hex"),legacyIndex])).rejects.toThrow();
    });
  },
);
