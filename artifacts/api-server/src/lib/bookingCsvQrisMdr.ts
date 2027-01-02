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
  let receiptMismatch = false;
  for (const payment of qris) {
    const amount = toMoney(payment.amount);
    if (amount === null) { missingAmount = true; continue; }
    gross += amount;
    // Match computeCanonicalMdrSnapshot: two-decimal precision PER receipt.
    const fee = amount <= 100000 ? 0 : Math.round(amount * 0.007 * 100) / 100;
    const net = Math.round((amount - fee) * 100) / 100;
    expectedMdr += fee;
    const storedFee = toMoney(payment.mdrAmount);
    const storedNet = toMoney(payment.netAmount);
    // Compare receipts BEFORE aggregation so opposing errors cannot cancel.
    if ((storedFee !== null && Math.abs(storedFee - fee) > 0.005) ||
        (storedNet !== null && Math.abs(storedNet - net) > 0.005)) {
      receiptMismatch = true;
    }
    if (storedFee === null) allMdrRecorded = false;
    else recordedMdr += storedFee;
    if (storedNet === null) allNetRecorded = false;
    else recordedNet += storedNet;
    if (payment.settlementStatus !== "settled") allSettled = false;
  }
  const expectedNet = Math.round((gross - expectedMdr) * 100) / 100;
  const mismatch = !missingAmount && receiptMismatch;
  return {
    count: qris.length, gross,
    expectedMdr: Math.round(expectedMdr * 100) / 100, expectedNet,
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


/**
 * Compact booking CSV presentation. "QRIS MDR" is the amount RECORDED on
 * each confirmed payment, never the theoretical fee. The original receipt
 * / booking price is preserved in the ledger; CSV Total Price alone is net
 * of recorded QRIS MDR. Missing MDR stays unknown rather than becoming zero.
 */
export function csvQrisReportColumns(
  payments: readonly CsvQrisPayment[],
  originalTotal: string | number,
): [string, number | string, number | string, number | string, number | string, string] {
  const total = toMoney(originalTotal);
  const m = csvQrisMetrics(payments);
  if (!m) return ["", "", total ?? "", "", "", ""];
  const qris = payments.filter(p => isQrisPayment(p.paymentMethod));
  const applicable = new Set<string>();
  for (const p of qris) {
    const amount = toMoney(p.amount);
    if (amount === null) continue;
    applicable.add(amount <= 100000 ? "0%" : "0.7%");
  }
  const rule = ["0%", "0.7%"].filter(rate => applicable.has(rate)).join(" / ");
  const netPrice = total === null || m.recordedMdr === null
    ? ""
    : Math.round((total - m.recordedMdr) * 100) / 100;
  return [rule, m.recordedMdr ?? "", netPrice, m.count, m.gross, m.settlement];
}

/** Aggregate the same recorded-MDR columns used by the payment-date CSV.
 * Each input is already a unique confirmed receipt. Invoice receipts use an
 * empty payment array, as in the CSV. Unknown fees are never estimated.
 */
export function summarizeBookingPaymentPeriod(
  receipts: readonly { amount: number; payments: readonly CsvQrisPayment[]; invoicePph?: number | string | null }[],
) {
  let gross = 0;
  let mdr = 0;
  let net = 0;
  let incompleteCount = 0;
  let pph = 0;
  let pphIncomplete = false;
  for (const receipt of receipts) {
    if (receipt.invoicePph !== undefined) {
      const recordedPph = toMoney(receipt.invoicePph);
      if (recordedPph === null) pphIncomplete = true;
      else pph += recordedPph;
    }
    const [, fee, price] = csvQrisReportColumns(receipt.payments, receipt.amount);
    gross += receipt.amount;
    if (typeof fee === "number") mdr += fee;
    if (typeof price === "number") net += price;
    else incompleteCount++;
  }
  return { gross: Math.round(gross * 100) / 100,
    recordedMdr: Math.round(mdr * 100) / 100,
    net: Math.round(net * 100) / 100,
    incompleteCount,
    recordedPph: pphIncomplete ? null : Math.round(pph * 100) / 100,
    beforeDeductions: pphIncomplete ? null : Math.round((gross + pph) * 100) / 100 };
}

// An uploaded proof or a legacy paid badge is not a verified settlement.
// Company invoices have one canonical receipt at invoice level, not one payment per booking.
export function isCompanyInvoicePaymentConfirmed(invoice: {
  status?: string | null;
  legacyStatus?: string | null;
  paidAt?: Date | string | null;
  netAmount?: string | number | null;
  grandTotal?: string | number | null;
  totalAmount?: string | number | null;
  paidAmount?: string | number | null;
  remainingAmount?: string | number | null;
} | null | undefined): boolean {
  if (!invoice || invoice.status !== "paid" || invoice.legacyStatus !== "paid" || !invoice.paidAt) return false;
  const due = Number(invoice.netAmount ?? invoice.grandTotal ?? invoice.totalAmount ?? 0);
  const paid = Number(invoice.paidAmount ?? 0);
  const remaining = Number(invoice.remainingAmount ?? due - paid);
  return Number.isFinite(due) && due > 0 && Number.isFinite(paid) && Number.isFinite(remaining) && paid >= due - 0.005 && remaining <= 0.005;
}

/** Actual confirmed invoice receipt, already net of PPh. Never apply QRIS MDR
 * or a second withholding deduction to this amount. */
export function confirmedCompanyInvoiceReceipt(invoice: Parameters<typeof isCompanyInvoicePaymentConfirmed>[0]): number | null {
  if (!isCompanyInvoicePaymentConfirmed(invoice) || !invoice) return null;
  return Number(invoice.paidAmount);
}
