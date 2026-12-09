import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { Client } = require("pg");
const rawUrl = process.env.PAYMENT_COMPANY_READ_PG_URL;
assert.ok(rawUrl, "PAYMENT_COMPANY_READ_PG_URL is required");
const url = new URL(rawUrl);
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
assert.equal(url.hostname, "127.0.0.1", "Only loopback PostgreSQL is allowed");
assert.equal(url.port, "55446", "Dedicated local regression port required");
assert.equal(url.pathname, "/x904_lan_state_rls_isolated", "Disposable database required");
assert.equal(url.search, "", "Connection query overrides are forbidden");
assert.equal(url.hash, "", "Connection fragments are forbidden");

const migration = readFileSync(new URL(
  "../artifacts/api-server/migrations/20261209120542_payment_mapped_company_read.sql", import.meta.url,
), "utf8");
const source = readFileSync(new URL(
  "../artifacts/api-server/src/lib/paymentEnrichment.ts", import.meta.url,
), "utf8");
// Exercise the actual facility/company join without importing application pools.
const mappingTemplates = [...source.matchAll(/db\.execute\(sql`([\s\S]*?)`\)/g)]
  .map((match) => match[1])
  .filter((query) => query.includes("FROM sport_center.facility_company_mappings fcm"));
assert.equal(mappingTemplates.length, 1, "Expected exactly one payment ownership query");
const mappingSql = mappingTemplates[0]
  .replaceAll("${booking.facilityId}", "$1")
  .replaceAll("${options.effectiveDate}", "$2");
assert.ok(!mappingSql.includes("${"), "Unresolved SQL template");
const bankSql = "SELECT bank_account FROM sport_center.sport_settings LIMIT 1";
const companySql = "SELECT id,code,name,company_name,is_active FROM public.companies ORDER BY id";
const companyColumns = ["id", "code", "name", "company_name", "is_active"];
const roles = [
  "sport_center_app", "sc_company_runtime_test", "sc_company_unrelated_test",
  "sc_company_legacy_test", "anon", "authenticated",
];
const runtimeRole = "sc_company_runtime_test";
const client = new Client({ connectionString: rawUrl, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
const checks = [];
let connected = false;
let fixtureCreated = false;

async function check(name, run) {
  await run();
  checks.push(name);
}

async function asRole(role, run) {
  assert.ok(roles.includes(role));
  await client.query("BEGIN");
  try {
    await client.query('SET LOCAL ROLE "' + role + '"');
    return await run();
  } finally {
    await client.query("ROLLBACK");
  }
}

async function denied(role, query) {
  await asRole(role, async () => {
    await assert.rejects(client.query(query), (error) => error.code === "42501");
  });
}

async function rows() {
  return (await client.query(companySql)).rows;
}

async function mapping(facilityId, effectiveDate) {
  return (await client.query(mappingSql, [facilityId, effectiveDate])).rows;
}

async function unchangedMetadata() {
  return (await client.query(`
    SELECT c.oid::regclass::text AS object,c.relacl::text AS acl,c.relowner,
           c.relrowsecurity,c.relforcerowsecurity,
           (SELECT jsonb_agg(jsonb_build_array(a.attname,a.attacl::text) ORDER BY a.attnum)
              FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0) AS column_acl
    FROM pg_class c
    WHERE c.oid IN ('sport_center.facility_company_mappings'::regclass,
                    'sport_center.sport_settings'::regclass)
    ORDER BY c.oid
  `)).rows;
}

async function companyPolicyMetadata() {
  return (await client.query(`
    SELECT policyname,roles::text[] AS roles,cmd,qual,with_check FROM pg_policies
    WHERE schemaname='public' AND tablename='companies' ORDER BY policyname
  `)).rows;
}

try {
  await client.connect();
  connected = true;
  const environment = (await client.query(`
    SELECT current_database() AS name,current_setting('server_version_num')::integer AS version,
      to_regnamespace('sport_center') IS NULL AS schema_absent,
      to_regclass('public.companies') IS NULL AS companies_absent
  `)).rows[0];
  assert.equal(environment.name, "x904_lan_state_rls_isolated");
  assert.ok(environment.version >= 170000 && environment.version < 180000, "PostgreSQL 17 required");
  assert.equal(environment.schema_absent, true, "Refuse to replace an existing schema");
  assert.equal(environment.companies_absent, true, "Refuse to replace an existing public table");
  assert.equal((await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])", [roles],
  )).rowCount, 0, "Fixture roles must be absent");

  await client.query("BEGIN");
  for (const role of roles) {
    await client.query('CREATE ROLE "' + role + '" NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS');
  }
  await client.query(`
    GRANT sport_center_app TO sc_company_runtime_test;
    CREATE SCHEMA sport_center;
    CREATE TABLE public.companies (
      id integer PRIMARY KEY,code text,name text,company_name text,is_active boolean,npwp text
    );
    CREATE TABLE sport_center.facility_company_mappings (
      id integer PRIMARY KEY,facility_id integer,company_id integer REFERENCES public.companies(id),
      effective_from date,effective_until date,is_active boolean
    );
    CREATE TABLE sport_center.sport_settings (
      id integer PRIMARY KEY,bank_account text,fonnte_token text
    );
    INSERT INTO public.companies VALUES
      (1,'LOCAL1','LOCAL CURRENT OWNER',NULL,true,'LOCAL PRIVATE'),
      (2,'LOCAL2','LOCAL UNMAPPED',NULL,true,'LOCAL PRIVATE'),
      (3,'LOCAL3','LOCAL INACTIVE COMPANY',NULL,false,'LOCAL PRIVATE'),
      (4,'LOCAL4','LOCAL INACTIVE MAPPING',NULL,true,'LOCAL PRIVATE'),
      (5,'LOCAL5',NULL,'LOCAL HISTORICAL OWNER',true,'LOCAL PRIVATE'),
      (7,'LOCAL7','LOCAL OTHER SERVICE',NULL,true,'LOCAL PRIVATE');
    INSERT INTO sport_center.facility_company_mappings VALUES
      (1,6,1,'2020-01-01',NULL,true),
      (2,7,3,'2020-01-01',NULL,true),
      (3,8,4,'2020-01-01',NULL,false),
      (4,9,5,'2020-01-01','2025-12-31',true);
    INSERT INTO sport_center.sport_settings VALUES
      (1,'LOCAL-RECEIVING-ACCOUNT','LOCAL-PRIVATE-NOT-A-TOKEN');
    ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sport_center.facility_company_mappings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sport_center.sport_settings ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA sport_center TO sport_center_app;
    GRANT SELECT ON sport_center.facility_company_mappings TO sport_center_app;
    GRANT SELECT(bank_account) ON sport_center.sport_settings TO sport_center_app;
    CREATE POLICY sport_center_app_read ON sport_center.facility_company_mappings
      FOR SELECT TO sport_center_app USING (true);
    CREATE POLICY sport_center_app_read ON sport_center.sport_settings
      FOR SELECT TO sport_center_app USING (true);
    GRANT SELECT(id,code,name,company_name,is_active) ON public.companies TO sc_company_unrelated_test;
    GRANT SELECT(id,name) ON public.companies TO sc_company_legacy_test;
    CREATE POLICY local_legacy_company_read ON public.companies
      FOR SELECT TO sc_company_legacy_test USING (id=7);
  `);
  await client.query("COMMIT");
  fixtureCreated = true;
  const originalObjects = await unchangedMetadata();
  const originalRows = await rows();
  const originalPolicies = await companyPolicyMetadata();
  const originalTableAcl = (await client.query(
    "SELECT relacl::text AS acl FROM pg_class WHERE oid='public.companies'::regclass",
  )).rows[0].acl;

  await check("reproduces payment ownership permission failure while bank fallback already works", async () => {
    await asRole(runtimeRole, async () => {
      assert.deepEqual((await client.query(bankSql)).rows, [{ bank_account: "LOCAL-RECEIVING-ACCOUNT" }]);
    });
    await asRole(runtimeRole, async () => {
      await assert.rejects(mapping(6, "2026-12-09"), (error) => error.code === "42501");
    });
  });

  await client.query(migration);
  await check("backend and inheriting runtime see only active mapped company identities", async () => {
    for (const role of ["sport_center_app", runtimeRole]) {
      await asRole(role, async () => {
        assert.deepEqual((await rows()).map((row) => row.id), [1, 5]);
        assert.deepEqual((await mapping(6, "2026-12-09")).map((row) => row.company_id), [1]);
      });
    }
  });
  await check("historical payment dates retain their mapped company and apply the query date window", async () => {
    await asRole(runtimeRole, async () => {
      assert.deepEqual((await mapping(9, "2025-06-01")).map((row) => ({
        id: row.company_id, name: row.company_name,
      })), [{ id: 5, name: "LOCAL HISTORICAL OWNER" }]);
      assert.deepEqual(await mapping(9, "2026-12-09"), []);
      assert.deepEqual(await mapping(7, "2026-12-09"), []);
      assert.deepEqual(await mapping(8, "2026-12-09"), []);
    });
  });
  await check("only the five required company columns are selectable", async () => {
    for (const column of companyColumns) {
      assert.equal((await client.query(
        "SELECT has_column_privilege($1,'public.companies',$2,'SELECT') AS allowed",
        [runtimeRole, column],
      )).rows[0].allowed, true);
    }
    assert.equal((await client.query(
      "SELECT has_table_privilege($1,'public.companies','SELECT') AS allowed", [runtimeRole],
    )).rows[0].allowed, false);
    await denied(runtimeRole, "SELECT npwp FROM public.companies");
    await denied(runtimeRole, "SELECT * FROM public.companies");
  });
  await check("an unrelated role with column SELECT still has no company visibility", async () => {
    await asRole("sc_company_unrelated_test", async () => assert.deepEqual(await rows(), []));
  });
  for (const role of ["anon", "authenticated"]) {
    await check(role + " gains no company read access", async () => {
      await denied(role, "SELECT id,name FROM public.companies");
    });
  }
  await check("another service's existing company policy remains unchanged", async () => {
    await asRole("sc_company_legacy_test", async () => {
      assert.deepEqual((await client.query("SELECT id,name FROM public.companies")).rows,
        [{ id: 7, name: "LOCAL OTHER SERVICE" }]);
    });
    const policies = await companyPolicyMetadata();
    assert.deepEqual(policies.filter((policy) => policy.policyname === "local_legacy_company_read"),
      originalPolicies);
    const added = policies.filter((policy) => policy.policyname === "sport_center_app_mapped_company_read");
    assert.equal(added.length, 1);
    assert.equal(added[0].cmd, "SELECT");
    assert.deepEqual(added[0].roles, ["sport_center_app"]);
    assert.equal(added[0].with_check, null);
  });
  for (const [name, query] of [
    ["INSERT", "INSERT INTO public.companies(id) VALUES(100)"],
    ["UPDATE", "UPDATE public.companies SET name='CHANGED' WHERE id=1"],
    ["DELETE", "DELETE FROM public.companies WHERE id=2"],
    ["TRUNCATE", "TRUNCATE public.companies CASCADE"],
  ]) {
    await check("company " + name + " remains denied", async () => await denied(runtimeRole, query));
  }
  await check("runtime cannot change mappings to expand company visibility", async () => {
    await denied(runtimeRole, "INSERT INTO sport_center.facility_company_mappings VALUES(10,10,2,'2020-01-01',NULL,true)");
    await denied(runtimeRole, "UPDATE sport_center.facility_company_mappings SET company_id=2 WHERE id=1");
    await denied(runtimeRole, "DELETE FROM sport_center.facility_company_mappings");
  });
  await check("existing bank fallback works without new configuration or finance privileges", async () => {
    await asRole(runtimeRole, async () => {
      assert.deepEqual((await client.query(bankSql)).rows, [{ bank_account: "LOCAL-RECEIVING-ACCOUNT" }]);
    });
    await denied(runtimeRole, "SELECT fonnte_token FROM sport_center.sport_settings");
    await denied(runtimeRole, "UPDATE sport_center.sport_settings SET bank_account='CHANGED'");
    assert.deepEqual(await unchangedMetadata(), originalObjects);
    assert.equal((await client.query(
      "SELECT relacl::text AS acl FROM pg_class WHERE oid='public.companies'::regclass",
    )).rows[0].acl, originalTableAcl);
  });
  await check("migration retry preserves policy scope, data and RLS", async () => {
    const beforeRetry = await companyPolicyMetadata();
    await client.query(migration);
    assert.deepEqual(await companyPolicyMetadata(), beforeRetry);
    assert.deepEqual(await unchangedMetadata(), originalObjects);
    assert.deepEqual(await rows(), originalRows);
    assert.equal((await client.query(
      "SELECT relrowsecurity FROM pg_class WHERE oid='public.companies'::regclass",
    )).rows[0].relrowsecurity, true);
    assert.equal((await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[]) AND (rolsuper OR rolbypassrls)", [roles],
    )).rowCount, 0);
    await asRole(runtimeRole, async () => assert.deepEqual((await rows()).map((row) => row.id), [1, 5]));
  });
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ pass: false, error: error.message, code: error.code ?? null }));
} finally {
  if (connected) {
    await client.query("ROLLBACK");
    if (fixtureCreated) {
      await client.query("DROP SCHEMA sport_center CASCADE");
      await client.query("DROP TABLE public.companies");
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
