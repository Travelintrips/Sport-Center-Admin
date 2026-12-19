import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { pool as appDatabasePool } from "@workspace/db";
import { readFileSync } from "node:fs";
import { processX904NonmemberDailyAccess } from "./x904NonmemberDailyAccessWorker";
import { processX904NewOrdinaryUserDefaultSuspend } from "./x904NewOrdinaryUserDefaultSuspend";
import { autoReserveVisAfterFundsVerified, collectReservedVisCard } from "./x904GymVisitorCardReservations";

// All paid access scenarios use 08:00 WIB on 2026-11-06 as a stable
// simulated confirmation time. A wall-clock now() fixture would unpredictably
// fall after closing and invalidate 06:00–23:00 operating-hours assertions.
const url = process.env.X904_NONMEMBER_ISOLATED_PG_URL;
if (!url || !/^postgres(?:ql)?:\/\/[^@/]+@127\.0\.0\.1:5544[45]\/x904_nonmember(?:_safe[0-9]?)?(?:\?|$)/.test(url)) throw new Error("NONMEMBER_ISOLATED_DATABASE_REQUIRED");
const pool = new pg.Pool({ connectionString: url, max: 2 });
const db = drizzle(pool);
const run = (query: string, params?: unknown[]) => pool.query(query, params);
const envKeys = ["GYM_X904_NONMEMBER_ACCESS_ENABLED","GYM_X904_MANUAL_ACCESS_ENABLED","GYM_X904_USER_WRITE_ENABLED","GYM_X904_AUTOMATIC_REQUESTED_BY","GYM_X904_NONMEMBER_ONLY_PIN","GYM_X904_NONMEMBER_ALLOWED_PINS","GYM_X904_NEW_USER_DEFAULT_SUSPEND_ENABLED","GYM_X904_NEW_USER_BASELINE_AT","GYM_X904_NEW_USER_ONLY_PIN"] as const;
const oldEnv = envKeys.map(key => process.env[key]);
const migration = readFileSync("migrations/20261031_x904_nonmember_daily_access.sql","utf8");
const activationClockMigration = readFileSync("migrations/20261102_x904_nonmember_verified_activation_clock.sql","utf8");
const businessHoursMigration = readFileSync("migrations/20261105_x904_nonmember_2300_wib_cutoff.sql","utf8");
const liveAccessIndexMigration = readFileSync("migrations/20261107_x904_review_required_not_live.sql","utf8");

// Compose the actual latest trigger and handover guard. A legacy pre-patched
// fixture missed the Nov16 full replacement that removed the Admin VIS gate.
const verifiedPinPaymentMigration = readFileSync("migrations/20261116_x904_verified_self_pin_auto_payment.sql", "utf8").replace(/\r\n/g, "\n");
const adminVisPaymentGuardMigration = readFileSync("migrations/20261209122440_x904_admin_vis_gate_after_verified_pin.sql", "utf8").replace(/\r\n/g, "\n");
async function installCurrentPaymentTrigger(): Promise<void> {
  await run(verifiedPinPaymentMigration);
  await run(adminVisPaymentGuardMigration);
}


beforeAll(async () => {
  await run("CREATE SCHEMA sport_center");
  await run(`CREATE TABLE sport_center.users(id int primary key,name text,registration_source text,account_status text,email text,password_hash text);
    CREATE TABLE sport_center.gym_x904_member_mapping(membership_id int,user_pin text,device_serial text,status text);
    CREATE TABLE sport_center.audit_logs(id serial primary key,user_id int,user_name text,user_role text,action text not null,
      entity text,entity_id int,"before" jsonb,"after" jsonb,ip_address text,user_agent text,created_at timestamptz default now());
    CREATE TABLE sport_center.sport_bookings(id int primary key, booking_date text NOT NULL DEFAULT '2026-11-06', start_time text NOT NULL DEFAULT '06:00', source text, notes text, status text NOT NULL DEFAULT 'confirmed');
    CREATE TABLE sport_center.sport_payments(id int primary key,booking_id int references sport_center.sport_bookings(id),status text,confirmed_at timestamptz,paid_at timestamptz);
    CREATE TABLE sport_center.gym_x904_access_snapshots(snapshot_id bigserial primary key,device_serial text,observed_at timestamptz,user_count int,users jsonb);
    CREATE TABLE sport_center.x904_user_commands(
      command_id uuid primary key default gen_random_uuid(),device_serial text not null,
      command_type text not null,user_pin text not null,payload jsonb not null,
      requested_by bigint not null,idempotency_key text not null unique,
      attempts int not null default 0,state text not null default 'queued',
      result jsonb,created_at timestamptz not null default now(),completed_at timestamptz,
      lease_token uuid,leased_until timestamptz);
    CREATE UNIQUE INDEX x904_one_active_test ON sport_center.x904_user_commands(device_serial,user_pin)
      WHERE state IN ('queued','claimed');`);
  await run(migration);
  await run(activationClockMigration);
  await run(businessHoursMigration);
  await run(liveAccessIndexMigration);
  await installCurrentPaymentTrigger();
  // Supabase roles are absent from bare PostgreSQL; create only in isolated fixture.
  await run("CREATE ROLE anon");
  await run("CREATE ROLE authenticated");
  await run("ALTER TABLE sport_center.x904_nonmember_daily_access ADD COLUMN visitor_name text");
  await run(`ALTER TABLE sport_center.sport_bookings
    ADD COLUMN order_number text,
    ADD COLUMN customer_name text,
    ADD COLUMN grand_total numeric,
    ADD COLUMN total_price numeric;
    ALTER TABLE sport_center.sport_payments
    ADD COLUMN amount numeric,
    ADD COLUMN proof_url text,
    ADD COLUMN reference_number text,
    ADD COLUMN provider_reference text,
    ADD COLUMN provider_trade_no text,
    ADD COLUMN merchant_trade_no text;`);
  await run(readFileSync("migrations/20261106_gym_vis_card_reservations.sql","utf8"));

  // Registry is isolated to this disposable PostgreSQL test database.
  await run(readFileSync("sql/x904_verified_nonmember_identities.sql", "utf8"));
  await run(`CREATE TABLE sport_center.gym_x904_lan_users(
    device_serial text,user_pin text,device_uid integer,display_name text,device_role integer);
    INSERT INTO sport_center.gym_x904_lan_users VALUES
      ('TDBD234200545','601',601,'TEST VERIFIED',0),
      ('TDBD234200545','602',602,'TEST REVOKED',0),
      ('TDBD234200545','603',603,'TEST RACE',0),
      ('TDBD234200545','13',13,'VIS 003',0),
      ('TDBD234200545','17',17,'VIS 004',0),
      ('TDBD234200545','90',339,'VIS 002',0),
      ('TDBD234200545','15',15,'VIS 006',0);`);
  await run(`INSERT INTO sport_center.users VALUES(301,'X904 AUTOMATION SERVICE','system_x904_automation','inactive',null,null);
    INSERT INTO sport_center.sport_bookings(id) VALUES(9001);
    INSERT INTO sport_center.x904_nonmember_daily_access(device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id)
    VALUES('TDBD234200545','card','VIS001','78',338,'VIS 001',9001);
    INSERT INTO sport_center.sport_payments(id,booking_id,status) VALUES(9101,9001,'pending');`);
  process.env.GYM_X904_NONMEMBER_ACCESS_ENABLED = "true";
  process.env.GYM_X904_MANUAL_ACCESS_ENABLED = "true";
  process.env.GYM_X904_USER_WRITE_ENABLED = "true";
  process.env.GYM_X904_AUTOMATIC_REQUESTED_BY = "301";
  process.env.GYM_X904_NONMEMBER_ALLOWED_PINS = "15,78,90,13,17,11,237,500,501,502,503,504";
});
afterAll(async () => {
  envKeys.forEach((key,i) => oldEnv[i] === undefined ? delete process.env[key] : process.env[key] = oldEnv[i]!);
  await appDatabasePool.end();
  await pool.end();
});
const addSnapshot = async (at: Date, pin: string, name: string, group: number, role = 0) => run(`INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users)
  VALUES('TDBD234200545','${at.toISOString()}',1,
  jsonb_build_array(jsonb_build_object('pin','${pin}','name','${name}','role',${role},'group',${group},'enabled',true)))`);
const visReview = async (bookingId: number) => {
  const row = (await run("SELECT identity_label,xmin::text AS revision FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[bookingId])).rows[0];
  return {expectedCardCode: String(row.identity_label), expectedGrantRevision: String(row.revision)};
};
const commandFor = async (type: string, accessId: number) => (await run(`SELECT command_id,payload FROM sport_center.x904_user_commands
  WHERE command_type='${type}' AND payload->>'accessId'='${accessId}' ORDER BY created_at DESC,command_id DESC LIMIT 1`)).rows[0];
const ack = async (id: string, at: Date, pin: string, name: string, uid: number, group: number) => {
  await run(`UPDATE sport_center.x904_user_commands SET state='completed',completed_at='${at.toISOString()}',
    result=jsonb_build_object('readBackConfirmed',true,'deviceUid',${uid},'afterGroup',${group})
    WHERE command_id='${id}'`);
  await addSnapshot(new Date(at.getTime()+1000),pin,name,group);
};

test("ADMIN LAPANGAN E2E: paid VIS stays closed before physical handover; activates and suspends with ACK", async () => {
  const now = new Date("2026-11-06T01:00:00Z");
  const booked = 9801;
  const pay = 9801;
  const pin = "78";
  process.env.GYM_X904_NONMEMBER_ONLY_PIN = pin;
  try {
    // The shared isolated fixture seeds an unrelated unpaid VIS001 record (#9001).
    // Release only that synthetic fixture so this case tests a separate booking.
    await run("UPDATE sport_center.x904_nonmember_daily_access SET access_state='expired' WHERE booking_id=9001 AND access_state='pending'");
    await installCurrentPaymentTrigger();
    await run(`INSERT INTO sport_center.sport_bookings (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
      VALUES (9801,'2026-11-06','06:00','admin','confirmed','TEST-ADMIN-9801','VIS 001',30000,30000);
      INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES ('TDBD234200545','card','VIS001','78',338,'VIS 001',9801,'pending','pending');
      INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
      VALUES (9801,9801,'pending',30000,'2026-11-06T01:00:00Z','/fixture/evidence.png');
      UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9801;`);
    const grant = (await run("SELECT access_id,verification_state,payment_id,confirmed_at,expires_at FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9801")).rows[0];
    expect(grant.payment_id).toBe(pay);
    expect(grant.verification_state).toBe("pending");
    const accessId = Number(grant.access_id);
    await addSnapshot(new Date(now.getTime()-1000),pin,"VIS 001",2);
    await processX904NonmemberDailyAccess(db as any,new Date(now.getTime()+100));
    expect(await commandFor("ACTIVATE_USER",accessId)).toBeUndefined();

    // Operator's authenticated handover endpoint is separately contract-tested.
    // Here simulate its sole allowed DB transition to verify the *actual worker*.
    await run("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='verified' WHERE booking_id=9801 AND verification_state='pending'");
    await processX904NonmemberDailyAccess(db as any,new Date(now.getTime()+500));
    const first = await commandFor("ACTIVATE_USER",accessId);
    expect(first?.payload).toMatchObject({expectedUid:338,accessId,source:"AUTO_NONMEMBER_GYM_12H"});
    expect((await run("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE command_type='ACTIVATE_USER' AND payload->>'accessId'=$1",[String(accessId)])).rows[0].n).toBe(1);
    const actAt = new Date(now.getTime()+3000);
    await ack(String(first.command_id),actAt,pin,"VIS 001",338,1);
    await processX904NonmemberDailyAccess(db as any,new Date(actAt.getTime()+2000));
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9801")).rows[0].access_state).toBe("active");

    // Before 23:00 WIB the grant expires at exactly 12h after verified activation.
    const effective = (await run("SELECT expires_at FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9801")).rows[0];
    const expires = new Date(effective.expires_at);
    await addSnapshot(new Date(expires.getTime()+1000),pin,"VIS 001",1);
    await processX904NonmemberDailyAccess(db as any,new Date(expires.getTime()+2000));
    const stop = await commandFor("SUSPEND_USER",accessId);
    expect(stop?.payload).toMatchObject({expectedUid:338,accessId,source:"AUTO_NONMEMBER_GYM_12H"});
    await ack(String(stop.command_id),new Date(expires.getTime()+3500),pin,"VIS 001",338,2);
    await processX904NonmemberDailyAccess(db as any,new Date(expires.getTime()+6000));
    const final = (await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9801")).rows[0];
    expect(final.access_state).toBe("expired");
    expect((await run("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE payload->>'accessId'=$1",[String(accessId)])).rows[0].n).toBe(2);
  } finally {
    delete process.env.GYM_X904_NONMEMBER_ONLY_PIN;
  }
});

test("ADMIN LAPANGAN E2E: confirmed ordinary PIN gets one activation and is suspended on expiry", async () => {
  const start = new Date("2026-11-06T01:00:00Z");
  process.env.GYM_X904_NONMEMBER_ONLY_PIN="604";
  try {
    await run(`INSERT INTO sport_center.sport_bookings
      (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
      VALUES(9802,'2026-11-06','06:00','admin','confirmed','TEST-ADMIN-9802','TEST ADMIN PIN',30000,30000);
      INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES('TDBD234200545','pin','PIN:604','604',604,'TEST ADMIN PIN',9802,'verified','pending');
      INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
      VALUES(9802,9802,'pending',30000,'2026-11-06T01:00:00Z','/fixture/pin-payment.png');
      UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9802;`);
    const grant=(await run("SELECT access_id,verification_state,payment_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9802")).rows[0];
    expect(grant.verification_state).toBe("verified");
    expect(grant.payment_id).toBe(9802);
    const accessId=Number(grant.access_id);
    await addSnapshot(new Date(start.getTime()-1000),"604","TEST ADMIN PIN",2);
    await processX904NonmemberDailyAccess(db as any,new Date(start.getTime()+100));
    const activate=await commandFor("ACTIVATE_USER",accessId);
    expect(activate?.payload).toMatchObject({source:"AUTO_NONMEMBER_GYM_12H",accessId,expectedUid:604});
    const actAt=new Date(start.getTime()+3000);
    await ack(String(activate.command_id),actAt,"604","TEST ADMIN PIN",604,1);
    await processX904NonmemberDailyAccess(db as any,new Date(actAt.getTime()+2000));
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9802")).rows[0].access_state).toBe("active");
    const expires=new Date((await run("SELECT expires_at FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9802")).rows[0].expires_at);
    await addSnapshot(new Date(expires.getTime()+1000),"604","TEST ADMIN PIN",1);
    await processX904NonmemberDailyAccess(db as any,new Date(expires.getTime()+2000));
    const suspend=await commandFor("SUSPEND_USER",accessId);
    expect(suspend?.payload).toMatchObject({source:"AUTO_NONMEMBER_GYM_12H",accessId,expectedUid:604});
    await ack(String(suspend.command_id),new Date(expires.getTime()+3500),"604","TEST ADMIN PIN",604,2);
    await processX904NonmemberDailyAccess(db as any,new Date(expires.getTime()+6000));
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9802")).rows[0].access_state).toBe("expired");
    expect((await run("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE payload->>'accessId'=$1",[String(accessId)])).rows[0].n).toBe(2);
  } finally {
    delete process.env.GYM_X904_NONMEMBER_ONLY_PIN;
  }
});

test("ADMIN LAPANGAN E2E: confirmed payment on cancelled booking cannot issue ACTIVATE_USER", async () => {
  const start=new Date("2026-11-06T01:00:00Z");
  process.env.GYM_X904_NONMEMBER_ONLY_PIN="605";
  try {
    await run(`INSERT INTO sport_center.sport_bookings
      (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
      VALUES(9803,'2026-11-06','06:00','admin','cancelled','TEST-ADMIN-9803','TEST CANCELLED',30000,30000);
      INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES('TDBD234200545','pin','PIN:605','605',605,'TEST CANCELLED',9803,'verified','pending');
      INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
      VALUES(9803,9803,'pending',30000,'2026-11-06T01:00:00Z','/fixture/evidence.png');
      UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9803;`);
    const accessId=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9803")).rows[0].access_id);
    await addSnapshot(new Date(start.getTime()-1000),"605","TEST CANCELLED",2);
    await processX904NonmemberDailyAccess(db as any,new Date(start.getTime()+100));
    expect(await commandFor("ACTIVATE_USER",accessId)).toBeUndefined();
  } finally {
    delete process.env.GYM_X904_NONMEMBER_ONLY_PIN;
  }
});

test("ADMIN LAPANGAN HTTP: actual VIS handover rejects invalid requests and releases exactly one paid grant", async () => {
  process.env.SESSION_SECRET ||= "isolated-admin-vis-http-test";
  const { default: express } = await import("express");
  const { default: supertest } = await import("supertest");
  const { default: bookingsRouter } = await import("../routes/bookings.js");
  const { createToken } = await import("../lib/auth.js");
  const app=express();
  app.use(express.json()); app.use("/api",bookingsRouter);
  const request=supertest(app);
  await installCurrentPaymentTrigger();
  const id=9811,pay=9811;
  const dateParts=new Intl.DateTimeFormat("en-CA",{
    timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"
  }).formatToParts(new Date());
  const wd=Object.fromEntries(dateParts.map(p=>[p.type,p.value]));
  const today=`${wd.year}-${wd.month}-${wd.day}`;
  const hour=Number(new Intl.DateTimeFormat("en-GB",{
    timeZone:"Asia/Jakarta",hour:"2-digit",hourCycle:"h23"
  }).format(new Date()));
  const url=`/api/bookings/${id}/x904-admin-card-handover`;
  await run("ALTER TABLE sport_center.users ADD COLUMN IF NOT EXISTS role text");
  // Keep the X904 automation service (301) inactive and immutable.
  // HTTP requests use a separate synthetic operator, as in production.
  await run("INSERT INTO sport_center.users(id,name,registration_source,account_status,role) VALUES(302,'CI ADMIN BOOKING','ci','active','staff')");
  const token=createToken(302,"staff");
  // The shared fixture's VIS001 entitlement is not a new live customer.
  await run("UPDATE sport_center.x904_nonmember_daily_access SET access_state='expired' WHERE booking_id=9001 AND access_state='pending'");
  await run("INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','78',338,'VIS 001',0)");
  await run(`INSERT INTO sport_center.sport_bookings
    (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
    VALUES($1,$2,'06:00','admin','confirmed','TEST-ADMIN-HTTP-9811','VIS 001',30000,30000)`,[id,today]);
  await run(`INSERT INTO sport_center.x904_nonmember_daily_access
    (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
    VALUES('TDBD234200545','card','VIS001','78',338,'VIS 001',9811,'pending','pending')`);
  await run(`INSERT INTO sport_center.sport_payments
    (id,booking_id,status,amount,confirmed_at,proof_url)
    VALUES(9811,9811,'pending',30000,now(),'/fixture/valid-confirmed-proof.png');
    UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9811`);
  const accessId=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9811")).rows[0].access_id);
  const unauth=await request.post(url).send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
  expect([401,403]).toContain(unauth.status);
  const denied=await request.post(url).set("Authorization",`Bearer ${token}`)
    .send({identityChecked:true,physicalCardHandedOver:false,...await visReview(id)});
  expect(denied.status).toBe(400);
  expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("pending");
  await addSnapshot(new Date(),"78","VIS 001",2);
  // Two real PG sessions: hold the relevant row with an uncommitted change,
  // observe the HTTP transaction waiting on that exact blocker, then commit.
  // Run even outside opening hours so the locking assertion never skips.
  for (const scenario of [
    { change: "UPDATE sport_center.sport_bookings SET status='cancelled' WHERE id=9811",
      restore: "UPDATE sport_center.sport_bookings SET status='confirmed' WHERE id=9811" },
    { change: "UPDATE sport_center.sport_payments SET amount=0 WHERE id=9811",
      restore: "UPDATE sport_center.sport_payments SET amount=30000 WHERE id=9811" },
  ]) {
    const review = await visReview(id);
    const blocker = await pool.connect();
    let responsePromise: Promise<any> | undefined;
    let observedWait = false;
    try {
      await blocker.query("BEGIN");
      const pid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
      await blocker.query(scenario.change);
      responsePromise = request.post(url).set("Authorization",`Bearer ${token}`)
        .send({identityChecked:true,physicalCardHandedOver:true,...review}).then(response => response);
      for (let attempt=0; attempt<40; attempt++) {
        const waiting = await run("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",[pid]);
        if (waiting.rows.length) { observedWait=true; break; }
        await new Promise(resolve => setTimeout(resolve,50));
      }
      await blocker.query("COMMIT");
    } finally {
      await blocker.query("ROLLBACK").catch(()=>{});
      blocker.release();
    }
    const raced = await responsePromise;
    expect(observedWait).toBe(true);
    expect(raced.status).toBe(409);
    expect(raced.body.code).toBe("not_ready");
    expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("pending");
    expect((await run("SELECT count(*)::int n FROM sport_center.gym_vis_card_reservations WHERE booking_id=9811")).rows[0].n).toBe(0);
    expect((await run("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE payload->>'accessId'=$1",[String(accessId)])).rows[0].n).toBe(0);
    await run(scenario.restore);
  }
  if (hour>=6 && hour<23) {
    // A newer Group 1 snapshot must invalidate the older (still fresh) Group 2.
    // Testing only "some fresh Group 2" would incorrectly release the card.
    await addSnapshot(new Date(),"78","VIS 001",1);
    const noLongerSuspended=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(noLongerSuspended.status).toBe(409);
    expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("pending");
    await addSnapshot(new Date(),"78","VIS 001",2);
    // The snapshot must contain one unique physical PIN, not just one matching Group 2 row.
    await run(`INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users)
      VALUES('TDBD234200545',now(),2,'[{"pin":"78","name":"VIS 001","role":0,"group":2,"enabled":true},{"pin":"78","name":"VIS 001","role":0,"group":1,"enabled":true}]'::jsonb)`);
    const dupe=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(dupe.status).toBe(409);
    expect(dupe.body.code).toBe("machine_not_ready");
    await addSnapshot(new Date(),"78","VIS 001",2);
    await run("INSERT INTO sport_center.gym_x904_member_mapping(membership_id,device_serial,user_pin,status) VALUES(987654,'TDBD234200545','78','active')");
    const member=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(member.status).toBe(409);
    expect(member.body.code).toBe("member_ownership_conflict");
    await run("DELETE FROM sport_center.gym_x904_member_mapping WHERE membership_id=987654 AND user_pin='78'");
    // A paid grant that already has a failed device command is not a fresh handover.
    await run(`INSERT INTO sport_center.x904_user_commands
      (device_serial,command_type,user_pin,payload,requested_by,idempotency_key,state)
      VALUES ('TDBD234200545','ACTIVATE_USER','78',jsonb_build_object('accessId',${accessId}),
        301,'CI-ADMIN-9811-HISTORY','failed')`);
    const history=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(history.status).toBe(409);
    expect(history.body.code).toBe("grant_command_exists");
    await run("DELETE FROM sport_center.x904_user_commands WHERE idempotency_key='CI-ADMIN-9811-HISTORY'");
    await run("UPDATE sport_center.sport_payments SET amount=0 WHERE id=9811");
    const incomplete=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(incomplete.status).toBe(409);
    expect(incomplete.body.code).toBe("not_ready");
    await run("UPDATE sport_center.sport_payments SET amount=30000 WHERE id=9811");
    expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("pending");
    expect((await run("SELECT count(*)::int n FROM sport_center.gym_vis_card_reservations WHERE booking_id=9811")).rows[0].n).toBe(0);
    // A pending X904 command from a prior grant must block new physical handover.
    await run(`INSERT INTO sport_center.x904_user_commands
      (device_serial,command_type,user_pin,payload,requested_by,idempotency_key,state)
      VALUES ('TDBD234200545','SUSPEND_USER','78','{"source":"CI_INFLIGHT"}'::jsonb,
        301,'CI-ADMIN-9811-INFLIGHT','queued')`);
    const blockedInFlight=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(blockedInFlight.status).toBe(409);
    expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("pending");
    await run("UPDATE sport_center.x904_user_commands SET state='failed' WHERE idempotency_key='CI-ADMIN-9811-INFLIGHT'");
    const approved=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({success:true,accessId,cardCode:"VIS001",accessState:"pending"});
    expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("verified");
    const handover = (await run("SELECT state,card_code,funds_reference FROM sport_center.gym_vis_card_reservations WHERE booking_id=9811")).rows;
    expect(handover).toHaveLength(1);
    expect(handover[0]).toMatchObject({state:"collected",card_code:"VIS001",funds_reference:"ADMINVIS-HANDOVER-9811"});
    const replay=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(replay.status).toBe(409); // no second handover
    // The route commits only the handover. The asynchronously woken worker
    // must finish exactly once, without attributing a physical ACK to HTTP.
    const { waitForX904FastWakeIdle } = await import("./x904PaidGymFastWake");
    await waitForX904FastWakeIdle();
    const invited = await run("SELECT command_type,state FROM sport_center.x904_user_commands WHERE payload->>'accessId'=$1",[String(accessId)]);
    expect(invited.rows).toEqual(process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED === "false"
      ? [] : [{command_type:"ACTIVATE_USER",state:"queued"}]);
    expect((await run("SELECT activated_at FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].activated_at).toBeNull();
  } else {
    const closed=await request.post(url).set("Authorization",`Bearer ${token}`)
      .send({identityChecked:true,physicalCardHandedOver:true,...await visReview(id)});
    expect(closed.status).toBe(409);
  }
});


test("ADMIN LAPANGAN EXPIRY: never handed-over paid VIS closes after booking day without X904 commands", async () => {
  process.env.GYM_X904_NONMEMBER_ONLY_PIN="15";
  try {
    await installCurrentPaymentTrigger();
    await run(`INSERT INTO sport_center.sport_bookings
      (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
      VALUES(9901,'2026-11-06','06:00','admin','confirmed','ADMIN-EXPIRY-9901','VIS 006',30000,30000);
      INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES('TDBD234200545','card','VIS006','15',15,'VIS 006',9901,'pending','pending');
      INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
      VALUES(9901,9901,'pending',30000,'2026-11-06T01:00:00Z','/fixture/payment.png');
      UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9901;`);
    const accessId=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9901")).rows[0].access_id);
    expect((await run("SELECT verification_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].verification_state).toBe("pending");
    const at=new Date("2026-11-07T01:00:00Z");
    // Prior HTTP fixtures may have wall-clock snapshots newer than this
    // historical simulated date. This is a disposable PostgreSQL test only.
    await run("DELETE FROM sport_center.gym_x904_access_snapshots WHERE observed_at > $1",[at]);
    await addSnapshot(new Date(at.getTime()-1000),"15","VIS 006",2);
    await processX904NonmemberDailyAccess(db as any,at);
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].access_state).toBe("expired");
    expect(await commandFor("ACTIVATE_USER",accessId)).toBeUndefined();
    expect(await commandFor("SUSPEND_USER",accessId)).toBeUndefined();
    await processX904NonmemberDailyAccess(db as any,new Date(at.getTime()+2000));
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[accessId])).rows[0].access_state).toBe("expired");
  } finally { delete process.env.GYM_X904_NONMEMBER_ONLY_PIN; }
});

test("ADMIN LAPANGAN EXPIRY: Group1, stale snapshot and command in flight block unactivated card cleanup", async () => {
  process.env.GYM_X904_NONMEMBER_ONLY_PIN="90";
  try {
    await run(`INSERT INTO sport_center.sport_bookings
      (id,booking_date,start_time,source,status,order_number,customer_name,total_price)
      VALUES(9902,'2026-11-06','06:00','admin','pending_payment','ADMIN-EXPIRY-9902','VIS 002',30000);
      INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES('TDBD234200545','card','VIS002','90',339,'VIS 002',9902,'pending','pending');`);
    const id=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9902")).rows[0].access_id);
    const at=new Date("2026-11-07T01:00:00Z");
    await run("DELETE FROM sport_center.gym_x904_access_snapshots WHERE observed_at > $1",[at]);
    await addSnapshot(new Date(at.getTime()-1000),"90","VIS 002",1);
    await processX904NonmemberDailyAccess(db as any,at);
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("pending");
    await addSnapshot(new Date(at.getTime()-1000),"90","VIS 002",2);
    await run(`INSERT INTO sport_center.x904_user_commands
      (device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
      VALUES('TDBD234200545','SUSPEND_USER','90','{}'::jsonb,301,'ADMIN-EXPIRY-9902-INFLIGHT')`);
    await processX904NonmemberDailyAccess(db as any,at);
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("pending");
    await run("UPDATE sport_center.x904_user_commands SET state='failed' WHERE idempotency_key='ADMIN-EXPIRY-9902-INFLIGHT'");
    await addSnapshot(new Date(at.getTime()-20*60_000),"90","VIS 002",2);
    await processX904NonmemberDailyAccess(db as any,at);
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("pending");
    await addSnapshot(new Date(at.getTime()+1000),"90","VIS 002",2);
    await processX904NonmemberDailyAccess(db as any,new Date(at.getTime()+2000));
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("expired");
    expect(await commandFor("ACTIVATE_USER",id)).toBeUndefined();
  } finally { delete process.env.GYM_X904_NONMEMBER_ONLY_PIN; }
});

test("ADMIN LAPANGAN EXPIRY: same-day unused VIS stays pending until 23:00 WIB", async () => {
  process.env.GYM_X904_NONMEMBER_ONLY_PIN="13";
  try {
    const at=new Date("2026-11-06T12:00:00Z"); // 19:00 WIB; before closing
    await run("DELETE FROM sport_center.gym_x904_access_snapshots WHERE observed_at > $1",[at]);
    await run(`INSERT INTO sport_center.sport_bookings
      (id,booking_date,start_time,source,status,order_number,customer_name,total_price)
      VALUES(9903,'2026-11-06','06:00','admin','confirmed','ADMIN-EXPIRY-9903','VIS 003',30000);
      INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES('TDBD234200545','card','VIS003','13',13,'VIS 003',9903,'pending','pending');`);
    const id=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9903")).rows[0].access_id);
    await addSnapshot(new Date(at.getTime()-1000),"13","VIS 003",2);
    await processX904NonmemberDailyAccess(db as any,at);
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("pending");
    await addSnapshot(new Date("2026-11-06T15:59:59Z"),"13","VIS 003",2);
    await processX904NonmemberDailyAccess(db as any,new Date("2026-11-06T16:00:00Z"));
    expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("expired");
  } finally { delete process.env.GYM_X904_NONMEMBER_ONLY_PIN; }
});


test("ADMIN LAPANGAN HTTP: physical VIS return requires matching X904 suspend ACK", async () => {
  process.env.SESSION_SECRET ||= "isolated-admin-vis-http-test";
  const { default: express } = await import("express");
  const { default: supertest } = await import("supertest");
  const { default: bookingsRouter } = await import("../routes/bookings.js");
  const { createToken } = await import("../lib/auth.js");
  const app=express(); app.use(express.json()); app.use("/api",bookingsRouter);
  const request=supertest(app);
  const token=createToken(302,"staff");
  const id=9811;
  const url=`/api/bookings/${id}/x904-admin-card-return`;
  const physical = (await run("SELECT state FROM sport_center.gym_vis_card_reservations WHERE booking_id=$1",[id])).rows[0];
  const hour=Number(new Intl.DateTimeFormat("en-GB",{
    timeZone:"Asia/Jakarta",hour:"2-digit",hourCycle:"h23"
  }).format(new Date()));
  if (hour<6 || hour>=23) {
    // Handover is correctly forbidden outside operating hours.
    expect(physical).toBeUndefined();
    return;
  }
  expect(physical?.state).toBe("collected");
  const accessId=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[id])).rows[0].access_id);
  const early=await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(early.status).toBe(409);
  const noCard=await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:false});
  expect(noCard.status).toBe(400);
  // Finish the synthetic worker command from the HTTP test before testing
  // return. An outstanding activation must keep blocking a real return.
  const activation = await commandFor("ACTIVATE_USER",accessId);
  if (activation) await ack(String(activation.command_id),new Date(Date.now()-5000),"78","VIS 001",338,1);
  await run("UPDATE sport_center.gym_vis_card_reservations SET collected_at=now()-interval '1 minute' WHERE booking_id=9811");
  await run(`UPDATE sport_center.x904_nonmember_daily_access
    SET activated_at=now()-interval '13 hours',
        expires_at=LEAST(now()-interval '1 hour',
          (((now()-interval '13 hours') AT TIME ZONE 'Asia/Jakarta')::date
            + time '23:00') AT TIME ZONE 'Asia/Jakarta'),
        access_state='expired' WHERE booking_id=9811`);
  await run(`INSERT INTO sport_center.x904_user_commands
    (device_serial,command_type,user_pin,payload,requested_by,idempotency_key,
     state,created_at,completed_at,result)
    VALUES ('TDBD234200545','SUSPEND_USER','78',
      jsonb_build_object('accessId',${accessId},'source','AUTO_NONMEMBER_GYM_12H'),
      301,'CI-ADMIN-9811-SUSPEND','completed',now(),
      now(),
      '{"readBackConfirmed":true,"afterGroup":2,"deviceUid":999}'::jsonb)`);
  await addSnapshot(new Date(),"78","VIS 001",2);
  const wrong=await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(wrong.status).toBe(409);
  expect((await run("SELECT state FROM sport_center.gym_vis_card_reservations WHERE booking_id=9811")).rows[0].state).toBe("collected");
  await run("UPDATE sport_center.x904_user_commands SET result=jsonb_build_object('readBackConfirmed',true,'afterGroup',2,'deviceUid',338) WHERE idempotency_key='CI-ADMIN-9811-SUSPEND'");
  // The corrected ACK must be followed by a new physical Group 2 read-back.
  await addSnapshot(new Date(),"78","VIS 001",2);
  // Reproduce SC-1858/SC-1877: old custody remains collected while a later
  // paid admin grant exists but has never been handed over or authorized.
  const day = new Date().toLocaleDateString("sv-SE", {timeZone:"Asia/Jakarta"});
  await run(`INSERT INTO sport_center.sport_bookings
    (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
    VALUES(9877,$1,'06:00','admin','confirmed','TEST-VIS-CONFLICT-9877','CI NEW VIS',30000,30000)`,[day]);
  await run(`INSERT INTO sport_center.x904_nonmember_daily_access
    (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
    VALUES('TDBD234200545','card','VIS001','78',338,'VIS 001',9877,'pending','pending')`);
  await run(`INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
    VALUES(9877,9877,'pending',30000,now(),'/fixture/conflict-proof.png');
    UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9877`);
  const preview = await request.get("/api/bookings/x904-admin-card/availability").set("Authorization",`Bearer ${token}`);
  expect(preview.status).toBe(200);
  expect(preview.body.cards).not.toContain("VIS001");
  const handoverBlocked = await request.post("/api/bookings/9877/x904-admin-card-handover")
    .set("Authorization",`Bearer ${token}`).send({identityChecked:true,physicalCardHandedOver:true,...await visReview(9877)});
  expect(handoverBlocked.status).toBe(409);
  // A verified successor is NOT the safe pending exception.
  await run("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='verified' WHERE booking_id=9877");
  const verifiedBlocked = await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(verifiedBlocked.status).toBe(409);
  await run("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='pending',access_state='review_required' WHERE booking_id=9877");
  // A quarantined successor must not be treated like the never-authorized pending exception.
  const reviewBlocked = await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(reviewBlocked.status).toBe(409);
  expect(reviewBlocked.body.code).toBe("another_access_is_live");
  expect((await run("SELECT state FROM sport_center.gym_vis_card_reservations WHERE booking_id=9811")).rows[0].state).toBe("collected");
  await run("UPDATE sport_center.x904_nonmember_daily_access SET access_state='pending' WHERE booking_id=9877");
  const returned=await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(returned.status).toBe(200);
  expect(returned.body).toMatchObject({success:true,cardCode:"VIS001",state:"returned"});
  expect((await run("SELECT state FROM sport_center.gym_vis_card_reservations WHERE booking_id=9811")).rows[0].state).toBe("returned");
  const replay=await request.post(url).set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(replay.status).toBe(200);
  expect(replay.body.alreadyReturned).toBe(true);
  const successor = (await run("SELECT access_id,verification_state,access_state,payment_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9877")).rows[0];
  expect(successor).toMatchObject({verification_state:"pending",access_state:"pending",payment_id:9877});
  expect((await run("SELECT status FROM sport_center.sport_payments WHERE id=9877")).rows[0].status).toBe("confirmed");
  expect((await run("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE payload->>'accessId'=$1",[String(successor.access_id)])).rows[0].n).toBe(0);
  const stillHeld = await request.get("/api/bookings/x904-admin-card/availability").set("Authorization",`Bearer ${token}`);
  expect(stillHeld.status).toBe(200);
  expect(stillHeld.body.cards).not.toContain("VIS001"); // new pending owner, not a third booking
  // Replace the still-pending paid successor's card without touching its payment.
  await run("INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','11',11,'VIS 005',0)");
  await run(`INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users)
    VALUES('TDBD234200545',now(),2,'[{"pin":"78","name":"VIS 001","role":0,"group":2,"enabled":true},{"pin":"11","name":"VIS 005","role":0,"group":2,"enabled":true}]'::jsonb)`);
  const review = await visReview(9877);
  const replacementUrl="/api/bookings/9877/x904-admin-card-reassign";
  const reassignment={...review,newCardCode:"VIS005",physicalCardNotHandedOver:true};
  const deniedReassignment = await request.post(replacementUrl).send(reassignment);
  expect([401,403]).toContain(deniedReassignment.status);
  const missingAttestation = await request.post(replacementUrl).set("Authorization",`Bearer ${token}`)
    .send({...reassignment,physicalCardNotHandedOver:false});
  expect(missingAttestation.status).toBe(400);
  const notAvailable = await request.post(replacementUrl).set("Authorization",`Bearer ${token}`)
    .send({...reassignment,newCardCode:"VIS006"});
  expect(notAvailable.status).toBe(409);
  // A mandatory audit failure must roll back the identity change.
  await run("ALTER TABLE sport_center.audit_logs ADD CONSTRAINT ci_reject_vis_audit CHECK (action<>'GYM_ADMIN_BOOKING_VIS_REASSIGNED')");
  const auditFailure = await request.post(replacementUrl).set("Authorization",`Bearer ${token}`).send(reassignment);
  expect(auditFailure.status).toBe(503);
  expect(await visReview(9877)).toEqual(review);
  await run("ALTER TABLE sport_center.audit_logs DROP CONSTRAINT ci_reject_vis_audit");
  // Two simultaneous operators cannot both commit the same reassignment.
  const concurrent=await Promise.all([
    request.post(replacementUrl).set("Authorization",`Bearer ${token}`).send(reassignment),
    request.post(replacementUrl).set("Authorization",`Bearer ${token}`).send(reassignment),
  ]);
  expect(concurrent.map(response=>response.status).sort()).toEqual([200,409]);
  const replaced=concurrent.find(response=>response.status===200)!;
  expect(replaced.body).toMatchObject({success:true,cardCode:"VIS005"});
  const moved=(await run("SELECT access_id,identity_label,user_pin,device_uid,payment_id,verification_state,access_state,activated_at FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9877")).rows[0];
  expect(moved).toMatchObject({access_id:successor.access_id,identity_label:"VIS005",user_pin:"11",device_uid:11,payment_id:9877,verification_state:"pending",access_state:"pending",activated_at:null});
  expect((await run("SELECT status FROM sport_center.sport_payments WHERE id=9877")).rows[0].status).toBe("confirmed");
  const audits=(await run("SELECT action,entity_id FROM sport_center.audit_logs WHERE action='GYM_ADMIN_BOOKING_VIS_REASSIGNED' AND entity_id=9877")).rows;
  expect(audits).toHaveLength(1);
  // Old-card attestations and old replacement requests must fail after the grant revision changes.
  const stale = await request.post("/api/bookings/9877/x904-admin-card-handover")
    .set("Authorization",`Bearer ${token}`).send({ ...review,identityChecked:true,physicalCardHandedOver:true});
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe("stale_card_review");
  const revisionOnly = await request.post("/api/bookings/9877/x904-admin-card-handover")
    .set("Authorization",`Bearer ${token}`).send({...review,expectedCardCode:"VIS005",identityChecked:true,physicalCardHandedOver:true});
  expect(revisionOnly.status).toBe(409);
  expect(revisionOnly.body.code).toBe("stale_card_review");
  const staleReplace = await request.post(replacementUrl).set("Authorization",`Bearer ${token}`).send(reassignment);
  expect(staleReplace.status).toBe(409);
  expect(staleReplace.body.code).toBe("stale_card_review");
  expect((await run("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE payload->>'accessId'=$1",[String(successor.access_id)])).rows[0].n).toBe(0);
  expect((await run("SELECT count(*)::int n FROM sport_center.gym_vis_card_reservations WHERE booking_id=9877")).rows[0].n).toBe(0);
  // Clean only the newly-created isolated fixture to avoid contaminating later tests.
  await run("DELETE FROM sport_center.audit_logs WHERE entity_id=9877; DELETE FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9877; DELETE FROM sport_center.sport_payments WHERE id=9877; DELETE FROM sport_center.sport_bookings WHERE id=9877; DELETE FROM sport_center.gym_x904_lan_users WHERE user_pin='11' AND device_uid=11");
});


test("ADMIN LAPANGAN HTTP: failed physical custody return rolls back unactivated grant expiry", async () => {
  process.env.SESSION_SECRET ||= "isolated-admin-vis-http-test";
  const {default:express}=await import("express");
  const {default:supertest}=await import("supertest");
  const {default:bookingsRouter}=await import("../routes/bookings.js");
  const {createToken}=await import("../lib/auth.js");
  const app=express();app.use(express.json());app.use("/api",bookingsRouter);
  const request=supertest(app);
  const token=createToken(302,"staff");
  const id=9878;
  const yesterday=new Date(Date.now()-86400000).toLocaleDateString("sv-SE",{timeZone:"Asia/Jakarta"});
  await installCurrentPaymentTrigger();
  try {
  await run("INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','11',11,'VIS 005',0)");
  await run(`INSERT INTO sport_center.sport_bookings
    (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
    VALUES(9878,$1,'06:00','admin','confirmed','CI-RETURN-ROLLBACK-9878','CI VIS',30000,30000)`,[yesterday]);
  await run(`INSERT INTO sport_center.x904_nonmember_daily_access
    (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
    VALUES('TDBD234200545','card','VIS005','11',11,'VIS 005',9878,'pending','pending');
    INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
    VALUES(9878,9878,'pending',30000,now()-interval '1 day','/fixture/return-proof.png');
    UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=9878;
    UPDATE sport_center.x904_nonmember_daily_access SET verification_state='verified' WHERE booking_id=9878;
    INSERT INTO sport_center.gym_vis_card_reservations
      (booking_id,payment_id,device_serial,card_code,user_pin,device_uid,state,funds_reference,funds_verified_by,collected_at)
    VALUES(9878,9878,'TDBD234200545','VIS005','11',11,'collected','ADMINVIS-HANDOVER-9878','STAFF-HANDOVER-302',now()-interval '2 minutes')`);
  await addSnapshot(new Date(),"11","VIS 005",2);
  // Simulate a suppressed custody write; the preceding grant expiry must not commit.
  await run(`CREATE FUNCTION sport_center.ci_block_vis_return() RETURNS trigger LANGUAGE plpgsql AS
    'BEGIN IF OLD.booking_id=9878 AND NEW.state=''returned'' THEN RETURN NULL; END IF; RETURN NEW; END;';
    CREATE TRIGGER ci_block_vis_return BEFORE UPDATE ON sport_center.gym_vis_card_reservations
      FOR EACH ROW EXECUTE FUNCTION sport_center.ci_block_vis_return()`);
  const failed=await request.post(`/api/bookings/${id}/x904-admin-card-return`)
    .set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(failed.status).toBe(503);
  expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9878")).rows[0].access_state).toBe("pending");
  expect((await run("SELECT state FROM sport_center.gym_vis_card_reservations WHERE booking_id=9878")).rows[0].state).toBe("collected");
  await run("DROP TRIGGER ci_block_vis_return ON sport_center.gym_vis_card_reservations; DROP FUNCTION sport_center.ci_block_vis_return()");
  const returned=await request.post(`/api/bookings/${id}/x904-admin-card-return`)
    .set("Authorization",`Bearer ${token}`).send({physicalCardReturned:true});
  expect(returned.status).toBe(200);
  expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9878")).rows[0].access_state).toBe("expired");
  } finally {
    await run("DROP TRIGGER IF EXISTS ci_block_vis_return ON sport_center.gym_vis_card_reservations; DROP FUNCTION IF EXISTS sport_center.ci_block_vis_return()");
    await run("DELETE FROM sport_center.audit_logs WHERE entity_id=9878; DELETE FROM sport_center.gym_vis_card_reservations WHERE booking_id=9878; DELETE FROM sport_center.x904_nonmember_daily_access WHERE booking_id=9878; DELETE FROM sport_center.sport_payments WHERE id=9878; DELETE FROM sport_center.sport_bookings WHERE id=9878; DELETE FROM sport_center.gym_x904_lan_users WHERE user_pin='11' AND device_uid=11");
  }
});

test("ADMIN LAPANGAN PAYMENT GATE: partial and duplicate confirmed receipts cannot activate PIN", async () => {
  const at=new Date("2026-11-06T01:00:00Z");
  await run("DELETE FROM sport_center.gym_x904_access_snapshots WHERE observed_at > $1",[at]);
  await installCurrentPaymentTrigger();
  await run(`INSERT INTO sport_center.sport_bookings
    (id,booking_date,start_time,source,status,order_number,customer_name,total_price,grand_total)
    VALUES(9820,'2026-11-06','06:00','admin','confirmed','CI-ADMIN-PARTIAL','TEST 606',30000,30000),
          (9821,'2026-11-06','06:00','admin','confirmed','CI-ADMIN-DUPLICATE','TEST 607',30000,30000);
    INSERT INTO sport_center.x904_nonmember_daily_access
    (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
    VALUES('TDBD234200545','pin','PIN:606','606',606,'TEST 606',9820,'verified','pending'),
          ('TDBD234200545','pin','PIN:607','607',607,'TEST 607',9821,'verified','pending');
    INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at)
    VALUES(9820,9820,'pending',10000,'2026-11-06T01:00:00Z'),
          (9821,9821,'pending',30000,'2026-11-06T01:00:00Z');
    UPDATE sport_center.sport_payments SET status='confirmed' WHERE id IN (9820,9821);
    INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at)
    VALUES(9822,9821,'confirmed',30000,'2026-11-06T01:00:00Z')`);
  for(const [pin,bookingId] of [["606",9820],["607",9821]] as const) {
    process.env.GYM_X904_NONMEMBER_ONLY_PIN=pin;
    try {
      await addSnapshot(new Date(at.getTime()-1000),pin,`TEST ${pin}`,2);
      await processX904NonmemberDailyAccess(db as any,new Date(at.getTime()+100));
      const id=Number((await run("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=$1",[bookingId])).rows[0].access_id);
      expect(await commandFor("ACTIVATE_USER",id)).toBeUndefined();
      expect((await run("SELECT access_state FROM sport_center.x904_nonmember_daily_access WHERE access_id=$1",[id])).rows[0].access_state).toBe("review_required");
    } finally { delete process.env.GYM_X904_NONMEMBER_ONLY_PIN; }
  }
});

test("ADMIN LAPANGAN: two paid cards, refresh during a slow cycle, no duplicate activation or early grant", async () => {
  const start = new Date("2026-11-06T10:45:00Z");
  const later = (seconds: number) => new Date(start.getTime() + seconds * 1000);
  const ids = [9917, 9918];
  const cards = [
    {pin:"17", name:"VIS 004", group:2, role:0, enabled:true},
    {pin:"11", name:"VIS 005", group:2, role:0, enabled:true},
  ];
  const snapshot = async (at: Date) => run(
    "INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users) VALUES('TDBD234200545',$1,2,$2::jsonb)",
    [at, JSON.stringify(cards)]);
  const commands = async () => (await run(
    "SELECT c.user_pin FROM sport_center.x904_user_commands c WHERE c.user_pin IN ('17','11') AND c.command_type='ACTIVATE_USER' ORDER BY c.user_pin"
  )).rows.map(r => r.user_pin);
  await run(`INSERT INTO sport_center.x904_verified_nonmember_identities
    (device_serial,user_pin,device_uid,display_name,verification_state,verified_by,verified_at)
    SELECT 'TDBD234200545',n::text,n,'QA '||n,'verified','isolated-test',now() FROM generate_series(7001,7053) n`);
  for (const [i,card] of cards.entries()) {
    await run(`INSERT INTO sport_center.sport_bookings
      (id,booking_date,start_time,source,status,order_number,customer_name,grand_total,total_price)
      VALUES($1,'2026-11-06','06:00','admin','confirmed',$2,$3,30000,30000)`,
      [ids[i], "QA-SLOW-" + i, card.name]);
    await run(`INSERT INTO sport_center.x904_nonmember_daily_access
      (device_serial,identity_type,identity_label,user_pin,device_uid,verified_name,booking_id,verification_state,access_state)
      VALUES('TDBD234200545','card',$1,$2,$3,$4,$5,'pending','pending')`,
      [card.name.replace(" ",""),card.pin,Number(card.pin),card.name,ids[i]]);
    await run(`INSERT INTO sport_center.sport_payments(id,booking_id,status,amount,confirmed_at,proof_url)
      VALUES($1,$1,'pending',30000,$2,'/fixture/paid.png')`,[ids[i],later(-100)]);
    await run("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=$1",[ids[i]]);
  }
  const handover = (id:number) => run("UPDATE sport_center.x904_nonmember_daily_access SET verification_state='verified' WHERE booking_id=$1",[id]);
  await handover(ids[0]);
  await snapshot(later(80));
  // A snapshot still in the future and a genuinely stale one must be rejected.
  await processX904NonmemberDailyAccess(db as any, start);
  await processX904NonmemberDailyAccess(db as any, later(381));
  expect(await commands()).toEqual([]);

  // A snapshot taken after the cycle began is current by the time we read it.
  // No transaction per legacy identity when every observed card is in Group 2.
  let transactions = 0;
  let snapshotRead = false;
  const observed = {
    execute: db.execute.bind(db),
    transaction: async (fn: (tx: any) => Promise<void>) => {
      transactions++;
      return db.transaction(tx => fn({
        execute: async (query: Parameters<typeof tx.execute>[0]) => {
          const result = await tx.execute(query);
          if (result.rows[0]?.users) snapshotRead = true;
          return result;
        },
      }));
    },
  };
  await processX904NonmemberDailyAccess(observed as any, () => snapshotRead ? later(240) : start);
  expect(await commands()).toEqual(["17"]);
  expect(transactions).toBeLessThan(10);
  await handover(ids[1]);
  // Simulate crossing closing time between the live read and the enqueue.
  const closing = new Date("2026-11-06T16:00:00Z");
  const beforeClosing = new Date(closing.getTime()-1000);
  await snapshot(beforeClosing);
  snapshotRead = false;
  let postReadCalls = 0;
  process.env.GYM_X904_NONMEMBER_ONLY_PIN = "11";
  try {
    await processX904NonmemberDailyAccess(observed as any,
      () => snapshotRead && ++postReadCalls > 1 ? closing : beforeClosing);
    expect(await commands()).toEqual(["17"]);
  } finally {
    delete process.env.GYM_X904_NONMEMBER_ONLY_PIN;
  }
  await snapshot(later(240));
  await Promise.all([1,2].map(() => processX904NonmemberDailyAccess(db as any,later(241))));
  expect(await commands()).toEqual(["11","17"]);
  const grants = (await run("SELECT activated_at,access_state FROM sport_center.x904_nonmember_daily_access WHERE booking_id=ANY($1::int[])",[ids])).rows;
  expect(grants).toHaveLength(2);
  expect(grants.every(g => g.activated_at === null && g.access_state === "pending")).toBe(true);
});
