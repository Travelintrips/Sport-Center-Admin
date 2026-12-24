import { describe, test, expect } from "@jest/globals";
import pg, { type Pool } from "pg";
import supertest from "supertest";
import { createHash } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";

const enabled = process.env.SC958_PROJECTION_ISOLATED === "true";
const url = "postgresql://sc_booking_dev_readonly_958@127.0.0.1:55446/sc958_projection_isolated";
const suite = enabled ? describe : describe.skip;
if (enabled && (process.env.NODE_ENV !== "test" || process.env.SUPABASE_DATABASE_URL_DEV !== url ||
    process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL ||
    process.env.SESSION_SECRET !== "sc958-projection-disposable-only" ||
    process.env.PGOPTIONS !== "-c default_transaction_read_only=on -c statement_timeout=15000")) {
  throw new Error("SC958_PROJECTION_DISPOSABLE_ONLY");
}

suite("SC958 exact preview projection and least privilege", () => {
  test("actual auth, HTTP and browser use fixture only; ACL denies writes even in read-write transaction", async () => {
    const admin = new pg.Client({host:"127.0.0.1",port:55446,database:"sc958_projection_isolated",user:"postgres",ssl:false,
      options:"-c default_transaction_read_only=off"});
    let pool: Pool | undefined;
    let server: Server | undefined;
    let browser: import("playwright").Browser | undefined;
    try {
      await admin.connect();
      expect((await admin.query("SELECT current_database() AS name, to_regnamespace('sport_center') AS existing")).rows[0]).toEqual({name:"sc958_projection_isolated",existing:null});
      // This schema and login exist only in the disposable CI service.
      await admin.query(`
        CREATE SCHEMA sport_center;
        CREATE ROLE sc_booking_dev_readonly_958 LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
          NOCREATEROLE NOCREATEDB NOREPLICATION CONNECTION LIMIT 1;
        CREATE TABLE sport_center.users(id integer PRIMARY KEY,role text,account_status text,password_hash text);
        CREATE TABLE sport_center.sport_facilities(id integer PRIMARY KEY,name text);
        CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY,order_number text,customer_name text,facility_id integer,
          booking_date text,start_time text,end_time text,status text,total_price numeric,source text,membership_id integer,
          membership_payment_id integer,company_invoice_id integer,company_customer_id integer,group_ref text);
        CREATE TABLE sport_center.sport_payments(id integer PRIMARY KEY,booking_id integer,source_membership_payment_id integer,
          status text,paid_at timestamptz,confirmed_at timestamptz);
        CREATE TABLE sport_center.sport_membership_payments(id integer PRIMARY KEY,membership_id integer,status text,payment_date text,confirmed_at timestamptz);
        CREATE TABLE sport_center.company_invoices(id integer PRIMARY KEY);
        INSERT INTO sport_center.users VALUES (9001,'admin_booking','preview_only','synthetic-hash-never-read'),(9002,'admin_booking','active','synthetic-other');
        INSERT INTO sport_center.sport_facilities VALUES (5,'Gym fixture'),(6,'Unrelated fixture');
        INSERT INTO sport_center.sport_bookings VALUES
          (161,'SC-0278','E2E-DEV-SYNTHETIC',5,'2026-11-01','00:00','01:00','confirmed',300000,'gym_membership_payment',644,3,NULL,NULL,NULL),
          (162,'QA-OTHER','E2E-DEV-OTHER',6,'2026-11-01','00:00','01:00','confirmed',300000,'gym_membership_payment',645,4,NULL,NULL,NULL);
        INSERT INTO sport_center.sport_payments VALUES (20,161,3,'confirmed','2026-12-07T18:30:00Z',NULL),(21,162,4,'confirmed','2026-12-08T00:00:00Z',NULL);
        INSERT INTO sport_center.sport_membership_payments VALUES (3,644,'confirmed','2026-12-15',NULL),(4,645,'confirmed','2026-12-15',NULL);
        INSERT INTO sport_center.company_invoices VALUES (1);
        ALTER TABLE sport_center.users ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sport_center.sport_facilities ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sport_center.sport_bookings ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sport_center.sport_payments ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sport_center.sport_membership_payments ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sport_center.company_invoices ENABLE ROW LEVEL SECURITY;
        GRANT USAGE ON SCHEMA sport_center TO sc_booking_dev_readonly_958;
        GRANT SELECT(id,role,account_status) ON sport_center.users TO sc_booking_dev_readonly_958;
        GRANT SELECT(id,name) ON sport_center.sport_facilities TO sc_booking_dev_readonly_958;
        GRANT SELECT(id,order_number,customer_name,facility_id,booking_date,start_time,end_time,status,total_price,source,
          membership_id,membership_payment_id,company_invoice_id,company_customer_id,group_ref)
          ON sport_center.sport_bookings TO sc_booking_dev_readonly_958;
        GRANT SELECT(id,booking_id,source_membership_payment_id,status,paid_at,confirmed_at) ON sport_center.sport_payments TO sc_booking_dev_readonly_958;
        GRANT SELECT(id,membership_id,status,payment_date,confirmed_at) ON sport_center.sport_membership_payments TO sc_booking_dev_readonly_958;
        CREATE POLICY sc958_ro_admin_identity ON sport_center.users FOR SELECT TO sc_booking_dev_readonly_958 USING(id=9001);
        CREATE POLICY sc958_ro_booking ON sport_center.sport_bookings FOR SELECT TO sc_booking_dev_readonly_958 USING(
          id=161 AND order_number='SC-0278' AND customer_name LIKE 'E2E-DEV-%' AND source='gym_membership_payment'
          AND membership_id=644 AND membership_payment_id=3 AND company_invoice_id IS NULL
          AND company_customer_id IS NULL AND group_ref IS NULL AND status='confirmed');
        CREATE POLICY sc958_ro_facility ON sport_center.sport_facilities FOR SELECT TO sc_booking_dev_readonly_958 USING(
          EXISTS(SELECT 1 FROM sport_center.sport_bookings b WHERE b.id=161 AND b.facility_id=sport_facilities.id));
        CREATE POLICY sc958_ro_payment ON sport_center.sport_payments FOR SELECT TO sc_booking_dev_readonly_958 USING(
          id=20 AND booking_id=161 AND source_membership_payment_id=3 AND status='confirmed'
          AND EXISTS(SELECT 1 FROM sport_center.sport_bookings b WHERE b.id=161));
        CREATE POLICY sc958_ro_membership_payment ON sport_center.sport_membership_payments FOR SELECT TO sc_booking_dev_readonly_958 USING(
          id=3 AND membership_id=644 AND status='confirmed' AND EXISTS(SELECT 1 FROM sport_center.sport_bookings b WHERE b.id=161));
      `);
      const db = await import("@workspace/db");
      pool = db.pool;
      const {createToken} = await import("./auth");
      const {createReadOnlyProjectionApp,previewAdminId,previewCredential,verifyReadOnlyProjectionRole} = await import("./devReadOnlyProjectionApp");
      const {verifyReadOnlyPreviewConnection} = await import("./devReadOnlyPreview");
      expect(() => previewAdminId({})).toThrow("ADMIN_ID_REQUIRED");
      expect(previewAdminId({SC_DEV_READONLY_PREVIEW_ADMIN_ID:"9001"})).toBe(9001);
      await expect(verifyReadOnlyProjectionRole(admin as unknown as Pool)).rejects.toThrow("ROLE_UNSAFE");
      await verifyReadOnlyProjectionRole(pool);
      await verifyReadOnlyPreviewConnection(pool);
      const aclClient=await pool.connect();
      try {
        await aclClient.query("SET default_transaction_read_only=off");
        expect((await aclClient.query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe("off");
        for(const sql of [
          "UPDATE sport_center.sport_bookings SET total_price=1 WHERE id=161",
          "DELETE FROM sport_center.sport_bookings WHERE id=161",
          "INSERT INTO sport_center.sport_bookings(id) VALUES(163)",
          "SELECT password_hash FROM sport_center.users WHERE id=9001",
          "SELECT id FROM sport_center.company_invoices",
        ]) await expect(aclClient.query(sql)).rejects.toMatchObject({code:"42501"});
        expect((await aclClient.query("SELECT id FROM sport_center.sport_bookings ORDER BY id")).rows).toEqual([{id:161}]);
      } finally {
        try {await aclClient.query("SET default_transaction_read_only=on");}
        finally {aclClient.release();}
      }
      console.log("SC958_PROJECTION_ACL_DENIES_WRITES_AND_SECRETS=PASS");
      const token="a".repeat(64), auth="Bearer "+token;
      const digest=createHash("sha256").update(token).digest("hex");
      expect(() => previewCredential({})).toThrow("CREDENTIAL_REQUIRED");
      expect(() => previewCredential({SC_DEV_READONLY_PREVIEW_TOKEN_SHA256:digest,SC_DEV_READONLY_PREVIEW_EXPIRES_AT:"1"})).toThrow("CREDENTIAL_REQUIRED");
      expect(() => previewCredential({SC_DEV_READONLY_PREVIEW_TOKEN_SHA256:digest,SC_DEV_READONLY_PREVIEW_EXPIRES_AT:String(Date.now()+3600000)})).toThrow("CREDENTIAL_REQUIRED");
      const credential=previewCredential({SC_DEV_READONLY_PREVIEW_TOKEN_SHA256:digest,SC_DEV_READONLY_PREVIEW_EXPIRES_AT:String(Date.now()+600000)});
      const app=createReadOnlyProjectionApp(pool,9001,credential), request=supertest(app);
      const {isSessionCurrent}=await import("./roleAuthorization");
      expect(isSessionCurrent("admin_booking",{role:"admin_booking",status:"preview_only"})).toBe(false);
      const path="/api/sc958-preview/bookings";
      expect((await request.get(path)).status).toBe(401);
      expect((await request.get(path).set("Authorization","Bearer "+createToken(9002,"admin_booking"))).status).toBe(401);
      expect((await request.get(path).set("Authorization","Bearer "+createToken(9001,"admin_booking"))).status).toBe(401);
      expect((await request.get(path).set("Authorization","Bearer "+"b".repeat(64))).status).toBe(401);
      await admin.query("UPDATE sport_center.users SET role='customer' WHERE id=9001");
      expect((await request.get(path).set("Authorization",auth)).status).toBe(401);
      await admin.query("UPDATE sport_center.users SET role='admin_booking',account_status='disabled' WHERE id=9001");
      expect((await request.get(path).set("Authorization",auth)).status).toBe(401);
      await admin.query("UPDATE sport_center.users SET account_status='active' WHERE id=9001");
      expect((await request.get(path).set("Authorization",auth)).status).toBe(401);
      await admin.query("UPDATE sport_center.users SET account_status='preview_only' WHERE id=9001");
      const identity=await request.get("/api/sc958-preview/session").set("Authorization",auth);
      expect(identity.body).toEqual({role:"admin_booking",readOnlyPreview:true});
      expect((await request.get("/api/auth/me").set("Authorization",auth)).status).toBe(403);
      expect((await request.get("/api/bookings").set("Authorization",auth)).status).toBe(403);
      expect((await request.patch("/api/bookings/161/dates").set("Authorization",auth)).status).toBe(403);
      expect((await request.get(path+"/162").set("Authorization",auth)).status).toBe(403);
      expect((await request.get(path+"?paidDateFrom=2026-02-31").set("Authorization",auth)).status).toBe(400);
      const matched=await request.get(path+"?paidDateFrom=2026-12-08&paidDateTo=2026-12-08").set("Authorization",auth);
      expect(matched.status).toBe(200);
      expect(matched.body.bookings).toEqual([{id:161,orderNumber:"SC-0278",bookingDate:"2026-11-01",startTime:"00:00",endTime:"01:00",status:"confirmed",totalPrice:"300000",facilityName:"Gym fixture",paymentDate:"2026-12-08",dateSource:"canonical"}]);
      expect((await request.get(path+"?paidDateFrom=2026-12-15&paidDateTo=2026-12-15").set("Authorization",auth)).body.bookings).toEqual([]);
      // Actual new pool connection after releasing the old idle connection.
      const client=await pool.connect(); client.release(true);
      await verifyReadOnlyPreviewConnection(pool);
      await verifyReadOnlyProjectionRole(pool);
      console.log("SC958_PROJECTION_AUTH_AND_JAKARTA_CANONICAL_FILTER=PASS");
      console.log("SC958_PROJECTION_RECONNECT=PASS");

      const {chromium}=await import("playwright");
      server=app.listen(0,"127.0.0.1");
      await once(server,"listening");
      const address=server.address();
      if(!address||typeof address==="string") throw new Error("TEST_SERVER_ADDRESS");
      const base="http://127.0.0.1:"+address.port;
      browser=await chromium.launch({headless:true});
      const ctx=await browser.newContext({serviceWorkers:"block"});
      await ctx.route("**/*", route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
      const page=await ctx.newPage();
      await page.goto(base+"/api/sc958-preview");
      await page.getByText("Token preview sementara diperlukan.").waitFor();
      await page.evaluate(t=>localStorage.setItem("sport_center_token",t),createToken(9001,"admin_booking"));
      await page.reload();
      await page.getByText("Token preview sementara diperlukan.").waitFor();
      await page.getByLabel("Token preview").fill(token);
      await page.getByRole("button",{name:"Buka preview"}).click();
      await page.getByText("SC-0278",{exact:true}).waitFor();
      await page.getByLabel("Tanggal bayar dari").fill("2026-12-15");
      await page.getByLabel("Tanggal bayar sampai").fill("2026-12-15");
      await page.getByRole("button",{name:"Filter"}).click();
      await page.getByText("Tidak ada booking pada filter.").waitFor();
      await page.getByLabel("Tanggal bayar dari").fill("2026-12-08");
      await page.getByLabel("Tanggal bayar sampai").fill("2026-12-08");
      await page.getByRole("button",{name:"Filter"}).click();
      await page.getByText("SC-0278",{exact:true}).waitFor();
      expect((await page.getByRole("button").allTextContents())).toEqual(["Buka preview","Filter"]);
      expect(await page.getByLabel("Token preview").inputValue()).toBe("");
      await page.reload();
      await page.getByText("Token preview sementara diperlukan.").waitFor();
      expect((await admin.query("SELECT id,total_price FROM sport_center.sport_bookings ORDER BY id")).rows).toEqual([{id:161,total_price:"300000"},{id:162,total_price:"300000"}]);
      expect((await admin.query("SELECT count(*)::int AS count FROM sport_center.company_invoices")).rows[0].count).toBe(1);
      console.log("SC958_PROJECTION_BROWSER_AND_FIXTURE_UNCHANGED=PASS");
      console.log("SC958_PROJECTION_LEAST_PRIVILEGE_ISOLATED=PASS");
    } finally {
      if(browser) await browser.close();
      if(server) {server.closeAllConnections(); await new Promise<void>(resolve=>server!.close(()=>resolve()));}
      if(pool) await pool.end();
      await admin.end();
    }
  },120000);
});
