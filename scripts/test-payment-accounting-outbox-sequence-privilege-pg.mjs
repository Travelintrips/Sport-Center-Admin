import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { Client } = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url))("pg");

// Sequence values survive ROLLBACK. This test is restricted to the disposable PG17 cluster.
const rawUrl = process.env.PAYMENT_OUTBOX_SEQUENCE_PG_URL;
assert.ok(rawUrl, "PAYMENT_OUTBOX_SEQUENCE_PG_URL is required");
const url = new URL(rawUrl);
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
assert.equal(url.hostname, "127.0.0.1", "Only loopback PostgreSQL is allowed");
assert.equal(url.port, "55446", "Dedicated regression port required");
assert.equal(url.pathname, "/x904_lan_state_rls_isolated", "Disposable database required");
assert.equal(url.search, "", "Connection-string query overrides are forbidden");
assert.equal(url.hash, "", "Connection-string fragments are forbidden");

const migration = readFileSync(new URL(
  "../artifacts/api-server/migrations/20261209121058_payment_accounting_outbox_sequence_usage.sql",
  import.meta.url,
), "utf8");
const triggerSource = readFileSync(new URL(
  "../artifacts/api-server/src/lib/bizportalSync.ts", import.meta.url,
), "utf8");
// Exercise the application's actual enqueue trigger, without booting app pools/workers.
const triggerDdl = triggerSource.match(
  /CREATE OR REPLACE FUNCTION sport_center\.enqueue_payment_accounting_outbox\(\)[\s\S]*?FOR EACH ROW EXECUTE FUNCTION sport_center\.enqueue_payment_accounting_outbox\(\);/,
)?.[0];
assert.ok(triggerDdl, "Actual accounting outbox trigger DDL was not found");
assert.doesNotMatch(triggerDdl, /SECURITY\s+DEFINER/i, "The regression requires the invoker trigger");

const client = new Client({
  connectionString: rawUrl, connectionTimeoutMillis: 5000, statement_timeout: 5000,
});
const roles = ["sport_center_app", "sc_outbox_runtime_test", "sc_outbox_unrelated_test", "anon"];
const runtimeRole = "sc_outbox_runtime_test";
const sequence = "sport_center.payment_accounting_outbox_id_seq";
const checks = [];
let connected = false;
let fixtureCreated = false;

async function check(name, run) {
  await run();
  checks.push(name);
}

async function asRole(role, run) {
  assert.ok(roles.includes(role), "Only fixture roles are allowed");
  await client.query("BEGIN");
  try {
    await client.query('SET LOCAL ROLE "' + role + '"');
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function denied(role, query, values) {
  await assert.rejects(
    asRole(role, (tx) => tx.query(query, values)),
    (error) => error.code === "42501",
  );
}

async function sequenceState() {
  return (await client.query(
    "SELECT last_value::text,is_called FROM sport_center.payment_accounting_outbox_id_seq",
  )).rows[0];
}

async function unaffectedCatalog() {
  return (await client.query(`
    SELECT c.oid::regclass::text AS object,c.relacl::text AS acl,c.relowner,
           c.relrowsecurity,c.relforcerowsecurity
    FROM pg_class c
    WHERE c.oid IN ('sport_center.sport_payments'::regclass,
                    'sport_center.payment_accounting_outbox'::regclass,
                    'sport_center.other_counter_seq'::regclass,
                    'public.sc_outbox_finance_control'::regclass)
    ORDER BY c.oid
  `)).rows;
}

const insertPayment = `
  INSERT INTO sport_center.sport_payments
    (id,booking_id,company_id,amount,payment_type,payment_method,payment_provider,
     provider_reference,provider_order_id,paid_at,confirmed_at,status)
  VALUES ($1,$2,1,25000,'full_payment','QRIS','mandiri_direct',
          'QA-DEV-ONLY','QA-DEV-ONLY','2026-12-09T10:00:00Z',
          '2026-12-09T10:00:00Z',$3)
`;

try {
  await client.connect();
  connected = true;
  const environment = (await client.query(`
    SELECT current_database() AS name,
           current_setting('server_version_num')::integer AS version,
           to_regnamespace('sport_center') IS NULL AS schema_absent,
           to_regclass('public.sc_outbox_finance_control') IS NULL AS control_absent
  `)).rows[0];
  assert.equal(environment.name, "x904_lan_state_rls_isolated");
  assert.ok(environment.version >= 170000 && environment.version < 180000);
  assert.equal(environment.schema_absent, true, "Refuse to replace an existing schema");
  assert.equal(environment.control_absent, true, "Refuse to replace an existing control table");
  assert.equal((await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])", [roles],
  )).rowCount, 0, "Fixture roles must be absent");

  await client.query("BEGIN");
  await client.query(`
    CREATE ROLE sport_center_app NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_outbox_runtime_test NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_outbox_unrelated_test NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT sport_center_app TO sc_outbox_runtime_test;
    CREATE SCHEMA sport_center;
    CREATE TABLE sport_center.sport_payments (
      id integer PRIMARY KEY, booking_id integer NOT NULL, company_id integer NOT NULL,
      amount numeric NOT NULL, payment_type text NOT NULL, payment_method text NOT NULL,
      payment_provider text, provider_reference text, provider_order_id text,
      paid_at timestamptz, confirmed_at timestamptz, status text NOT NULL
    );
    CREATE TABLE sport_center.payment_accounting_outbox (
      id bigserial PRIMARY KEY, payment_id integer NOT NULL, event_type text NOT NULL,
      source_project text NOT NULL, source_schema text NOT NULL, source_table text NOT NULL,
      booking_id integer NOT NULL, company_id integer NOT NULL, amount numeric NOT NULL,
      payment_type text, payment_method text, payment_provider text,
      provider_reference text, provider_order_id text, paid_at timestamptz,
      confirmed_at timestamptz, correlation_id text NOT NULL, schema_version integer NOT NULL,
      status text NOT NULL, available_at timestamptz, locked_at timestamptz,
      created_at timestamptz, updated_at timestamptz,
      UNIQUE(payment_id,event_type)
    );
    CREATE SEQUENCE sport_center.other_counter_seq;
    CREATE TABLE public.sc_outbox_finance_control(id integer PRIMARY KEY);
    ALTER TABLE sport_center.sport_payments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sport_center.payment_accounting_outbox ENABLE ROW LEVEL SECURITY;
    CREATE POLICY payment_backend ON sport_center.sport_payments
      FOR ALL TO sport_center_app USING(true) WITH CHECK(true);
    CREATE POLICY sport_center_app_backend ON sport_center.payment_accounting_outbox
      FOR ALL TO sport_center_app USING(true) WITH CHECK(true);
    GRANT USAGE ON SCHEMA sport_center TO sport_center_app,sc_outbox_unrelated_test,anon;
    GRANT SELECT,INSERT,UPDATE ON sport_center.sport_payments,
      sport_center.payment_accounting_outbox TO sport_center_app;
  `);
  await client.query(triggerDdl);
  await client.query("COMMIT");
  fixtureCreated = true;
  const originalCatalog = await unaffectedCatalog();
  const initialSequence = await sequenceState();

  await check("pending payment insert works without consuming the outbox sequence", async () => {
    await asRole(runtimeRole, (tx) => tx.query(insertPayment, [178, 178, "pending"]));
    assert.equal((await client.query("SELECT count(*)::int AS n FROM sport_center.payment_accounting_outbox")).rows[0].n, 0);
    assert.deepEqual(await sequenceState(), initialSequence);
    assert.equal((await client.query(
      "SELECT prosecdef FROM pg_proc WHERE oid='sport_center.enqueue_payment_accounting_outbox()'::regprocedure",
    )).rows[0].prosecdef, false);
  });

  await check("missing sequence USAGE rejects confirmation and rolls back payment status", async () => {
    await assert.rejects(
      asRole(runtimeRole, (tx) => tx.query("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=178")),
      (error) => error.code === "42501" && /payment_accounting_outbox_id_seq/.test(error.message),
    );
    assert.equal((await client.query("SELECT status FROM sport_center.sport_payments WHERE id=178")).rows[0].status, "pending");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM sport_center.payment_accounting_outbox")).rows[0].n, 0);
    assert.deepEqual(await sequenceState(), initialSequence);
  });

  await check("a direct confirmed insert is also atomic when sequence USAGE is missing", async () => {
    await assert.rejects(
      asRole(runtimeRole, (tx) => tx.query(insertPayment, [179, 179, "confirmed"])),
      (error) => error.code === "42501" && /payment_accounting_outbox_id_seq/.test(error.message),
    );
    assert.equal((await client.query("SELECT 1 FROM sport_center.sport_payments WHERE id=179")).rowCount, 0);
  });

  await client.query(migration);
  await check("migration grants only USAGE to the existing backend role and inheriting runtime", async () => {
    for (const role of roles) {
      const privileges = (await client.query(`
        SELECT has_sequence_privilege($1,$2,'USAGE') AS usage,
               has_sequence_privilege($1,$2,'SELECT') AS read,
               has_sequence_privilege($1,$2,'UPDATE') AS update
      `, [role, sequence])).rows[0];
      assert.deepEqual(privileges, {
        usage: role === "sport_center_app" || role === runtimeRole,
        read: false, update: false,
      });
    }
    assert.deepEqual(await unaffectedCatalog(), originalCatalog);
    assert.deepEqual(await sequenceState(), initialSequence);
    const backendGrants = (await client.query(`
      SELECT e.privilege_type,e.is_grantable FROM pg_class c
      CROSS JOIN LATERAL aclexplode(c.relacl) e JOIN pg_roles r ON r.oid=e.grantee
      WHERE c.oid=$1::regclass AND r.rolname='sport_center_app'
    `, [sequence])).rows;
    assert.deepEqual(backendGrants, [{ privilege_type: "USAGE", is_grantable: false }]);
  });

  await check("actual confirmation trigger commits one canonical pending event", async () => {
    await asRole(runtimeRole, (tx) => tx.query("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=178"));
    const event = (await client.query(`
      SELECT payment_id,event_type,source_project,source_schema,source_table,
             booking_id,company_id,amount::text,payment_type,payment_method,
             payment_provider,correlation_id,schema_version,status
      FROM sport_center.payment_accounting_outbox WHERE payment_id=178
    `)).rows;
    assert.deepEqual(event, [{
      payment_id: 178, event_type: "payment_confirmed", source_project: "SPORT_CENTER",
      source_schema: "sport_center", source_table: "sport_payments", booking_id: 178,
      company_id: 1, amount: "25000", payment_type: "full_payment", payment_method: "QRIS",
      payment_provider: "mandiri_direct", correlation_id: "sc_payment_178",
      schema_version: 1, status: "pending",
    }]);
    assert.equal((await client.query("SELECT status FROM sport_center.sport_payments WHERE id=178")).rows[0].status, "confirmed");
  });

  await check("direct confirmed insert succeeds through the same invoker trigger", async () => {
    await asRole(runtimeRole, (tx) => tx.query(insertPayment, [179, 179, "confirmed"]));
    assert.equal((await client.query("SELECT count(*)::int AS n FROM sport_center.payment_accounting_outbox WHERE payment_id=179")).rows[0].n, 1);
  });

  await check("repeated confirmation does not duplicate an event or advance its sequence", async () => {
    const before = await sequenceState();
    await asRole(runtimeRole, (tx) => tx.query("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=178"));
    assert.equal((await client.query("SELECT count(*)::int AS n FROM sport_center.payment_accounting_outbox WHERE payment_id=178")).rows[0].n, 1);
    assert.deepEqual(await sequenceState(), before);
  });

  await check("an already posted outbox event is preserved on reconfirmation", async () => {
    await client.query("UPDATE sport_center.payment_accounting_outbox SET status='posted',available_at='2026-12-01T00:00:00Z' WHERE payment_id=178");
    const before = (await client.query("SELECT id,status,available_at FROM sport_center.payment_accounting_outbox WHERE payment_id=178")).rows[0];
    await asRole(runtimeRole, async (tx) => {
      await tx.query("UPDATE sport_center.sport_payments SET status='pending' WHERE id=178");
      await tx.query("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=178");
    });
    assert.deepEqual((await client.query("SELECT id,status,available_at FROM sport_center.payment_accounting_outbox WHERE payment_id=178")).rows[0], before);
  });

  for (const role of ["sc_outbox_unrelated_test", "anon"]) {
    await check(role + " cannot consume the outbox sequence", () =>
      denied(role, "SELECT nextval('sport_center.payment_accounting_outbox_id_seq')"));
  }
  await check("runtime cannot reset the outbox sequence or consume another sequence", async () => {
    await denied(runtimeRole, "SELECT setval('sport_center.payment_accounting_outbox_id_seq',1,true)");
    await denied(runtimeRole, "SELECT nextval('sport_center.other_counter_seq')");
  });
  await check("migration adds no DELETE, TRUNCATE, or financial table authority", async () => {
    await denied(runtimeRole, "DELETE FROM sport_center.payment_accounting_outbox");
    await denied(runtimeRole, "TRUNCATE sport_center.payment_accounting_outbox");
    await denied(runtimeRole, "INSERT INTO public.sc_outbox_finance_control VALUES(1)");
    assert.equal((await client.query("SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[]) AND (rolsuper OR rolbypassrls)", [roles])).rowCount, 0);
  });
  await check("migration retry changes neither counters nor unrelated object security", async () => {
    const before = await sequenceState();
    const acl = (await client.query("SELECT relacl::text AS acl FROM pg_class WHERE oid=$1::regclass", [sequence])).rows[0].acl;
    await client.query(migration);
    assert.equal((await client.query("SELECT relacl::text AS acl FROM pg_class WHERE oid=$1::regclass", [sequence])).rows[0].acl, acl);
    assert.deepEqual(await sequenceState(), before);
    assert.deepEqual(await unaffectedCatalog(), originalCatalog);
  });
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ pass: false, error: error.message, code: error.code ?? null }));
} finally {
  if (connected) {
    await client.query("ROLLBACK");
    if (fixtureCreated) {
      await client.query("DROP SCHEMA sport_center CASCADE");
      await client.query("DROP TABLE public.sc_outbox_finance_control");
      for (const role of [...roles].reverse()) await client.query('DROP ROLE "' + role + '"');
    }
    await client.end();
  }
}
if (!process.exitCode) {
  console.log(JSON.stringify({
    pass: true, postgresMajor: 17, database: "x904_lan_state_rls_isolated",
    passed: checks.length, checks, fixtureCleanedUp: true,
  }));
}
