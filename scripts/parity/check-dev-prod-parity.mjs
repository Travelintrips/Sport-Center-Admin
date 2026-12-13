import pg from "pg";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const baselinePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "prod-baseline-20261114.json");
const x904PaymentOverridePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "audited-x904-payment-20261116.json");

/** Preserve the 14-Nov audited PROD manifest; allow only the new exact X904
 * payment trigger function hash independently checked on both DEV and PROD.
 * Never waive parity for any other function or trigger. */
export function withAuditedX904Payment(baseline, audit) {
  const id = audit.function + "(" + audit.args + ")";
  if (audit.function !== "link_x904_nonmember_daily_payment" ||
      audit.args !== "" ||
      audit.historical_hash !== "c4520dc7d76f5082b5f33b74dce13edf" ||
      audit.current_prod_hash !== "aeb8d6099b6da69d8f691ada9a035f04" ||
      audit.release_commit !== "10910f7b53a5ab631fbd187241f723e007527194") {
    throw new Error("UNREVIEWED_PROD_BASELINE_OVERRIDE");
  }
  const matching = baseline.functions.filter(x =>
    x.proname + "(" + x.args + ")" === id &&
    x.hash === audit.historical_hash);
  if (matching.length !== 1) throw new Error("HISTORICAL_BASELINE_CHANGED");
  return {...baseline, functions:baseline.functions.map(x =>
    x.proname + "(" + x.args + ")" === id
      ? {...x,hash:audit.current_prod_hash} : x)};
}
// Exact PR #907 PROD migration, verified read-only in PROD and DEV on 13 Dec.
// This is an audited reference update, never a blanket drift waiver.
export function withAuditedX904Reenrollment(baseline, audit) {
  const pinned = {
  "function": "x904_stage_new_nonmember_candidate",
  "args": "p_command_id uuid",
  "historical_hash": "d9c28f87ae810d893b33e509a542b46f",
  "current_prod_hash": "b138ead51dbe55b9e4de6f905f3053f4",
  "definition_sha256": "1437e2d08ee180fce0e4c61fd60225bb390d59793b4f61388dfe6cf42edf70fc",
  "release_commit": "e7cdf8160496c4d2fec5a8ba8185f45776419bd1",
  "source_commit": "f966d22da9ffc64c54478be8a5063972afc135ab",
  "source_path": "artifacts/api-server/migrations/20261209090631_x904_auto_reenrollment_stage.sql",
  "source_git_blob": "95b4efa9e5695767ebeedcc802966e590808826f",
  "source_sha256": "3ad0ac7fe99e5c4c9065a92ab7745c7dcc30c8824f606d9ebc9dd0baab4127e0",
  "prod_migration": "20261209093648",
  "prod_migration_sha256": "5bcb2e1ac591f6f4041ab44bc9dd2139124e5d02032d13ebcded95b79b6de4ed",
  "dev_migration": "20261210100101",
  "dev_migration_sha256": "811b286bb6b842fa6ddaebb4bb2aceb97e15fcc34b7506a725f18583d5d3729d"
};
  if (!isDeepStrictEqual(audit, pinned)) throw new Error("UNREVIEWED_PROD_REENROLLMENT_OVERRIDE");
  const match = row => row.proname === pinned.function && row.args === pinned.args;
  const rows = baseline.functions.filter(match);
  if (rows.length !== 1 || rows[0].hash !== pinned.historical_hash)
    throw new Error("HISTORICAL_REENROLLMENT_BASELINE_CHANGED");
  return {...baseline, functions: baseline.functions.map(row =>
    match(row) ? {...row, hash:pinned.current_prod_hash} : row)};
}
export function withAuditedProdMigrations(baseline, payment) {
  const reenrollment = JSON.parse(readFileSync(new URL("./audited-x904-reenrollment-20261209.json", import.meta.url), "utf8"));
  return withAuditedX904Reenrollment(withAuditedX904Payment(baseline, payment), reenrollment);
}

// Exact PR #912 cutover already observed in PROD. This replaces only the
// audited predecessor definition hash; it never establishes ACL parity.
const PINNED_ADMIN_VIS_CUTOVER = {
  "function": "link_x904_nonmember_daily_payment",
  "args": "",
  "predecessor_hash": "aeb8d6099b6da69d8f691ada9a035f04",
  "current_prod_hash": "79c0224dca5927044d5be763203479d7",
  "definition_sha256": "ed26de3009c686640aafec21632ee31da28cf08669cf4469b4640fbf1e09bd22",
  "release_pull_request": 912,
  "release_commit": "1bac27524d75b3e24f1fddc86a0799c4af42e0bf",
  "source_commit": "75779c3f56211aaab6537e01e5005d656af46c28",
  "source_path": "artifacts/api-server/migrations/20261209122440_x904_admin_vis_gate_after_verified_pin.sql",
  "source_git_blob": "8e214cec96c296f17d287bcb601c9a765da18cc6",
  "source_sha256": "393c22b4c3f802f664c45d34b83ae6f838c2c9f09c6f4b351ef3fd1264c5ef0e",
  "prod_migration": "20261209193524",
  "prod_migration_name": "pr912_admin_vis_atomic_cutover_75779c3f",
  "prod_migration_sha256": "15d06a99689322945e4742b7dd2dace7f001503bedddedaf583eafd869bf4fa6",
  "dev_migration": "20261209123259",
  "dev_migration_name": "x904_admin_vis_gate_after_verified_pin",
  "dev_migration_sha256": "393c22b4c3f802f664c45d34b83ae6f838c2c9f09c6f4b351ef3fd1264c5ef0e",
  "observed_date": "2026-12-13",
  "scope": "tracked_function_and_trigger_definitions_only",
  "observed_acl_parity": false
};
export const auditedAdminVisCutover = JSON.parse(
  readFileSync(new URL("./audited-x904-admin-vis-cutover-20261210.json", import.meta.url), "utf8"),
);
export function withAuditedX904AdminVisCutover(baseline, audit = auditedAdminVisCutover) {
  if (!isDeepStrictEqual(audit, PINNED_ADMIN_VIS_CUTOVER))
    throw new Error("UNREVIEWED_PROD_ADMIN_VIS_CUTOVER");
  const match = row => row.proname === audit.function && row.args === audit.args;
  const rows = baseline.functions.filter(match);
  if (rows.length !== 1 || rows[0].hash !== audit.predecessor_hash)
    throw new Error("HISTORICAL_ADMIN_VIS_BASELINE_CHANGED");
  return {...baseline, functions: baseline.functions.map(row =>
    match(row) ? {...row, hash: audit.current_prod_hash} : row)};
}
export function withCurrentAuditedProdMigrations(baseline, payment) {
  return withAuditedX904AdminVisCutover(withAuditedProdMigrations(baseline, payment));
}

const functionQuery = `SELECT p.proname,pg_get_function_identity_arguments(p.oid) args, md5(pg_get_functiondef(p.oid)) hash
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='sport_center'
 AND (p.proname ILIKE '%x904%' OR p.proname ILIKE '%booking%' OR p.proname ILIKE '%payment%' OR p.proname ILIKE '%checkin%')
 ORDER BY p.proname,args`;
const triggerQuery = `SELECT c.relname table_name,t.tgname,md5(pg_get_triggerdef(t.oid)) hash
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
 JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='sport_center' AND NOT t.tgisinternal
 AND c.relname IN ('sport_bookings','sport_payments','gym_x904_lan_logs',
  'gym_x904_auto_checkin_sources','x904_nonmember_daily_access',
  'gym_vis_card_reservations','sport_membership_payments')
 ORDER BY c.relname,t.tgname`;

// No PROD connection is used. The reference hashes are pinned and reviewed in Git.
export function compareParity(expected, actualFunctions, actualTriggers) {
  if (expected.source_database !== "PROD" || expected.functions.length !== 45 || expected.triggers.length !== 14)
    throw new Error("INVALID_PINNED_BASELINE");
  const f = new Map(actualFunctions.map(x => [x.proname + "(" + x.args + ")", x.hash]));
  const t = new Map(actualTriggers.map(x => [x.table_name + "." + x.tgname, x.hash]));
  const missing = [], changed = [];
  for (const x of expected.functions) {
    const key = x.proname + "(" + x.args + ")";
    if (!f.has(key)) missing.push("function:" + key);
    else if (f.get(key) !== x.hash) changed.push("function:" + key);
  }
  for (const x of expected.triggers) {
    const key = x.table_name + "." + x.tgname;
    if (!t.has(key)) missing.push("trigger:" + key);
    else if (t.get(key) !== x.hash) changed.push("trigger:" + key);
  }
  return { ok: missing.length === 0 && changed.length === 0, missing, changed,
    checkedFunctions: expected.functions.length, checkedTriggers: expected.triggers.length };
}

export async function verifyDevParity() {
  const rawUrl = process.env.SUPABASE_DATABASE_URL_DEV || "";
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw new Error("PARITY_VERIFICATION_DEV_DATABASE_ONLY"); }
  const devRef = "xssrfshdrtdfupgqwfdw";
  const username = decodeURIComponent(parsed.username);
  const isDevPooler = parsed.hostname.endsWith(".pooler.supabase.com") &&
    username.endsWith("." + devRef);
  const isDevDirect = parsed.hostname === ("db." + devRef + ".supabase.co");
  if (process.env.PARITY_TARGET !== "DEV" ||
      !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !(isDevPooler || isDevDirect) ||
      !username ||
      process.env.SUPABASE_DATABASE_URL)
    throw new Error("PARITY_VERIFICATION_DEV_DATABASE_ONLY");
  const historicalBaseline = JSON.parse(readFileSync(baselinePath,"utf8"));
  const audited = JSON.parse(readFileSync(x904PaymentOverridePath,"utf8"));
  const baseline = withCurrentAuditedProdMigrations(historicalBaseline,audited);
  const url = rawUrl.replace("pooler.supabase.com:6543","pooler.supabase.com:5432");
  const client = new pg.Client({ connectionString:url,
    ...(/supabase\.(co|com|in)/.test(url) ? { ssl: { rejectUnauthorized:false } } : {}) });
  try {
    await client.connect();
    const dbRef = await client.query("SELECT current_database() AS db, current_user AS db_user");
    const [functions,triggers] = await Promise.all([
      client.query(functionQuery), client.query(triggerQuery)
    ]);
    const result = compareParity(baseline,functions.rows,triggers.rows);
    console.log("[dev-parity] historical baseline",baseline.source_commit.slice(0,12),
      "audited X904 payment",audited.release_commit.slice(0,12),
      "functions",result.checkedFunctions,"triggers",result.checkedTriggers,
      "PR912 cutover",auditedAdminVisCutover.release_commit.slice(0,12),
      "definition-only result",result.ok ? "PASS" : "BLOCKED");
    if (!result.ok) {
      for(const key of result.missing) console.error("[dev-parity] missing",key);
      for(const key of result.changed) console.error("[dev-parity] drift",key);
      throw new Error("DEV_PROD_BASELINE_DRIFT");
    }
    return result;
  } finally { await client.end().catch(()=>{}); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  verifyDevParity().catch(e => { console.error("[dev-parity]",e.message);process.exitCode=1; });
