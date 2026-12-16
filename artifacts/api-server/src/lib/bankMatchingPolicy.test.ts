import { describe, expect, it } from "@jest/globals";
import { isReplaceableMatchOnRerun, incomingBankOriginBlock, incomingBankMatchBlock, isApplicationGeneratedBankMutation, legacyBankJournalAllowed } from "./bankMatchingPolicy.js";

describe("bank matching rerun policy", () => {
  it("replaces only active candidates", () => {
    expect(isReplaceableMatchOnRerun("candidate")).toBe(true);
    expect(isReplaceableMatchOnRerun("rejected")).toBe(false);
    expect(isReplaceableMatchOnRerun("approved")).toBe(false);
  });
});
const genuine = {
  direction: "IN", status: "auto_matched", mutationKey: "20261201_300000_IN",
  sourceClassification: "bank_statement", canonicalKey: "test-bank-authoritative-reference",
  uatMarker: null, officialSource: true, companyId: 1, bankAccountId: "test-bank-account",
  amount: "300000.00", creditAmount: "300000.00", debitAmount: "0.00",
};
const matched = { candidateType: "payment", candidateId: 51, status: "candidate", matchScore: 100,
  amountMatch: true, dateMatch: true, statusValidMatch: true };

describe("existing bank income provenance and matching guard", () => {
  it("accepts a classified canonical inbound bank statement", () => expect(incomingBankOriginBlock(genuine)).toBeNull());
  it.each(["SC-MBP-51", "SC-INV-7", "SC-ORDER-3", " sc-mbp-5 "])("rejects generated key %s", (mutationKey) => {
    expect(isApplicationGeneratedBankMutation(mutationKey)).toBe(true);
    expect(incomingBankOriginBlock({ ...genuine, mutationKey })).toBe("APPLICATION_GENERATED_BANK_MUTATION");
  });
  it.each([null, "internal_projection", "synthetic", "unverified"])("holds missing/unproven source %s", sourceClassification => expect(incomingBankOriginBlock({ ...genuine, sourceClassification })).toBe("BANK_STATEMENT_SOURCE_REQUIRED"));
  it("rejects missing case scope and canonical identity", () => {
    expect(incomingBankOriginBlock({ ...genuine, canonicalKey: null })).toBe("BANK_CANONICAL_KEY_REQUIRED");
    expect(incomingBankOriginBlock({ ...genuine, companyId: null })).toBe("BANK_MUTATION_SCOPE_REQUIRED");
    expect(incomingBankOriginBlock({ ...genuine, bankAccountId: "" })).toBe("BANK_MUTATION_SCOPE_REQUIRED");
  });
  it("rejects test evidence, unresolved duplicate and inconsistent credit", () => {
    expect(incomingBankOriginBlock({ ...genuine, uatMarker: "fixture" })).toBe("BANK_MUTATION_TEST_EVIDENCE");
    expect(incomingBankOriginBlock({ ...genuine, status: "duplicate_need_review" })).toBe("BANK_MUTATION_REVIEW_REQUIRED");
    expect(incomingBankOriginBlock({ ...genuine, status: "rejected" })).toBe("BANK_MUTATION_REVIEW_REQUIRED");
    expect(incomingBankOriginBlock({ ...genuine, creditAmount: "299999.99" })).toBe("BANK_MUTATION_AMOUNT_INVALID");
    expect(incomingBankOriginBlock({ ...genuine, debitAmount: "1.00" })).toBe("BANK_MUTATION_AMOUNT_INVALID");
  });
  it("requires the authoritative scoped central statement, not a self-declared label", () =>
    expect(incomingBankOriginBlock({ ...genuine, officialSource: false })).toBe("BANK_OFFICIAL_SOURCE_NOT_VERIFIED"));
  it("does not replace independent outflow controls", () => expect(incomingBankOriginBlock({ ...genuine, direction: "OUT", sourceClassification: null })).toBeNull());
  it("requires a rule-qualified candidate and preserves verified group allocation", () => {
    expect(incomingBankMatchBlock(matched, "candidate")).toBeNull();
    expect(incomingBankMatchBlock({ ...matched, candidateType: "group_payment" }, "candidate")).toBeNull();
    expect(incomingBankMatchBlock({ ...matched, status: "approved" }, "approved")).toBeNull();
  });
  it("refuses hand-written manual scores, low confidence, failed flags and mismatched states", () => {
    for (const candidate of [{ ...matched, statusValidMatch: false }, { ...matched, matchScore: 50 }, { ...matched, dateMatch: false }, { ...matched, amountMatch: false }, { ...matched, status: "rejected" }, { ...matched, candidateType: "expense" }]) {
      expect(incomingBankMatchBlock(candidate, "candidate")).toBe("BANK_MATCH_RULE_REQUIRED");
    }
  });
});


import { requiresIncomingBankEvidence } from "./bankPostingEvidence.js";
it("uses the bank gate for direct QRIS and transfer; preserves existing independent payment paths", () => {
  expect(requiresIncomingBankEvidence("Transfer Bank", "unknown")).toBe(true);
  expect(requiresIncomingBankEvidence("QRIS", "mandiri_direct")).toBe(true);
  expect(requiresIncomingBankEvidence("Cash", "unknown")).toBe(false);
  expect(requiresIncomingBankEvidence("QRIS", "paylabs")).toBe(false);
});

it("never creates a legacy income journal for central reconciliation; preserves outgoing flows", () => {
  expect(legacyBankJournalAllowed("IN")).toBe(false);
  expect(legacyBankJournalAllowed("OUT")).toBe(true);
  expect(legacyBankJournalAllowed("unknown")).toBe(false);
});
