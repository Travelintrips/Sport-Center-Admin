// CI-only disposable database bootstrap. Never use an operational connection.
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const url = "postgres://cst_ci:ci_fixture_only@127.0.0.1:5432/cst_sport_ci";
if (process.env.NODE_ENV !== "test" ||
    process.env.SUPABASE_DATABASE_URL_DEV !== url ||
    process.env.SUPABASE_DATABASE_URL ||
    process.argv.length !== 3) {
  throw new Error("CI_FIXTURE_SCOPE_DENIED");
}
const temp = await fs.realpath(process.env.RUNNER_TEMP);
const dir = await fs.realpath(process.argv[2]);
if (!dir.startsWith(temp + path.sep) || !path.basename(dir).startsWith("sport-ci-schema.")) {
  throw new Error("CI_FIXTURE_MIGRATION_PATH_DENIED");
}
const files = (await fs.readdir(dir)).filter(x => x.endsWith(".sql"));
if (files.length !== 1) throw new Error("CI_FIXTURE_MIGRATION_COUNT");
const generated = await fs.readFile(path.join(dir, files[0]), "utf8");
const startup = await fs.readFile(new URL("../artifacts/api-server/src/index.ts", import.meta.url), "utf8");
const matches = [...startup.matchAll(/\x60(CREATE TABLE IF NOT EXISTS sport_center\.wa_blocked_phones \([\s\S]*?\))\x60/g)];
if (matches.length !== 1) throw new Error("CI_FIXTURE_STARTUP_DDL_MISSING");
const { Client } = createRequire(new URL("../lib/db/package.json", import.meta.url))("pg");
const db = new Client({ connectionString: url, connectionTimeoutMillis: 3000 });
await db.connect();
try {
  const actual = await db.query("SELECT current_database() AS db, current_user AS role");
  if (actual.rows[0].db !== "cst_sport_ci" || actual.rows[0].role !== "cst_ci") {
    throw new Error("CI_FIXTURE_DB_IDENTITY_MISMATCH");
  }
  // A fresh database is mandatory; never reuse a preexisting test database.
  const prior = await db.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='sport_center'");
  if (prior.rows[0].n !== 0) throw new Error("CI_FIXTURE_NOT_EMPTY");
  await db.query("BEGIN");
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS sport_center");
    await db.query(generated);
    await db.query(matches[0][1]);
    const readback = await db.query("SELECT to_regclass('sport_center.sport_facilities') IS NOT NULL AS facilities, to_regclass('sport_center.wa_booking_sessions') IS NOT NULL AS sessions, to_regclass('sport_center.wa_blocked_phones') IS NOT NULL AS blocked");
    if (!Object.values(readback.rows[0]).every(x => x === true)) throw new Error("CI_FIXTURE_SCHEMA_INCOMPLETE");
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
  console.log("CI_DISPOSABLE_SCHEMA_VERIFIED");
} finally {
  await db.end();
}
