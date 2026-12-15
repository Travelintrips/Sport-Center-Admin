import { test, expect } from "@jest/globals";
import { rescheduleEligibility } from "./reschedulePolicy";

const booking = { status: "confirmed", startTime: "19:00", endTime: "21:00" };
const evaluate = (overrides = {}, date = "2026-12-19", start = "18:00", end = "20:00") =>
  rescheduleEligibility({ ...booking, ...overrides }, date, start, end, "2026-12-15");

test("unused confirmed session can move with equal duration", () => expect(evaluate()).toBeNull());
test("paid session can move", () => expect(evaluate({ status: "paid" })).toBeNull());
test("used session cannot be moved", () => expect(evaluate({ checkedInAt: "2026-12-04" })).toMatch(/digunakan/));
test("completed session cannot be moved", () => expect(evaluate({ status: "completed" })).toBeTruthy());
test("cancelled and refunded sessions cannot be moved", () => {
  expect(evaluate({ status: "cancelled" })).toBeTruthy();
  expect(evaluate({ status: "refunded" })).toBeTruthy();
});
test("reject invalid and past dates", () => {
  expect(evaluate({}, "2026-02-31")).toBeTruthy();
  expect(evaluate({}, "2026-12-14")).toBeTruthy();
  expect(evaluate({}, "2027-02-31")).toBeTruthy();
});
test("no duration changes or reverse intervals", () => {
  expect(evaluate({}, "2026-12-19", "18:00", "21:00")).toBeTruthy();
  expect(evaluate({}, "2026-12-19", "21:00", "18:00")).toBeTruthy();
});
test("midnight end is permitted, invalid time is not", () => {
  expect(evaluate({}, "2026-12-19", "22:00", "24:00")).toBeNull();
  expect(evaluate({}, "2026-12-19", "22:00", "24:01")).toBeTruthy();
});
