import test from "node:test";
import assert from "node:assert/strict";
import {isSharedDevHistoricalCorrectionReviewOrigin} from "./historicalCorrectionPreviewVisibility.ts";

test("exact existing CST-DEV origin", () => {
  assert.equal(isSharedDevHistoricalCorrectionReviewOrigin("https://dev.cstlogistic.co.id:8443"), true);
});

for (const [name, origin] of [
  ["production origin", "https://sc.travelintrips.co.id"],
  ["different port", "https://dev.cstlogistic.co.id:443"],
  ["insecure scheme", "http://dev.cstlogistic.co.id:8443"],
  ["unrelated DEV origin", "https://dev-other.invalid:8443"],
  ["similar hostname", "https://dev.cstlogistic.co.id.other.invalid:8443"],
  ["local origin cannot substitute for shared DEV", "http://localhost:8443"],
  ["missing origin", undefined],
]) {
  test(name + " is denied", () => {
    assert.equal(isSharedDevHistoricalCorrectionReviewOrigin(origin), false);
  });
}
