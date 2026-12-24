// Administrative date edits must never silently move final settlement evidence.
// This policy is deliberately more conservative than candidate-only resync:
// an active allocation to a draft batch also requires an explicit workflow.
export type PaymentDateCorrectionBlocker = "settled" | "allocated" | "bank_final" | "bank_ambiguous";

export type DateCorrectionBankEvidence = {
  id: number;
  mutationKey?: string | null;
  matchedPaymentId?: number | null;
  status?: string | null;
  accountingPosted?: boolean | null;
  journalId?: string | null;
};

export function paymentDateCorrectionBlocker(input: {
  paymentId: number;
  settlementStatus?: string | null;
  activeAllocation: boolean;
  bankRows?: readonly DateCorrectionBankEvidence[];
  approvedMutationIds?: ReadonlySet<number>;
  candidateKeys?: readonly string[];
}): PaymentDateCorrectionBlocker | null {
  if (String(input.settlementStatus ?? "").trim().toLowerCase() === "settled") return "settled";
  if (input.activeAllocation) return "allocated";

  const rows = [...new Map((input.bankRows ?? []).map((row) => [row.id, row])).values()];
  const candidates = rows.filter((row) => row.mutationKey != null && input.candidateKeys?.includes(row.mutationKey));
  if (candidates.length > 1 || candidates.some((row) =>
    row.matchedPaymentId != null && row.matchedPaymentId !== 0 && row.matchedPaymentId !== input.paymentId
  )) return "bank_ambiguous";

  if (rows.some((row) =>
    ["auto_matched", "matched", "approved", "rejected"].includes(String(row.status ?? "").trim().toLowerCase()) ||
    row.accountingPosted || row.journalId != null || input.approvedMutationIds?.has(row.id)
  )) return "bank_final";
  return null;
}
