import assert from "node:assert/strict";
import { createRequire } from "node:module";

const devProject = "xssrfshdrtdfupgqwfdw";
let client;
try {
  const database = new URL(process.env.SUPABASE_DATABASE_URL_DEV ?? "");
  assert(["postgres:", "postgresql:"].includes(database.protocol));
  assert(database.hostname === "db." + devProject + ".supabase.co" ||
    (database.hostname.endsWith(".pooler.supabase.com") &&
     decodeURIComponent(database.username).endsWith("." + devProject)));
  assert([...database.searchParams.keys()].every(key => key === "sslmode") && !database.hash);
  // Use normal certificate verification, independent of a URL sslmode override.
  database.searchParams.delete("sslmode");
  const storageUrl = new URL(process.env.SUPABASE_URL_DEV ?? process.env.SUPABASE_URL ?? "");
  assert.equal(storageUrl.origin, "https://" + devProject + ".supabase.co");
  const devStorageKey = process.env.SUPABASE_SERVICE_ROLE_KEY_DEV ?? "";
  assert.equal(devStorageKey.split(".").length, 3);
  const keyScope = JSON.parse(Buffer.from(devStorageKey.split(".")[1], "base64url").toString("utf8"));
  assert.equal(keyScope.ref, devProject);
  assert.equal(keyScope.role, "service_role");
  assert.equal(process.env.NODE_ENV, "development");
  assert.equal(process.env.APP_ENV, "development");
  assert.equal(process.env.DB_POOL_MAX, "1");
  assert.equal(process.env.PGOPTIONS, "-c default_transaction_read_only=on -c statement_timeout=15000");
  assert(!process.env.DATABASE_URL && !process.env.SUPABASE_DATABASE_URL && process.env.ALLOW_DEV_ON_PROD_DB !== "true");
  const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
  const { Client } = require("pg");
  client = new Client({
    connectionString: database.toString(),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 8000,
    query_timeout: 15000,
    application_name: "sc-sixflow-dev-readonly-preflight",
  });
  await client.connect();
  const readonly = (await client.query("SHOW default_transaction_read_only")).rows[0];
  const timeout = (await client.query("SHOW statement_timeout")).rows[0];
  assert.equal(readonly.default_transaction_read_only, "on");
  assert.equal(timeout.statement_timeout, "15s");
  console.info("SIXFLOW_DEV_READONLY_PREFLIGHT_PASS", { devProject: true, readOnly: true, statementTimeoutSeconds: 15 });
} catch (error) {
  const code = String(error?.code ?? "PREFLIGHT_REJECTED");
  console.error("SIXFLOW_DEV_READONLY_PREFLIGHT_FAILED", { code: /^[A-Z0-9_]{1,64}$/.test(code) ? code : "PREFLIGHT_REJECTED" });
  process.exitCode = 1;
} finally {
  if (client) await client.end().catch(() => { process.exitCode = 1; });
}
