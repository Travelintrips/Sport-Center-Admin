import type pg from "pg";
import { incomingBankOriginBlock, incomingBankMatchBlock } from "./bankMatchingPolicy";
import { officialIncomingSourcePredicate } from "./bankOfficialSource";

/** Cash and the existing Paylabs gateway/settlement contract are independent.
 * All other non-cash payments require actual bank evidence before new posting. */
export function requiresIncomingBankEvidence(method: string, provider: string): boolean {
  const cash = /cash|tunai/i.test(method);
  return !(cash && ["", "unknown", "manual"].includes(provider)) && provider !== "paylabs";
}

/** Use the existing canonical mutation and approved rule; never a synthesized
 * clearing/settlement expectation. Ambiguous or unallocated receipts are held. */
export async function assertIncomingBankPostingEvidence(
  client: Pick<pg.PoolClient, "query">,
  input: { paymentId: number; bookingId: number; companyId: number; bankAccountId: string | null },
): Promise<void> {
  if (!Number.isSafeInteger(input.paymentId) || input.paymentId <= 0 || !input.bankAccountId)
    throw new Error("BANK_POSTING_EVIDENCE_REQUIRED");
  const result = await client.query(
    `SELECT m.direction, m.status::text AS "originStatus", m.mutation_key AS "mutationKey",
      to_jsonb(m)->>'source_classification' AS "sourceClassification",
      to_jsonb(m)->>'canonical_key' AS "canonicalKey", to_jsonb(m)->>'uat_marker' AS "uatMarker",
      m.company_id AS "companyId", m.bank_account_id AS "bankAccountId",
      m.amount::text AS amount, m.credit_amount::text AS "creditAmount", m.debit_amount::text AS "debitAmount",
      ${officialIncomingSourcePredicate} AS "officialSource",
      r.candidate_type::text AS "candidateType", r.candidate_id AS "candidateId", r.status::text AS status,
      r.match_score AS "matchScore", r.amount_match AS "amountMatch", r.date_match AS "dateMatch",
      r.status_valid_match AS "statusValidMatch"
      FROM sport_center.sport_payments p
      JOIN sport_center.bank_mutations m ON m.company_id=$3 AND m.bank_account_id=$4
      JOIN sport_center.bank_reconciliation_matches r ON r.mutation_id=m.id AND r.status='approved'
      JOIN public.bank_mutations central ON central.id::text=to_jsonb(m)->>'source_id'
        AND central.canonical_key=to_jsonb(m)->>'canonical_key'
        AND NOT COALESCE(central.accounting_posted,false)
        AND central.linked_transaction_id IS NULL AND central.journal_entry_id IS NULL
        AND central.suspected_duplicate IS FALSE
      WHERE p.id=$1 AND p.booking_id=$2 AND p.status='confirmed'
        AND m.direction='IN' AND m.status='approved' AND m.approved_at IS NOT NULL
        AND (m.amount=p.amount OR
          (p.net_amount>0 AND p.mdr_amount>=0 AND p.net_amount+p.mdr_amount=p.amount AND m.amount=p.net_amount))
        AND (SELECT count(*) FROM sport_center.bank_reconciliation_matches a WHERE a.mutation_id=m.id AND a.status='approved')=1
        AND (
          (r.candidate_type='payment' AND r.candidate_id=p.id AND m.matched_payment_id=p.id)
          OR (r.candidate_type='order' AND r.candidate_id=p.booking_id AND m.matched_order_id=p.booking_id
            AND (SELECT count(*) FROM sport_center.sport_payments q WHERE q.booking_id=p.booking_id AND q.status<>'rejected')=1)
          OR (r.candidate_type='group_payment' AND m.matched_order_id=r.candidate_id
            AND EXISTS (SELECT 1 FROM sport_center.sport_payment_allocations a WHERE a.payment_id=p.id AND a.booking_id=r.candidate_id)
            AND (SELECT count(*) FROM sport_center.sport_payment_allocations a WHERE a.payment_id=p.id)>1
            AND (SELECT sum(a.amount) FROM sport_center.sport_payment_allocations a WHERE a.payment_id=p.id)=p.amount
            AND NOT EXISTS (SELECT 1 FROM sport_center.sport_payment_allocations a WHERE a.payment_id=p.id AND a.amount<=0)
            AND NOT EXISTS (
              SELECT 1 FROM sport_center.sport_payment_allocations a
              JOIN sport_center.sport_payment_allocations b ON a.booking_id=b.booking_id AND b.payment_id<>p.id
              JOIN sport_center.sport_payments q ON q.id=b.payment_id AND q.status<>'rejected'
              WHERE a.payment_id=p.id))
        )
      FOR SHARE OF m,r FOR UPDATE OF central`,
    [input.paymentId, input.bookingId, input.companyId, input.bankAccountId],
  );
  // Multiple candidate receipts are ambiguous even if each individually looks valid.
  if (result.rows.length !== 1) throw new Error("BANK_POSTING_EVIDENCE_REQUIRED");
  const row = result.rows[0];
  if (incomingBankOriginBlock({ ...row, status: row.originStatus }) ||
      incomingBankMatchBlock(row, "approved")) throw new Error("BANK_POSTING_EVIDENCE_REQUIRED");
}
