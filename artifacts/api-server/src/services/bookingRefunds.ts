import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";
import { postVerifiedBookingRefund } from "../lib/bookingRefundAccounting";

type Row = Record<string, any>;
export type RefundActorContext = { userId: number; role?: string; ipAddress?: string; userAgent?: string };
type Actor = { id: number; name: string; role: string };
type Blocker = { code: string; message: string };
const ADMIN_ROLES = ["owner", "super_admin", "admin", "finance", "staff", "admin_booking"];
const FINANCE_ROLES = ["owner", "super_admin", "admin", "finance"];

export class BookingRefundError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
    this.name = "BookingRefundError";
  }
}
const fail = (status: number, code: string, message: string, details?: unknown): never => {
  throw new BookingRefundError(status, code, message, details);
};
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = (value: unknown): string | null => value == null ? null : new Date(String(value)).toISOString();
const text = (value: unknown, field: string, max = 2000): string => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    return fail(400, "REFUND_INPUT_INVALID", `${field} wajib diisi (maksimal ${max} karakter).`);
  return value.trim();
};
export function refundPositiveId(value: unknown): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647)
    return fail(400, "REFUND_ID_INVALID", "ID tidak valid.");
  return id;
}
function minor(value: unknown): bigint {
  const input = String(value ?? "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(input))
    return fail(409, "REFUND_AMOUNT_INVALID", "Nominal pembayaran tidak valid.");
  const [whole, fraction = ""] = input.split(".");
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
}
const money = (value: bigint): string => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
const finance = (actor: Actor) => FINANCE_ROLES.includes(actor.role);
function requireFinance(actor: Actor): void {
  if (!finance(actor)) fail(403, "REFUND_FINANCE_REQUIRED", "Verifikasi pengembalian dana memerlukan akses Finance.");
}
function inputObject(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail(400, "REFUND_INPUT_INVALID", "Data permintaan tidak valid.");
  return value as Row;
}
async function transaction<T>(context: RefundActorContext, write: boolean,
  action: (client: PoolClient, actor: Actor) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
    // Same lock as the existing paid-access worker, before all business row locks.
    if (write) await client.query("SELECT pg_advisory_xact_lock(904212)");
    const userId = refundPositiveId(context.userId);
    const actor = (await client.query("SELECT id,name,role::text AS role,account_status FROM sport_center.users WHERE id=$1", [userId])).rows[0];
    if (!actor || actor.account_status !== "active" || !ADMIN_ROLES.includes(actor.role) ||
      (context.role && context.role !== actor.role))
      fail(401, "REFUND_SESSION_INVALID", "Sesi pengguna tidak lagi berlaku.");
    const result = await action(client, actor as Actor);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    const code = (error as { code?: string })?.code;
    if (code === "40001" || code === "40P01")
      fail(409, "REFUND_RETRY_REQUIRED", "Data sedang berubah. Muat ulang lalu ulangi permintaan dengan kunci yang sama.");
    if (code === "23505")
      fail(409, "REFUND_CONFLICT", "Pembayaran, bukti bank, atau permintaan ini sudah digunakan. Muat ulang status refund.");
    throw error;
  } finally { client.release(); }
}
function paymentSnapshot(row: Row): Row {
  return {
    id: Number(row.id), bookingId: Number(row.booking_id), amount: money(minor(row.amount)),
    status: String(row.status), paymentType: String(row.payment_type),
    sourceMembershipPaymentId: row.source_membership_payment_id ?? null,
    companyId: row.company_id ?? null, bankAccountId: row.bank_account_id,
    providerId: row.provider_id, providerOrderId: row.provider_order_id,
    providerReference: row.provider_reference ?? null, paymentProvider: row.payment_provider,
    confirmedAt: iso(row.confirmed_at), paidAt: iso(row.paid_at),
    mdrAmount: money(minor(row.mdr_amount ?? "0")),
    netAmount: row.net_amount == null ? null : money(minor(row.net_amount)),
  };
}
function bookingFacts(row: Row): Row {
  const fields = ["id","order_number","group_ref","customer_id","customer_name","customer_email","customer_phone",
    "payer_type","company_customer_id","company_invoice_id","facility_id","booking_date","start_time","end_time",
    "duration_hours","total_price","base_price","discount_amount","ap_discount_amount","event_discount_amount",
    "grand_total","ppn_rate","dpp","ppn_amount","ppn_treatment","ppn_collected_by_customer","pph_rate","pph_amount",
    "net_amount","additional_charges","down_payment","source","booking_type","resource_name","id_card_number",
    "membership_id","membership_payment_id","subscription_id","occurrence_id"];
  return Object.fromEntries(fields.map(field => [field, row[field] ?? null]));
}
const paymentSelect = `SELECT p.* FROM sport_center.sport_payments p WHERE p.booking_id=ANY($1::int[]) ORDER BY p.id`;
type Scope = { bookingId: number; bookingIds: number[]; orderNumbers: string[]; groupRef: string | null;
  kind: "booking" | "group"; amount: string; currency: "IDR"; paymentCount: number;
  eligible: boolean; blockers: Blocker[]; rows: Row[]; payments: Row[]; scopeKey: string };
async function loadScope(client: PoolClient, entryId: number, lock = false, ownRequestId?: number): Promise<Scope> {
  const first = (await client.query("SELECT id,group_ref FROM sport_center.sport_bookings WHERE id=$1", [entryId])).rows[0];
  if (!first) return fail(404, "REFUND_BOOKING_NOT_FOUND", "Booking tidak ditemukan.");
  const groupRef = first.group_ref || null;
  const initial = (await client.query(`SELECT b.* FROM sport_center.sport_bookings b
    WHERE ${groupRef ? "b.group_ref=$1" : "b.id=$1"} ORDER BY b.id`, [groupRef ?? entryId])).rows;
  const initialIds = initial.map((row: Row) => Number(row.id));
  // Payment confirmation locks receipt, then group, then booking. Keep that order.
  const payments = (await client.query(paymentSelect + (lock ? " FOR UPDATE" : ""), [initialIds])).rows;
  const group = groupRef ? (await client.query(`SELECT group_ref FROM sport_center.booking_groups WHERE group_ref=$1${lock ? " FOR UPDATE" : ""}`, [groupRef])).rows[0] : null;
  const rows = lock ? (await client.query(`SELECT b.* FROM sport_center.sport_bookings b
    WHERE ${groupRef ? "b.group_ref=$1" : "b.id=$1"} ORDER BY b.id FOR UPDATE`, [groupRef ?? entryId])).rows : initial;
  const bookingIds = rows.map((row: Row) => Number(row.id));
  if (JSON.stringify(initialIds) !== JSON.stringify(bookingIds) || rows.some((row: Row) => (row.group_ref || null) !== groupRef))
    return fail(409, "REFUND_SCOPE_CHANGED", "Cakupan booking berubah. Buat ulang permintaan setelah data diperiksa.");
  if (lock) {
    const currentIds = (await client.query(paymentSelect, [bookingIds])).rows.map((row: Row) => Number(row.id));
    if (JSON.stringify(currentIds) !== JSON.stringify(payments.map((row: Row) => Number(row.id))))
      return fail(409, "REFUND_SCOPE_CHANGED", "Daftar pembayaran berubah. Muat ulang permintaan.");
  }
  const blockers: Blocker[] = [];
  const block = (code: string, message: string) => blockers.push({ code, message });
  const confirmed = payments.filter((row: Row) => row.status === "confirmed");
  if (groupRef && !group) block("REFUND_GROUP_NOT_FOUND", "Data grup booking belum lengkap.");
  if (rows.some((row: Row) => row.status === "refunded")) block("REFUND_ALREADY_COMPLETED", "Dana booking ini sudah dikembalikan.");
  if (!confirmed.length) block("REFUND_NO_CONFIRMED_PAYMENT", "Belum ada pembayaran terkonfirmasi yang dapat dikembalikan.");
  if (payments.some((row: Row) => ["pending", "waiting_confirmation", "processing"].includes(row.status)))
    block("REFUND_UNRESOLVED_PAYMENT", "Selesaikan verifikasi atau penolakan bukti pembayaran yang masih menunggu terlebih dahulu.");
  if (confirmed.some((row: Row) => minor(row.amount) <= 0n))
    block("REFUND_AMOUNT_INVALID", "Ada receipt terkonfirmasi dengan nominal tidak valid.");
  if (rows.some((row: Row) => row.membership_id != null || row.membership_payment_id != null) ||
      confirmed.some((row: Row) => row.source_membership_payment_id != null))
    block("REFUND_MEMBERSHIP_WORKFLOW_REQUIRED", "Pembayaran membership harus ditangani melalui alur membership agar periode dan hak member tetap konsisten.");
  const invoiceLinks = (await client.query("SELECT 1 FROM sport_center.company_invoice_items WHERE booking_id=ANY($1::int[]) LIMIT 1", [bookingIds])).rows;
  if (rows.some((row: Row) => row.company_invoice_id != null) || invoiceLinks.length)
    block("REFUND_INVOICE_WORKFLOW_REQUIRED", "Booking sudah terhubung dengan invoice perusahaan. Selesaikan koreksi invoice sebelum refund booking.");
  const existing = (await client.query(`SELECT DISTINCT r.id,r.status FROM sport_center.booking_refund_requests r
    JOIN sport_center.booking_refund_scope s ON s.request_id=r.id
    WHERE s.booking_id=ANY($1::int[]) AND r.status IN ('pending','completed') AND r.id<>COALESCE($2,0)`, [bookingIds, ownRequestId ?? null])).rows;
  if (existing.some((row: Row) => row.status === "pending")) block("REFUND_REQUEST_PENDING", "Sudah ada permintaan refund yang menunggu verifikasi untuk cakupan ini.");
  if (existing.some((row: Row) => row.status === "completed")) block("REFUND_ALREADY_COMPLETED", "Receipt refund untuk pembayaran ini sudah selesai.");
  const amount = confirmed.reduce((sum: bigint, row: Row) => sum + minor(row.amount), 0n);
  if (amount > 99999999999999n) block("REFUND_AMOUNT_INVALID", "Total refund melebihi batas nominal yang didukung.");
  return { bookingId: bookingIds[0]!, bookingIds, orderNumbers: rows.map((row: Row) => String(row.order_number)),
    groupRef, kind: groupRef ? "group" : "booking", amount: money(amount), currency: "IDR", paymentCount: confirmed.length,
    eligible: !blockers.length, blockers, rows, payments: confirmed, scopeKey: groupRef ? `group:${groupRef}` : `booking:${bookingIds[0]}` };
}
function publicScope(scope: Scope) {
  const { rows, payments, scopeKey, ...result } = scope;
  return result;
}
function requireEligible(scope: Scope): void {
  if (!scope.eligible) { const first = scope.blockers[0]!; fail(409, first.code, first.message, { blockers: scope.blockers }); }
}
function receiptAllocations(scope: Scope): Map<number, string> {
  const total = minor(scope.amount);
  const weights = scope.rows.map(row => ({ id: Number(row.id), weight: minor(row.net_amount ?? row.grand_total ?? row.total_price) }));
  const sum = weights.reduce((value, row) => value + row.weight, 0n);
  if (sum <= 0n) return fail(409, "REFUND_SCOPE_AMOUNT_INVALID", "Nilai booking tidak cukup jelas untuk membagi catatan refund grup.");
  const allocations = weights.map(row => ({ id: row.id, amount: total * row.weight / sum, remainder: total * row.weight % sum }));
  let remainder = total - allocations.reduce((value, row) => value + row.amount, 0n);
  for (const row of [...allocations].sort((a, b) => a.remainder === b.remainder ? a.id - b.id : a.remainder > b.remainder ? -1 : 1)) {
    if (remainder-- > 0n) row.amount++;
  }
  return new Map(allocations.map(row => [row.id, money(row.amount)]));
}
async function audit(client: PoolClient, context: RefundActorContext, actor: Actor, requestId: number,
  action: string, before: unknown, after: unknown): Promise<void> {
  // Mandatory audit belongs to the business transaction; failures roll everything back.
  await client.query(`INSERT INTO sport_center.audit_logs(user_id,user_name,user_role,action,entity,entity_id,"before","after",ip_address,user_agent)
    VALUES($1,$2,$3,$4,'booking_refund_request',$5,$6::jsonb,$7::jsonb,$8,$9)`,
  [actor.id, actor.name, actor.role, action, requestId, JSON.stringify(before), JSON.stringify(after), context.ipAddress ?? null, context.userAgent ?? null]);
}
const requestSelect = `SELECT r.*,
  ARRAY(SELECT s.booking_id FROM sport_center.booking_refund_scope s WHERE s.request_id=r.id ORDER BY s.booking_id) AS booking_ids,
  ARRAY(SELECT s.order_number FROM sport_center.booking_refund_scope s WHERE s.request_id=r.id ORDER BY s.booking_id) AS order_numbers
  FROM sport_center.booking_refund_requests r`;
async function hydrateRequests(client: PoolClient, headers: Row[], actor: Actor): Promise<Row[]> {
  if (!headers.length) return [];
  const accessRows = (await client.query(`SELECT scope.request_id,a.access_id,a.access_state,a.activated_at,
    EXISTS(SELECT 1 FROM sport_center.x904_user_commands c WHERE c.device_serial=a.device_serial
      AND c.user_pin=a.user_pin AND c.payload->>'accessId'=a.access_id::text
      AND c.command_type='ACTIVATE_USER' AND c.state IN ('queued','claimed')) AS activation_inflight,
    EXISTS(SELECT 1 FROM sport_center.x904_user_commands c WHERE c.device_serial=a.device_serial
      AND c.user_pin=a.user_pin AND c.payload->>'accessId'=a.access_id::text
      AND c.command_type='ACTIVATE_USER' AND c.state='completed'
      AND c.result->>'readBackConfirmed'='true' AND c.result->>'afterGroup'='1'
      AND c.result->>'deviceUid'=a.device_uid::text) AS activation_proven,
    EXISTS(SELECT 1 FROM sport_center.x904_user_commands c WHERE c.device_serial=a.device_serial
      AND c.user_pin=a.user_pin AND c.payload->>'accessId'=a.access_id::text
      AND c.command_type='ACTIVATE_USER' AND (coalesce(c.attempts,0)>0 OR c.lease_token IS NOT NULL
        OR c.state IN ('claimed','failed','completed','needs_review'))) AS activation_attempted,
    EXISTS(SELECT 1 FROM sport_center.x904_user_commands c
      CROSS JOIN LATERAL (SELECT observed_at,user_count,users FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial=a.device_serial ORDER BY snapshot_id DESC LIMIT 1) snap
      WHERE a.access_state='expired' AND c.device_serial=a.device_serial AND c.user_pin=a.user_pin
        AND c.payload->>'accessId'=a.access_id::text AND c.command_type='SUSPEND_USER' AND c.state='completed'
        AND c.completed_at IS NOT NULL AND c.result->>'readBackConfirmed'='true'
        AND c.result->>'afterGroup'='2' AND c.result->>'deviceUid'=a.device_uid::text
        AND snap.observed_at>c.completed_at AND snap.observed_at>=now()-interval '10 minutes' AND snap.observed_at<=now()
        AND jsonb_typeof(snap.users)='array'
        AND jsonb_array_length(CASE WHEN jsonb_typeof(snap.users)='array' THEN snap.users ELSE '[]'::jsonb END)=snap.user_count
        AND (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(snap.users)='array' THEN snap.users ELSE '[]'::jsonb END) u WHERE u->>'pin'=a.user_pin)=1
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(snap.users)='array' THEN snap.users ELSE '[]'::jsonb END) u
          WHERE u->>'pin'=a.user_pin AND u->>'group'='2' AND u->>'role'='0' AND u->>'enabled'='true'
          AND upper(regexp_replace(btrim(u->>'name'),'\\s+',' ','g'))=upper(regexp_replace(btrim(a.verified_name),'\\s+',' ','g')))
        AND NOT EXISTS(SELECT 1 FROM sport_center.x904_user_commands newer WHERE newer.device_serial=a.device_serial
          AND newer.user_pin=a.user_pin AND (newer.created_at>c.created_at OR newer.state IN ('queued','claimed')))
    ) AS closed_proven
    FROM sport_center.booking_refund_scope scope
    JOIN sport_center.x904_nonmember_daily_access a ON a.booking_id=scope.booking_id
    WHERE scope.request_id=ANY($1::int[])`, [headers.map(row => Number(row.id))])).rows;
  return headers.map(row => {
    const grants = accessRows.filter((value: Row) => Number(value.request_id) === Number(row.id));
    let pendingCount = 0, reviewCount = 0, closedCount = 0, notActivatedCount = 0;
    for (const grant of grants) {
      if (grant.access_state === "review_required") reviewCount++;
      else if (grant.closed_proven) closedCount++;
      else if (!grant.activated_at && !grant.activation_proven && !grant.activation_inflight && !grant.activation_attempted) notActivatedCount++;
      else if (!grant.activated_at && !grant.activation_proven && !grant.activation_inflight && grant.activation_attempted) reviewCount++;
      else pendingCount++;
    }
    const accessState = !grants.length ? "not_applicable" : reviewCount ? "review_required" : pendingCount ? "closing_pending"
      : closedCount ? "closed" : "not_activated";
    return {
      id: Number(row.id), status: row.status, bookingId: Number(row.booking_id), bookingIds: row.booking_ids.map(Number),
      orderNumbers: row.order_numbers, groupRef: row.group_ref, amount: money(minor(row.amount)), currency: "IDR", reason: row.reason,
      recipient: { name: row.recipient_name, bankName: row.recipient_bank_name, accountNumber: row.recipient_account_number },
      requestedBy: { id: Number(row.requested_by_user_id), name: row.requested_by_name, role: row.requested_by_role },
      createdAt: iso(row.created_at), completedAt: iso(row.completed_at),
      verifiedBy: row.verified_by_user_id == null ? null : { id: Number(row.verified_by_user_id), name: row.verified_by_name, role: row.verified_by_role },
      refundNumber: row.refund_number, bankMutationId: row.bank_mutation_id == null ? null : Number(row.bank_mutation_id),
      transferReference: row.transfer_reference, proofUrl: row.proof_url,
      access: { state: accessState, pendingCount, reviewCount, closedCount, notActivatedCount, closureRequested: row.status === "completed" },
      canVerify: finance(actor) && row.status === "pending", canVoid: finance(actor) && row.status === "pending",
    };
  });
}
async function requestDto(client: PoolClient, id: number, actor: Actor): Promise<Row> {
  const rows = (await client.query(requestSelect + " WHERE r.id=$1", [id])).rows;
  if (!rows.length) return fail(404, "REFUND_REQUEST_NOT_FOUND", "Permintaan refund tidak ditemukan.");
  return (await hydrateRequests(client, rows, actor))[0]!;
}
export async function getBookingRefunds(bookingId: number, context: RefundActorContext) {
  return transaction(context, false, async (client, actor) => {
    const scope = await loadScope(client, refundPositiveId(bookingId));
    const rows = (await client.query(requestSelect + ` WHERE EXISTS(SELECT 1 FROM sport_center.booking_refund_scope s
      WHERE s.request_id=r.id AND s.booking_id=ANY($1::int[])) ORDER BY r.created_at DESC,r.id DESC`, [scope.bookingIds])).rows;
    return { capabilities: { canRequest: true, canVerify: finance(actor) }, scope: publicScope(scope), requests: await hydrateRequests(client, rows, actor) };
  });
}
export async function listBookingRefunds(input: { status?: unknown; limit?: unknown; offset?: unknown }, context: RefundActorContext) {
  const status = String(input.status ?? "pending");
  if (!["pending", "completed", "voided", "all"].includes(status)) fail(400, "REFUND_FILTER_INVALID", "Filter refund tidak valid.");
  const limit = Number(input.limit ?? 50), offset = Number(input.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 100000)
    fail(400, "REFUND_FILTER_INVALID", "Batas halaman refund tidak valid.");
  return transaction(context, false, async (client, actor) => {
    const where = " WHERE ($1='all' OR r.status=$1)";
    const rows = (await client.query(requestSelect + where + " ORDER BY r.created_at DESC,r.id DESC LIMIT $2 OFFSET $3", [status, limit, offset])).rows;
    const total = Number((await client.query("SELECT count(*) FROM sport_center.booking_refund_requests r" + where, [status])).rows[0].count);
    return { capabilities: { canRequest: true, canVerify: finance(actor) }, requests: await hydrateRequests(client, rows, actor), total, limit, offset };
  });
}
export async function requestBookingRefund(bookingId: number, input: unknown, context: RefundActorContext) {
  const entryId = refundPositiveId(bookingId), body = inputObject(input), recipient = inputObject(body.recipient);
  if (["amount", "paymentIds", "bookingIds", "currency", "status"].some(key => Object.prototype.hasOwnProperty.call(body, key)))
    fail(400, "REFUND_AMOUNT_SERVER_FIXED", "Nominal dan cakupan refund penuh ditentukan server dari pembayaran terkonfirmasi.");
  const reason = text(body.reason, "Alasan refund"), idempotencyKey = text(body.idempotencyKey, "Kunci permintaan", 128);
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) fail(400, "REFUND_IDEMPOTENCY_INVALID", "Kunci permintaan tidak valid.");
  const name = text(recipient.name, "Nama penerima", 160), bankName = text(recipient.bankName, "Bank penerima", 120);
  const accountNumber = text(recipient.accountNumber, "Rekening penerima", 60).replace(/[\s-]/g, "");
  if (!/^\d{5,40}$/.test(accountNumber)) fail(400, "REFUND_RECIPIENT_INVALID", "Nomor rekening penerima harus berupa 5–40 digit.");
  const fingerprint = sha({ entryId, reason, name, bankName, accountNumber, actorId: context.userId });
  return transaction(context, true, async (client, actor) => {
    const prior = (await client.query("SELECT id,idempotency_fingerprint FROM sport_center.booking_refund_requests WHERE idempotency_key=$1 FOR UPDATE", [idempotencyKey])).rows[0];
    if (prior) {
      if (prior.idempotency_fingerprint !== fingerprint) fail(409, "REFUND_IDEMPOTENCY_CONFLICT", "Kunci permintaan sudah dipakai untuk data berbeda.");
      return { success: true, alreadyExists: true, request: await requestDto(client, Number(prior.id), actor) };
    }
    const scope = await loadScope(client, entryId, true);
    requireEligible(scope);
    const allocations = receiptAllocations(scope);
    const created = (await client.query(`INSERT INTO sport_center.booking_refund_requests
      (booking_id,group_ref,scope_key,amount,reason,recipient_name,recipient_bank_name,recipient_account_number,
       idempotency_key,idempotency_fingerprint,requested_by_user_id,requested_by_name,requested_by_role)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [scope.bookingId, scope.groupRef, scope.scopeKey, scope.amount, reason, name, bankName, accountNumber,
       idempotencyKey, fingerprint, actor.id, actor.name, actor.role])).rows[0];
    const requestId = Number(created.id);
    for (const booking of scope.rows) await client.query(`INSERT INTO sport_center.booking_refund_scope
      (request_id,booking_id,order_number,initial_status,refund_amount,booking_snapshot) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
      [requestId, booking.id, booking.order_number, booking.status, allocations.get(Number(booking.id)), JSON.stringify(booking)]);
    for (const payment of scope.payments) {
      const snapshot = paymentSnapshot(payment);
      await client.query(`INSERT INTO sport_center.booking_refund_payments
        (request_id,payment_id,booking_id,amount,payment_snapshot,payment_fingerprint) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
        [requestId, payment.id, payment.booking_id, snapshot.amount, JSON.stringify(snapshot), sha(snapshot)]);
    }
    await audit(client, context, actor, requestId, "BOOKING_REFUND_REQUESTED", null,
      { bookingIds: scope.bookingIds, paymentIds: scope.payments.map(row => row.id), amount: scope.amount, reason, recipient: { name, bankName, accountNumber } });
    return { success: true, alreadyExists: false, request: await requestDto(client, requestId, actor) };
  });
}
export async function getRefundBankCandidates(requestId: number, context: RefundActorContext) {
  return transaction(context, false, async (client, actor) => {
    requireFinance(actor);
    const request = (await client.query("SELECT * FROM sport_center.booking_refund_requests WHERE id=$1", [refundPositiveId(requestId)])).rows[0];
    if (!request) return fail(404, "REFUND_REQUEST_NOT_FOUND", "Permintaan refund tidak ditemukan.");
    if (request.status !== "pending") return { requestId, amount: money(minor(request.amount)), currency: "IDR", candidates: [] };
    const scope = (await client.query("SELECT booking_id FROM sport_center.booking_refund_scope WHERE request_id=$1", [requestId])).rows.map(row => Number(row.booking_id));
    const companies = (await client.query(`SELECT DISTINCT p.company_id FROM sport_center.booking_refund_payments rp
      JOIN sport_center.sport_payments p ON p.id=rp.payment_id WHERE rp.request_id=$1 AND p.company_id IS NOT NULL`, [requestId])).rows.map(row => Number(row.company_id));
    const rows = (await client.query(`SELECT m.* FROM sport_center.bank_mutations m
      WHERE m.direction='OUT' AND m.amount=$1::numeric AND m.status::text IN ('unmatched','matched','need_review','auto_matched','approved')
        AND (m.transaction_type IS NULL OR m.transaction_type='REFUND')
        AND m.matched_payment_id IS NULL AND (m.matched_order_id IS NULL OR m.matched_order_id=ANY($2::int[]))
        AND (m.company_id IS NULL OR m.company_id=ANY($3::int[]))
        AND coalesce(to_jsonb(m)->>'uat_marker','')=''
        AND lower(coalesce(to_jsonb(m)->>'source_classification','')) NOT IN ('synthetic','uat','test','self_generated','internal_projection')
        AND NOT EXISTS(SELECT 1 FROM sport_center.bank_reconciliation_matches matched
          WHERE matched.mutation_id=m.id AND matched.status::text='approved'
            AND (matched.candidate_type::text<>'expense' OR (matched.candidate_id<>900002 AND NOT matched.candidate_id=ANY($2::int[]))))
        AND NOT EXISTS(SELECT 1 FROM public.sport_refunds r WHERE r.bank_mutation_id=m.id AND r.sc_refund_request_id IS NOT NULL)
      ORDER BY m.transaction_date DESC,m.id DESC LIMIT 100`, [request.amount, scope, companies])).rows;
    return { requestId, amount: money(minor(request.amount)), currency: "IDR", candidates: rows.map(row => ({
      id: Number(row.id), transactionDate: row.transaction_date, description: row.description,
      amount: money(minor(row.amount)), bankAccountId: row.bank_account_id, companyId: row.company_id,
      status: row.status, approvedAt: iso(row.approved_at), approvedBy: row.approved_by,
      uploadedProofUrl: row.uploaded_proof_url, transferReference: row.provider_order_id || null,
    })) };
  });
}
export async function verifyBookingRefund(requestId: number, input: unknown, context: RefundActorContext) {
  const id = refundPositiveId(requestId), body = inputObject(input);
  const bankMutationId = refundPositiveId(body.bankMutationId);
  const transferReference = text(body.transferReference, "Referensi transfer bank", 200).replace(/\s+/g, " ").toUpperCase();
  const proofUrl = text(body.proofUrl, "Bukti transfer bank", 2000);
  try { if (new URL(proofUrl).protocol !== "https:") throw Error(); }
  catch { fail(400, "REFUND_PROOF_INVALID", "Unggah bukti transfer atau gunakan tautan HTTPS yang valid."); }
  if (body.recipientConfirmed !== true) fail(400, "REFUND_RECIPIENT_VERIFICATION_REQUIRED", "Finance harus mencocokkan penerima dan rekening dengan bukti transfer.");
  if (Object.prototype.hasOwnProperty.call(body, "amount")) fail(400, "REFUND_AMOUNT_SERVER_FIXED", "Nominal refund tidak boleh diubah pada verifikasi.");
  return transaction(context, true, async (client, actor) => {
    requireFinance(actor);
    const request = (await client.query("SELECT * FROM sport_center.booking_refund_requests WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!request) return fail(404, "REFUND_REQUEST_NOT_FOUND", "Permintaan refund tidak ditemukan.");
    if (request.status === "completed") {
      if (Number(request.bank_mutation_id) !== bankMutationId || request.transfer_reference !== transferReference || request.proof_url !== proofUrl)
        return fail(409, "REFUND_ALREADY_COMPLETED", "Refund sudah selesai dengan bukti tersimpan; bukti tidak boleh diganti.");
      return { success: true, alreadyCompleted: true, request: await requestDto(client, id, actor) };
    }
    if (request.status !== "pending") return fail(409, "REFUND_REQUEST_FINAL", "Permintaan refund ini sudah dibatalkan.");
    const scope = await loadScope(client, Number(request.booking_id), true, id);
    requireEligible(scope);
    const savedScope = (await client.query("SELECT * FROM sport_center.booking_refund_scope WHERE request_id=$1 ORDER BY booking_id", [id])).rows;
    const savedPayments = (await client.query("SELECT * FROM sport_center.booking_refund_payments WHERE request_id=$1 ORDER BY payment_id FOR UPDATE", [id])).rows;
    if (JSON.stringify(scope.bookingIds) !== JSON.stringify(savedScope.map(row => Number(row.booking_id))) ||
        scope.rows.some((row, index) => sha(bookingFacts(row)) !== sha(bookingFacts(savedScope[index]?.booking_snapshot ?? {}))) ||
        scope.groupRef !== request.group_ref || minor(scope.amount) !== minor(request.amount) ||
        scope.payments.length !== savedPayments.length || scope.payments.some((payment, index) =>
          Number(payment.id) !== Number(savedPayments[index]?.payment_id) || sha(paymentSnapshot(payment)) !== savedPayments[index]?.payment_fingerprint || !savedPayments[index]?.reserved))
      return fail(409, "REFUND_SCOPE_CHANGED", "Pembayaran atau cakupan booking berubah sejak permintaan dibuat. Batalkan permintaan dan periksa ulang sebelum membuat yang baru.");
    const bankBefore = (await client.query("SELECT * FROM sport_center.bank_mutations WHERE id=$1 FOR UPDATE", [bankMutationId])).rows[0];
    if (!bankBefore || bankBefore.direction !== "OUT" || !["unmatched", "matched", "need_review", "auto_matched", "approved"].includes(bankBefore.status) ||
        (bankBefore.transaction_type != null && bankBefore.transaction_type !== "REFUND") ||
        bankBefore.matched_payment_id != null || (bankBefore.matched_order_id != null && !scope.bookingIds.includes(Number(bankBefore.matched_order_id))) ||
        minor(bankBefore.amount) !== minor(request.amount))
      return fail(409, "REFUND_BANK_EVIDENCE_CONFLICT", "Mutasi bank bukan pengeluaran refund yang cocok atau sudah terhubung dengan transaksi lain.");
    const approvedMatches = (await client.query(`SELECT candidate_type::text,candidate_id
      FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1 AND status::text='approved' FOR UPDATE`, [bankMutationId])).rows;
    if (approvedMatches.some(match => match.candidate_type !== "expense" ||
      (Number(match.candidate_id) !== 900002 && !scope.bookingIds.includes(Number(match.candidate_id)))))
      return fail(409, "REFUND_BANK_MATCH_CONFLICT", "Mutasi bank sudah disetujui untuk transaksi lain.");
    // Finance approval is part of this transaction, never a prior generic bank-post action.
    // The ledger helper subsequently checks provenance, account/company, period,
    // original journals, exact evidence and unique consumption. Any failure rolls this back.
    if (bankBefore.status !== "approved") await client.query(`UPDATE sport_center.bank_mutations
      SET status='approved',transaction_type='REFUND',approved_by=$2,approved_at=now(),updated_at=now()
      WHERE id=$1 AND status::text IN ('unmatched','matched','need_review','auto_matched')`, [bankMutationId, actor.name]);
    else if (bankBefore.transaction_type !== "REFUND") await client.query("UPDATE sport_center.bank_mutations SET transaction_type='REFUND',updated_at=now() WHERE id=$1", [bankMutationId]);
    // The statement date is the financial occurrence date. Verification time is
    // recorded separately; yesterday's genuine transfer may be verified today.
    const bankDate = String(bankBefore.transaction_date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(bankDate))
      return fail(409, "REFUND_BANK_DATE_INVALID", "Tanggal pada mutasi bank tidak valid.");
    const refundDate = new Date(`${bankDate}T00:00:00+07:00`);
    if (!Number.isFinite(refundDate.getTime()) ||
        new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(refundDate) !== bankDate)
      return fail(409, "REFUND_BANK_DATE_INVALID", "Tanggal pada mutasi bank tidak valid.");
    const refundedAt = refundDate.toISOString();
    const receipt = await postVerifiedBookingRefund(client, {
      requestId: id, bookingIds: scope.bookingIds, paymentIds: scope.payments.map(row => Number(row.id)), expectedAmount: scope.amount,
      bankMutationId, actorUserId: actor.id, actorName: actor.name, reason: request.reason,
      transferReference, proofUrl, refundedAt,
    });
    if (minor(receipt.amount) !== minor(request.amount)) return fail(409, "REFUND_LEDGER_AMOUNT_MISMATCH", "Nominal receipt refund tidak sesuai permintaan.");
    await client.query("SELECT access_id FROM sport_center.x904_nonmember_daily_access WHERE booking_id=ANY($1::int[]) ORDER BY access_id FOR UPDATE", [scope.bookingIds]);
    await client.query(`UPDATE sport_center.x904_user_commands c SET state='cancelled',completed_at=now(),
      result=jsonb_build_object('readBackConfirmed',false,'errorCode','BOOKING_REFUNDED','refundRequestId',$2::int)
      FROM sport_center.x904_nonmember_daily_access a
      WHERE a.booking_id=ANY($1::int[]) AND c.device_serial=a.device_serial AND c.user_pin=a.user_pin
        AND c.payload->>'accessId'=a.access_id::text AND c.payload->>'expectedUid'=a.device_uid::text
        AND c.payload->>'source'='AUTO_NONMEMBER_GYM_12H' AND c.command_type='ACTIVATE_USER' AND c.state='queued'`, [scope.bookingIds, id]);
    // A missing UPDATE policy can silently leave a queued activation in place.
    // Read without a row lock: FOR UPDATE would apply that same UPDATE policy.
    const queuedActivation = await client.query(`SELECT c.command_id
      FROM sport_center.x904_user_commands c
      JOIN sport_center.x904_nonmember_daily_access a
        ON c.device_serial=a.device_serial AND c.user_pin=a.user_pin
      WHERE a.booking_id=ANY($1::int[])
        AND c.payload->>'accessId'=a.access_id::text AND c.payload->>'expectedUid'=a.device_uid::text
        AND c.payload->>'source'='AUTO_NONMEMBER_GYM_12H' AND c.command_type='ACTIVATE_USER' AND c.state='queued'
      LIMIT 1`, [scope.bookingIds]);
    if (queuedActivation.rows.length) return fail(409, "REFUND_ACCESS_QUEUE_NOT_CANCELLED",
      "Antrian aktivasi akses belum berhasil dibatalkan. Refund belum dapat diselesaikan; periksa akses perangkat sebelum mencoba kembali.");
    for (const booking of scope.rows) {
      const note = `[REFUND ${receipt.refundNumber}] ${request.reason}`;
      await client.query(`UPDATE sport_center.sport_bookings SET status='refunded',updated_at=now(),
        admin_notes=concat_ws(E'\\n',nullif(btrim(admin_notes),''),$2::text) WHERE id=$1`, [booking.id, note]);
      await client.query(`INSERT INTO sport_center.booking_history(booking_id,from_status,to_status,changed_by,changed_by_name,note)
        VALUES($1,$2,'refunded',$3,$4,$5)`, [booking.id, booking.status, actor.id, actor.name, note]);
      const saved = savedScope.find(row => Number(row.booking_id) === Number(booking.id))!;
      const cancellation = await client.query(`INSERT INTO sport_center.booking_cancellations
        (booking_id,cancelled_by,cancelled_by_user_id,reason,refund_amount,refund_status)
        VALUES($1,'admin',$2,$3,$4,'completed')
        ON CONFLICT(booking_id) DO UPDATE SET cancelled_by='admin',cancelled_by_user_id=excluded.cancelled_by_user_id,
          reason=excluded.reason,refund_amount=excluded.refund_amount,refund_status='completed'
        WHERE sport_center.booking_cancellations.refund_status IN ('none','pending')
          AND sport_center.booking_cancellations.refund_amount=0 RETURNING id`,
        [booking.id, actor.id, note, saved.refund_amount]);
      if (cancellation.rows.length !== 1) fail(409, "REFUND_CANCELLATION_RECEIPT_CONFLICT", "Catatan pembatalan sudah mempunyai pengembalian dana lain.");
    }
    if (scope.groupRef) await client.query(`UPDATE sport_center.booking_groups SET status='cancelled',updated_at=now(),
      notes=concat_ws(E'\\n',nullif(btrim(notes),''),$2::text) WHERE group_ref=$1`, [scope.groupRef, `[REFUND ${receipt.refundNumber}] ${request.reason}`]);
    const mirrors = await client.query(`UPDATE public.sport_bookings SET status='refunded',payment_status='refunded',updated_at=now()
      WHERE sc_booking_id=ANY($1::int[]) RETURNING sc_booking_id`, [scope.bookingIds]);
    if (mirrors.rows.length !== scope.bookingIds.length) fail(409, "REFUND_BOOKING_MIRROR_MISMATCH", "Mirror booking tidak lengkap; refund dibatalkan secara atomik.");
    await client.query(`UPDATE sport_center.booking_refund_requests SET status='completed',bank_mutation_id=$2,
      transfer_reference=$3,proof_url=$4,public_refund_id=$5,refund_number=$6,canonical_entry_ids=$7::int[],bank_journal_id=$8,
      verified_by_user_id=$9,verified_by_name=$10,verified_by_role=$11,completed_at=now(),updated_at=now() WHERE id=$1`,
      [id, bankMutationId, transferReference, proofUrl, receipt.refundId, receipt.refundNumber, receipt.entryIds, receipt.bankJournalId, actor.id, actor.name, actor.role]);
    await audit(client, context, actor, id, "BOOKING_REFUND_VERIFIED",
      { bookingStatuses: scope.rows.map(row => ({ id: row.id, status: row.status })), bank: bankBefore },
      { bookingIds: scope.bookingIds, paymentIds: scope.payments.map(row => row.id), amount: scope.amount,
        publicRefundId: receipt.refundId, refundNumber: receipt.refundNumber, bankMutationId, transferReference,
        recipientConfirmed: true, entryIds: receipt.entryIds, bankJournalId: receipt.bankJournalId,
        accessClosure: "await_existing_worker_and_verified_device_ack", physicalVisReturnRecorded: false });
    return { success: true, alreadyCompleted: false, request: await requestDto(client, id, actor) };
  });
}
export async function voidBookingRefund(requestId: number, input: unknown, context: RefundActorContext) {
  const id = refundPositiveId(requestId), reason = text(inputObject(input).reason, "Alasan membatalkan permintaan");
  return transaction(context, true, async (client, actor) => {
    requireFinance(actor);
    const request = (await client.query("SELECT * FROM sport_center.booking_refund_requests WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!request) return fail(404, "REFUND_REQUEST_NOT_FOUND", "Permintaan refund tidak ditemukan.");
    if (request.status === "voided") return { success: true, request: await requestDto(client, id, actor) };
    if (request.status !== "pending") return fail(409, "REFUND_REQUEST_FINAL", "Refund yang sudah selesai tidak dapat dibatalkan.");
    await client.query("UPDATE sport_center.booking_refund_payments SET reserved=false WHERE request_id=$1 AND reserved", [id]);
    await client.query(`UPDATE sport_center.booking_refund_requests SET status='voided',void_reason=$2,
      voided_by_user_id=$3,voided_by_name=$4,voided_by_role=$5,voided_at=now(),updated_at=now() WHERE id=$1`, [id, reason, actor.id, actor.name, actor.role]);
    await audit(client, context, actor, id, "BOOKING_REFUND_VOIDED", { status: "pending" }, { status: "voided", reason, bookingAndPaymentUnchanged: true });
    return { success: true, request: await requestDto(client, id, actor) };
  });
}
