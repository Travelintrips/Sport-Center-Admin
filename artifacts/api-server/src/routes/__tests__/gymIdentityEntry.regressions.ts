import { beforeAll, beforeEach, describe, expect, test } from "@jest/globals";
import type pg from "pg";

/**
 * Uses the existing disposable HTTP/PostgreSQL harness and real application
 * role. No independent connection, clock replacement, financial approval or
 * device boundary is introduced here.
 */
export function registerGymIdentityEntryRegressionTests(context: {
  pool: pg.Pool;
  request: () => any;
}) {
  const { pool } = context;
  const courtId = 8604;
  const operators = [
    { id: 306, role: "admin" },
    { id: 307, role: "admin_booking" },
  ] as const;
  type Actor = { id: number; role: string } | null;

  describe("Gym identity entry", () => {
    let today = "";
    let yesterday = "";
    let earlier = "";
    let tomorrow = "";
    let nextDay = "";

    beforeAll(async () => {
      await pool.query(`INSERT INTO sport_center.sport_facilities
        (id,name,category,price_per_hour,open_time,close_time,min_duration,booking_mode,is_active)
        VALUES($1,'ISOLATED F04 BADMINTON','Badminton',100000,'06:00','23:00',1,'time_slot',true)`,
      [courtId]);
    });
    beforeEach(async () => {
      const dates = (await pool.query(`SELECT
        ((now() AT TIME ZONE 'Asia/Jakarta')::date)::text AS today,
        ((now() AT TIME ZONE 'Asia/Jakarta')::date-1)::text AS yesterday,
        ((now() AT TIME ZONE 'Asia/Jakarta')::date-2)::text AS earlier,
        ((now() AT TIME ZONE 'Asia/Jakarta')::date+1)::text AS tomorrow,
        ((now() AT TIME ZONE 'Asia/Jakarta')::date+2)::text AS next_day`)).rows[0];
      ({ today, yesterday, earlier, tomorrow } = dates);
      nextDay = dates.next_day;
      await expectEmpty();
    });

    async function counts() {
      return (await pool.query(`SELECT
        (SELECT count(*)::int FROM sport_center.sport_bookings) AS bookings,
        (SELECT count(*)::int FROM sport_center.sport_payments) AS payments,
        (SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access) AS grants,
        (SELECT count(*)::int FROM sport_center.x904_user_commands) AS commands`)).rows[0];
    }
    async function expectEmpty() {
      expect(await counts()).toEqual({ bookings: 0, payments: 0, grants: 0, commands: 0 });
    }
    async function post(path: string, body: unknown, actor: Actor) {
      let call = context.request().post(path);
      if (actor) {
        const { createToken } = await import("../../lib/auth.js");
        call = call.set("Authorization", "Bearer " + createToken(actor.id, actor.role));
      }
      return call.send(body);
    }
    function body(date: string, source = "admin", extra: Record<string, unknown> = {}) {
      return {
        customerName: "ISOLATED GYM ENTRY",
        customerPhone: "628111220404",
        customerId: null,
        facilityId: 6,
        bookingDate: date,
        startTime: "10:00",
        durationHours: 1,
        numberOfPeople: 1,
        source,
        payerType: "personal",
        adminPaymentChoice: "unpaid",
        ...extra,
      };
    }
    function recurring(date: string, source = "admin", extra: Record<string, unknown> = {}) {
      return {
        ...body(date, source), startDate: date, repeatType: "weekly", repeatCount: 2, ...extra,
      };
    }
    function legacy(date: string, extra: Record<string, unknown> = {}) {
      return { customerId: 305, facilityId: 6, startTime: date + "T10:00", duration: 1, ...extra };
    }
    async function expectIdentityRequired(response: any, date: string, operator: boolean) {
      expect({ status: response.status, code: response.body.code, error: response.body.error })
        .toEqual({ status: 422, code: "GYM_IDENTITY_REQUIRED", error: expect.any(String) });
      const next = new URL(response.body.bookingUrl, "https://isolated.invalid");
      expect(next.origin).toBe("https://isolated.invalid");
      expect(next.pathname).toBe(operator ? "/admin/checkout" : "/wa/booking/6");
      expect(next.searchParams.get("date")).toBe(date);
      expect(Object.fromEntries(next.searchParams)).toEqual(operator
        ? { date, facilityId: "6" } : { date, nonmember: "1", self: "1" });
      await expectEmpty();
    }

    const entries = [...operators, null].flatMap(actor =>
      ["admin", "web"].flatMap(source =>
        ["current", "future"].map(day => ({ actor, source, day }))));
    for (const entry of entries) {
      test(`Gym identity entry rejects ${entry.actor?.role ?? "anonymous"} ${entry.source} ${entry.day} admission without PIN/VIS before any writes`, async () => {
        const date = entry.day === "current" ? today : tomorrow;
        await expectIdentityRequired(
          await post("/api/bookings", body(date, entry.source), entry.actor),
          date, entry.actor !== null,
        );
      });
    }

    test("Gym identity entry cannot use an anonymous admin source to claim the historical exception", async () => {
      await expectIdentityRequired(await post("/api/bookings", body(yesterday, "admin"), null), yesterday, false);
    });

    test("Gym identity entry recognizes legacy time_slot Gym metadata before creating a charge", async () => {
      const original = (await pool.query("SELECT booking_mode FROM sport_center.sport_facilities WHERE id=6")).rows[0].booking_mode;
      await pool.query("UPDATE sport_center.sport_facilities SET booking_mode='time_slot' WHERE id=6");
      try {
        await expectIdentityRequired(await post("/api/bookings", body(tomorrow, "web"), operators[1]), tomorrow, true);
      } finally {
        await pool.query("UPDATE sport_center.sport_facilities SET booking_mode=$1 WHERE id=6", [original]);
      }
    });

    test("Gym identity entry rejects a generated current-day recurring series before any writes", async () => {
      await expectIdentityRequired(await post("/api/bookings/recurring", recurring(today), operators[0]), today, true);
    });
    test("Gym identity entry rejects future legacy web recurring even when a PIN is supplied", async () => {
      await expectIdentityRequired(await post("/api/bookings/recurring", recurring(tomorrow, "web", {
        specificDates: [tomorrow, nextDay], x904IdentityType: "pin", x904IdentityValue: "700",
      }), operators[1]), tomorrow, true);
    });
    test("Gym identity entry rejects anonymous recurring creation before any writes", async () => {
      await expectIdentityRequired(await post("/api/bookings/recurring", recurring(tomorrow, "web"), null), tomorrow, false);
    });
    test("Gym identity entry cannot hide a future recurring admission inside a backdated admin series", async () => {
      await expectIdentityRequired(await post("/api/bookings/recurring", recurring(yesterday, "admin", {
        specificDates: [yesterday, tomorrow],
      }), operators[0]), yesterday, true);
    });

    for (const actor of operators) {
      for (const day of ["current", "future"]) {
        test(`Gym identity entry rejects the mounted legacy create route for ${actor.role} on the ${day} day`, async () => {
          const date = day === "current" ? today : tomorrow;
          await expectIdentityRequired(await post("/api/sport-center/bookings", legacy(date), actor), date, true);
        });
      }
    }

    for (const stale of [{ id: 304, label: "disabled" }, { id: 305, label: "demoted" }]) {
      test(`Gym identity entry rejects the ${stale.label} staff session even with a real fixture PIN`, async () => {
        const withPin = { x904IdentityType: "pin", x904IdentityValue: "700" };
        for (const [path, data] of [
          ["/api/bookings", body(tomorrow, "admin", withPin)],
          ["/api/bookings/recurring", recurring(tomorrow, "admin", withPin)],
          ["/api/sport-center/bookings", legacy(tomorrow, withPin)],
        ] as const) {
          const response = await post(path, data, { id: stale.id, role: "staff" });
          expect({ path, status: response.status }).toEqual({ path, status: 401 });
          await expectEmpty();
        }
      });
    }

    for (const actor of operators) {
      test(`Gym identity entry preserves backdated ${actor.role} accounting without creating door access`, async () => {
        const response = await post("/api/bookings", body(yesterday), actor);
        expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
        const saved = (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [response.body.id])).rows[0];
        expect(saved).toMatchObject({
          facility_id: 6, booking_date: yesterday, source: "admin", booked_by_user_id: actor.id,
          status: "pending_payment", number_of_people: 1,
        });
        expect(saved.customer_id).not.toBe(actor.id);
        expect(Number(saved.total_price)).toBe(30000);
        expect(await counts()).toEqual({ bookings: 1, payments: 0, grants: 0, commands: 0 });
      });
    }

    test("Gym identity entry preserves a wholly backdated admin accounting series without access grants", async () => {
      const response = await post("/api/bookings/recurring", recurring(earlier, "admin", {
        specificDates: [earlier, yesterday],
      }), operators[0]);
      expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
      const saved = (await pool.query("SELECT booking_date,source,booked_by_user_id FROM sport_center.sport_bookings ORDER BY booking_date")).rows;
      expect(saved).toEqual([
        { booking_date: earlier, source: "admin", booked_by_user_id: 306 },
        { booking_date: yesterday, source: "admin", booked_by_user_id: 306 },
      ]);
      expect(await counts()).toEqual({ bookings: 2, payments: 0, grants: 0, commands: 0 });
    });

    test("Gym identity entry leaves ordinary Court creation and overlap protection working", async () => {
      const data = body(tomorrow, "admin", { facilityId: courtId, durationHours: 2 });
      const response = await post("/api/bookings", data, operators[1]);
      expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
      const saved = (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [response.body.id])).rows[0];
      expect(saved).toMatchObject({
        facility_id: courtId, booking_date: tomorrow, source: "admin", booked_by_user_id: 307,
        start_time: "10:00", end_time: "12:00", duration_hours: 2, status: "pending_payment",
      });
      expect(Number(saved.total_price)).toBe(200000);
      const overlap = await post("/api/bookings", { ...data, startTime: "11:00" }, operators[0]);
      expect(overlap.status).toBe(409);
      expect(await counts()).toEqual({ bookings: 1, payments: 0, grants: 0, commands: 0 });
    });

    test("Gym identity entry leaves the mounted legacy Court route available", async () => {
      const response = await post("/api/sport-center/bookings", legacy(tomorrow, {
        facilityId: courtId, duration: 2,
      }), operators[0]);
      expect({ status: response.status, error: response.body.error }).toEqual({ status: 201, error: undefined });
      const saved = (await pool.query("SELECT * FROM sport_center.sport_bookings WHERE id=$1", [response.body.booking.id])).rows[0];
      expect(saved).toMatchObject({
        facility_id: courtId, customer_id: 305, booking_date: tomorrow, duration_hours: 2,
        status: "pending_payment", payer_type: "personal",
      });
      expect(Number(saved.total_price)).toBe(200000);
      expect(await counts()).toEqual({ bookings: 1, payments: 0, grants: 0, commands: 0 });
    });
  });
}
