import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { paymentDateCorrectionBlocker } from "./paymentDateCorrectionPolicy";

const unallocated = { paymentId: 42, settlementStatus: "unsettled", activeAllocation: false };
const stableKey = "SC-PAY-42";
const legacyKey = "SC-QA-SYNTHETIC";

describe("payment date correction preflight", () => {
  test("stale unsettled state cannot bypass an active posted/reconciled/draft allocation", () => {
    expect(paymentDateCorrectionBlocker({ ...unallocated, activeAllocation: true })).toBe("allocated");
  });
  test("payment-level settled state blocks even without an allocation", () => {
    expect(paymentDateCorrectionBlocker({ ...unallocated, settlementStatus: " SETTLED " })).toBe("settled");
  });
  test.each(["auto_matched", "matched", "approved", "rejected"])("bank status %s blocks", (status) => {
    expect(paymentDateCorrectionBlocker({ ...unallocated, bankRows: [{ id: 1, status }] })).toBe("bank_final");
  });
  test("posting, journal link or an approved match blocks even stale unmatched status", () => {
    expect(paymentDateCorrectionBlocker({ ...unallocated, bankRows: [{ id: 1, status: "unmatched", accountingPosted: true }] })).toBe("bank_final");
    expect(paymentDateCorrectionBlocker({ ...unallocated, bankRows: [{ id: 1, journalId: "fixture-journal-9" }] })).toBe("bank_final");
    expect(paymentDateCorrectionBlocker({ ...unallocated, bankRows: [{ id: 1 }], approvedMutationIds: new Set([1]) })).toBe("bank_final");
  });
  test("two candidate keys or another payment's candidate fail closed", () => {
    const candidateKeys = [stableKey, legacyKey];
    expect(paymentDateCorrectionBlocker({ ...unallocated, candidateKeys, bankRows: [
      { id: 1, mutationKey: stableKey }, { id: 2, mutationKey: legacyKey },
    ] })).toBe("bank_ambiguous");
    expect(paymentDateCorrectionBlocker({ ...unallocated, candidateKeys, bankRows: [
      { id: 1, mutationKey: stableKey, matchedPaymentId: 99 },
    ] })).toBe("bank_ambiguous");
  });
  test("unallocated receipt and one nonfinal candidate remain eligible", () => {
    expect(paymentDateCorrectionBlocker(unallocated)).toBeNull();
    expect(paymentDateCorrectionBlocker({ ...unallocated, candidateKeys: [stableKey], bankRows: [
      { id: 1, mutationKey: stableKey, matchedPaymentId: 42, status: "unmatched" },
    ] })).toBeNull();
  });
  test("route guard occurs inside the transaction and before metadata flags or date writes", () => {
    const source = readFileSync(new URL("../routes/bookings.ts", import.meta.url), "utf8");
    const start = source.indexOf('router.patch("/bookings/:id/dates"');
    const end = source.indexOf("// POST /bookings/:id/fix-gym-people", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const route = source.slice(start, end);
    const guard = route.indexOf("const settlementState =");
    expect(guard).toBeGreaterThan(route.indexOf("db.transaction(async (tx)"));
    expect(guard).toBeLessThan(route.indexOf("sport_center.allow_posted_payment_metadata_correction"));
    expect(guard).toBeLessThan(route.indexOf(".update(bookingsTable)"));
    expect(route).toContain("if (paymentDate !== undefined && payment && !qaDateCorrection)");
    expect(route).toContain('throw new Error("PAYMENT_DATE_CORRECTION_LOCKED")');
    expect(route).toContain("res.status(423).json");
  });
});
