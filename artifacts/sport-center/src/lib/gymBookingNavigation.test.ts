import test from "node:test";
import assert from "node:assert/strict";
import { gymAdmissionBookingUrl } from "./gymBookingNavigation.ts";

const facilityId = 23;
const selectedDate = "2027-01-02";

function parseLocalNavigation(value: string) {
  assert.ok(value.startsWith("/") && !value.startsWith("//"));
  const url = new URL(value, "https://navigation.invalid");
  assert.equal(url.origin, "https://navigation.invalid");
  assert.equal(url.hash, "");
  return url;
}

for (const role of ["owner", "super_admin", "admin", "admin_booking", "staff"]) {
  test(`${role} keeps the chosen facility and day in the identity-aware staff checkout`, () => {
    const url = parseLocalNavigation(gymAdmissionBookingUrl(facilityId, selectedDate, role));
    assert.equal(url.pathname, "/admin/checkout");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      date: selectedDate,
      facilityId: String(facilityId),
    });
  });
}

for (const role of [undefined, null, "customer", "finance", "tenant", "ADMIN", "admin_booking ", "admin?role=owner"]) {
  test(`${String(role)} uses guest PIN/VIS booking without an operator route`, () => {
    const url = parseLocalNavigation(gymAdmissionBookingUrl(facilityId, selectedDate, role));
    assert.equal(url.pathname, "/wa/booking/23");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      date: selectedDate,
      nonmember: "1",
      self: "1",
    });
  });
}

test("calendar-day navigation preserves past, future and year-boundary selections without rebasing them", () => {
  for (const date of ["2026-12-09", "2026-12-31", "2027-01-01", "2028-02-29"]) {
    for (const role of [undefined, "admin_booking"]) {
      const url = parseLocalNavigation(gymAdmissionBookingUrl(facilityId, date, role));
      assert.equal(url.searchParams.get("date"), date);
    }
  }
});

test("a malformed or missing date cannot add query parameters or change the booking destination", () => {
  for (const date of ["", "2026/12/10", "2026-12-10T00:00:00Z", "2026-12-10&role=owner", "//other.invalid/?self=0"]) {
    for (const role of [undefined, "admin_booking"]) {
      const url = parseLocalNavigation(gymAdmissionBookingUrl(facilityId, date, role));
      assert.equal(url.searchParams.has("date"), false);
      assert.equal(url.searchParams.has("role"), false);
      assert.deepEqual(Object.fromEntries(url.searchParams), role === "admin_booking"
        ? { facilityId: String(facilityId) }
        : { nonmember: "1", self: "1" });
      assert.equal(url.pathname, role === "admin_booking" ? "/admin/checkout" : "/wa/booking/23");
    }
  }
});
