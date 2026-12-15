import { afterEach, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import supertest from "supertest";
import { db, facilitiesTable, bookingsTable, blockedSchedulesTable } from "@workspace/db";
import availability from "../availability";

// Exercise the actual Express handler with synthetic query results only.
// No database queries, payments, bookings, or device writes are sent.
const app = express();
app.use((req: any, _res, next) => {
  req.log = { error: () => undefined };
  next();
});
app.use("/api", availability);
const request = supertest(app);
const path = "/api/availability?facilityId=5&date=2099-01-01";
const court = { id: 5, name: "Synthetic Court", category: "Badminton",
  bookingMode: "time_slot", openTime: "06:00", closeTime: "23:00" };

function fixture(options: {
  facility?: Record<string, unknown> | null;
  booked?: Array<Record<string, unknown>>;
  blocked?: Array<Record<string, unknown>>;
  denied?: boolean;
} = {}) {
  const queried: unknown[] = [];
  const select = jest.spyOn(db, "select").mockImplementation((() => ({
    from(table: unknown) {
      queried.push(table);
      if (![facilitiesTable, bookingsTable, blockedSchedulesTable].includes(table as any)) {
        throw new Error("UNEXPECTED_TABLE");
      }
      const rows = table === facilitiesTable
        ? options.facility === null ? [] : [options.facility ?? court]
        : table === bookingsTable ? options.booked ?? [] : options.blocked ?? [];
      const result = () => table === blockedSchedulesTable && options.denied
        ? Promise.reject(Object.assign(new Error("permission denied for table blocked_schedules"), { code: "42501" }))
        : Promise.resolve(rows);
      const chain: any = {
        where: () => chain,
        limit: () => result(),
        then: (resolve: any, reject: any) => result().then(resolve, reject),
      };
      return chain;
    },
  })) as any);
  const insert = jest.spyOn(db, "insert").mockImplementation((() => { throw new Error("UNEXPECTED_WRITE"); }) as any);
  const update = jest.spyOn(db, "update").mockImplementation((() => { throw new Error("UNEXPECTED_WRITE"); }) as any);
  const execute = jest.spyOn(db, "execute").mockImplementation((() => { throw new Error("UNEXPECTED_RAW_QUERY"); }) as any);
  return { queried, select, insert, update, execute };
}
afterEach(() => { jest.restoreAllMocks(); });

describe("court availability HTTP read contract", () => {
  it("keeps blocked and confirmed intervals unavailable; adjacent slots remain available", async () => {
    const f = fixture({
      booked: [{ startTime: "08:00", endTime: "09:00", status: "confirmed" }],
      blocked: [{ startTime: "10:30", endTime: "11:30", reason: "Synthetic maintenance" }],
    });
    const r = await request.get(path + "&durationHours=1");
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(18);
    for (const time of ["08:00", "10:00", "11:00"]) {
      expect(r.body.find((x: any) => x.time === time)?.available).toBe(false);
    }
    for (const time of ["07:00", "09:00", "12:00", "23:00"]) {
      expect(r.body.find((x: any) => x.time === time)?.available).toBe(true);
    }
    expect(r.body.find((x: any) => x.time === "10:00")?.reason).toBe("Synthetic maintenance");
    expect(f.queried).toEqual([facilitiesTable, bookingsTable, blockedSchedulesTable]);
    expect(f.insert).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("rejects an interval overlapping a future blocked slot even with a two-hour duration", async () => {
    fixture({ blocked: [{ startTime: "10:00", endTime: "11:00", reason: "Synthetic maintenance" }] });
    const r = await request.get(path + "&durationHours=2");
    expect(r.status).toBe(200);
    expect(r.body.find((x: any) => x.time === "08:00")?.available).toBe(true);
    expect(r.body.find((x: any) => x.time === "09:00")?.available).toBe(false);
    expect(r.body.find((x: any) => x.time === "10:00")?.available).toBe(false);
    expect(r.body.find((x: any) => x.time === "11:00")?.available).toBe(true);
  });

  it.each(["cancelled", "expired", "rejected", "refunded"])(
    "does not let a %s booking occupy a slot", async status => {
      fixture({ booked: [{ startTime: "08:00", endTime: "09:00", status }] });
      const r = await request.get(path);
      expect(r.status).toBe(200);
      expect(r.body.find((x: any) => x.time === "08:00")?.available).toBe(true);
    },
  );

  it("fails closed if the database refuses the blocked-schedule read", async () => {
    const f = fixture({ denied: true });
    const r = await request.get(path);
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: "Internal server error" });
    expect(f.queried).toContain(blockedSchedulesTable);
    expect(f.insert).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("keeps Gym walk-in separate from hourly slot logic", async () => {
    const f = fixture({ facility: { ...court, id: 6, name: "Gym", category: "Fitness", bookingMode: "walk_in" }, denied: true });
    const r = await request.get("/api/availability?facilityId=6&date=2099-01-01");
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
    expect(f.queried).toEqual([facilitiesTable]);
  });

  it("returns 404 for a missing facility, not an invented schedule", async () => {
    const f = fixture({ facility: null });
    const r = await request.get(path);
    expect(r.status).toBe(404);
    expect(f.queried).toEqual([facilitiesTable]);
  });

  it("rejects malformed duration before querying the database", async () => {
    const f = fixture();
    expect((await request.get(path + "&durationHours=0")).status).toBe(400);
    expect((await request.get(path + "&durationHours=25")).status).toBe(400);
    expect(f.select).not.toHaveBeenCalled();
  });

  it("keeps the existing bookings/availability alias consistent", async () => {
    fixture({ blocked: [{ startTime: "10:00", endTime: "11:00", reason: "Synthetic maintenance" }] });
    const primary = await request.get(path);
    const alias = await request.get(path.replace("/api/availability", "/api/bookings/availability"));
    expect(primary.status).toBe(200);
    expect(alias.status).toBe(200);
    expect(alias.body).toEqual(primary.body);
  });
});
