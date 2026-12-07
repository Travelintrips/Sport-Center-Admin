/**
 * Read-only QRIS reconciliation presentation for booking CSV.
 * Rates are a merchant-specific comparison rule (UKE/UME/UBE with <=100k
 * exempt), never a rewrite of the recorded MDR or bank settlement.
 */
export type CsvQrisPayment = {
  amount: string | number;
  paymentMethod?: string | null;
  mdrRate?: string | number | null;
  mdrAmount?: string | number | null;
  netAmount?: string | number | null;
  settlementStatus?: string | null;
};

const toMoney = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export function isQrisPayment(method: unknown): boolean {
  return /qris/i.test(String(method ?? ""));
}

export function csvQrisMetrics(payments: readonly CsvQrisPayment[]) {
  const qris = payments.filter(p => isQrisPayment(p.paymentMethod));
  if (!qris.length) return null;
  let gross = 0;
  let expectedMdr = 0;
  let recordedMdr = 0;
  let recordedNet = 0;
  let allMdrRecorded = true;
  let allNetRecorded = true;
  let missingAmount = false;
  let allSettled = true;
  for (const payment of qris) {
    const amount = toMoney(payment.amount);
    if (amount === null) { missingAmount = true; continue; }
    gross += amount;
    expectedMdr += amount <= 100000 ? 0 : Math.round(amount * 0.007);
    const storedFee = toMoney(payment.mdrAmount);
    const storedNet = toMoney(payment.netAmount);
    if (storedFee === null) allMdrRecorded = false;
    else recordedMdr += storedFee;
    if (storedNet === null) allNetRecorded = false;
    else recordedNet += storedNet;
    if (payment.settlementStatus !== "settled") allSettled = false;
  }
  const expectedNet = gross - expectedMdr;
  const mismatch = !missingAmount && (
    (allMdrRecorded && Math.abs(recordedMdr - expectedMdr) > 0.005) ||
    (allNetRecorded && Math.abs(recordedNet - expectedNet) > 0.005)
  );
  return {
    count: qris.length, gross, expectedMdr, expectedNet,
    recordedMdr: allMdrRecorded ? recordedMdr : null,
    recordedNet: allNetRecorded ? recordedNet : null,
    settlement: allSettled ? "settled" : "not_all_settled",
    check: missingAmount ? "CHECK_AMOUNT" : mismatch ? "MISMATCH" :
      (!allMdrRecorded || !allNetRecorded) ? "SNAPSHOT_MISSING" : "MATCH",
  };
}

/** Never claim that a theoretical net amount is a bank-verified settlement. */
export function csvQrisColumns(payments: readonly CsvQrisPayment[]): Array<string | number> {
  const m = csvQrisMetrics(payments);
  if (!m) return ["", "", "", "", "", "", "", "", ""];
  return [
    m.count, m.gross, "0% <=100000; 0.7% >100000",
    m.expectedMdr, m.expectedNet,
    m.recordedMdr ?? "", m.recordedNet ?? "",
    m.settlement, m.check,
  ];
}
