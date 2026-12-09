import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const requireApi = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { Client } = requireApi("pg");
const url = new URL(process.env.ADMIN_VIS_ISOLATED_DATABASE_URL ||
  "postgresql://postgres:isolated_dev_fixture_only@127.0.0.1:55443/postgres");
const isolatedTarget =
  (url.port === "55443" && url.pathname === "/postgres") ||
  (url.port === "55446" && url.pathname === "/x904_lan_state_rls_isolated");
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
assert.equal(url.hostname, "127.0.0.1", "Only loopback PostgreSQL is allowed");
assert.equal(url.username, "postgres");
assert.ok(isolatedTarget, "Dedicated disposable PostgreSQL target required");
assert.equal(url.search, "", "Connection query overrides are forbidden");
assert.equal(url.hash, "", "Connection fragments are forbidden");

const loadMigration = (name) => readFileSync(new URL(
  "../artifacts/api-server/migrations/" + name, import.meta.url,
), "utf8").replace(/\r\n/g, "\n");
const latestTrigger = loadMigration("20261116_x904_verified_self_pin_auto_payment.sql");
const guardMigration = loadMigration("20261209122440_x904_admin_vis_gate_after_verified_pin.sql");
const olderGuard = loadMigration("20261110_admin_booking_vis_payment_handover_gate.sql");
const originalHash = "aeb8d6099b6da69d8f691ada9a035f04";
const guardedHash = "79c0224dca5927044d5be763203479d7";
const role = "sc_admin_vis_trigger_test";
const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
const checks = [];
const paidAt = "2026-12-09T01:00:00.000Z";
const expiresAt = "2026-12-09T13:00:00.000Z";
let connected = false;
let fixtureCreated = false;

async function check(name, run) {
  await run();
  checks.push(name);
}

async function asRuntime(query, params) {
  await db.query("BEGIN");
  try {
    await db.query('SET LOCAL ROLE "' + role + '"');
    const result = await db.query(query, params);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function definition() {
  return (await db.query(
    "SELECT pg_get_functiondef('sport_center.link_x904_nonmember_daily_payment()'::regprocedure) AS body",
  )).rows[0].body;
}

async function functionMetadata() {
  return (await db.query(`
    SELECT proowner,proacl::text AS acl,prosecdef,proconfig,provolatile,
           proisstrict,proparallel,proleakproof
    FROM pg_proc WHERE oid='sport_center.link_x904_nonmember_daily_payment()'::regprocedure
  `)).rows[0];
}

async function functionHash() {
  return (await db.query(
    "SELECT md5(pg_get_functiondef('sport_center.link_x904_nonmember_daily_payment()'::regprocedure)) AS hash",
  )).rows[0].hash;
}

async function grant(id) {
  const row = (await db.query(`
    SELECT access_id,booking_id,identity_type,payment_id,verification_state,access_state,
           confirmed_at,expires_at
    FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1
  `, [id])).rows[0];
  return {
    ...row,
    confirmed_at: row.confirmed_at?.toISOString() ?? null,
    expires_at: row.expires_at?.toISOString() ?? null,
  };
}

async function seed(bookingId, source, identityType, verificationState, paymentId, status = "pending") {
  await db.query("INSERT INTO sport_center.sport_bookings(id,source) VALUES($1,$2)", [bookingId, source]);
  await db.query(`INSERT INTO sport_center.x904_nonmember_daily_access
    (access_id,booking_id,identity_type,access_state,verification_state)
    VALUES($1,$1,$2,'pending',$3)`, [bookingId, identityType, verificationState]);
  await asRuntime(`INSERT INTO sport_center.sport_payments(id,booking_id,status,confirmed_at,paid_at)
    VALUES($1,$2,$3,$4,$4)`, [paymentId, bookingId, status, paidAt]);
}

try {
  await db.connect();
  connected = true;
  const environment = (await db.query(`
    SELECT current_database() AS name,current_setting('server_version_num')::integer AS version,
           to_regnamespace('sport_center') IS NULL AS schema_absent
  `)).rows[0];
  assert.equal(environment.name, url.pathname.slice(1));
  assert.ok(environment.version >= 170000 && environment.version < 180000, "PostgreSQL 17 required");
  assert.equal(environment.schema_absent, true, "Refuse to replace an existing schema");
  assert.equal((await db.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role])).rowCount, 0,
    "Fixture role must be absent");
  await db.query("BEGIN");
  await db.query(`
    CREATE ROLE sc_admin_vis_trigger_test NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE SCHEMA sport_center;
    CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY,source text NOT NULL);
    CREATE TABLE sport_center.x904_nonmember_daily_access(
      access_id integer PRIMARY KEY,booking_id integer NOT NULL,identity_type text NOT NULL,
      payment_id integer,confirmed_at timestamptz,expires_at timestamptz,
      access_state text NOT NULL,verification_state text NOT NULL
    );
    CREATE TABLE sport_center.sport_payments(
      id integer PRIMARY KEY,booking_id integer NOT NULL,status text NOT NULL,
      confirmed_at timestamptz,paid_at timestamptz
    );
    GRANT USAGE ON SCHEMA sport_center TO sc_admin_vis_trigger_test;
    GRANT SELECT,INSERT,UPDATE ON sport_center.sport_payments TO sc_admin_vis_trigger_test;
    GRANT SELECT ON sport_center.x904_nonmember_daily_access TO sc_admin_vis_trigger_test;
    ALTER TABLE sport_center.x904_nonmember_daily_access ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fixture_read ON sport_center.x904_nonmember_daily_access
      FOR SELECT TO sc_admin_vis_trigger_test USING (true);
  `);
  await db.query("COMMIT");
  fixtureCreated = true;
  await db.query(latestTrigger);
  await db.query(`
    GRANT EXECUTE ON FUNCTION sport_center.link_x904_nonmember_daily_payment()
      TO sc_admin_vis_trigger_test;
    CREATE TRIGGER trg_link_admin_vis_payment
      AFTER INSERT OR UPDATE OF status ON sport_center.sport_payments
      FOR EACH ROW EXECUTE FUNCTION sport_center.link_x904_nonmember_daily_payment();
  `);
  const beforeDefinition = await definition();
  const beforeMetadata = await functionMetadata();

  await check("fixture is the audited Nov16 trigger, not the obsolete DEV shortcut", async () => {
    assert.equal(await functionHash(), originalHash);
    assert.equal(beforeMetadata.prosecdef, true);
  });
  await check("reproduces the later trigger promoting admin VIS without handover", async () => {
    await seed(900, "admin", "card", "pending", 1900);
    await asRuntime("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=1900");
    assert.equal((await grant(900)).verification_state, "verified");
  });
  await check("old Nov10 guard refuses the newer audited definition", async () => {
    await assert.rejects(db.query(olderGuard), /ADMIN_VIS_PAYMENT_TRIGGER_DRIFT/);
    await db.query("ROLLBACK");
    assert.equal(await functionHash(), originalHash);
  });

  const beforeExistingGrant = await grant(900);
  await db.query(guardMigration);
  await check("forward patch changes only the guarded CASE and preserves owner ACL security mode and data", async () => {
    assert.equal(await functionHash(), guardedHash);
    assert.deepEqual(await functionMetadata(), beforeMetadata);
    assert.deepEqual(await grant(900), beforeExistingGrant);
    const oldGuard = guardMigration.match(/\$old\$([\s\S]*?)\$old\$/)?.[1];
    const newGuard = guardMigration.match(/\$new\$([\s\S]*?)\$new\$/)?.[1];
    assert.ok(oldGuard && newGuard);
    assert.equal(await definition(), beforeDefinition.replace(oldGuard, newGuard));
  });

  const cases = [
    { id: 101, source: "admin", type: "card", before: "pending", verification: "pending", access: "pending" },
    { id: 102, source: "admin", type: "pin", before: "verified", verification: "verified", access: "pending" },
    { id: 103, source: "web", type: "card", before: "pending", verification: "verified", access: "pending" },
    { id: 104, source: "gym_public_guest", type: "pin", before: "review_required", verification: "review_required", access: "review_required" },
    { id: 105, source: "gym_public_guest", type: "pin", before: "verified", verification: "verified", access: "pending" },
    { id: 106, source: "gym_public_guest", type: "card", before: "pending", verification: "verified", access: "pending" },
  ];
  for (const item of cases) {
    await check(item.source + " " + item.type + " from " + item.before + " preserves intended confirmation semantics", async () => {
      await seed(item.id, item.source, item.type, item.before, item.id + 1000);
      await asRuntime("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=$1", [item.id + 1000]);
      assert.deepEqual(await grant(item.id), {
        access_id: item.id, booking_id: item.id, identity_type: item.type,
        payment_id: item.id + 1000, verification_state: item.verification, access_state: item.access,
        confirmed_at: paidAt, expires_at: expiresAt,
      });
    });
  }
  await check("confirmed INSERT also links admin VIS without verifying handover", async () => {
    await seed(107, "admin", "card", "pending", 1107, "confirmed");
    const row = await grant(107);
    assert.equal(row.payment_id, 1107);
    assert.equal(row.verification_state, "pending");
    assert.equal(row.access_state, "pending");
    assert.equal(row.confirmed_at, paidAt);
    assert.equal(row.expires_at, expiresAt);
  });
  await check("replayed confirmation does not reset the grant clock or handover gate", async () => {
    const original = await grant(101);
    await asRuntime(`UPDATE sport_center.sport_payments SET status='confirmed',
      confirmed_at='2026-12-09T02:00:00Z' WHERE id=1101`);
    assert.deepEqual(await grant(101), original);
  });
  await check("a second confirmed receipt cannot replace the original link or expiry", async () => {
    const original = await grant(101);
    await asRuntime(`INSERT INTO sport_center.sport_payments
      (id,booking_id,status,confirmed_at,paid_at)
      VALUES(2101,101,'confirmed','2026-12-09T03:00:00Z','2026-12-09T03:00:00Z')`);
    assert.deepEqual(await grant(101), original);
  });
  await check("existing cancellation rejection refund and reconfirmation semantics are retained", async () => {
    const original = await grant(102);
    for (const status of ["cancelled", "rejected", "refunded"]) {
      await db.query("UPDATE sport_center.x904_nonmember_daily_access SET access_state='active' WHERE access_id=102");
      await asRuntime("UPDATE sport_center.sport_payments SET status=$1 WHERE id=1102", [status]);
      assert.deepEqual(await grant(102), original);
      await asRuntime("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=1102");
      assert.deepEqual(await grant(102), original);
    }
  });
  await check("migration retry is an exact no-op", async () => {
    const body = await definition();
    const row = await grant(101);
    await db.query(guardMigration);
    assert.equal(await definition(), body);
    assert.deepEqual(await functionMetadata(), beforeMetadata);
    assert.deepEqual(await grant(101), row);
  });
  await check("unfamiliar function drift fails closed without silently rewriting it", async () => {
    const changed = (await definition()).replace("-- PIN only.", "-- LOCAL DRIFT: PIN only.");
    assert.notEqual(changed, await definition());
    await db.query(changed);
    const driftedHash = await functionHash();
    await assert.rejects(db.query(guardMigration), /ADMIN_VIS_PAYMENT_TRIGGER_DRIFT/);
    await db.query("ROLLBACK");
    assert.equal(await functionHash(), driftedHash);
    await db.query(latestTrigger);
    await db.query(guardMigration);
    assert.equal(await functionHash(), guardedHash);
    assert.deepEqual(await functionMetadata(), beforeMetadata);
  });
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ pass: false, error: error.message, code: error.code ?? null }));
} finally {
  if (connected) {
    await db.query("ROLLBACK");
    if (fixtureCreated) {
      await db.query("DROP SCHEMA sport_center CASCADE");
      await db.query('DROP ROLE "' + role + '"');
    }
    await db.end();
  }
}
if (!process.exitCode) {
  console.log(JSON.stringify({
    pass: true, postgresMajor: 17, passed: checks.length, checks,
    originalFunctionHash: originalHash, guardedFunctionHash: guardedHash, fixtureCleanedUp: true,
  }));
}
