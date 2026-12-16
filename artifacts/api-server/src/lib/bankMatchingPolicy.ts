/**
 * A rerun replaces only active, unevaluated candidates.
 * Rejected matches remain historical audit evidence and are never reused.
 */
export const REPLACEABLE_MATCH_STATUSES = ["candidate"] as const;

export function isReplaceableMatchOnRerun(status: string): boolean {
  return (REPLACEABLE_MATCH_STATUSES as readonly string[]).includes(status);
}
/** SC-* keys were emitted by booking/invoice confirmation, not a bank feed. */
export function isApplicationGeneratedBankMutation(mutationKey: unknown): boolean {
  return typeof mutationKey === "string" && /^SC-/i.test(mutationKey.trim());
}

export type IncomingBankOrigin = {
  direction: unknown; status: unknown; mutationKey: unknown;
  sourceClassification: unknown; canonicalKey: unknown; uatMarker: unknown;
  officialSource: unknown;
  companyId: unknown; bankAccountId: unknown;
  amount: unknown; creditAmount: unknown; debitAmount: unknown;
};

function minorUnits(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(String(value));
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0")) : null;
}

/** Incoming bank posting requires an existing classified, canonical bank statement.
 * Unknown provenance is review-only; do not mint a bank receipt from a booking.
 * Outgoing flows retain their independent refund/expense evidence controls. */
export function incomingBankOriginBlock(row: IncomingBankOrigin | null): string | null {
  if (!row) return "BANK_MUTATION_NOT_FOUND";
  if (row.direction === "OUT") return null;
  if (row.direction !== "IN") return "BANK_MUTATION_DIRECTION_INVALID";
  if (isApplicationGeneratedBankMutation(row.mutationKey)) return "APPLICATION_GENERATED_BANK_MUTATION";
  if (row.uatMarker != null && String(row.uatMarker).trim()) return "BANK_MUTATION_TEST_EVIDENCE";
  if (row.sourceClassification !== "bank_statement") return "BANK_STATEMENT_SOURCE_REQUIRED";
  if (typeof row.canonicalKey !== "string" || !row.canonicalKey.trim()) return "BANK_CANONICAL_KEY_REQUIRED";
  if (row.status === "duplicate_need_review" || row.status === "rejected") return "BANK_MUTATION_REVIEW_REQUIRED";
  if (!Number.isSafeInteger(row.companyId) || Number(row.companyId) <= 0 ||
      typeof row.bankAccountId !== "string" || !row.bankAccountId.trim()) return "BANK_MUTATION_SCOPE_REQUIRED";
  const amount = minorUnits(row.amount);
  if (amount == null || amount <= 0n || minorUnits(row.creditAmount) !== amount || minorUnits(row.debitAmount) !== 0n)
    return "BANK_MUTATION_AMOUNT_INVALID";
  if (row.officialSource !== true) return "BANK_OFFICIAL_SOURCE_NOT_VERIFIED";
  return null;
}

export type IncomingBankMatch = {
  candidateType: unknown; candidateId: unknown; status: unknown; matchScore: unknown;
  amountMatch: unknown; dateMatch: unknown; statusValidMatch: unknown;
};

/** Only an existing successful rule evaluation can authorize incoming approval.
 * Manual +100 entries without the actual rule flags are not evidence. */
export function incomingBankMatchBlock(match: IncomingBankMatch | null, expectedStatus: "candidate" | "approved"): string | null {
  if (!match || match.status !== expectedStatus ||
      !["payment", "order", "invoice", "group_payment"].includes(String(match.candidateType)) ||
      !Number.isSafeInteger(match.candidateId) || Number(match.candidateId) <= 0 ||
      !Number.isSafeInteger(match.matchScore) || Number(match.matchScore) < 80 ||
      match.amountMatch !== true || match.dateMatch !== true || match.statusValidMatch !== true) {
    return "BANK_MATCH_RULE_REQUIRED";
  }
  return null;
}

/** Incoming official receipts use the central payment/settlement owner, not
 * the legacy Sport Center bank journal whose fallback credits revenue again. */
export function legacyBankJournalAllowed(direction: string): boolean {
  return direction === "OUT";
}
