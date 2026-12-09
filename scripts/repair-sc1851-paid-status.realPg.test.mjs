import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, it } from "node:test";

// The CI invokes this file from the workspace root; resolve the already
// installed API dependency explicitly rather than relying on root hoisting.
const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const pg = require("pg");
const enabled = process.env.SC1851_REPAIR_TESTS === "enabled";
const databaseName = "sc1851_repair_isolated";
const sql = await readFile(new URL("./repair-sc1851-paid-status-20261210.sql", import.meta.url), "utf8");
const fixture = await readFile(new URL("./repair-sc1851-paid-status.fixture.sql", import.meta.url), "utf8");

function localTarget(raw) {
  const url = new URL(raw || "");
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol), "LOCAL_PG_PROTOCOL_REQUIRED");
  assert.equal(url.hostname, "127.0.0.1", "LOCAL_PG_HOST_REQUIRED");
  assert.equal(url.port, "55444", "LOCAL_PG_PORT_REQUIRED");
  assert.equal(url.pathname, "/" + databaseName, "DISPOSABLE_DATABASE_REQUIRED");
  assert.equal(decodeURIComponent(url.username), "postgres", "LOCAL_FIXTURE_OWNER_REQUIRED");
  assert.equal(url.search, "", "CONNECTION_OVERRIDES_FORBIDDEN");
  assert.equal(url.hash, "", "CONNECTION_FRAGMENT_FORBIDDEN");
  return url;
}

describe("SC1851 guarded incident repair — real PostgreSQL17", { skip: !enabled, concurrency: false, timeout: 60000 }, () => {
  let client;
  let target;
  let validated = false;
  let notices = [];

  async function adminQuery(query, values) {
    const url = new URL(target);
    url.pathname = "/postgres";
    const admin = new pg.Client({
      connectionString: url.href, connectionTimeoutMillis: 5000,
      statement_timeout: 15000, query_timeout: 20000,
      application_name: "sc1851-repair-isolated-tests",
    });
    try {
      await admin.connect();
      const { rows } = await admin.query("SELECT current_setting('server_version_num')::integer AS version");
      assert.ok(rows[0].version >= 170000 && rows[0].version < 180000, "POSTGRESQL17_REQUIRED");
      return await admin.query(query, values);
    } finally {
      await admin.end();
    }
  }

  before(async () => {
    target = localTarget(process.env.SC1851_REPAIR_TEST_DATABASE_URL);
    const exists = await adminQuery("SELECT 1 FROM pg_database WHERE datname=$1", [databaseName]);
    if (exists.rowCount === 0) {
      // Fixed identifier, never taken from an arbitrary environment or fixture.
      await adminQuery('CREATE DATABASE "sc1851_repair_isolated" OWNER postgres');
    }
    client = new pg.Client({ connectionString: target.href, connectionTimeoutMillis: 5000 });
    client.on("notice", (notice) => notices.push(notice.message));
    await client.connect();
    const actual = await client.query(
      "SELECT current_database() AS database, current_user AS role",
    );
    // Published localhost Docker ports can have a private server-side address;
    // the exact client target above is the connection boundary.
    assert.deepEqual(actual.rows[0], { database: databaseName, role: "postgres" });
    validated = true;
  });

  beforeEach(async () => {
    await client.query("ROLLBACK");
    await client.query(fixture);
    notices = [];
  });

  after(async () => {
    if (!client) return;
    try {
      await client.query("ROLLBACK").catch(() => {});
      if (validated) {
        // Clean only this disposable database's synthetic objects. DROP DATABASE
        // would request shared-cluster lifecycle work while other suites run.
        // The empty dedicated database can be removed when the cluster is idle.
        await client.query(
          "DROP SCHEMA IF EXISTS sport_center CASCADE; " +
          "DROP TABLE IF EXISTS public.sport_refunds CASCADE; " +
          "DROP TABLE IF EXISTS public.sport_bookings CASCADE;",
        );
        const remaining = await client.query(
          "SELECT to_regnamespace('sport_center') IS NULL " +
          "AND to_regclass('public.sport_refunds') IS NULL " +
          "AND to_regclass('public.sport_bookings') IS NULL AS empty",
        );
        assert.equal(remaining.rows[0].empty, true, "SYNTHETIC_FIXTURE_CLEANUP_REQUIRED");
      }
    } finally {
      await client.end();
    }
  });

  async function runRepair() {
    try {
      await client.query(sql);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }

  async function snapshot() {
    const { rows } = await client.query(
      "SELECT jsonb_build_object(" +
        "'bookings',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.sport_bookings t)," +
        "'mirrors',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM public.sport_bookings t)," +
        "'payments',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.sport_payments t)," +
        "'outbox',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.payment_accounting_outbox t)," +
        "'journals',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.accounting_journals t)," +
        "'journalLines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.accounting_journal_lines t)," +
        "'history',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.booking_history t)," +
        "'audit',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM sport_center.audit_logs t)," +
        "'cancellations',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM sport_center.booking_cancellations t)," +
        "'refundRequests',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM sport_center.booking_refund_requests t)," +
        "'refundScope',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY request_id,booking_id),'[]'::jsonb) FROM sport_center.booking_refund_scope t)," +
        "'refundPayments',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY request_id,payment_id),'[]'::jsonb) FROM sport_center.booking_refund_payments t)," +
        "'publicRefunds',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM public.sport_refunds t)," +
        "'grants',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY access_id),'[]'::jsonb) FROM sport_center.x904_nonmember_daily_access t)," +
        "'custody',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM sport_center.gym_vis_card_reservations t)," +
        "'commands',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM sport_center.x904_user_commands t)" +
      ") AS state",
    );
    return rows[0].state;
  }

  async function expectAtomicRejection(expected) {
    const before = await snapshot();
    await assert.rejects(runRepair(), expected);
    assert.deepEqual(await snapshot(), before, "every business row and audit/history must roll back");
  }

  function withoutStatus(row) {
    const { status, updated_at, ...rest } = row;
    return rest;
  }

  it("corrects only the paid booking and canonical mirror, with attributable history/audit", async () => {
    const before = await snapshot();
    await runRepair();
    const after = await snapshot();
    const booking = after.bookings.find((row) => row.id === 1887);
    const mirror = after.mirrors.find((row) => row.id === 16301);
    assert.equal(booking.status, "confirmed");
    assert.equal(mirror.status, "confirmed");
    assert.equal(booking.updated_at, mirror.updated_at);
    assert.notEqual(booking.updated_at, before.bookings[0].updated_at);
    assert.deepEqual(withoutStatus(booking), withoutStatus(before.bookings[0]));
    assert.deepEqual(withoutStatus(mirror), withoutStatus(before.mirrors[0]));
    assert.deepEqual(after.bookings[1], before.bookings[1], "unrelated booking is unchanged");
    assert.deepEqual(after.mirrors[1], before.mirrors[1], "unrelated mirror is unchanged");
    for (const key of ["payments","outbox","journals","journalLines","cancellations",
      "refundRequests","refundScope","refundPayments","publicRefunds","grants","custody","commands"]) {
      assert.deepEqual(after[key], before[key], key + " is unchanged");
    }
    assert.equal(booking.checked_in_at, null);
    assert.equal(booking.completed_at, null);
    assert.equal(after.history.length, 2);
    assert.deepEqual(after.history[0], before.history[0]);
    const history = after.history[1];
    assert.equal(history.from_status, "pending_payment");
    assert.equal(history.to_status, "confirmed");
    assert.equal(history.changed_by, null);
    assert.equal(history.changed_by_name, "database-session:postgres");
    assert.equal(after.audit.length, 1);
    const audit = after.audit[0];
    assert.equal(audit.user_id, null);
    assert.equal(audit.user_name, "database-session:postgres");
    assert.equal(audit.user_role, "database-maintenance");
    assert.equal(audit.after.history_id, history.id);
    assert.equal(audit.after.payment_id, 923);
    assert.equal(audit.after.outbox_id, 126515);
    assert.equal(audit.after.journal_id, 19666);
    assert.equal(audit.after.application_user_impersonated, false);
    assert.equal(audit.after.identity_or_attendance_created, false);
    assert.equal(audit.after.database_session_user, "postgres");
    assert.equal(audit.after.database_current_role, "postgres");
    assert.equal("customer_email" in audit.before || "customer_email" in audit.after, false);
  });

  it("repeats as an exact no-op without another timestamp, history, or audit", async () => {
    await runRepair();
    const applied = await snapshot();
    notices = [];
    await runRepair();
    assert.deepEqual(await snapshot(), applied);
    assert.ok(notices.some((text) => text.startsWith("SC1851_REPAIR_ALREADY_APPLIED")));
  });

  const evidenceChanges = [
    ["different booking order", "UPDATE sport_center.sport_bookings SET order_number='QA-WRONG' WHERE id=1887", /BOOKING_EVIDENCE_CHANGED/],
    ["changed payment amount", "UPDATE sport_center.sport_payments SET amount=29000 WHERE id=923", /PAYMENT_EVIDENCE_CHANGED/],
    ["rejected receipt", "UPDATE sport_center.sport_payments SET status='rejected' WHERE id=923", /PAYMENT_EVIDENCE_CHANGED/],
    ["unposted outbox", "UPDATE sport_center.payment_accounting_outbox SET status='pending' WHERE id=126515", /OUTBOX_EVIDENCE_CHANGED/],
    ["unrelated journal source", "UPDATE sport_center.accounting_journals SET source_id='924' WHERE id=19666", /JOURNAL_EVIDENCE_CHANGED/],
    ["unbalanced journal lines", "UPDATE sport_center.accounting_journal_lines SET amount=29000 WHERE line_type='credit'", /JOURNAL_LINES_CHANGED/],
    ["new receipt", "INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,payment_type,payment_method) VALUES(924,1887,'pending',30000,'full_payment','QRIS')", /PAYMENT_EVIDENCE_CHANGED/],
    ["new history", "INSERT INTO sport_center.booking_history(booking_id,from_status,to_status,note) VALUES(1887,'pending_payment','pending_payment','Later manual review')", /STATUS_OR_HISTORY_CHANGED/],
    ["recorded check-in", "UPDATE sport_center.sport_bookings SET checked_in_at=now() WHERE id=1887", /BOOKING_EVIDENCE_CHANGED/],
    ["independently confirmed booking without repair receipt", "UPDATE sport_center.sport_bookings SET status='confirmed' WHERE id=1887", /STATUS_OR_HISTORY_CHANGED/],
  ];
  for (const [label, change, expected] of evidenceChanges) {
    it("rejects " + label + " without side effects", async () => {
      await client.query(change);
      await expectAtomicRejection(expected);
    });
  }

  const businessChanges = [
    ["cancellation", "INSERT INTO sport_center.booking_cancellations VALUES(1,1887)"],
    ["refund request", "INSERT INTO sport_center.booking_refund_requests(id,booking_id) VALUES(1,1887)"],
    ["group refund scope on this booking",
      "INSERT INTO sport_center.booking_refund_requests(id,booking_id) VALUES(1,1888); INSERT INTO sport_center.booking_refund_scope VALUES(1,1887)"],
    ["payment reserved by another refund scope",
      "INSERT INTO sport_center.booking_refund_requests(id,booking_id) VALUES(1,1888); INSERT INTO sport_center.booking_refund_payments VALUES(1,1888,923)"],
    ["legacy public refund", "INSERT INTO public.sport_refunds(id,booking_id) VALUES(1,16301)"],
    ["public refund source array", "INSERT INTO public.sport_refunds(id,booking_id,source_payment_ids) VALUES(1,16302,ARRAY[923])"],
    ["existing access grant", "INSERT INTO sport_center.x904_nonmember_daily_access(access_id,booking_id) VALUES(1,1887)"],
    ["existing VIS custody", "INSERT INTO sport_center.gym_vis_card_reservations(id,booking_id,payment_id) VALUES(1,1887,923)"],
  ];
  for (const [label, change] of businessChanges) {
    it("rejects " + label + " without overriding that state", async () => {
      await client.query(change);
      await expectAtomicRejection(/BUSINESS_CONTEXT_CHANGED/);
    });
  }

  it("rejects a partial prior repair receipt instead of silently skipping history", async () => {
    await runRepair();
    await client.query("DELETE FROM sport_center.booking_history WHERE id<>3905");
    await expectAtomicRejection(/PARTIAL_OR_CONFLICTING_PRIOR_RECEIPT/);
  });

  async function addFault(table, operation, body) {
    await client.query(
      "CREATE FUNCTION sport_center.inject_repair_fault() RETURNS trigger LANGUAGE plpgsql AS $fault$ " +
      body + " $fault$; CREATE TRIGGER inject_repair_fault BEFORE " + operation + " ON " + table +
      " FOR EACH ROW EXECUTE FUNCTION sport_center.inject_repair_fault();",
    );
  }

  it("rolls back when a BEFORE UPDATE trigger suppresses the source booking update", async () => {
    await addFault("sport_center.sport_bookings", "UPDATE", "BEGIN RETURN NULL; END;");
    await expectAtomicRejection(/UPDATE_NOT_APPLIED/);
  });

  it("rolls back source status when the canonical mirror UPDATE affects zero rows", async () => {
    await addFault("public.sport_bookings", "UPDATE", "BEGIN RETURN NULL; END;");
    await expectAtomicRejection(/POSTCONDITION_FAILED/);
  });

  it("rolls back if an unexpected source trigger changes an unrelated booking field", async () => {
    await addFault("sport_center.sport_bookings", "UPDATE",
      "BEGIN NEW.customer_email := 'unexpected@example.invalid'; RETURN NEW; END;");
    await expectAtomicRejection(/POSTCONDITION_FAILED/);
  });

  it("rolls back if an unexpected source trigger mutates journal lines without changing the header", async () => {
    await addFault("sport_center.sport_bookings", "UPDATE",
      "BEGIN UPDATE sport_center.accounting_journal_lines SET amount=29000 WHERE id=2; RETURN NEW; END;");
    await expectAtomicRejection(/POSTCONDITION_FAILED/);
  });

  for (const [label, table] of [
    ["history", "sport_center.booking_history"],
    ["audit", "sport_center.audit_logs"],
  ]) {
    it("rolls back source, mirror, and " + label + " when its mandatory INSERT raises", async () => {
      await addFault(table, "INSERT",
        "BEGIN RAISE EXCEPTION 'SYNTHETIC_MANDATORY_RECORD_FAILURE' USING ERRCODE='23514'; END;");
      await expectAtomicRejection(/SYNTHETIC_MANDATORY_RECORD_FAILURE/);
    });
    it("rolls back when a mandatory " + label + " INSERT silently returns no row", async () => {
      await addFault(table, "INSERT", "BEGIN RETURN NULL; END;");
      await expectAtomicRejection(/query returned no rows/);
    });
  }
});
