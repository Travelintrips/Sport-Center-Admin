type Receipt = { id: number; status: string; amount: string | number; confirmedAt?: Date | string | null; proofUrl?: string | null };
function cents(raw: string | number): bigint {
  const value = String(raw).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return 0n;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
}

/** Aggregate genuine confirmed receipts once; never count allocation projections twice. */
export function resolvePublicBookingPayment<T extends Receipt>(receipts: T[], amountDue: string | number | Array<string | number>) {
  const unique = new Map<number, T>();
  for (const receipt of receipts) {
    if (!Number.isSafeInteger(receipt.id)) continue;
    const previous = unique.get(receipt.id);
    if (previous && (previous.status !== receipt.status || String(previous.amount) !== String(receipt.amount))) {
      throw new Error("Conflicting canonical payment receipt");
    }
    unique.set(receipt.id, receipt);
  }
  const ordered = [...unique.values()].sort((a, b) => b.id - a.id);
  const confirmed = ordered.filter(receipt => receipt.status === "confirmed" && cents(receipt.amount) > 0n);
  const confirmedCents = confirmed.reduce((sum, receipt) => sum + cents(receipt.amount), 0n);
  const dueCents = (Array.isArray(amountDue) ? amountDue : [amountDue]).reduce<bigint>((sum, value) => sum + cents(value), 0n);
  const fullyPaid = dueCents > 0n && confirmedCents >= dueCents;
  const representative = confirmed[0] ?? ordered.find(receipt => ["pending", "waiting_confirmation", "processing"].includes(receipt.status)) ?? ordered[0] ?? null;
  const status = fullyPaid ? "confirmed" : confirmedCents > 0n ? "partially_paid"
    : representative?.status === "confirmed" ? "review_required" : representative?.status ?? null;
  return {
    representative, status, fullyPaid,
    confirmedAmount: Number(confirmedCents) / 100,
    remainingAmount: Number(dueCents > confirmedCents ? dueCents - confirmedCents : 0n) / 100,
    confirmedReceiptCount: confirmed.length,
  };
}
