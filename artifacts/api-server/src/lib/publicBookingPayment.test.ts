import { describe, expect, it } from "@jest/globals";
import { resolvePublicBookingPayment } from "./publicBookingPayment";

describe("canonical public receipt display", () => {
  it("shows the confirmed replacement after an earlier rejected receipt", () => {
    const old = { id: 875, status: "rejected", amount: "30000.00" };
    const replacement = { id: 876, status: "confirmed", amount: "30000.00" };
    const result = resolvePublicBookingPayment([old, replacement], "30000.00");
    expect(result).toMatchObject({ status: "confirmed", fullyPaid: true, confirmedAmount: 30000, remainingAmount: 0, confirmedReceiptCount: 1 });
    expect(result.representative?.id).toBe(876);
  });
  it("does not replace settled money with a later rejected or pending attempt", () => {
    const result = resolvePublicBookingPayment([
      { id: 1, status: "confirmed", amount: 30000 },
      { id: 2, status: "rejected", amount: 30000 },
      { id: 3, status: "pending", amount: 30000 },
    ], 30000);
    expect(result.status).toBe("confirmed");
    expect(result.representative?.id).toBe(1);
    expect(result.confirmedAmount).toBe(30000);
  });
  it("keeps a confirmed DP partial until a distinct confirmed balance is received", () => {
    const dp = { id: 1, status: "confirmed", amount: "10000.00" };
    expect(resolvePublicBookingPayment([dp, { id: 2, status: "pending", amount: 20000 }], 30000))
      .toMatchObject({ status: "partially_paid", fullyPaid: false, confirmedAmount: 10000, remainingAmount: 20000 });
    expect(resolvePublicBookingPayment([dp, { id: 2, status: "confirmed", amount: 20000 }], 30000))
      .toMatchObject({ status: "confirmed", confirmedAmount: 30000, confirmedReceiptCount: 2 });
  });
  it("counts each receipt once and fails closed on conflicting projections", () => {
    const dp = { id: 1, status: "confirmed", amount: "15000" };
    expect(resolvePublicBookingPayment([dp, { ...dp }], 30000))
      .toMatchObject({ status: "partially_paid", confirmedAmount: 15000, confirmedReceiptCount: 1 });
    expect(() => resolvePublicBookingPayment([dp, { ...dp, status: "rejected" }], 30000)).toThrow("Conflicting");
  });
  it("adds group and receipt decimals in integer cents without floating-point drift", () => {
    expect(resolvePublicBookingPayment([
      { id: 1, status: "confirmed", amount: "0.10" },
      { id: 2, status: "confirmed", amount: "0.20" },
    ], [0.1, 0.2])).toMatchObject({ status: "confirmed", confirmedAmount: 0.3, remainingAmount: 0 });
  });
  it("never treats pending, rejected, refunded or invalid amounts as settled", () => {
    const result = resolvePublicBookingPayment([
      { id: 1, status: "pending", amount: 30000 },
      { id: 2, status: "rejected", amount: 30000 },
      { id: 3, status: "refunded", amount: 30000 },
      { id: 4, status: "confirmed", amount: "-30000" },
    ], 30000);
    expect(result.fullyPaid).toBe(false);
    expect(result.confirmedAmount).toBe(0);
    expect(result.remainingAmount).toBe(30000);
    expect(result.status).toBe("pending");
    expect(resolvePublicBookingPayment([{ id: 5, status: "confirmed", amount: 0 }], 30000).status).toBe("review_required");
  });
});
