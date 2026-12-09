import type pg from "pg";

export class RefundAccountingError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, message: string, status = 409) {
    super(message);
    this.name = "RefundAccountingError";
    this.code = code;
    this.status = status;
  }
}

export type VerifiedBookingRefundInput = {
  requestId: number;
  bookingIds: number[];
  paymentIds: number[];
  expectedAmount: string;
  bankMutationId: number;
  actorUserId: number;
  actorName: string;
  reason: string;
  transferReference: string;
  proofUrl: string;
  refundedAt: string;
};

export type VerifiedBookingRefundResult = {
  refundId: number;
  refundNumber: string;
  entryIds: number[];
  bankJournalId: string;
  amount: string;
  alreadyCompleted: boolean;
};

type Row = Record<string, any>;
type Line = { accountId: number; code: string; name: string; debit: bigint; credit: bigint };

function fail(code: string, message: string, status = 409): never {
  throw new RefundAccountingError(code, message, status);
}

/** NUMERIC money stays exact across HTTP, PostgreSQL and the journal checks. */
export function refundMinorUnits(value: unknown): bigint {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) {
    fail("REFUND_AMOUNT_INVALID", "Nominal refund harus berupa angka desimal dengan maksimal dua digit pecahan.", 400);
  }
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = (negative ? text.slice(1) : text).split(".");
  const result = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -result : result;
}

export function refundMoney(value: bigint): string {
  const magnitude = value < 0n ? -value : value;
  return (value < 0n ? "-" : "") + String(magnitude / 100n) + "." +
    String(magnitude % 100n).padStart(2, "0");
}

export function normalizeRefundReference(value: string): string {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

function ids(values: number[], label: string): number[] {
  if (!Array.isArray(values) || values.length === 0 ||
      values.some((value) => !Number.isSafeInteger(value) || value <= 0)) {
    fail("REFUND_SCOPE_INVALID", label + " tidak valid.", 400);
  }
  const result = [...new Set(values)].sort((a, b) => a - b);
  if (result.length !== values.length) fail("REFUND_SCOPE_INVALID", label + " berulang.", 400);
  return result;
}

function sameIds(actual: unknown, expected: number[]): boolean {
  return Array.isArray(actual) && actual.length === expected.length &&
    [...actual].map(Number).sort((a, b) => a - b).every((id, index) => id === expected[index]);
}

function wibDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

function assertBalanced(lines: Line[], expected: bigint, code: string): void {
  const debit = lines.reduce((sum, line) => sum + line.debit, 0n);
  const credit = lines.reduce((sum, line) => sum + line.credit, 0n);
  if (lines.length < 2 || debit !== expected || credit !== expected ||
      lines.some((line) => line.debit < 0n || line.credit < 0n ||
        (line.debit > 0n && line.credit > 0n) || (line.debit === 0n && line.credit === 0n))) {
    fail(code, "Jurnal tidak seimbang atau nominalnya berbeda dari pembayaran asli.");
  }
}

/**
 * The caller owns BEGIN/COMMIT, authentication, the shared booking/device lock,
 * the request row and ordered booking/payment row locks. No global pool/db
 * helper is used: a failed journal, audit or booking update rolls back all rows.
 */
export async function postVerifiedBookingRefund(
  client: pg.PoolClient,
  input: VerifiedBookingRefundInput,
): Promise<VerifiedBookingRefundResult> {
  // SAVEPOINT deliberately fails outside an explicit transaction.
  await client.query("SAVEPOINT verified_booking_refund_accounting");
  const bookingIds = ids(input.bookingIds, "Booking");
  const paymentIds = ids(input.paymentIds, "Pembayaran");
  for (const value of [input.requestId, input.bankMutationId, input.actorUserId]) {
    if (!Number.isSafeInteger(value) || value <= 0) fail("REFUND_INPUT_INVALID", "Identitas refund tidak valid.", 400);
  }
  const amount = refundMinorUnits(input.expectedAmount);
  if (amount <= 0n) fail("REFUND_AMOUNT_INVALID", "Nominal refund harus lebih dari nol.", 400);
  const reference = normalizeRefundReference(input.transferReference ?? "");
  const proofUrl = String(input.proofUrl ?? "").trim();
  const reason = String(input.reason ?? "").trim();
  const occurredAt = new Date(input.refundedAt);
  if (!reference || reference.length > 200 || !reason || reason.length > 2000 ||
      !input.actorName?.trim() || !/^(https:\/\/|\/api\/)/i.test(proofUrl) || proofUrl.length > 2048 ||
      !/(Z|[+-]\d{2}:\d{2})$/i.test(input.refundedAt) || !Number.isFinite(occurredAt.getTime())) {
    fail("REFUND_EVIDENCE_REQUIRED", "Alasan, referensi transfer, bukti, aktor dan waktu pengembalian wajib valid.", 400);
  }
  const nowResult = await client.query("SELECT clock_timestamp() AS now");
  if (occurredAt.getTime() > new Date(nowResult.rows[0].now).getTime()) {
    fail("REFUND_DATE_INVALID", "Waktu pengembalian tidak boleh berada di masa depan.", 400);
  }
  const journalDate = wibDate(occurredAt);

  const prior = await client.query<Row>(
    "SELECT * FROM public.sport_refunds WHERE sc_refund_request_id=$1 FOR UPDATE",
    [input.requestId],
  );
  if (prior.rows.length) {
    const receipt = prior.rows[0]!;
    if (receipt.status !== "completed" || receipt.bank_mutation_id !== input.bankMutationId ||
        receipt.refund_reference !== reference || receipt.proof_url !== proofUrl ||
        refundMinorUnits(String(receipt.refund_amount)) !== amount ||
        !sameIds(receipt.source_booking_ids, bookingIds) || !sameIds(receipt.source_payment_ids, paymentIds)) {
      fail("REFUND_RECEIPT_CONFLICT", "Permintaan ini sudah mempunyai bukti refund yang berbeda.");
    }
    const posted = await client.query(
      "SELECT id FROM public.accounting_entries WHERE id=ANY($1::int[]) AND status='posted'",
      [[receipt.recognition_entry_id, receipt.outflow_entry_id]],
    );
    if (posted.rows.length !== 2 || !receipt.bank_journal_id) {
      fail("REFUND_RECEIPT_INCOMPLETE", "Receipt refund sudah ada tetapi jurnalnya belum lengkap.");
    }
    await client.query("RELEASE SAVEPOINT verified_booking_refund_accounting");
    return {
      refundId: receipt.id, refundNumber: receipt.refund_number,
      entryIds: [receipt.recognition_entry_id, receipt.outflow_entry_id],
      bankJournalId: receipt.bank_journal_id, amount: refundMoney(amount), alreadyCompleted: true,
    };
  }

  const payments = (await client.query<Row>(
    `SELECT id,booking_id,amount::text,status::text,company_id,bank_account_id,
            payment_method,payment_provider::text,paid_at,confirmed_at
       FROM sport_center.sport_payments WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`,
    [paymentIds],
  )).rows;
  if (payments.length !== paymentIds.length || payments.some((payment) =>
    payment.status !== "confirmed" || !bookingIds.includes(payment.booking_id))) {
    fail("REFUND_PAYMENT_NOT_CONFIRMED", "Refund hanya untuk pembayaran terkonfirmasi pada booking yang dipilih.");
  }
  if (payments.some((payment) => refundMinorUnits(payment.amount) <= 0n) ||
      payments.reduce((sum, payment) => sum + refundMinorUnits(payment.amount), 0n) !== amount) {
    fail("REFUND_AMOUNT_CHANGED", "Jumlah pembayaran terkonfirmasi berubah. Muat ulang permintaan refund.");
  }
  const companyIds = [...new Set(payments.map((payment) => payment.company_id))];
  if (companyIds.length !== 1 || !Number.isSafeInteger(companyIds[0]) || companyIds[0] <= 0) {
    fail("REFUND_PAYMENT_ACCOUNT_MISMATCH", "Pembayaran refund harus berasal dari satu perusahaan yang jelas.");
  }
  const companyId = Number(companyIds[0]);
  if (payments.some((payment) => {
    const original = payment.paid_at ?? payment.confirmed_at;
    return !original || wibDate(new Date(original)) > journalDate;
  })) fail("REFUND_DATE_INVALID", "Pengembalian tidak boleh mendahului pembayaran aslinya.");
  const companies = (await client.query<Row>(
    "SELECT id,code FROM public.companies WHERE id=$1 AND is_active=true", [companyId],
  )).rows;
  if (companies.length !== 1) fail("REFUND_COMPANY_INVALID", "Perusahaan pembayaran tidak aktif atau tidak ditemukan.");
  const companyCode = String(companies[0]!.code);

  const mirrors = (await client.query<Row>(
    `SELECT id,booking_id,source_payment_id,amount::text,status,posting_status,entry_id,company_id
       FROM public.sport_payments WHERE source_payment_id=ANY($1::int[]) ORDER BY id FOR SHARE`,
    [paymentIds],
  )).rows;
  const bookingMirrors = (await client.query<Row>(
    `SELECT id,sc_booking_id,company_id,customer_id FROM public.sport_bookings
       WHERE sc_booking_id=ANY($1::int[]) ORDER BY id FOR SHARE`,
    [bookingIds],
  )).rows;
  if (bookingMirrors.length !== bookingIds.length ||
      bookingMirrors.some((row) => row.company_id !== companyId) ||
      new Set(bookingMirrors.map((row) => row.sc_booking_id)).size !== bookingIds.length) {
    fail("REFUND_BOOKING_MIRROR_REQUIRED", "Sinkronkan jurnal pembayaran dan identitas booking ke keuangan sebelum refund.");
  }
  if (mirrors.length !== paymentIds.length || mirrors.some((mirror) => {
    const payment = payments.find((row) => row.id === Number(mirror.source_payment_id));
    const bookingMirror = bookingMirrors.find((row) => row.sc_booking_id === payment?.booking_id);
    return !payment || !bookingMirror || mirror.booking_id !== bookingMirror.id ||
      mirror.company_id !== companyId || !["paid", "confirmed"].includes(mirror.status) ||
      mirror.posting_status !== "posted" || !mirror.entry_id ||
      refundMinorUnits(mirror.amount) !== refundMinorUnits(payment.amount);
  })) fail("REFUND_ORIGINAL_NOT_POSTED", "Pembayaran asli belum diposting lengkap. Selesaikan sinkronisasi jurnal pembayaran terlebih dahulu.");

  const consumed = await client.query<Row>(
    `SELECT id FROM public.sport_refunds
      WHERE status NOT IN ('voided','cancelled','rejected','failed')
        AND (source_payment_ids && $1::int[] OR payment_id=ANY($2::int[]) OR booking_id=ANY($3::int[]))`,
    [paymentIds, mirrors.map((row) => row.id), bookingMirrors.map((row) => row.id)],
  );
  if (consumed.rows.length) fail("REFUND_ALREADY_RECORDED", "Pembayaran atau booking ini sudah mempunyai refund. Periksa receipt yang sudah ada.");

  const entries = (await client.query<Row>(
    `SELECT id,source::text,source_payment_id,company_id,status::text,total_debit::text,total_credit::text,
            journal_id,is_voided,is_reversed FROM public.accounting_entries
       WHERE id=ANY($1::int[]) ORDER BY id FOR SHARE`,
    [mirrors.map((row) => Number(row.entry_id))],
  )).rows;
  if (entries.length !== paymentIds.length || entries.some((entry) => {
    const payment = payments.find((row) => row.id === Number(entry.source_payment_id));
    return !payment || entry.source !== "sport_center_payment" || entry.status !== "posted" ||
      entry.is_voided || entry.is_reversed || entry.company_id !== companyId ||
      refundMinorUnits(entry.total_debit) !== refundMinorUnits(payment.amount) ||
      refundMinorUnits(entry.total_credit) !== refundMinorUnits(payment.amount);
  })) fail("REFUND_ORIGINAL_JOURNAL_REVIEW_REQUIRED", "Jurnal pembayaran asli belum sesuai. Periksa posting, reversal, nominal atau pajak potong sebelum refund.");
  const originalEntryIds = entries.map((entry) => Number(entry.id));
  const sourceLines = (await client.query<Row>(
    `SELECT l.id,l.entry_id,l.account_id,l.debit::text,l.credit::text,c.code,c.name,c.type::text,
            c.company_id,c.is_active,c.is_postable
       FROM public.accounting_entry_lines l JOIN public.chart_of_accounts c ON c.id=l.account_id
       WHERE l.entry_id=ANY($1::int[]) ORDER BY l.entry_id,l.id`,
    [originalEntryIds],
  )).rows;
  const recognitionCredits = new Map<number, Line>();
  for (const entry of entries) {
    const rows = sourceLines.filter((row) => row.entry_id === entry.id);
    const lines: Line[] = rows.map((row) => ({
      accountId: row.account_id, code: row.code, name: row.name,
      debit: refundMinorUnits(row.debit), credit: refundMinorUnits(row.credit),
    }));
    assertBalanced(lines, refundMinorUnits(entry.total_debit), "REFUND_ORIGINAL_UNBALANCED");
    const cash = rows.filter((row) => refundMinorUnits(row.debit) > 0n);
    if (cash.length !== 1 || cash[0]!.type !== "asset" ||
        rows.some((row) => row.company_id !== companyId || !row.is_active || !row.is_postable) ||
        rows.some((row) => refundMinorUnits(row.credit) > 0n && !["revenue","income","liability"].includes(row.type))) {
      fail("REFUND_ORIGINAL_ACCOUNTS_REVIEW_REQUIRED", "Akun atau pajak pembayaran asli memerlukan koreksi keuangan sebelum refund.");
    }
    for (const line of lines.filter((row) => row.credit > 0n)) {
      const previous = recognitionCredits.get(line.accountId);
      recognitionCredits.set(line.accountId, {
        ...line, debit: (previous?.debit ?? 0n) + line.credit, credit: 0n,
      });
    }
  }

  const mutationRows = (await client.query<Row>(
    "SELECT * FROM sport_center.bank_mutations WHERE id=$1 FOR UPDATE", [input.bankMutationId],
  )).rows;
  const mutation = mutationRows[0];
  const bankKey = String(mutation?.bank_account_id ?? "").trim();
  if (!mutation || mutation.direction !== "OUT" || mutation.status !== "approved" ||
      String(mutation.transaction_type ?? "").toUpperCase() !== "REFUND" ||
      mutation.matched_payment_id != null ||
      (mutation.matched_order_id != null && !bookingIds.includes(mutation.matched_order_id)) ||
      !mutation.approved_by || !mutation.approved_at ||
      refundMinorUnits(String(mutation.amount)) !== amount ||
      refundMinorUnits(String(mutation.debit_amount ?? "0")) !== amount ||
      refundMinorUnits(String(mutation.credit_amount ?? "0")) !== 0n ||
      !bankKey ||
      (mutation.company_id != null && mutation.company_id !== companyId) ||
      String(mutation.transaction_date).slice(0,10) !== journalDate) {
    fail("REFUND_BANK_EVIDENCE_MISMATCH", "Mutasi harus OUT yang disetujui, dengan jumlah, rekening, perusahaan dan tanggal yang sama.");
  }
  const sourceDescription = [mutation.source_classification, mutation.source, mutation.source_module, mutation.uat_marker]
    .filter(Boolean).join(" ").toLowerCase();
  if (mutation.uat_marker || /synthetic|(^|[^a-z])uat([^a-z]|$)|fixture|simulat|test_only/.test(sourceDescription)) {
    fail("REFUND_BANK_EVIDENCE_SYNTHETIC", "Mutasi sintetis atau pengujian tidak dapat menjadi bukti refund.");
  }
  const recordedReference = mutation.provenance?.refund_reference ??
    mutation.raw_payload?.bank_reference ?? mutation.raw_payload?.transferReference;
  if (recordedReference && normalizeRefundReference(String(recordedReference)) !== reference) {
    fail("REFUND_BANK_REFERENCE_MISMATCH", "Referensi pengembalian berbeda dari bukti mutasi.");
  }
  const usedEvidence = await client.query(
    `SELECT id FROM public.sport_refunds WHERE bank_mutation_id=$1
       OR (company_id=$2 AND refund_reference=$3)`,
    [input.bankMutationId, companyId, reference],
  );
  if (usedEvidence.rows.length) fail("REFUND_EVIDENCE_ALREADY_USED", "Mutasi atau referensi transfer sudah digunakan oleh refund lain.");

  // Protect absent as well as existing period rows against concurrent closing.
  // NOWAIT makes a simultaneous close a retryable conflict, never a bypass.
  try {
    await client.query(`LOCK TABLE public.financial_periods,public.accounting_period_locks,
      public.financial_closings,sport_center.accounting_period_locks,
      sport_center.bank_reconciliation_closing IN SHARE MODE NOWAIT`);
  } catch (error: any) {
    if (error?.code === "55P03") fail("REFUND_PERIOD_BUSY", "Periode sedang diproses. Coba verifikasi refund kembali.", 423);
    throw error;
  }
  const locked = await client.query<{ locked: boolean }>(
    `SELECT
       EXISTS(SELECT 1 FROM public.financial_periods WHERE company_id=$1
         AND year=EXTRACT(YEAR FROM $2::date) AND month=EXTRACT(MONTH FROM $2::date) AND is_closed)
       OR EXISTS(SELECT 1 FROM public.accounting_period_locks WHERE company_id IN (0,$1)
         AND year=EXTRACT(YEAR FROM $2::date) AND month=EXTRACT(MONTH FROM $2::date) AND lower(status)='locked')
       OR EXISTS(SELECT 1 FROM public.financial_closings WHERE company_id=$1
         AND period=to_char($2::date,'YYYY-MM') AND upper(status)='CLOSED')
       OR EXISTS(SELECT 1 FROM sport_center.accounting_period_locks WHERE is_locked
         AND $2::date BETWEEN period_start AND period_end)
       OR EXISTS(SELECT 1 FROM sport_center.bank_reconciliation_closing WHERE
         (company_id IS NULL OR company_id=$1) AND (bank_account_id IS NULL OR bank_account_id=$3)
         AND period_year=EXTRACT(YEAR FROM $2::date) AND period_month=EXTRACT(MONTH FROM $2::date)
         AND lower(status)='closed') AS locked`,
    [companyId, journalDate, bankKey],
  );
  if (locked.rows[0]?.locked) fail("REFUND_PERIOD_CLOSED", "Periode pengembalian sudah ditutup. Refund belum dicatat; gunakan proses koreksi periode keuangan.", 423);

  const accounts = (await client.query<Row>(
    `SELECT a.id,c.id AS coa_id,c.code,c.name,c.company_id,c.type::text
       FROM public.company_bank_accounts a JOIN public.chart_of_accounts c ON c.id=a.coa_id
       WHERE a.company_id=$1 AND a.is_active AND a.account_type='bank'
         AND (a.id::text=$2 OR a.account_number=$2) AND upper(a.currency)='IDR'
         AND c.company_id=$1 AND c.is_active AND c.is_postable AND c.type::text='asset'`,
    [companyId, bankKey],
  )).rows;
  if (accounts.length !== 1) fail("REFUND_OUTGOING_ACCOUNT_REQUIRED", "Rekening keluar belum terhubung secara unik ke akun bank perusahaan.");
  const bank = accounts[0]!;
  const clearingRows = (await client.query<Row>(
    `SELECT id,code,name FROM public.chart_of_accounts
       WHERE company_id=$1 AND code=$2 AND type::text='asset' AND is_active AND is_postable`,
    [companyId, "1-1110-" + companyCode],
  )).rows;
  if (clearingRows.length !== 1) fail("REFUND_CLEARING_ACCOUNT_REQUIRED", "Akun kliring pengembalian dana keluar belum aktif untuk perusahaan ini.");
  const clearing = clearingRows[0]!;
  const journals = (await client.query<Row>(
    `SELECT id,code,type::text FROM public.accounting_journals
       WHERE company_id=$1 AND is_active AND code=ANY($2::text[])`,
    [companyId, ["GEN-" + companyCode, "BNK-" + companyCode]],
  )).rows;
  const recognitionJournal = journals.find((row) => row.code === "GEN-" + companyCode && row.type === "general");
  const outflowJournal = journals.find((row) => row.code === "BNK-" + companyCode && row.type === "bank");
  if (!recognitionJournal || !outflowJournal) fail("REFUND_JOURNAL_CONFIG_REQUIRED", "Jurnal memorial dan jurnal bank perusahaan harus aktif sebelum refund.");

  const bankProjectionRows = (await client.query<Row>(
    "SELECT * FROM sport_center.bank_journal_entries WHERE mutation_id=$1 FOR UPDATE", [mutation.id],
  )).rows;
  if (bankProjectionRows.length > 1 || (mutation.accounting_posted && bankProjectionRows.length !== 1) ||
      (!mutation.accounting_posted && bankProjectionRows.length !== 0)) {
    fail("REFUND_BANK_JOURNAL_INCOMPLETE", "Status posting mutasi dan jurnal bank tidak konsisten. Selesaikan rekonsiliasi mutasi terlebih dahulu.");
  }
  const previousProjection = bankProjectionRows[0];
  if (previousProjection && (
    previousProjection.direction !== "OUT" || refundMinorUnits(String(previousProjection.amount)) !== amount ||
    (previousProjection.company_id != null && previousProjection.company_id !== companyId) ||
    previousProjection.journal_id !== mutation.journal_id ||
    previousProjection.candidate_type !== "expense" ||
    (previousProjection.candidate_id !== 900002 && !bookingIds.includes(previousProjection.candidate_id)) ||
    ![clearing.code, "2002"].includes(previousProjection.debit_account_code) ||
    !(previousProjection.credit_account_code === bank.code ||
      (previousProjection.credit_account_code === "1104" && bank.code === "1-1023-CST"))
  )) fail("REFUND_BANK_JOURNAL_REVIEW_REQUIRED", "Jurnal rekonsiliasi yang sudah diposting tidak sesuai dengan refund dan rekening keluar.");

  const publicMutations = (await client.query<Row>(
    `SELECT id,company_id,bank_account_id,amount::text,direction,accounting_posted,
            journal_entry_id,bank_reference,canonical_key,status,source_classification,suspected_duplicate
       FROM public.bank_mutations
       WHERE (bank_reference IS NOT NULL AND upper(trim(bank_reference))=$1)
          OR ($2::text IS NOT NULL AND canonical_key=$2)
          OR (source_app='sport_center' AND source_table='bank_mutations' AND source_id=$3)
       ORDER BY id`,
    [reference, mutation.canonical_key ?? null, mutation.id],
  )).rows;
  if (publicMutations.length > 1) fail("REFUND_PUBLIC_BANK_EVIDENCE_AMBIGUOUS", "Bukti bank yang sama mempunyai beberapa catatan ledger. Rekonsiliasikan duplikat terlebih dahulu.");
  const publicMutation = publicMutations[0];
  if (publicMutation && (
    publicMutation.direction !== "OUT" || publicMutation.company_id !== companyId ||
    publicMutation.status !== "approved" ||
    ![bankKey, String(bank.id)].includes(String(publicMutation.bank_account_id)) ||
    refundMinorUnits(publicMutation.amount) !== amount || publicMutation.suspected_duplicate ||
    /synthetic|uat|fixture/i.test(String(publicMutation.source_classification ?? "")) ||
    !publicMutation.accounting_posted || !publicMutation.journal_entry_id
  )) fail("REFUND_PUBLIC_BANK_EVIDENCE_REVIEW_REQUIRED", "Catatan bank pusat belum cocok atau belum diposting. Selesaikan rekonsiliasinya sebelum refund.");

  let adoptedOutflowId: number | null = publicMutation?.journal_entry_id ?? null;
  const unlinkedEntries = (await client.query<Row>(
    `SELECT id FROM public.accounting_entries
       WHERE company_id=$1 AND upper(trim(provider_reference))=$2
         AND source::text <> 'sport_center_payment' AND status='posted' ORDER BY id FOR SHARE`,
    [companyId, reference],
  )).rows;
  if (unlinkedEntries.some((row) => Number(row.id) !== adoptedOutflowId)) {
    fail("REFUND_EXISTING_OUTFLOW_REVIEW_REQUIRED", "Referensi transfer sudah tercatat di jurnal lain. Hubungkan rekonsiliasi yang benar sebelum refund.");
  }
  if (adoptedOutflowId != null) {
    const existing = (await client.query<Row>(
      "SELECT id,status::text,company_id,is_voided,is_reversed,total_debit::text,total_credit::text FROM public.accounting_entries WHERE id=$1 FOR SHARE",
      [adoptedOutflowId],
    )).rows[0];
    const lines = (await client.query<Row>(
      `SELECT l.account_id,l.debit::text,l.credit::text,c.code,c.name
         FROM public.accounting_entry_lines l JOIN public.chart_of_accounts c ON c.id=l.account_id
         WHERE l.entry_id=$1 ORDER BY l.id`, [adoptedOutflowId],
    )).rows;
    if (!existing || existing.status !== "posted" || existing.company_id !== companyId || existing.is_voided || existing.is_reversed ||
        refundMinorUnits(existing.total_debit) !== amount || refundMinorUnits(existing.total_credit) !== amount ||
        lines.length !== 2 ||
        !lines.some((line) => line.account_id === clearing.id && refundMinorUnits(line.debit) === amount && refundMinorUnits(line.credit) === 0n) ||
        !lines.some((line) => line.account_id === bank.coa_id && refundMinorUnits(line.credit) === amount && refundMinorUnits(line.debit) === 0n)) {
      fail("REFUND_EXISTING_OUTFLOW_REVIEW_REQUIRED", "Jurnal keluar yang sudah ada harus tepat mendebit kliring refund dan mengkredit rekening bank.");
    }
  }

  const publicTaxRows = (await client.query<Row>(
    `SELECT id,company_id,accounting_entry_id,tax_type,rate::text,base_amount::text,tax_amount::text,direction
       FROM public.gl_tax_lines WHERE accounting_entry_id=ANY($1::int[])
       ORDER BY id`, [originalEntryIds],
  )).rows;
  if (publicTaxRows.some((tax) => tax.company_id !== companyId ||
      refundMinorUnits(tax.tax_amount) < 0n || refundMinorUnits(tax.base_amount) < 0n ||
      !["PPN_OUT", "PPN"].includes(tax.tax_type))) {
    fail("REFUND_TAX_REVIEW_REQUIRED", "Ledger pajak pembayaran memerlukan pemeriksaan sebelum pengembalian penuh.");
  }
  const scTaxRows = (await client.query<Row>(
    `SELECT * FROM sport_center.tax_transactions WHERE reference_type='sport_center_payment'
       AND reference_id=ANY($1::int[]) AND transaction_type='original' ORDER BY id FOR SHARE`,
    [paymentIds],
  )).rows;
  if (scTaxRows.some((tax) => tax.status !== "posted" ||
      refundMinorUnits(String(tax.tax_amount)) < 0n || refundMinorUnits(String(tax.dpp)) < 0n)) {
    fail("REFUND_TAX_REVIEW_REQUIRED", "Pajak pembayaran asli telah berubah atau sudah dibalik.");
  }
  const internalOriginals = (await client.query<Row>(
    `SELECT id,payment_id,company_id,status,is_reversal,debit_amount::text,credit_revenue_amount::text,
            credit_ppn_amount::text,order_number,booking_id
       FROM sport_center.accounting_journals
       WHERE payment_id=ANY($1::int[]) AND journal_type='payment_confirmed' AND is_reversal=false
       ORDER BY id FOR SHARE`, [paymentIds],
  )).rows;
  if (internalOriginals.length !== paymentIds.length || internalOriginals.some((journal) => {
    const payment = payments.find((row) => row.id === journal.payment_id);
    return !payment || journal.status !== "posted" || journal.company_id !== companyId ||
      refundMinorUnits(journal.debit_amount) !== refundMinorUnits(payment.amount);
  }) || new Set(internalOriginals.map((row) => row.payment_id)).size !== paymentIds.length) {
    fail("REFUND_INTERNAL_JOURNAL_REQUIRED", "Proyeksi jurnal pembayaran belum lengkap. Sinkronkan jurnal pembayaran sebelum refund.");
  }
  const priorReversals = await client.query(
    `SELECT id FROM sport_center.accounting_journals
      WHERE reversal_of_id=ANY($1::int[]) AND status NOT IN ('voided')
      UNION ALL SELECT id FROM sport_center.tax_transactions
      WHERE reversal_of_id=ANY($2::int[]) AND status NOT IN ('voided')`,
    [internalOriginals.map((row) => row.id), scTaxRows.map((row) => row.id)],
  );
  if (priorReversals.rows.length) {
    fail("REFUND_PRIOR_REVERSAL_REVIEW_REQUIRED", "Pembayaran ini sudah mempunyai jurnal atau pajak pembalik. Rekonsiliasikan pembalik sebelumnya agar pengembalian tidak tercatat dua kali.");
  }
  for (const original of internalOriginals) {
    const entry = entries.find((row) => Number(row.source_payment_id) === original.payment_id)!;
    const expectedTax = refundMinorUnits(original.credit_ppn_amount);
    const publicTaxes = publicTaxRows.filter((tax) => tax.accounting_entry_id === entry.id);
    const internalTaxes = scTaxRows.filter((tax) => tax.reference_id === original.payment_id);
    if (publicTaxes.length > 1 || internalTaxes.length > 1 ||
        publicTaxes.reduce((sum, tax) => sum + refundMinorUnits(tax.tax_amount), 0n) !== expectedTax ||
        internalTaxes.reduce((sum, tax) => sum + refundMinorUnits(String(tax.tax_amount)), 0n) !== expectedTax ||
        refundMinorUnits(original.credit_revenue_amount) + expectedTax !== refundMinorUnits(original.debit_amount)) {
      fail("REFUND_TAX_LEDGER_INCOMPLETE", "Jurnal pajak pembayaran belum sesuai dengan ledger pajaknya. Selesaikan sinkronisasi pajak sebelum refund.");
    }
  }

  const anchor = bookingMirrors.find((row) => row.sc_booking_id === bookingIds[0])!;
  const refundNumber = "SC-RFD-" + String(input.requestId).padStart(8, "0");
  const evidence = {
    version: 1, verificationMethod: "finance_verified_bank_out",
    reference, proofUrl, verifiedByUserId: input.actorUserId,
    mutation: {
      id: mutation.id, companyId, bankAccountId: bankKey, amount: refundMoney(amount),
      transactionDate: journalDate, approvedBy: mutation.approved_by, approvedAt: mutation.approved_at,
      source: mutation.source ?? null, sourceClassification: mutation.source_classification ?? null,
      importBatchId: mutation.import_batch_id ?? null, provenance: mutation.provenance ?? null,
      mutationKey: mutation.mutation_key, bankJournalId: previousProjection?.journal_id ?? null,
    },
    publicBankMutationId: publicMutation?.id ?? null,
    adoptedOutflowEntryId: adoptedOutflowId,
    originalPaymentIds: paymentIds, originalEntryIds,
    originalMirrorIds: mirrors.map((row) => row.id),
  };
  const receipt = (await client.query<Row>(
    `INSERT INTO public.sport_refunds
      (company_id,booking_id,payment_id,customer_id,refund_number,refund_amount,refund_reason,status,processed_by,
       sc_refund_request_id,bank_mutation_id,refund_reference,proof_url,refunded_at,verified_by_user_id,verified_at,
       source_payment_ids,source_booking_ids,original_entry_ids,evidence_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$11,$12,$13::timestamptz,$14,NOW(),$15::int[],$16::int[],$17::int[],$18::jsonb)
      RETURNING id`,
    [companyId, anchor.id, mirrors.length === 1 ? mirrors[0]!.id : null, anchor.customer_id,
      refundNumber, refundMoney(amount), reason, "sport_center.user:" + input.actorUserId,
      input.requestId, mutation.id, reference, proofUrl, occurredAt.toISOString(), input.actorUserId,
      paymentIds, bookingIds, originalEntryIds, JSON.stringify(evidence)],
  )).rows[0]!;

  const recognitionLines = [...recognitionCredits.values(), {
    accountId: clearing.id, code: clearing.code, name: clearing.name, debit: 0n, credit: amount,
  }];
  const outflowLines: Line[] = [
    { accountId: clearing.id, code: clearing.code, name: clearing.name, debit: amount, credit: 0n },
    { accountId: bank.coa_id, code: bank.code, name: bank.name, debit: 0n, credit: amount },
  ];
  assertBalanced(recognitionLines, amount, "REFUND_RECOGNITION_UNBALANCED");
  assertBalanced(outflowLines, amount, "REFUND_OUTFLOW_UNBALANCED");
  const recognitionEntryId = await insertRefundEntry(client, {
    refundId: receipt.id, refundNumber, companyId, journalId: recognitionJournal.id, journalDate,
    kind: "recognition", actorId: input.actorUserId, amount, lines: recognitionLines, reference, bankKey, reason,
  });
  const outflowEntryId = adoptedOutflowId ?? await insertRefundEntry(client, {
    refundId: receipt.id, refundNumber, companyId, journalId: outflowJournal.id, journalDate,
    kind: "outflow", actorId: input.actorUserId, amount, lines: outflowLines, reference, bankKey, reason,
  });

  for (const tax of publicTaxRows) {
    await client.query(
      `INSERT INTO public.gl_tax_lines
        (company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,direction,period,entity_type,entity_id,is_reported)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'sport_center_refund',$9,false)`,
      [companyId, recognitionEntryId, tax.tax_type, tax.rate,
        refundMoney(-refundMinorUnits(tax.base_amount)), refundMoney(-refundMinorUnits(tax.tax_amount)),
        tax.direction, journalDate.slice(0,7), String(receipt.id)],
    );
  }
  for (const tax of scTaxRows) {
    await client.query(
      `INSERT INTO sport_center.tax_transactions
        (reference_type,reference_id,reference_number,tax_code,tax_rate,dpp,tax_amount,transaction_date,
         status,transaction_type,reversal_of_id,dpp_nilai_lain,grand_total)
       VALUES ('sport_center_refund',$1,$2,$3,$4,$5,$6,$7,'posted','reversal',$8,$9,$10)`,
      [receipt.id, refundNumber, tax.tax_code, tax.tax_rate,
        refundMoney(-refundMinorUnits(String(tax.dpp))), refundMoney(-refundMinorUnits(String(tax.tax_amount))),
        journalDate, tax.id, tax.dpp_nilai_lain == null ? null : refundMoney(-refundMinorUnits(String(tax.dpp_nilai_lain))),
        tax.grand_total == null ? null : refundMoney(-refundMinorUnits(String(tax.grand_total)))],
    );
  }

  // Existing internal reports retain one reversal projection per canonical
  // payment. These are projections of the two public entries, never transfers.
  for (const original of internalOriginals) {
    const originalEntry = entries.find((entry) => Number(entry.source_payment_id) === original.payment_id)!;
    const creditLines = sourceLines.filter((line) => line.entry_id === originalEntry.id && refundMinorUnits(line.credit) > 0n);
    const internal = (await client.query<Row>(
      `INSERT INTO sport_center.accounting_journals
        (booking_id,payment_id,company_id,order_number,journal_type,status,debit_account,debit_amount,
         credit_revenue_account,credit_revenue_amount,credit_ppn_account,credit_ppn_amount,
         journal_date,is_reversal,reversal_of_id,notes,source_schema,source_table,source_id,correlation_id)
       VALUES ($1,$2,$3,$4,'payment_refunded','draft',$5,$6,$7,$8,$9,$10,$11,true,$12,$13,
               'public','sport_refunds',$14,$15) RETURNING id`,
      [original.booking_id, original.payment_id, companyId, original.order_number,
        "Pengembalian pendapatan/pajak", original.debit_amount, bank.name, original.credit_revenue_amount,
        bank.name, original.credit_ppn_amount, journalDate, original.id,
        refundNumber + " | " + reason + " | public entries " + recognitionEntryId + "," + outflowEntryId,
        String(receipt.id), "sc_refund_" + input.requestId + "_payment_" + original.payment_id],
    )).rows[0]!;
    for (const line of creditLines) {
      await client.query(
        `INSERT INTO sport_center.accounting_journal_lines
          (journal_id,line_type,account_code,account_name,amount,description)
         VALUES ($1,'debit',$2,$3,$4,$5)`,
        [internal.id, line.code, line.name, line.credit, refundNumber],
      );
    }
    await client.query(
      `INSERT INTO sport_center.accounting_journal_lines
        (journal_id,line_type,account_code,account_name,amount,description)
       VALUES ($1,'credit',$2,$3,$4,$5)`,
      [internal.id, bank.code, bank.name, original.debit_amount, refundNumber],
    );
    await client.query("UPDATE sport_center.accounting_journals SET status='posted' WHERE id=$1", [internal.id]);
  }

  const bankJournalId = previousProjection?.journal_id ?? "SC-REFUND-" + receipt.id + "-OUT";
  if (!previousProjection) {
    await client.query(
      `INSERT INTO sport_center.bank_journal_entries
        (company_id,journal_id,mutation_id,direction,amount,debit_account_code,debit_account_name,
         credit_account_code,credit_account_name,memo,candidate_type,candidate_id,posted_by)
       VALUES ($1,$2,$3,'OUT',$4,$5,$6,$7,$8,$9,'expense',$10,$11)`,
      [companyId, bankJournalId, mutation.id, refundMoney(amount), clearing.code, clearing.name,
        bank.code, bank.name, refundNumber + " | " + reference, bookingIds[0], "sport_center.user:" + input.actorUserId],
    );
    await client.query(
      "UPDATE sport_center.bank_mutations SET accounting_posted=true,journal_id=$2,updated_at=NOW() WHERE id=$1",
      [mutation.id, bankJournalId],
    );
  }
  await refreshRefundBankBalance(client, bankKey, companyId);
  await client.query(
    `UPDATE public.sport_refunds SET status='completed',recognition_entry_id=$2,outflow_entry_id=$3,
       bank_journal_id=$4,updated_at=NOW() WHERE id=$1`,
    [receipt.id, recognitionEntryId, outflowEntryId, bankJournalId],
  );
  await client.query("RELEASE SAVEPOINT verified_booking_refund_accounting");
  return {
    refundId: receipt.id, refundNumber, entryIds: [recognitionEntryId, outflowEntryId],
    bankJournalId, amount: refundMoney(amount), alreadyCompleted: false,
  };
}

async function insertRefundEntry(client: pg.PoolClient, input: {
  refundId: number; refundNumber: string; companyId: number; journalId: number; journalDate: string;
  kind: "recognition" | "outflow"; actorId: number; amount: bigint; lines: Line[];
  reference: string; bankKey: string; reason: string;
}): Promise<number> {
  const source = input.kind === "recognition" ? "sport_center_booking_refund" : "sport_center_refund";
  const reference = input.refundNumber + (input.kind === "recognition" ? "-REV" : "-OUT");
  const entry = (await client.query<Row>(
    `INSERT INTO public.accounting_entries
      (entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,total_debit,total_credit,
       company_id,correlation_id,created_by_id,governance_flags,source_schema,source_module,source_table,
       bank_account_id,provider_reference,ledger_source_type,ledger_source_id)
     VALUES ($1,$2,$3::date,$1,$4,'draft','DRAFT',$5,$6,$7,$7,$8,$9,$10,$11::jsonb,'public','booking_refund',
             'sport_refunds',$12,$13,'sport_center_refund',$14) RETURNING id`,
    [reference, input.journalId, input.journalDate, reference + " | " + input.reason, source, input.refundId,
      refundMoney(input.amount), input.companyId, "sc_refund_" + input.refundId + "_" + input.kind,
      "sport_center.user:" + input.actorId, JSON.stringify({ refund_id: input.refundId, refund_kind: input.kind }),
      input.bankKey, input.reference, String(input.refundId)],
  )).rows[0]!;
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO public.accounting_entry_lines
        (entry_id,account_id,description,debit,credit,company_id,source_module,source_table,source_id)
       VALUES ($1,$2,$3,$4,$5,$6,'booking_refund','sport_refunds',$7)`,
      [entry.id, line.accountId, reference, refundMoney(line.debit), refundMoney(line.credit), input.companyId, input.refundId],
    );
  }
  const balance = (await client.query<Row>(
    `SELECT count(*)::int AS count,coalesce(sum(debit),0)::text AS debit,coalesce(sum(credit),0)::text AS credit
       FROM public.accounting_entry_lines WHERE entry_id=$1`, [entry.id],
  )).rows[0]!;
  if (balance.count < 2 || refundMinorUnits(balance.debit) !== input.amount || refundMinorUnits(balance.credit) !== input.amount) {
    fail("REFUND_JOURNAL_UNBALANCED", "Posting refund dibatalkan karena jurnal tidak seimbang.");
  }
  // The existing AFTER INSERT trigger catches projection failures and emits a
  // warning. Verify its actual output before allowing a completed receipt.
  const projection = (await client.query<Row>(
    `SELECT company_id,ledger_date::text,period,source_type,source_id,source_ref,
            account_id,account_code,debit::text,credit::text
       FROM public.fleet_ledger_entries
       WHERE company_id=$1 AND source_type=$2 AND source_id=$3 ORDER BY id`,
    [input.companyId, source, input.refundId],
  )).rows;
  const projectedLines = projection.map((line) =>
    JSON.stringify([line.account_id, line.account_code, refundMoney(refundMinorUnits(line.debit)),
      refundMoney(refundMinorUnits(line.credit))])).sort();
  const expectedLines = input.lines.map((line) =>
    JSON.stringify([line.accountId, line.code, refundMoney(line.debit), refundMoney(line.credit)])).sort();
  if (projection.length !== input.lines.length ||
      projection.some((line) => line.company_id !== input.companyId ||
        line.ledger_date !== input.journalDate || line.period !== input.journalDate.slice(0, 7) ||
        line.source_type !== source || line.source_id !== input.refundId || line.source_ref !== reference) ||
      projectedLines.some((line, index) => line !== expectedLines[index])) {
    fail("REFUND_LEDGER_PROJECTION_INCOMPLETE", "Posting refund dibatalkan karena proyeksi buku besar belum lengkap atau berbeda dari jurnal.");
  }
  await client.query(
    "UPDATE public.accounting_entries SET status='posted',entry_status='POSTED',posted_at=NOW() WHERE id=$1",
    [entry.id],
  );
  return Number(entry.id);
}

async function refreshRefundBankBalance(client: pg.PoolClient, bankKey: string, companyId: number): Promise<void> {
  // Recompute from approved statement evidence instead of decrementing the
  // stored balance. Adopting a previously posted OUT therefore never charges
  // it twice. The caller's shared advisory lock serializes refund completions.
  const existing = (await client.query<Row>(
    `SELECT id,company_id,opening_balance::text FROM sport_center.bank_account_balances
       WHERE bank_account_id=$1 AND (company_id=$2 OR company_id IS NULL)
       ORDER BY id FOR UPDATE`, [bankKey, companyId],
  )).rows;
  if (existing.length > 1) {
    fail("REFUND_BANK_BALANCE_AMBIGUOUS", "Ada beberapa saldo untuk rekening keluar yang sama. Satukan rekonsiliasi saldo sebelum memverifikasi refund.");
  }
  const totals = (await client.query<Row>(
    `SELECT coalesce(sum(CASE direction WHEN 'IN' THEN amount WHEN 'OUT' THEN -amount ELSE 0 END),0)::text AS net
       FROM sport_center.bank_mutations
       WHERE bank_account_id=$1 AND status='approved' AND (company_id=$2 OR company_id IS NULL)`,
    [bankKey, companyId],
  )).rows[0]!;
  const currentBalance = refundMoney(refundMinorUnits(existing[0]?.opening_balance ?? "0") + refundMinorUnits(totals.net));
  if (existing.length) {
    await client.query(
      "UPDATE sport_center.bank_account_balances SET current_balance=$2,updated_at=NOW() WHERE id=$1",
      [existing[0]!.id, currentBalance],
    );
  } else {
    await client.query(
      `INSERT INTO sport_center.bank_account_balances(bank_account_id,company_id,current_balance,updated_at)
       VALUES ($1,$2,$3,NOW())`, [bankKey, companyId, currentBalance],
    );
  }
}
