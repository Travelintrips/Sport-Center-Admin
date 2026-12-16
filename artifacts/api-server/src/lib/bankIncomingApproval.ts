import { db, bankMutationsTable, bankReconciliationMatchesTable } from "@workspace/db";
import { and, eq, ne, sql } from "drizzle-orm";
import { incomingBankOriginBlock, incomingBankMatchBlock, type IncomingBankOrigin } from "./bankMatchingPolicy";
import { officialIncomingSourcePredicate } from "./bankOfficialSource";

// Read provenance from the database, never from approval request parameters.
// to_jsonb uses existing metadata without adding a parallel registry or schema.
export async function bankOriginBlock(mutationId: number, executor: Pick<typeof db, "execute"> = db): Promise<string | null> {
  const result = await executor.execute(sql`
    SELECT m.direction, m.status::text AS status, m.mutation_key AS "mutationKey",
      to_jsonb(m)->>'source_classification' AS "sourceClassification",
      to_jsonb(m)->>'canonical_key' AS "canonicalKey", to_jsonb(m)->>'uat_marker' AS "uatMarker",
      m.company_id AS "companyId", m.bank_account_id AS "bankAccountId",
      m.amount::text AS amount, m.credit_amount::text AS "creditAmount", m.debit_amount::text AS "debitAmount",
      ${sql.raw(officialIncomingSourcePredicate)} AS "officialSource"
    FROM sport_center.bank_mutations m WHERE m.id=${mutationId}
  `);
  return incomingBankOriginBlock((result.rows[0] as unknown as IncomingBankOrigin) ?? null);
}

export class IncomingBankApprovalError extends Error {
  constructor(public readonly code: string) { super(code); }
}

// Existing mutation/candidate rows are the claim. Lock the mutation before
// checking its canonical evidence and claiming a single rule-backed candidate.
export async function claimIncomingBankMatch(mutationId: number, selection: { matchId?: number; candidateType?: string; candidateId?: number }, approvedBy: string) {
  return db.transaction(async tx => {
    const [locked] = await tx.select().from(bankMutationsTable)
      .where(eq(bankMutationsTable.id, mutationId)).for("update").limit(1);
    if (!locked || locked.direction !== "IN") throw new IncomingBankApprovalError("BANK_MUTATION_NOT_FOUND");
    if (locked.status === "approved" || locked.accountingPosted || locked.approvedAt)
      throw new IncomingBankApprovalError("BANK_MUTATION_ALREADY_APPROVED");
    const originBlock = await bankOriginBlock(mutationId, tx);
    if (originBlock) throw new IncomingBankApprovalError(originBlock);
    // Share the existing BizPortal receipt row lock; never reserve a synthetic
    // row or overwrite central approval. Re-read after acquiring the lock so
    // a central claim that committed first takes precedence.
    const central = await tx.execute(sql`
      SELECT bm.id FROM sport_center.bank_mutations m
      JOIN public.bank_mutations bm ON bm.id::text=to_jsonb(m)->>'source_id'
        AND bm.canonical_key=to_jsonb(m)->>'canonical_key'
      WHERE m.id=${mutationId} AND ${sql.raw(officialIncomingSourcePredicate)}
      FOR UPDATE OF bm
    `);
    if (central.rows.length !== 1 || await bankOriginBlock(mutationId, tx))
      throw new IncomingBankApprovalError("BANK_OFFICIAL_SOURCE_NOT_VERIFIED");
    const approved = await tx.select({ id: bankReconciliationMatchesTable.id }).from(bankReconciliationMatchesTable)
      .where(and(eq(bankReconciliationMatchesTable.mutationId, mutationId), eq(bankReconciliationMatchesTable.status, "approved"))).limit(1);
    if (approved.length) throw new IncomingBankApprovalError("BANK_MUTATION_ALREADY_APPROVED");
    if (!selection.matchId && (!selection.candidateType || !Number.isSafeInteger(selection.candidateId)))
      throw new IncomingBankApprovalError("BANK_MATCH_RULE_REQUIRED");
    const matches = await tx.select().from(bankReconciliationMatchesTable)
      .where(and(eq(bankReconciliationMatchesTable.mutationId, mutationId), eq(bankReconciliationMatchesTable.status, "candidate"),
        selection.matchId ? eq(bankReconciliationMatchesTable.id, selection.matchId) : and(
          eq(bankReconciliationMatchesTable.candidateType, selection.candidateType as any),
          eq(bankReconciliationMatchesTable.candidateId, selection.candidateId as number))))
      .for("update").limit(2);
    if (matches.length !== 1 || incomingBankMatchBlock(matches[0] ?? null, "candidate"))
      throw new IncomingBankApprovalError("BANK_MATCH_RULE_REQUIRED");
    const selected = matches[0];
    await tx.update(bankReconciliationMatchesTable).set({ status: "rejected" })
      .where(and(eq(bankReconciliationMatchesTable.mutationId, mutationId), eq(bankReconciliationMatchesTable.status, "candidate"), ne(bankReconciliationMatchesTable.id, selected.id)));
    await tx.update(bankReconciliationMatchesTable).set({ status: "approved" }).where(eq(bankReconciliationMatchesTable.id, selected.id));
    await tx.update(bankMutationsTable).set({ status: "approved", approvedBy, approvedAt: new Date(), updatedAt: new Date(),
      matchedPaymentId: selected.candidateType === "payment" ? selected.candidateId : null,
      matchedOrderId: selected.candidateType === "order" || selected.candidateType === "group_payment" ? selected.candidateId : null,
    }).where(eq(bankMutationsTable.id, mutationId));
    return selected;
  });
}

// Approved incoming receipts must be corrected through an explicit accounting
// reversal/reconciliation, not recycled by a generic status change.
export function bankMutationResetAllowed(mutationId: number) {
  return and(eq(bankMutationsTable.id, mutationId), sql`(${bankMutationsTable.direction} <> 'IN' OR
    (${bankMutationsTable.status} <> 'approved' AND ${bankMutationsTable.accountingPosted} = false AND ${bankMutationsTable.approvedAt} IS NULL))`);
}
