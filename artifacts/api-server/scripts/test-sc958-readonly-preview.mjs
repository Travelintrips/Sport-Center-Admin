import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import pg from "pg";
import {
  READ_ONLY_PREVIEW_OPTIONS, readOnlyPreviewRequested,
  verifyReadOnlyPreviewConnection, isAllowedReadOnlyPreviewRequest,
} from "../src/lib/devReadOnlyPreview.ts";

// Never accept a DSN from the caller. The dedicated CI service contains only
// this synthetic fixture. A live Supabase connection is not possible here.
assert.equal(process.env.SC958_DISPOSABLE_READONLY_QA, "true");
assert.equal(process.env.PGOPTIONS, READ_ONLY_PREVIEW_OPTIONS);
const dbName = "sc958_readonly_isolated";
const admin = new pg.Client({
  host: "127.0.0.1", port: 55445, database: dbName, user: "postgres",
  options: "-c default_transaction_read_only=off", ssl: false,
});
const ro = new pg.Pool({
  host: "127.0.0.1", port: 55445, database: dbName, user: "sc958_fixture_reader",
  ssl: false, max: 1,
});
let server;
try {
  const config = {
    NODE_ENV: "development", APP_ENV: "development",
    HOST: "127.0.0.1", PORT: "3240", PGOPTIONS: READ_ONLY_PREVIEW_OPTIONS,
    SC_DEV_READONLY_PREVIEW: "true", SC_DEV_DATE_CORRECTION_QA_ENABLED: "false",
    WA_DRY_RUN: "true", DB_POOL_MAX: "1",
  };
  assert.equal(readOnlyPreviewRequested({}), false);
  assert.equal(readOnlyPreviewRequested({ SC_DEV_READONLY_PREVIEW: "false" }), false);
  assert.equal(readOnlyPreviewRequested(config), true);
  for (const [key, value] of Object.entries({
    NODE_ENV: "production", APP_ENV: "production", HOST: "0.0.0.0",
    PORT: "3219", PGOPTIONS: "", SC_DEV_DATE_CORRECTION_QA_ENABLED: "true",
    WA_DRY_RUN: "false", DB_POOL_MAX: "2", SC_DEV_READONLY_PREVIEW: "typo",
  })) assert.throws(() => readOnlyPreviewRequested({ ...config, [key]: value }));
  console.log("SC958_READONLY_CONFIG_FAIL_CLOSED=PASS");

  await admin.connect();
  assert.equal((await admin.query("SELECT current_database() AS db")).rows[0].db, dbName);
  await admin.query(`
    CREATE ROLE sc958_fixture_reader LOGIN NOBYPASSRLS NOSUPERUSER;
    CREATE TABLE public.sc958_bookings (id int PRIMARY KEY, paid_date date NOT NULL);
    INSERT INTO public.sc958_bookings VALUES (161, '2026-12-07');
    ALTER TABLE public.sc958_bookings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY sc958_fixture_only ON public.sc958_bookings TO sc958_fixture_reader
      USING (id = 161) WITH CHECK (id = 161);
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.sc958_bookings TO sc958_fixture_reader;
  `);
  await assert.rejects(verifyReadOnlyPreviewConnection(admin), /DATABASE_NOT_READONLY/);
  // pg inherits PGOPTIONS just as the candidate's pool does.
  await verifyReadOnlyPreviewConnection(ro);
  const privileges = (await ro.query(`
    SELECT has_table_privilege(current_user, 'public.sc958_bookings', 'UPDATE') AS writer,
           (SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS restricted
  `)).rows[0];
  assert.deepEqual(privileges, { writer: true, restricted: true });
  for (const sql of [
    "UPDATE public.sc958_bookings SET paid_date='2026-12-08' WHERE id=161",
    "INSERT INTO public.sc958_bookings VALUES (162, '2026-12-08')",
    "DELETE FROM public.sc958_bookings WHERE id=161",
  ]) await assert.rejects(ro.query(sql), error => error.code === "25006");
  console.log("SC958_READONLY_POSTGRES_WRITES_REJECTED=PASS");

  // Use the exact candidate HTTP gate, then a synthetic read-only handler.
  // No actual application login, production service, or external endpoint.
  let handlerCalls = 0;
  server = createServer(async (req, res) => {
    if (!isAllowedReadOnlyPreviewRequest(req.method ?? "", req.url ?? "", req.headers)) {
      res.writeHead(403); res.end(); return;
    }
    handlerCalls++;
    try {
      const rows = (await ro.query("SELECT id, paid_date::text FROM public.sc958_bookings")).rows;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(rows));
    } catch { res.writeHead(500); res.end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  for (const [method, path] of [
    ["PATCH", "/api/bookings/161/dates"], ["PATCH", "/api/bookings/161"],
    ["POST", "/api/bookings"], ["POST", "/api/payments"], ["DELETE", "/api/bookings/161"],
    ["PUT", "/api/bookings/161"], ["POST", "/api/auth/admin-login"],
    ["POST", "/api/auth/logout"], ["POST", "/api/payments/proof-upload"],
    ["GET", "/api/admin/release-approval"], ["GET", "/iclock/cdata"],
    ["GET", "/api/bookings/161/dates"], ["GET", "/api/company-invoices"],
    ["GET", "/api/sc958-preview/bookings?%5fmethod=PATCH"], ["GET", "/api/bookings"],
  ]) assert.equal((await fetch(base + path, {method})).status, 403, method + " " + path);
  assert.equal((await fetch(base + "/api/sc958-preview/bookings", {headers: {"X-HTTP-Method-Override":"PATCH"}})).status, 403);
  assert.equal(handlerCalls, 0);
  const response = await fetch(base + "/api/sc958-preview/bookings?paidDateFrom=2026-12-07");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{id: 161, paid_date: "2026-12-07"}]);
  assert.equal((await fetch(base + "/api/sc958-preview/bookings/161", {method:"HEAD"})).status, 200);
  assert.equal(handlerCalls, 2);
  assert.deepEqual((await admin.query("SELECT id, paid_date::text FROM public.sc958_bookings")).rows,
    [{id:161, paid_date:"2026-12-07"}]);
  console.log("SC958_READONLY_HTTP_GATE=PASS");
  console.log("SC958_READONLY_FIXTURE_UNCHANGED=PASS");
  console.log("SC958_READONLY_ISOLATED=PASS");
} finally {
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await ro.end();
  await admin.end();
}
