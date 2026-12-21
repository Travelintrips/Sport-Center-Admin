import test from "node:test";
import pg from "pg";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withAuditedProdMigrations } from "./check-dev-prod-parity.mjs";
import {
  assessSharedDevIntegrity,
  assessCurrentSharedDevIntegrity,
  readSharedDevSnapshot,
  reviewedDevMigration,
  validateDevTarget,
  createSharedDevIntegrityClientConfig,
  verifySharedDevIntegrity,
} from "./check-shared-dev-integrity.mjs";

const readJson = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const baseline = withAuditedProdMigrations(
  readJson("./prod-baseline-20261114.json"),
  readJson("./audited-x904-payment-20261116.json"),
);
const reviewedSql = readFileSync(new URL("./evidence/pr905-admin-vis-guard.sql", import.meta.url), "utf8");

// Independent evidence pins: changing a manifest must not silently change the
// expected catalog, history, source bytes, or authority asserted by these tests.
const devRef = "xssrfshdrtdfupgqwfdw";
const prodRef = "nzdweipzckfszczzqtuw";
const targetName = "link_x904_nonmember_daily_payment";
const baselineHash = "aeb8d6099b6da69d8f691ada9a035f04";
const forwardHash = "79c0224dca5927044d5be763203479d7";
const forwardSha = "ed26de3009c686640aafec21632ee31da28cf08669cf4469b4640fbf1e09bd22";
const migrationVersion = "20261209123259";
const migrationName = "x904_admin_vis_gate_after_verified_pin";
const isTarget = row => row.proname === targetName && row.args === "";
const target = input => input.functions.find(isTarget);
const fixture = (staged = true) => {
  const input = {
    baseline,
    functions: baseline.functions.map(row => ({...row})),
    triggers: baseline.triggers.map(row => ({...row})),
    migrations: [],
  };
  if (staged) {
    Object.assign(target(input), {hash: forwardHash, definition_sha256: forwardSha});
    input.migrations.push({
      version: migrationVersion,
      name: migrationName,
      statements: [reviewedSql],
    });
  }
  return input;
};
const devEnv = () => ({
  PARITY_TARGET: "DEV",
  SUPABASE_DATABASE_URL_DEV:
    "postgresql://postgres." + devRef +
    ":test-only-password@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
});
const assertNoReleaseAuthority = result => {
  assert.equal(result.applicationCompatibility, "not_evaluated");
  assert.equal(result.applicationDeploymentAuthorized, false);
  assert.equal(result.prodReleaseAuthorized, false);
  assert.equal(typeof result.reason, "string");
  assert.ok(result.reason.length > 0);
};
const assertBlocked = input => {
  const result = assessSharedDevIntegrity(input);
  assert.equal(result.sharedDevIntegrity, false);
  assert.equal(result.knownDevMigration, false);
  assert.equal(result.automaticMigrationsAllowed, false);
  assertNoReleaseAuthority(result);
  return result;
};

test("reviewed fixture retains the independent PR 905 source and definition pins", () => {
  assert.equal(Buffer.byteLength(reviewedSql, "utf8"), 1807);
  assert.equal(createHash("sha256").update(reviewedSql).digest("hex"),
    "393c22b4c3f802f664c45d34b83ae6f838c2c9f09c6f4b351ef3fd1264c5ef0e");
  const blob = Buffer.concat([Buffer.from("blob 1807\0"), Buffer.from(reviewedSql)]);
  assert.equal(createHash("sha1").update(blob).digest("hex"),
    "8e214cec96c296f17d287bcb601c9a765da18cc6");
  assert.equal(reviewedDevMigration.source.commit, "631896532d08d45c401f3ea4dc84df3564c0efac");
  assert.equal(reviewedDevMigration.forward_md5, forwardHash);
  assert.equal(reviewedDevMigration.forward_definition_sha256, forwardSha);
  assert.equal(target(fixture(false)).hash, baselineHash);
});

test("strict baseline without registered forward history permits only automatic DEV migrations", () => {
  const result = assessSharedDevIntegrity(fixture(false));
  assert.equal(result.sharedDevIntegrity, true);
  assert.equal(result.strictProdParity, true);
  assert.equal(result.knownDevMigration, false);
  assert.equal(result.automaticMigrationsAllowed, true);
  assertNoReleaseAuthority(result);
});

test("exact reviewed DEV stage passes integrity while strict parity and migration authority remain false", () => {
  const result = assessSharedDevIntegrity(fixture());
  assert.equal(result.sharedDevIntegrity, true);
  assert.equal(result.strictProdParity, false);
  assert.equal(result.knownDevMigration, true);
  assert.equal(result.automaticMigrationsAllowed, false);
  assertNoReleaseAuthority(result);
});

test("registered forward history with the old baseline function blocks despite strict hash parity", () => {
  const input = fixture();
  Object.assign(target(input), {hash: baselineHash});
  delete target(input).definition_sha256;
  const result = assertBlocked(input);
  assert.equal(result.strictProdParity, true);
});

for (const staged of [false, true]) {
  test("untracked catalog helpers and unrelated history remain allowed in " +
    (staged ? "reviewed stage" : "strict baseline"), () => {
    const input = fixture(staged);
    input.functions.push({proname: "x904_dev_evidence_eligible", args: "", hash: "untracked"});
    input.triggers.push({table_name: "dev_helper", tgname: "dev_helper_trigger", hash: "untracked"});
    input.migrations.push({version: "20260101000000", name: "unrelated_helper", statements: ["SELECT 1;"]});
    const result = assessSharedDevIntegrity(input);
    assert.equal(result.sharedDevIntegrity, true);
    assert.equal(result.strictProdParity, !staged);
    assert.equal(result.automaticMigrationsAllowed, !staged);
    assertNoReleaseAuthority(result);
  });
}

const ledgerCases = [
  ["missing ledger", input => { input.migrations = []; }],
  ["wrong version", input => { input.migrations[0].version = "20261209123258"; }],
  ["wrong name", input => { input.migrations[0].name += "_unreviewed"; }],
  ["missing version", input => { delete input.migrations[0].version; }],
  ["missing name", input => { delete input.migrations[0].name; }],
  ["missing statements", input => { delete input.migrations[0].statements; }],
  ["null statements", input => { input.migrations[0].statements = null; }],
  ["statements string instead of array", input => { input.migrations[0].statements = reviewedSql; }],
  ["empty statements", input => { input.migrations[0].statements = []; }],
  ["nonstring statement", input => { input.migrations[0].statements = [null]; }],
  ["extra SQL statement", input => { input.migrations[0].statements.push("SELECT 1;"); }],
  ["extra SQL appended to source", input => { input.migrations[0].statements[0] += "\nSELECT 1;"; }],
  ["extra source comment", input => { input.migrations[0].statements[0] += "\n-- additional"; }],
  ["single newline byte change", input => { input.migrations[0].statements[0] += "\n"; }],
  ["CRLF normalization", input => { input.migrations[0].statements[0] = reviewedSql.replace(/\n/g, "\r\n"); }],
  ["one source byte changed", input => { input.migrations[0].statements[0] = " " + reviewedSql.slice(1); }],
  ["duplicate exact ledger", input => { input.migrations.push(structuredClone(input.migrations[0])); }],
  ["same name under another version", input => {
    input.migrations.push({...input.migrations[0], version: "20261209123258"});
  }],
  ["same version under another name", input => {
    input.migrations.push({...input.migrations[0], name: "unreviewed_migration"});
  }],
];
for (const [name, mutate] of ledgerCases) {
  test("forward stage blocks " + name, () => {
    const input = fixture();
    mutate(input);
    assertBlocked(input);
  });
}

const catalogCases = [
  ["wrong target MD5", input => { target(input).hash = "0".repeat(32); }],
  ["missing target MD5", input => { delete target(input).hash; }],
  ["wrong target definition SHA256", input => { target(input).definition_sha256 = "0".repeat(64); }],
  ["missing target definition SHA256", input => { delete target(input).definition_sha256; }],
  ["missing target", input => { input.functions = input.functions.filter(row => !isTarget(row)); }],
  ["wrong target signature", input => { target(input).args = "p_user_pin text"; }],
  ["duplicate target", input => { input.functions.push({...target(input)}); }],
  ["conflicting target before reviewed row", input => {
    input.functions.unshift({...target(input), hash: baselineHash});
  }],
  ["conflicting target after reviewed row", input => {
    input.functions.push({...target(input), hash: baselineHash});
  }],
  ["other function drift", input => {
    input.functions.find(row => row.proname === "sync_payment_accounting_journal").hash = "bad";
  }],
  ["missing other function", input => {
    input.functions = input.functions.filter(row => row.proname !== "x904_publish_access_snapshot");
  }],
  ["duplicate other function", input => { input.functions.push({...input.functions[0]}); }],
  ["conflicting other function before expected row", input => {
    input.functions.unshift({...input.functions[0], hash: "bad"});
  }],
  ["conflicting other function after expected row", input => {
    input.functions.push({...input.functions[0], hash: "bad"});
  }],
  ["trigger drift", input => { input.triggers[0].hash = "bad"; }],
  ["missing trigger", input => { input.triggers.shift(); }],
  ["duplicate trigger", input => { input.triggers.push({...input.triggers[0]}); }],
  ["conflicting trigger before expected row", input => {
    input.triggers.unshift({...input.triggers[0], hash: "bad"});
  }],
  ["conflicting trigger after expected row", input => {
    input.triggers.push({...input.triggers[0], hash: "bad"});
  }],
];
for (const [name, mutate] of catalogCases) {
  test("reviewed history cannot waive " + name, () => {
    const input = fixture();
    mutate(input);
    assertBlocked(input);
  });
}

test("strict baseline duplicate catalog evidence cannot authorize migrations", () => {
  const input = fixture(false);
  input.functions.push({...input.functions[0]});
  assertBlocked(input);
});
test("strict baseline unrelated behavior drift still blocks without forward history", () => {
  const input = fixture(false);
  input.triggers[0].hash = "bad";
  assertBlocked(input);
});
for (const key of ["functions", "triggers", "migrations"]) {
  test("missing " + key + " evidence is a blocked result", () => {
    const input = fixture();
    delete input[key];
    assertBlocked(input);
  });
}

const contractCases = [
  ["schema version", contract => { contract.schema_version = 2; }],
  ["purpose", contract => { contract.purpose = "prod_release_gate"; }],
  ["environment", contract => { contract.target = "PROD"; }],
  ["project reference", contract => { contract.project_ref = prodRef; }],
  ["object schema", contract => { contract.object.schema = "public"; }],
  ["object name", contract => { contract.object.function = "sync_payment_accounting_journal"; }],
  ["object arguments", contract => { contract.object.args = "p_user_pin text"; }],
  ["repository", contract => { contract.source.repository = "other/repo"; }],
  ["pull request", contract => { contract.source.pull_request = 906; }],
  ["source commit", contract => { contract.source.commit = "0".repeat(40); }],
  ["source path", contract => { contract.source.path = "unreviewed.sql"; }],
  ["source blob", contract => { contract.source.git_blob_sha1 = "0".repeat(40); }],
  ["source SHA256", contract => { contract.source.sql_sha256 = "0".repeat(64); }],
  ["source byte count", contract => { contract.source.sql_bytes += 1; }],
  ["migration version", contract => { contract.migration.version = "20261209123258"; }],
  ["migration name", contract => { contract.migration.name += "_other"; }],
  ["baseline hash", contract => { contract.baseline_md5 = "0".repeat(32); }],
  ["forward hash", contract => { contract.forward_md5 = "0".repeat(32); }],
  ["forward definition SHA256", contract => { contract.forward_definition_sha256 = "0".repeat(64); }],
  ["compatibility claim", contract => { contract.application_compatibility = "approved"; }],
  ["deployment authorization", contract => { contract.application_deployment_authorized = true; }],
  ["PROD release authorization", contract => { contract.prod_release_authorized = true; }],
  ["missing purpose", contract => { delete contract.purpose; }],
  ["extra waiver", contract => { contract.ignore_other_drift = true; }],
];
for (const [name, mutate] of contractCases) {
  test("modified manifest " + name + " is rejected as unreviewed", () => {
    const contract = structuredClone(reviewedDevMigration);
    mutate(contract);
    assert.throws(() => assessSharedDevIntegrity({...fixture(), contract}),
      /UNREVIEWED_DEV_FORWARD_MIGRATION/);
  });
}

test("historical target hash cannot be supplied instead of the audited November baseline", () => {
  const input = fixture();
  input.baseline = {...baseline, functions: baseline.functions.map(row =>
    isTarget(row) ? {...row, hash: "c4520dc7d76f5082b5f33b74dce13edf"} : row)};
  assert.throws(() => assessSharedDevIntegrity(input), /INVALID_PINNED_DEV_BASELINE/);
});

const invalidEnvs = [
  ["missing DEV URL", () => ({PARITY_TARGET: "DEV"})],
  ["missing target label", () => ({...devEnv(), PARITY_TARGET: undefined})],
  ["PROD target label", () => ({...devEnv(), PARITY_TARGET: "PROD"})],
  ["generic database URL mixed with DEV", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL: "postgresql://postgres:unused@db." + prodRef + ".supabase.co/postgres",
  })],
  ["PROD direct host", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: "postgresql://postgres:unused@db." + prodRef + ".supabase.co/postgres",
  })],
  ["PROD pooler reference", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV:
      "postgresql://postgres." + prodRef + ":unused@aws-0-ap-southeast-1.pooler.supabase.com/postgres",
  })],
  ["DEV direct host with PROD username reference", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV:
      "postgresql://postgres." + prodRef + ":unused@db." + devRef + ".supabase.co/postgres",
  })],
  ["pooler username without DEV reference", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV:
      "postgresql://postgres:unused@aws-0-ap-southeast-1.pooler.supabase.com/postgres",
  })],
  ["non-DEV local database", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: "postgresql://postgres:unused@127.0.0.1/postgres",
  })],
  ["spoofed direct-host suffix", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV:
      "postgresql://postgres:unused@db." + devRef + ".supabase.co.example.com/postgres",
  })],
  ["spoofed pooler suffix", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV:
      "postgresql://postgres." + devRef + ":unused@aws-0.pooler.supabase.com.example.com/postgres",
  })],
  ["wrong URL protocol", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: "https://postgres:unused@db." + devRef + ".supabase.co/postgres",
  })],
  ["missing username", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: "postgresql://db." + devRef + ".supabase.co/postgres",
  })],
  ["malformed username encoding", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: "postgresql://%ZZ:unused@db." + devRef + ".supabase.co/postgres",
  })],
  ["host query override to PROD", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
      "?host=db." + prodRef + ".supabase.co",
  })],
  ["encoded host query override to PROD", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
      "?%68ost=db." + prodRef + ".supabase.co",
  })],
  ["read-only startup options override", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
      "?options=-c%20default_transaction_read_only%3Doff",
  })],
  ["username query override to PROD reference", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
      "?user=postgres." + prodRef,
  })],
  ["port query override of normalized session port", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "?port=6543",
  })],
  ["unknown connection query parameter", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "?application_name=integrity",
  })],
  ["unsupported hostaddr query parameter", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "?hostaddr=127.0.0.1",
  })],
  ["duplicate SSL mode parameters", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
      "?sslmode=require&sslmode=verify-full",
  })],
  ["disabled SSL mode", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "?sslmode=disable",
  })],
  ["unverified SSL mode", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "?sslmode=no-verify",
  })],
  ["unapproved SSL mode", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "?sslmode=prefer",
  })],
  ["safe SSL mode combined with unsafe startup override", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
      "?sslmode=require&options=-c%20default_transaction_read_only%3Doff",
  })],
  ["URL fragment", () => ({
    ...devEnv(), SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV + "#unexpected",
  })],
  ["malformed URL", () => ({...devEnv(), SUPABASE_DATABASE_URL_DEV: "not-a-database-url"})],
];
for (const [name, makeEnv] of invalidEnvs) {
  test("rejects " + name + " before creating any database client", async () => {
    const env = makeEnv();
    assert.throws(() => validateDevTarget(env), /INTEGRITY_VERIFICATION_DEV_DATABASE_ONLY/);
    let created = 0;
    await assert.rejects(verifySharedDevIntegrity({
      env,
      createClient: () => { created += 1; throw new Error("UNEXPECTED_CONNECTION_ATTEMPT"); },
      log: () => {},
    }), /INTEGRITY_VERIFICATION_DEV_DATABASE_ONLY/);
    assert.equal(created, 0);
  });
}

test("accepts only the pinned DEV host/reference and normalizes pooler session port", () => {
  const pooler = new URL(validateDevTarget(devEnv()));
  assert.equal(pooler.port, "5432");
  assert.equal(pooler.username, "postgres." + devRef);
  for (const protocol of ["postgres", "postgresql"]) {
    const direct = new URL(validateDevTarget({
      ...devEnv(),
      SUPABASE_DATABASE_URL_DEV: protocol + "://sc_booking_dev_737:unused@db." + devRef + ".supabase.co:5432/postgres",
    }));
    assert.equal(direct.hostname, "db." + devRef + ".supabase.co");
    assert.equal(direct.username, "sc_booking_dev_737");
  }
});

for (const sslmode of ["", "require", "verify-ca", "verify-full"]) {
  test("approved DEV SSL intent " + (sslmode || "(default)") + " preserves target, readonly and verified CA in installed pg", () => {
    const env = {
      ...devEnv(),
      SUPABASE_DATABASE_URL_DEV: devEnv().SUPABASE_DATABASE_URL_DEV +
        (sslmode ? "?sslmode=" + sslmode : ""),
    };
    const config = createSharedDevIntegrityClientConfig(env);
    assert.equal(new URL(config.connectionString).search, "");
    assert.equal(config.ssl.rejectUnauthorized, true);
    assert.match(config.ssl.ca, /-----BEGIN CERTIFICATE-----/);
    // Constructor only: no network connection.
    const client = new pg.Client(config);
    assert.equal(client.connectionParameters.host, "aws-0-ap-southeast-1.pooler.supabase.com");
    assert.equal(client.connectionParameters.user, "postgres." + devRef);
    assert.equal(client.connectionParameters.port, 5432);
    assert.equal(client.connectionParameters.database, "postgres");
    assert.equal(client.connectionParameters.options, "-c default_transaction_read_only=on");
    assert.equal(client.connectionParameters.ssl.rejectUnauthorized, true);
    assert.equal(client.connectionParameters.ssl.ca, config.ssl.ca);
  });
}

function mockClient(input, options = {}) {
  const calls = [];
  const state = {connected: 0, ended: 0};
  const client = {
    async connect() {
      state.connected += 1;
      if (options.connectError) throw options.connectError;
    },
    async end() { state.ended += 1; },
    async query(sql, values) {
      calls.push({sql, values});
      if (sql === "ROLLBACK" && options.rollbackError) throw options.rollbackError;
      let kind;
      if (/FROM pg_proc\b/.test(sql)) kind = "functions";
      else if (/FROM pg_trigger\b/.test(sql)) kind = "triggers";
      else if (/FROM supabase_migrations\.schema_migrations\b/.test(sql)) kind = "migrations";
      if (kind) {
        if (options.failAt === kind) throw options.error;
        return {rows: input[kind]};
      }
      assert.match(sql, /^(BEGIN\b|SET LOCAL\b|COMMIT$|ROLLBACK$)/,
        "snapshot must not execute migration SQL or other statements");
      return {rows: []};
    },
  };
  return {client, calls, state};
}

test("snapshot reads catalog and exact ledger evidence in one read-only repeatable snapshot", async () => {
  const input = fixture();
  const {client, calls} = mockClient(input);
  const result = await readSharedDevSnapshot(client);
  assert.deepEqual(result, {
    functions: input.functions, triggers: input.triggers, migrations: input.migrations,
  });
  assert.match(calls[0].sql, /^BEGIN\b.*REPEATABLE READ.*READ ONLY$/);
  assert.equal(calls.at(-1).sql, "COMMIT");
  assert.equal(calls.filter(call => /^SELECT\b/.test(call.sql)).length, 3);
  assert.ok(calls.some(call => /pg_get_functiondef/.test(call.sql) &&
    /definition_sha256/.test(call.sql)));
  const history = calls.find(call => /supabase_migrations\.schema_migrations/.test(call.sql));
  assert.deepEqual(history.values, [migrationVersion, migrationName]);
  assert.match(history.sql, /version=\$1 OR name=\$2/);
  assert.ok(calls.every(call => call.sql !== reviewedSql));
});

for (const failAt of ["functions", "triggers", "migrations"]) {
  test("snapshot " + failAt + " read failure rolls back and cannot return partial evidence", async () => {
    const error = new Error("catalog unavailable: " + failAt);
    const {client, calls} = mockClient(fixture(), {failAt, error});
    await assert.rejects(readSharedDevSnapshot(client), thrown => thrown === error);
    assert.equal(calls.at(-1).sql, "ROLLBACK");
    assert.equal(calls.some(call => call.sql === "COMMIT"), false);
  });
}
test("rollback failure does not conceal the original snapshot error", async () => {
  const error = new Error("history unavailable");
  const {client} = mockClient(fixture(), {
    failAt: "migrations", error, rollbackError: new Error("rollback unavailable"),
  });
  await assert.rejects(readSharedDevSnapshot(client), thrown => thrown === error);
});
test("snapshot rejects an unreviewed contract before making any query", async () => {
  const {client, calls} = mockClient(fixture());
  const contract = structuredClone(reviewedDevMigration);
  contract.source.commit = "0".repeat(40);
  await assert.rejects(readSharedDevSnapshot(client, contract), /UNREVIEWED_DEV_FORWARD_MIGRATION/);
  assert.equal(calls.length, 0);
});

function githubFiles(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "shared-dev-integrity-test-"));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const output = path.join(directory, "github-output.txt");
  const summary = path.join(directory, "github-summary.md");
  writeFileSync(output, "previous_step=kept\n");
  writeFileSync(summary, "# Previous step\n");
  return {output, summary, env: {...devEnv(), GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary}};
}

test("current PR912 definition parity writes explicit held migration and release authority", async t => {
    const files = githubFiles(t);
    const {client, state} = mockClient(fixture());
    const configs = [], logs = [];
    const result = await verifySharedDevIntegrity({
      env: files.env,
      createClient: config => { configs.push(config); return client; },
      log: message => logs.push(message),
    });
    assert.equal(result.sharedDevIntegrity, true);
    assertNoReleaseAuthority(result);
    assert.equal(configs.length, 1);
    assert.equal(new URL(configs[0].connectionString).port, "5432");
    assert.match(configs[0].options, /default_transaction_read_only=on/);
    assert.equal(configs[0].ssl.rejectUnauthorized, true);
    assert.match(configs[0].ssl.ca, /-----BEGIN CERTIFICATE-----/);
    assert.equal(state.connected, 1);
    assert.equal(state.ended, 1);
    const output = readFileSync(files.output, "utf8");
    assert.equal(output, [
      "previous_step=kept",
      "shared_dev_integrity=true",
      "strict_prod_parity=true",
      "known_dev_migration=true",
      "automatic_migrations_allowed=false",
      "application_deployment_authorized=false",
      "prod_release_authorized=false",
      "",
    ].join("\n"));
    const summary = readFileSync(files.summary, "utf8");
    assert.match(summary, /Application compatibility: \*\*not evaluated\*\*/);
    assert.match(summary, /Application deployment and PROD release authorized: \*\*false\*\*/);
    assert.ok(logs.every(message => !message.includes("test-only-password")));
    assert.equal(result.reason, "AUDITED_PR912_DEFINITION_PARITY_HELD");
    assert.equal(result.aclParity, "not_evaluated");
    assert.match(summary, /ACL parity: \*\*not evaluated\*\*/);
});

const verificationFailures = [
  ["historical predecessor without forward evidence", () => ({
    input: fixture(false), options: {}, expected: /PR912_CURRENT_BASELINE_OR_PROVENANCE_REQUIRED/,
  })],
  ["catalog drift", () => {
    const input = fixture();
    input.triggers[0].hash = "bad";
    return {input, options: {}, expected: /SHARED_DEV_INTEGRITY_BLOCKED/};
  }],
  ["missing migration evidence", () => {
    const input = fixture();
    input.migrations = [];
    return {input, options: {}, expected: /SHARED_DEV_INTEGRITY_BLOCKED/};
  }],
  ["history query failure", () => ({
    input: fixture(),
    options: {failAt: "migrations", error: new Error("READ_FAILED")},
    expected: /READ_FAILED/,
  })],
  ["connection failure", () => ({
    input: fixture(), options: {connectError: new Error("CONNECT_FAILED")}, expected: /CONNECT_FAILED/,
  })],
];
for (const [name, makeCase] of verificationFailures) {
  test(name + " leaves workflow output and summary unchanged and closes the client", async t => {
    const files = githubFiles(t);
    const {input, options, expected} = makeCase();
    const {client, state} = mockClient(input, options);
    await assert.rejects(verifySharedDevIntegrity({
      env: files.env, createClient: () => client, log: () => {},
    }), expected);
    assert.equal(readFileSync(files.output, "utf8"), "previous_step=kept\n");
    assert.equal(readFileSync(files.summary, "utf8"), "# Previous step\n");
    assert.equal(state.ended, 1);
  });
}

test("PR 907 audited PROD function and held PR 905 DEV guard coexist without migration or release authority",()=>{
 const input=fixture();
 const row=input.functions.find(x=>x.proname==="x904_stage_new_nonmember_candidate");
 assert.equal(row.hash,"b138ead51dbe55b9e4de6f905f3053f4");
 const result=assessSharedDevIntegrity(input);
 assert.equal(result.reason,"HELD_SHARED_DEV_CANDIDATE");
 assert.equal(result.automaticMigrationsAllowed,false);
 assertNoReleaseAuthority(result);
 row.hash="d9c28f87ae810d893b33e509a542b46f";
 assert.equal(assertBlocked(input).reason,"ADDITIONAL_DEV_BASELINE_DRIFT");
});

test("exact PR 912 definition parity retains the DEV history and holds every authority", () => {
  const input = fixture();
  const before = structuredClone(input);
  const result = assessCurrentSharedDevIntegrity(input);
  assert.deepEqual(input, before);
  assert.equal(result.sharedDevIntegrity, true);
  assert.equal(result.strictProdParity, true);
  assert.equal(result.knownDevMigration, true);
  assert.equal(result.automaticMigrationsAllowed, false);
  assert.equal(result.reason, "AUDITED_PR912_DEFINITION_PARITY_HELD");
  assert.equal(result.aclParity, "not_evaluated");
  assertNoReleaseAuthority(result);
});
test("the historical predecessor cannot authorize current generic migrations", () => {
  const result = assessCurrentSharedDevIntegrity(fixture(false));
  assert.equal(result.sharedDevIntegrity, false);
  assert.equal(result.strictProdParity, false);
  assert.equal(result.automaticMigrationsAllowed, false);
  assertNoReleaseAuthority(result);
});
for (const [name, mutate] of [...ledgerCases, ...catalogCases]) {
  test("current PR912 assessment still blocks " + name, () => {
    const input = fixture();
    mutate(input);
    const result = assessCurrentSharedDevIntegrity(input);
    assert.equal(result.sharedDevIntegrity, false);
    assert.equal(result.automaticMigrationsAllowed, false);
    assertNoReleaseAuthority(result);
  });
}


const sc954Fixture = () => {
  const input = fixture();
  const pins = [
  ["create_payment_settlement_batch","p_settlement_reference text, p_company_id integer, p_provider_code text, p_bank_account_id text, p_settlement_date date, p_payment_ids integer[], p_actor text","d1221f0de73bb9f144d2ec334fd09a5b","583309b9c8b4f96d6e05c0f735ea155a","e4b1d1cf4105df08a9458cda226f374855ef6aea0c83e07277d1e8d5d2dd95c0"],
  ["create_payment_settlement_batch_legacy","p_settlement_reference text, p_company_id integer, p_provider_code text, p_bank_account_id text, p_settlement_date date, p_payment_ids integer[], p_actor text","a5266921d02243db2712c031c7e9540c","0d05c327ca645fe814a691c772d75cf3","26c871d5c1df30d327e096555e647cd947deb1b854a96aaebfa3e236fa6de81c"],
  ["create_payment_settlement_supplemental_batch","p_company_id integer, p_provider_code text, p_bank_account_id text, p_settlement_date date, p_base_rule_version text, p_payment_ids integer[], p_actor text","98d9b976961567211f95fe4ca97d0dd7","9b99c9715bc565dcac649b53f6ed09a0","d6c5524da64393bf51600e6a1ac8c7959ba9b23435b2392a2e8bf778945aae30"],
  ["resolve_and_persist_payment_metadata","p_payment_id integer","fe98f398cc106394683e88d3c3e83277","23fbae0bf3f9c4aaa7eda25453c9c430","e41267c049fb0b0f1b8e03b4e418bd9d1032bc3e7848cc274f85657d3b71317f"],
  ["sync_membership_payment_to_canonical","","110a77b42c7df15d94af47c6e000e9d8","2b89c9b0ffc0a7604d7aac58cf6bdeba","0a5dea95b32c2b1d7e11ef55a2348113041f0381ae36ed56bf27ac1e6549af91"]
  ];
  for (const [proname,args,before,after,sha256] of pins) {
    const row = input.functions.find(row=>row.proname===proname && row.args===args);
    assert.equal(row.hash,before);
    Object.assign(row,{hash:after,definition_sha256:sha256});
  }
  return input;
};
test("PR955 exact reconstructed DEV stage preserves all release holds", () => {
  const input = sc954Fixture();
  const before = structuredClone(input);
  const result = assessCurrentSharedDevIntegrity(input);
  assert.deepEqual(input,before);
  assert.equal(result.sharedDevIntegrity,true);
  assert.equal(result.reason,"AUDITED_PR955_SHARED_DEV_DEFINITION_STAGE_HELD");
  assert.equal(result.strictProdParity,false);
  assert.equal(result.automaticMigrationsAllowed,false);
  assert.equal(result.changed.length,5);
  assertNoReleaseAuthority(result);
});
for (const [name,mutate] of [
  ["partial patch", input=>{input.functions.find(r=>r.proname==="create_payment_settlement_batch").hash="d1221f0de73bb9f144d2ec334fd09a5b";}],
  ["wrong SHA256 despite correct MD5", input=>{input.functions.find(r=>r.proname==="sync_membership_payment_to_canonical").definition_sha256="0".repeat(64);}],
  ["unrelated function drift", input=>{input.functions.find(r=>r.proname==="x904_stage_new_nonmember_candidate").hash="0".repeat(32);}],
  ["trigger drift", input=>{input.triggers[0].hash="0".repeat(32);}],
  ["missing prior migration history", input=>{input.migrations=[];}],
  ["duplicate function", input=>{input.functions.push({...input.functions.find(r=>r.proname==="resolve_and_persist_payment_metadata")});}],
]) test("PR955 DEV stage blocks "+name,()=>{
  const input=sc954Fixture(); mutate(input);
  const result=assessCurrentSharedDevIntegrity(input);
  assert.equal(result.sharedDevIntegrity,false);
  assert.equal(result.automaticMigrationsAllowed,false);
  assertNoReleaseAuthority(result);
});
