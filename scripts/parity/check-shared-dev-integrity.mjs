import pg from "pg";
import { createHash, X509Certificate } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { compareParity, withAuditedProdMigrations, withAuditedX904AdminVisCutover } from "./check-dev-prod-parity.mjs";

// This is a read-only inventory check for shared DEV, never a release gate.
// Preserve the strict comparator and apply only the pinned, audited PROD releases.

const PINNED_DEV_MIGRATION = {
  "schema_version": 1,
  "purpose": "shared_dev_integrity_only",
  "target": "DEV",
  "project_ref": "xssrfshdrtdfupgqwfdw",
  "object": {
    "schema": "sport_center",
    "function": "link_x904_nonmember_daily_payment",
    "args": ""
  },
  "source": {
    "repository": "Travelintrips/Sport-Center-Admin",
    "pull_request": 905,
    "commit": "631896532d08d45c401f3ea4dc84df3564c0efac",
    "path": "artifacts/api-server/migrations/20261209122440_x904_admin_vis_gate_after_verified_pin.sql",
    "git_blob_sha1": "8e214cec96c296f17d287bcb601c9a765da18cc6",
    "sql_sha256": "393c22b4c3f802f664c45d34b83ae6f838c2c9f09c6f4b351ef3fd1264c5ef0e",
    "sql_bytes": 1807
  },
  "migration": {
    "version": "20261209123259",
    "name": "x904_admin_vis_gate_after_verified_pin"
  },
  "baseline_md5": "aeb8d6099b6da69d8f691ada9a035f04",
  "forward_md5": "79c0224dca5927044d5be763203479d7",
  "forward_definition_sha256": "ed26de3009c686640aafec21632ee31da28cf08669cf4469b4640fbf1e09bd22",
  "application_compatibility": "not_evaluated",
  "application_deployment_authorized": false,
  "prod_release_authorized": false
};

export const reviewedDevMigration = JSON.parse(
  readFileSync(new URL("./reviewed-dev-admin-vis-20261209.json", import.meta.url), "utf8"),
);
const reviewedSql = readFileSync(new URL("./evidence/pr905-admin-vis-guard.sql", import.meta.url), "utf8");
const digest = (value, algorithm = "sha256") => createHash(algorithm).update(value).digest("hex");
const gitBlob = sql => digest(Buffer.concat([
  Buffer.from("blob " + Buffer.byteLength(sql, "utf8") + "\0"), Buffer.from(sql, "utf8"),
]), "sha1");

function requireReviewedContract(contract) {
  if (!isDeepStrictEqual(contract, PINNED_DEV_MIGRATION) ||
      Buffer.byteLength(reviewedSql, "utf8") !== contract.source.sql_bytes ||
      digest(reviewedSql) !== contract.source.sql_sha256 ||
      gitBlob(reviewedSql) !== contract.source.git_blob_sha1) {
    throw new Error("UNREVIEWED_DEV_FORWARD_MIGRATION");
  }
}
requireReviewedContract(reviewedDevMigration);

const objectId = row => row.proname + "(" + row.args + ")";
const triggerId = row => row.table_name + "." + row.tgname;
const unique = (rows, key) => new Set(rows.map(key)).size === rows.length;

// Historical predecessor assessment, retained to validate the original DEV
// forward-migration evidence without erasing its provenance.
export function assessSharedDevIntegrity({
  baseline, functions, triggers, migrations, contract = reviewedDevMigration,
}) {
  requireReviewedContract(contract);
  const targetId = contract.object.function + "(" + contract.object.args + ")";
  const pinned = baseline.functions.filter(row => objectId(row) === targetId);
  if (pinned.length !== 1 || pinned[0].hash !== contract.baseline_md5) {
    throw new Error("INVALID_PINNED_DEV_BASELINE");
  }
  const result = {
    sharedDevIntegrity: false, strictProdParity: false, knownDevMigration: false,
    automaticMigrationsAllowed: false,
    applicationCompatibility: "not_evaluated",
    applicationDeploymentAuthorized: false, prodReleaseAuthorized: false,
    checkedFunctions: baseline.functions.length, checkedTriggers: baseline.triggers.length,
    reason: "UNVERIFIED_SHARED_DEV_STATE",
  };
  if (![functions, triggers, migrations].every(Array.isArray)) {
    return {...result, reason: "INVALID_DEV_EVIDENCE"};
  }
  if (!unique(functions, objectId) || !unique(triggers, triggerId)) {
    return {...result, reason: "DUPLICATED_DEV_CATALOG_IDENTITY"};
  }
  const strict = compareParity(baseline, functions, triggers);
  result.strictProdParity = strict.ok;
  result.missing = strict.missing;
  result.changed = strict.changed;
  const history = migrations.filter(row =>
    row.version === contract.migration.version || row.name === contract.migration.name);
  if (history.length === 0) {
    return {...result, sharedDevIntegrity: strict.ok,
      automaticMigrationsAllowed: strict.ok,
      reason: strict.ok ? "STRICT_PROD_BASELINE_MATCH" : "UNREGISTERED_DEV_DRIFT"};
  }
  if (history.length !== 1) return {...result, reason: "DUPLICATED_DEV_MIGRATION_HISTORY"};
  const applied = history[0];
  if (applied.version !== contract.migration.version || applied.name !== contract.migration.name ||
      !Array.isArray(applied.statements) || applied.statements.length !== 1 ||
      typeof applied.statements[0] !== "string" || applied.statements[0] !== reviewedSql ||
      digest(applied.statements[0]) !== contract.source.sql_sha256 ||
      gitBlob(applied.statements[0]) !== contract.source.git_blob_sha1) {
    return {...result, reason: "DEV_MIGRATION_SOURCE_MISMATCH"};
  }
  const actual = functions.find(row => objectId(row) === targetId);
  if (!actual || actual.hash !== contract.forward_md5 ||
      actual.definition_sha256 !== contract.forward_definition_sha256) {
    return {...result, reason: "DEV_MIGRATION_CATALOG_MISMATCH"};
  }
  // Validate every pinned reference against baseline + exactly this one change.
  // Do not describe the unchanged strict comparator as passing for staged DEV.
  const staged = {...baseline, functions: baseline.functions.map(row =>
    objectId(row) === targetId ? {...row, hash: contract.forward_md5} : row)};
  const integrity = compareParity(staged, functions, triggers);
  if (!integrity.ok) return {...result, reason: "ADDITIONAL_DEV_BASELINE_DRIFT",
    missing: integrity.missing, changed: integrity.changed};
  return {...result, sharedDevIntegrity: true, strictProdParity: false,
    knownDevMigration: true, automaticMigrationsAllowed: false,
    reason: "HELD_SHARED_DEV_CANDIDATE",
    registeredMigration: contract.migration.version,
    sourceCommit: contract.source.commit, sourcePullRequest: contract.source.pull_request};
}

// Current live assessment uses the independently audited PR #912 production
// definition reference, but still requires the exact registered DEV history.
// No historical or reconciled state may grant new migration/release authority.
// Independently reconstructed from the saved pre-patch rollback export and the
// exact reviewed PR #955 source (merge 3cdcd38b7e907648b07563d73dd6d42c455a2029).
// All five functions must match both hashes, and no unrelated drift is allowed.
// This is a DEV-only definition inventory, never production parity or release authority.
const SC954_PINS = [
  ["create_payment_settlement_batch","p_settlement_reference text, p_company_id integer, p_provider_code text, p_bank_account_id text, p_settlement_date date, p_payment_ids integer[], p_actor text","d1221f0de73bb9f144d2ec334fd09a5b","583309b9c8b4f96d6e05c0f735ea155a","e4b1d1cf4105df08a9458cda226f374855ef6aea0c83e07277d1e8d5d2dd95c0"],
  ["create_payment_settlement_batch_legacy","p_settlement_reference text, p_company_id integer, p_provider_code text, p_bank_account_id text, p_settlement_date date, p_payment_ids integer[], p_actor text","a5266921d02243db2712c031c7e9540c","0d05c327ca645fe814a691c772d75cf3","26c871d5c1df30d327e096555e647cd947deb1b854a96aaebfa3e236fa6de81c"],
  ["create_payment_settlement_supplemental_batch","p_company_id integer, p_provider_code text, p_bank_account_id text, p_settlement_date date, p_base_rule_version text, p_payment_ids integer[], p_actor text","98d9b976961567211f95fe4ca97d0dd7","9b99c9715bc565dcac649b53f6ed09a0","d6c5524da64393bf51600e6a1ac8c7959ba9b23435b2392a2e8bf778945aae30"],
  ["resolve_and_persist_payment_metadata","p_payment_id integer","fe98f398cc106394683e88d3c3e83277","23fbae0bf3f9c4aaa7eda25453c9c430","e41267c049fb0b0f1b8e03b4e418bd9d1032bc3e7848cc274f85657d3b71317f"],
  ["sync_membership_payment_to_canonical","","110a77b42c7df15d94af47c6e000e9d8","2b89c9b0ffc0a7604d7aac58cf6bdeba","0a5dea95b32c2b1d7e11ef55a2348113041f0381ae36ed56bf27ac1e6549af91"]
];
const SC954_SOURCE_BLOBS = [
  ["patch-settlement-schedule-provenance-954.sql", "8366c3bae4b9ef986a37b679c696662010b82bd1"],
  ["patch-settlement-worker-correction-lock-954.sql", "f4fbdf7a15b5f717e2c3161891993cc8a517e4c5"],
  ["patch-membership-date-preserve-capture-954.sql", "dbaa8ef3e3d940c9da4f04d2ca27b54912819879"],
];
function reviewedSc954Baseline(input) {
  if (!Array.isArray(input.functions) || !unique(input.functions, objectId)) return null;
  const replacements = new Map();
  for (const [proname, args, before, after, sha256] of SC954_PINS) {
    const id = objectId({proname,args});
    const pinned = input.baseline.functions.filter(row => objectId(row) === id);
    const actual = input.functions.find(row => objectId(row) === id);
    if (pinned.length !== 1 || pinned[0].hash !== before ||
        actual?.hash !== after || actual?.definition_sha256 !== sha256) return null;
    replacements.set(id, after);
  }
  for (const [source, sha] of SC954_SOURCE_BLOBS) {
    if (gitBlob(readFileSync(new URL("../" + source, import.meta.url), "utf8")) !== sha) return null;
  }
  return {...input.baseline, functions: input.baseline.functions.map(row =>
    replacements.has(objectId(row)) ? {...row, hash: replacements.get(objectId(row))} : row)};
}

export function assessCurrentSharedDevIntegrity(input) {
  const historical = assessSharedDevIntegrity(input);
  const expected = withAuditedX904AdminVisCutover(input.baseline);
  const catalogValid = Array.isArray(input.functions) && Array.isArray(input.triggers) &&
    unique(input.functions, objectId) && unique(input.triggers, triggerId);
  const parity = catalogValid
    ? compareParity(expected, input.functions, input.triggers)
    : null;
  const sc954 = historical.reason === "ADDITIONAL_DEV_BASELINE_DRIFT"
    ? reviewedSc954Baseline(input) : null;
  if (sc954 && catalogValid) {
    const stage = assessSharedDevIntegrity({...input, baseline: sc954});
    const stageParity = compareParity(withAuditedX904AdminVisCutover(sc954), input.functions, input.triggers);
    if (stage.sharedDevIntegrity && stage.knownDevMigration && stageParity.ok) {
      return {...stage, sharedDevIntegrity: true, strictProdParity: false,
        automaticMigrationsAllowed: false,
        reason: "AUDITED_PR955_SHARED_DEV_DEFINITION_STAGE_HELD",
        manualDevPatchPullRequest: 955,
        manualDevPatchCommit: "3cdcd38b7e907648b07563d73dd6d42c455a2029",
        definitionScope: "tracked_function_and_trigger_definitions_only",
        aclParity: "not_evaluated",
        missing: [], changed: parity.changed};
    }
  }
  const reconciled = historical.sharedDevIntegrity && historical.knownDevMigration &&
    parity?.ok === true;
  return {
    ...historical,
    sharedDevIntegrity: reconciled,
    strictProdParity: parity?.ok === true,
    automaticMigrationsAllowed: false,
    definitionScope: "tracked_function_and_trigger_definitions_only",
    aclParity: "not_evaluated",
    reason: reconciled ? "AUDITED_PR912_DEFINITION_PARITY_HELD" :
      (historical.sharedDevIntegrity ? "PR912_CURRENT_BASELINE_OR_PROVENANCE_REQUIRED" : historical.reason),
    ...(parity ? {missing: parity.missing, changed: parity.changed} : {}),
  };
}

export function validateDevTarget(env = process.env) {
  const rawUrl = env.SUPABASE_DATABASE_URL_DEV || "";
  let parsed, username;
  try {
    parsed = new URL(rawUrl);
    username = decodeURIComponent(parsed.username);
  } catch { throw new Error("INTEGRITY_VERIFICATION_DEV_DATABASE_ONLY"); }
  const ref = PINNED_DEV_MIGRATION.project_ref;
  const isPooler = parsed.hostname.endsWith(".pooler.supabase.com") &&
    username.endsWith("." + ref);
  const isDirect = parsed.hostname === "db." + ref + ".supabase.co";
  // pg lets query parameters override URL authority and startup options.
  // Only a single non-routing TLS mode is allowed; reject all other keys.
  const query = [...parsed.searchParams.entries()];
  const safeQuery = query.length === 0 || (query.length === 1 &&
    query[0][0] === "sslmode" && ["require", "verify-ca", "verify-full"].includes(query[0][1]));
  if (env.PARITY_TARGET !== "DEV" || env.SUPABASE_DATABASE_URL || parsed.hash || !safeQuery ||
      !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !(isPooler || isDirect) || !username ||
      (isDirect && username.includes(".") && !username.endsWith("." + ref))) {
    throw new Error("INTEGRITY_VERIFICATION_DEV_DATABASE_ONLY");
  }
  if (isPooler && parsed.port === "6543") parsed.port = "5432";
  return parsed.toString();
}

// Match the public Supabase CA already pinned by the Sport Center CI RLS gate.
const DEV_CA_FINGERPRINT =
  "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA";

export function createSharedDevIntegrityClientConfig(env = process.env) {
  const url = new URL(validateDevTarget(env));
  // The validator admits only a known SSL mode. Remove it before handing the
  // URL to pg: query parameters would replace the explicit TLS trust object.
  url.search = "";
  const ca = readFileSync(new URL(
    "../../artifacts/api-server/scripts/supabase-root-ca-2021.crt", import.meta.url), "utf8");
  const certificate = new X509Certificate(ca);
  if (!certificate.ca || certificate.fingerprint256 !== DEV_CA_FINGERPRINT ||
      (ca.match(/-----BEGIN CERTIFICATE-----/g) || []).length !== 1) {
    throw new Error("INTEGRITY_VERIFICATION_DEV_CA_DENIED");
  }
  return {
    connectionString: url.toString(),
    options: "-c default_transaction_read_only=on",
    ssl: {ca, rejectUnauthorized: true},
    connectionTimeoutMillis: 8000,
  };
}

const functionQuery = [
  "SELECT p.proname,pg_get_function_identity_arguments(p.oid) args,",
  "md5(pg_get_functiondef(p.oid)) hash,",
  "encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') definition_sha256",
  "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace",
  "WHERE n.nspname='sport_center'",
  "AND (p.proname ILIKE '%x904%' OR p.proname ILIKE '%booking%'",
  "OR p.proname ILIKE '%payment%' OR p.proname ILIKE '%checkin%')",
  "ORDER BY p.proname,args",
].join("\n");
const triggerQuery = [
  "SELECT c.relname table_name,t.tgname,md5(pg_get_triggerdef(t.oid)) hash",
  "FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid",
  "JOIN pg_namespace n ON n.oid=c.relnamespace",
  "WHERE n.nspname='sport_center' AND NOT t.tgisinternal",
  "AND c.relname IN ('sport_bookings','sport_payments','gym_x904_lan_logs',",
  "'gym_x904_auto_checkin_sources','x904_nonmember_daily_access',",
  "'gym_vis_card_reservations','sport_membership_payments')",
  "ORDER BY c.relname,t.tgname",
].join("\n");

export async function readSharedDevSnapshot(client, contract = reviewedDevMigration) {
  requireReviewedContract(contract);
  // One consistent snapshot; neither catalog definitions nor history SQL is executed.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '10s'");
    const functions = await client.query(functionQuery);
    const triggers = await client.query(triggerQuery);
    const migrations = await client.query(
      "SELECT version,name,statements FROM supabase_migrations.schema_migrations " +
      "WHERE version=$1 OR name=$2 ORDER BY version,name",
      [contract.migration.version, contract.migration.name],
    );
    await client.query("COMMIT");
    return {functions: functions.rows, triggers: triggers.rows, migrations: migrations.rows};
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

function recordSuccessfulResult(result, env) {
  if (!result.sharedDevIntegrity) throw new Error("SHARED_DEV_INTEGRITY_BLOCKED:" + result.reason);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, [
      "shared_dev_integrity=true",
      "strict_prod_parity=" + result.strictProdParity,
      "known_dev_migration=" + result.knownDevMigration,
      "automatic_migrations_allowed=" + result.automaticMigrationsAllowed,
      "application_deployment_authorized=false",
      "prod_release_authorized=false",
      "",
    ].join("\n"), "utf8");
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, [
      "### Shared DEV SQL integrity",
      "",
      "- Result: " + result.reason,
      "- Tracked scope: " + result.checkedFunctions + " functions and " + result.checkedTriggers + " triggers.",
      "- Tracked definition equality with audited PROD: **" + result.strictProdParity + "**.",
      "- Registered DEV forward migration: **" + result.knownDevMigration + "**.",
      "- Generic DEV migrations allowed: **" + result.automaticMigrationsAllowed + "**.",
      "- ACL parity: **not evaluated**; a definition match is not permission equivalence.",
      "- Application compatibility: **not evaluated**.",
      "- Application deployment and PROD release authorized: **false**.",
      "",
    ].join("\n"), "utf8");
  }
}

export async function verifySharedDevIntegrity({
  env = process.env, createClient = config => new pg.Client(config),
  log = value => console.log(value),
} = {}) {
  const clientConfig = createSharedDevIntegrityClientConfig(env);
  requireReviewedContract(reviewedDevMigration);
  const historical = JSON.parse(readFileSync(new URL("./prod-baseline-20261114.json", import.meta.url), "utf8"));
  const audit = JSON.parse(readFileSync(new URL("./audited-x904-payment-20261116.json", import.meta.url), "utf8"));
  const baseline = withAuditedProdMigrations(historical, audit);
  const client = createClient(clientConfig);
  try {
    await client.connect();
    const snapshot = await readSharedDevSnapshot(client);
    const result = assessCurrentSharedDevIntegrity({baseline, ...snapshot});
    log("[shared-dev-integrity] " + JSON.stringify(result));
    recordSuccessfulResult(result, env);
    return result;
  } finally { await client.end().catch(() => {}); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifySharedDevIntegrity().catch(error => {
    console.error("[shared-dev-integrity]", error.message);
    process.exitCode = 1;
  });
}
