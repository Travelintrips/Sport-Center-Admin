/**
 * Read-only booking-table presentation. Never treats a calculated MDR
 * as a verified bank settlement or changes the charged booking price.
 */
export type TableQrisPayment = {
  status?: string | null;
  paymentMethod?: string | null;
  amount?: number | string | null;
  mdrAmount?: number | string | null;
};

const money = (input: unknown): number | null => {
  if (input == null || input === "") return null;
  const number = Number(input);
  return Number.isFinite(number) && number >= 0 ? number : null;
};
const rounded = (value: number): number => Math.round(value * 100) / 100;

export function bookingTableQrisMdr(
  payments: readonly TableQrisPayment[],
  originalPrice: number,
) {
  const qris = payments.filter(payment =>
    payment.status === "confirmed" && /qris/i.test(String(payment.paymentMethod ?? "")),
  );
  if (!qris.length || !Number.isFinite(originalPrice) || originalPrice < 0) return null;

  let expectedMdr = 0;
  let recordedMdr = 0;
  let hasMissingSnapshot = false;
  let hasMismatch = false;
  const rules = new Set<string>();
  for (const payment of qris) {
    const amount = money(payment.amount);
    if (amount === null) return null; // Do not fabricate a fee without gross amount.
    const expected = amount <= 100000 ? 0 : rounded(amount * 0.007);
    expectedMdr += expected;
    rules.add(amount <= 100000 ? "0%" : "0,7%");
    const recorded = money(payment.mdrAmount);
    if (recorded === null) {
      hasMissingSnapshot = true;
    } else {
      recordedMdr += recorded;
      if (Math.abs(recorded - expected) > 0.005) hasMismatch = true;
    }
  }

  expectedMdr = rounded(expectedMdr);
  recordedMdr = rounded(recordedMdr);
  const estimated = hasMissingSnapshot;
  // Use recorded fees when complete. Otherwise show a clearly labelled
  // estimate, without implying bank reconciliation or modifying the ledger.
  const fee = estimated ? expectedMdr : recordedMdr;
  return {
    rule: ["0%", "0,7%"].filter(rule => rules.has(rule)).join(" / "),
    fee,
    net: rounded(originalPrice - fee),
    estimated,
    mismatch: hasMismatch,
  };
}
