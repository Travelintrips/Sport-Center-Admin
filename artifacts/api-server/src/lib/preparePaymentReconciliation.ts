import { db, paymentsTable, bookingsTable, bankMutationsTable, bankReconciliationMatchesTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { hasProtectedSettlementEvidence } from "./bankMatcher";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class ReconciliationSyncError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "ReconciliationSyncError";
  }
}


/** Prepare non-final candidate evidence in the caller's transaction. */
export async function preparePaymentReconciliation(tx: Transaction, id: number) {
  const [payment] = await tx
    .select()
    .from(paymentsTable)
    .where(eq(paymentsTable.id, id))
    .for("update");
  if (!payment) {
    throw new ReconciliationSyncError("Pembayaran tidak ditemukan", 404, "PAYMENT_NOT_FOUND");
  }

  // Match the date-correction lock order: receipt before advisory lock.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(917054, ${id})`);
  const [booking] = await tx
    .select()
    .from(bookingsTable)
    .where(eq(bookingsTable.id, payment.bookingId))
    .for("update");
  if (!booking) {
    throw new ReconciliationSyncError("Booking pembayaran tidak ditemukan", 404, "BOOKING_NOT_FOUND");
  }

  if (String(payment.settlementStatus ?? "").trim().toLowerCase() === "settled") {
    throw new ReconciliationSyncError(
      "Rekonsiliasi terkunci: settlement sudah final/settled dan posting final tidak boleh diubah diam-diam.",
      423,
      "RECONCILIATION_LOCKED",
    );
  }

  // An active allocation is protected even in a draft or calculated batch.
  // The standalone resync must enforce the same boundary as a date PATCH.
  const activeAllocation = await tx.execute(sql`
    SELECT 1
    FROM sport_center.payment_settlement_items i
    WHERE i.payment_id = ${id}
      AND i.item_status = 'active'
    LIMIT 1
  `);
  if (activeAllocation.rows.length > 0) {
    throw new ReconciliationSyncError(
      "Rekonsiliasi terkunci: pembayaran sudah memiliki alokasi settlement aktif. Gunakan prosedur koreksi settlement resmi.",
      423,
      "RECONCILIATION_LOCKED",
    );
  }

  const stableKey = `SC-PAY-${payment.id}`;
  const legacyKey = `SC-${booking.orderNumber}`;
  const linkedRows = await tx
    .select()
    .from(bankMutationsTable)
    .where(eq(bankMutationsTable.matchedPaymentId, payment.id)).orderBy(bankMutationsTable.id).for("update");
  for (const linked of linkedRows) {
    const [approvedLinkedMatch] = await tx
      .select({ id: bankReconciliationMatchesTable.id })
      .from(bankReconciliationMatchesTable)
      .where(
        and(
          eq(bankReconciliationMatchesTable.mutationId, linked.id),
          eq(bankReconciliationMatchesTable.status, "approved"),
        ),
      )
      .limit(1);
    if (
      ["matched", "approved", "rejected"].includes(linked.status) ||
      linked.accountingPosted ||
      linked.journalId != null ||
      linked.approvedAt != null ||
      approvedLinkedMatch
    ) {
      throw new ReconciliationSyncError(
        "Rekonsiliasi terkunci: transaksi bank terkait sudah final/approved atau posting jurnal sudah dibuat. Posting final tidak boleh diubah diam-diam.",
        423,
        "RECONCILIATION_LOCKED",
      );
    }
  }
  const stableRows = await tx
    .select()
    .from(bankMutationsTable)
    .where(eq(bankMutationsTable.mutationKey, stableKey)).orderBy(bankMutationsTable.id).for("update");
  const legacyRows = await tx
    .select()
    .from(bankMutationsTable)
    .where(eq(bankMutationsTable.mutationKey, legacyKey)).orderBy(bankMutationsTable.id).for("update");

  const candidateRows = Array.from(
    new Map(
      [...stableRows, ...legacyRows].map((row) => [row.id, row]),
    ).values(),
  );
  if (candidateRows.length > 1) {
    throw new ReconciliationSyncError(
      "Rekonsiliasi tidak dapat disinkronkan karena ditemukan lebih dari satu mutation bank yang terkait payment ini.",
      409,
      "RECONCILIATION_AMBIGUOUS",
    );
  }

  const existing = candidateRows[0];
  if (existing) {
    if (
      existing.matchedPaymentId != null &&
      existing.matchedPaymentId !== 0 &&
      existing.matchedPaymentId !== payment.id
    ) {
      throw new ReconciliationSyncError(
        "Rekonsiliasi tidak dapat disinkronkan karena mutation bank sudah terikat ke payment lain.",
        409,
        "RECONCILIATION_AMBIGUOUS",
      );
    }
    const [approvedMatch] = await tx
      .select({ id: bankReconciliationMatchesTable.id })
      .from(bankReconciliationMatchesTable)
      .where(
        and(
          eq(bankReconciliationMatchesTable.mutationId, existing.id),
          eq(bankReconciliationMatchesTable.status, "approved"),
        ),
      )
      .limit(1);
    if (
      ["matched", "approved", "rejected"].includes(existing.status) ||
      existing.accountingPosted ||
      existing.journalId != null ||
      existing.approvedAt != null ||
      approvedMatch
    ) {
      throw new ReconciliationSyncError(
        "Rekonsiliasi terkunci: mutation bank sudah final/approved atau posting jurnal sudah dibuat. Posting final tidak boleh diubah diam-diam.",
        423,
        "RECONCILIATION_LOCKED",
      );
    }
  }

  // Evaluate the same bank/settlement links as the matcher using the original
  // locked rows; do not erase protected legacy links before testing them.
  for (const row of new Map([...linkedRows, ...candidateRows].map(row => [row.id, row])).values()) {
    const [evidence] = (await tx.execute(sql`SELECT ${hasProtectedSettlementEvidence(row)} AS protected`)).rows;
    if (evidence?.protected !== false) {
      throw new ReconciliationSyncError(
        "Rekonsiliasi terkunci: bukti bank terkait dengan settlement aktif.",
        423,
        "RECONCILIATION_LOCKED",
      );
    }
  }

  const paymentDate =
    payment.paidAt ??
    payment.confirmedAt ??
    payment.createdAt ??
    new Date();
  const transactionDate = paymentDate.toISOString().slice(0, 10);
  const amount = String(payment.amount);
  const paymentMethod = String(payment.paymentMethod ?? "Transfer Bank");
  const providerName = payment.providerName ?? payment.paymentProvider ?? null;
  const providerOrderId =
    payment.providerOrderId ??
    payment.merchantTradeNo ??
    payment.providerReference ??
    null;
  const description = `SPORT CENTER | ${booking.orderNumber} | ${booking.customerName}`;
  const normalizedDescription = description
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  let mutationId: number;
  let created = false;
  const before = existing
    ? {
        id: existing.id,
        mutationKey: existing.mutationKey,
        transactionDate: existing.transactionDate,
        amount: existing.amount,
        status: existing.status,
        matchedPaymentId: existing.matchedPaymentId,
        matchedOrderId: existing.matchedOrderId,
      }
    : null;

  if (existing) {
    mutationId = existing.id;
    // Candidate rows are disposable evidence. Rejected rows remain history,
    // while the matcher will replace active candidates after this commit.
    await tx
      .delete(bankReconciliationMatchesTable)
      .where(
        and(
          eq(bankReconciliationMatchesTable.mutationId, existing.id),
          eq(bankReconciliationMatchesTable.status, "candidate"),
        ),
      );
    const [updated] = await tx
      .update(bankMutationsTable)
      .set({
        companyId: payment.companyId,
        bankAccountId: payment.bankAccountId,
        transactionDate,
        description,
        creditAmount: amount,
        debitAmount: "0",
        amount,
        direction: "IN",
        mutationKey: stableKey,
        normalizedDescription,
        providerName,
        providerOrderId,
        uploadedProofUrl: payment.proofUrl,
        status: "unmatched",
        matchedPaymentId: payment.id,
        matchedOrderId: booking.id,
        updatedAt: new Date(),
      })
      .where(eq(bankMutationsTable.id, existing.id))
      .returning({ id: bankMutationsTable.id });
    if (!updated) {
      throw new ReconciliationSyncError(
        "Mutation bank berubah bersamaan dengan sinkronisasi. Silakan coba lagi.",
        409,
        "RECONCILIATION_CONCURRENCY_CONFLICT",
      );
    }
  } else if (linkedRows.length > 0) {
    // A real imported bank mutation is already linked to this payment.
    // Refresh its candidates below, but never rewrite the bank statement
    // row with payment-side date, amount, or description.
    mutationId = linkedRows[0]!.id;
  } else {
    const [inserted] = await tx
      .insert(bankMutationsTable)
      .values({
        companyId: payment.companyId,
        bankAccountId: payment.bankAccountId,
        transactionDate,
        description,
        creditAmount: amount,
        debitAmount: "0",
        amount,
        direction: "IN",
        mutationKey: stableKey,
        normalizedDescription,
        providerName,
        providerOrderId,
        uploadedProofUrl: payment.proofUrl,
        status: "unmatched",
        matchedPaymentId: payment.id,
        matchedOrderId: booking.id,
      })
      .returning({ id: bankMutationsTable.id });
    if (!inserted) {
      throw new ReconciliationSyncError(
        "Mutation bank tidak dapat dibuat.",
        409,
        "RECONCILIATION_MUTATION_CREATE_FAILED",
      );
    }
    mutationId = inserted.id;
    created = true;
  }

  return {
    payment,
    booking,
    mutationId,
    matchingMutationIds: [
      ...new Set([mutationId, ...linkedRows.map((row) => row.id)]),
    ],
    created,
    before,
    after: {
      mutationKey: stableKey,
      transactionDate,
      amount,
      paymentMethod,
      providerName,
      settlementStatus: payment.settlementStatus,
    },
  };
}
