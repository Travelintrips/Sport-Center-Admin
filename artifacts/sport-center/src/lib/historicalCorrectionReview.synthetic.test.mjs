import test from "node:test";
import assert from "node:assert/strict";
import {readHistoricalCorrectionPreview} from "./historicalCorrectionReviewClient.ts";
import {toCorrectionReviewDisplay} from "./correctionReviewPreview.ts";

const origin = "https://sport-center.invalid";
const fixture = () => ({
  purpose: "sc-bayu-80-historical-projection-finance-review-candidate-v1",
  version: "v10-candidate",
  status: "PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY",
  decision: "NO_GO", readOnly: true, executionAllowed: false,
  decisionRecordingEnabled: false, ownerOtpIssuanceEnabled: false,
  financeDecisionVerified: false, postingDateApprovedForExecution: false,
  freshVersionedReviewRequired: true, candidateDigest: "a".repeat(64),
  draft: {synthetic: true},
  requiredDecisions: [
    "DUPLICATE_NO_BANK_OUTFLOW",
    "TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD",
    "AUTHORIZED_MIRROR_REVIEW_FINALIZATION",
    "REPORT_PAIR_RECONCILIATION",
    "DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL",
  ],
});

const signal = () => new AbortController().signal;
const headers = () => ({"X-Synthetic-Only": "mock"});
const rejectTransport = () => { throw new Error("synthetic failure"); };
const json = data => new Response(JSON.stringify(data), {status: 200});
const read = (transport, config = {}) => readHistoricalCorrectionPreview(
  config.memberId ?? 80, origin, config.apiBase ?? "/api",
  config.headers ?? headers, config.signal ?? signal(), transport,
);

test("valid synthetic packet: review-only; explicit GET without redirects or cache", async () => {
  let calls = 0;
  const data = await read(async (url, options) => {
    calls++;
    assert.equal(url.origin, origin);
    assert.equal(options.method, "GET");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.body, undefined);
    return json(fixture());
  });
  assert.equal(calls, 1);
  const display = toCorrectionReviewDisplay(data);
  assert.equal(display.state, "review-only");
  assert.equal(display.requirements.length, 5);
});

for (const status of [401, 403, 404, 503]) {
  test("HTTP " + status + " never shows ready", async () => {
    const result = await read(async () => new Response("synthetic error", {status}));
    assert.equal(toCorrectionReviewDisplay(result).state, "unavailable");
  });
}

test("different origin: no network or session-header callback", async () => {
  let calls = 0;
  const result = await read(async () => { calls++; return json(fixture()); }, {
    apiBase: "https://other.invalid/api",
    headers: () => { calls++; return {}; },
  });
  assert.equal(calls, 0);
  assert.equal(result, null);
});

test("non-target member: no network or session-header callback", async () => {
  let calls = 0;
  const result = await read(async () => { calls++; return json(fixture()); }, {
    memberId: 81, headers: () => { calls++; return {}; },
  });
  assert.equal(calls, 0);
  assert.equal(result, null);
});

test("transport failure becomes unavailable", async () => {
  assert.equal(await read(rejectTransport), null);
});

test("invalid JSON becomes unavailable", async () => {
  assert.equal(await read(async () => new Response("invalid JSON")), null);
});

test("request cancelled before starting", async () => {
  const c = new AbortController(); c.abort();
  let calls = 0;
  assert.equal(await read(async () => {calls++; return json(fixture());}, {signal: c.signal}), null);
  assert.equal(calls, 0);
});

test("late response after cancellation cannot display a candidate", async () => {
  const c = new AbortController();
  assert.equal(await read(async () => { c.abort(); return json(fixture()); }, {signal: c.signal}), null);
});

test("execution flag remains denied", async () => {
  const data = await read(async () => json({...fixture(), executionAllowed: true}));
  assert.equal(toCorrectionReviewDisplay(data).state, "held");
});

test("missing decision stays held", async () => {
  const data = await read(async () => json({...fixture(), requiredDecisions: []}));
  assert.equal(toCorrectionReviewDisplay(data).state, "held");
});

test("synthetic payload details never enter display model", () => {
  const packet = fixture();
  packet.draft = {sensitiveSyntheticMarker:"NOT_FOR_DISPLAY"};
  assert.equal(JSON.stringify(toCorrectionReviewDisplay(packet)).includes("NOT_FOR_DISPLAY"), false);
});
