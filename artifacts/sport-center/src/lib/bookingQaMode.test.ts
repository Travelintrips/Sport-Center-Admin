import test from "node:test";
import assert from "node:assert/strict";
import { isRestrictedBookingQa } from "./bookingQaMode.ts";

const qa = "https://dev.cstlogistic.co.id:8443";
test("only the explicitly enabled isolated DEV origin enters booking QA mode", () => {
  assert.equal(isRestrictedBookingQa("true", qa), true);
});
for (const origin of [undefined, "https://sc.travelintrips.co.id", "https://dev.cstlogistic.co.id", "http://dev.cstlogistic.co.id:8443", "https://dev.cstlogistic.co.id:8443.evil.invalid"]) {
  test("QA flag does not disable integrations at " + String(origin), () => {
    assert.equal(isRestrictedBookingQa("true", origin), false);
  });
}
for (const flag of [undefined, false, true, "false", "TRUE", "1", ""]) {
  test("QA mode requires the explicit string flag: " + String(flag), () => {
    assert.equal(isRestrictedBookingQa(flag, qa), false);
  });
}
