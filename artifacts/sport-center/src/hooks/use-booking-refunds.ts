import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetBookingQueryKey, getListBankMutationsQueryKey, getListBookingsQueryKey } from "@workspace/api-client-react";
import { getToken } from "@/lib/auth";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "/api").replace(/\/$/, "");

export type RefundStatus = "pending" | "completed" | "voided";
export type RefundStatusFilter = RefundStatus | "all";
export interface RefundCapabilities { canRequest: boolean; canVerify: boolean }
export interface RefundActor { id: number; name: string; role: string }
export interface RefundRecipient { name: string; bankName: string; accountNumber: string }
export interface RefundAccess {
  state: "not_applicable" | "not_activated" | "closing_pending" | "review_required" | "closed";
  pendingCount: number;
  reviewCount: number;
  closedCount: number;
}
export interface BookingRefundRequest {
  id: number;
  status: RefundStatus;
  bookingId: number;
  bookingIds: number[];
  orderNumbers: string[];
  groupRef: string | null;
  amount: string;
  currency: "IDR";
  reason: string;
  recipient: RefundRecipient;
  requestedBy: RefundActor;
  createdAt: string;
  completedAt: string | null;
  verifiedBy: RefundActor | null;
  refundNumber: string | null;
  bankMutationId: number | null;
  transferReference: string | null;
  proofUrl: string | null;
  access: RefundAccess;
  canVerify: boolean;
  canVoid: boolean;
}
export interface BookingRefundSummary {
  capabilities: RefundCapabilities;
  scope: {
    bookingId: number;
    bookingIds: number[];
    orderNumbers: string[];
    groupRef: string | null;
    kind: "booking" | "group";
    amount: string;
    currency: "IDR";
    paymentCount: number;
    eligible: boolean;
    blockers: Array<{ code: string; message: string }>;
  };
  requests: BookingRefundRequest[];
}
export interface BookingRefundList {
  capabilities: RefundCapabilities;
  requests: BookingRefundRequest[];
  total: number;
  limit: number;
  offset: number;
}
export interface RefundBankCandidate {
  id: number;
  transactionDate: string;
  description: string;
  amount: string;
  bankAccountId: string | null;
  companyId: number | null;
  approvedAt: string | null;
  approvedBy: string | null;
  uploadedProofUrl: string | null;
  transferReference: string | null;
}
export interface RefundBankCandidates {
  requestId: number;
  amount: string;
  currency: "IDR";
  candidates: RefundBankCandidate[];
}
export interface RefundMutationResult {
  success: true;
  request: BookingRefundRequest;
  alreadyExists?: boolean;
  alreadyCompleted?: boolean;
}
export interface CreateBookingRefundInput {
  idempotencyKey: string;
  reason: string;
  recipient: RefundRecipient;
}
export interface VerifyBookingRefundInput {
  bankMutationId: number;
  transferReference: string;
  proofUrl: string;
  recipientConfirmed: true;
}

export class BookingRefundApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public details?: unknown) {
    super(message);
    this.name = "BookingRefundApiError";
  }
}

async function refundRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${getToken() ?? ""}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new BookingRefundApiError(
      data?.error ?? (response.status === 403 ? "Akun ini tidak berwenang memproses pengembalian dana." : "Pengembalian dana belum dapat diproses. Coba muat ulang."),
      response.status, data?.code, data?.details,
    );
  }
  if (!data) throw new BookingRefundApiError("Respons pengembalian dana tidak lengkap. Muat ulang untuk memeriksa hasilnya.", response.status);
  return data as T;
}

export const bookingRefundKeys = {
  all: ["booking-refunds"] as const,
  booking: (id: number) => ["booking-refunds", "booking", id] as const,
  queue: (status: RefundStatusFilter, offset: number, limit: number) => ["booking-refunds", "queue", status, offset, limit] as const,
  candidates: (id: number) => ["booking-refunds", "bank-candidates", id] as const,
};

function needsRefresh(request: BookingRefundRequest) {
  return request.status === "pending" || request.access.state === "closing_pending" || request.access.state === "review_required";
}

export function useBookingRefunds(bookingId: number) {
  return useQuery<BookingRefundSummary>({
    queryKey: bookingRefundKeys.booking(bookingId),
    queryFn: ({ signal }) => refundRequest<BookingRefundSummary>(`/bookings/${bookingId}/refunds`, { signal }),
    enabled: Number.isSafeInteger(bookingId) && bookingId > 0,
    staleTime: 10_000,
    retry: false,
    refetchInterval: (query) => query.state.data?.requests.some(needsRefresh) ? 15_000 : false,
  });
}

export function useBookingRefundQueue(status: RefundStatusFilter, offset = 0, limit = 20) {
  return useQuery<BookingRefundList>({
    queryKey: bookingRefundKeys.queue(status, offset, limit),
    queryFn: ({ signal }) => refundRequest<BookingRefundList>(`/booking-refunds?status=${status}&limit=${limit}&offset=${offset}`, { signal }),
    staleTime: 10_000,
    retry: false,
    refetchInterval: (query) => query.state.data?.requests.some(needsRefresh) ? 15_000 : false,
  });
}

export function useRefundBankCandidates(requestId: number, enabled: boolean) {
  return useQuery<RefundBankCandidates>({
    queryKey: bookingRefundKeys.candidates(requestId),
    queryFn: ({ signal }) => refundRequest<RefundBankCandidates>(`/booking-refunds/${requestId}/bank-candidates`, { signal }),
    enabled: enabled && Number.isSafeInteger(requestId) && requestId > 0,
    staleTime: 10_000,
    retry: false,
  });
}

function useRefreshRefundData() {
  const client = useQueryClient();
  return async (result: RefundMutationResult) => {
    await Promise.all([
      client.invalidateQueries({ queryKey: bookingRefundKeys.all }),
      client.invalidateQueries({ queryKey: getListBookingsQueryKey() }),
      client.invalidateQueries({ queryKey: getListBankMutationsQueryKey() }),
      client.invalidateQueries({ queryKey: ["booking-groups"] }),
      ...result.request.bookingIds.flatMap((id) => [
        client.invalidateQueries({ queryKey: getGetBookingQueryKey(id) }),
        client.invalidateQueries({ queryKey: ["admin-gym-paid-access", id] }),
      ]),
      ...result.request.orderNumbers.flatMap((order) => [
        client.invalidateQueries({ queryKey: ["admin-gym-guest-detail", order] }),
        client.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", order] }),
      ]),
    ]);
  };
}

export function useRequestBookingRefund(bookingId: number) {
  const refresh = useRefreshRefundData();
  return useMutation({
    mutationFn: (input: CreateBookingRefundInput) => refundRequest<RefundMutationResult>(`/bookings/${bookingId}/refunds`, {
      method: "POST", body: JSON.stringify(input),
    }),
    onSuccess: refresh,
    retry: false,
  });
}

export function useVerifyBookingRefund(requestId: number) {
  const refresh = useRefreshRefundData();
  return useMutation({
    mutationFn: (input: VerifyBookingRefundInput) => refundRequest<RefundMutationResult>(`/booking-refunds/${requestId}/verify`, {
      method: "POST", body: JSON.stringify(input),
    }),
    onSuccess: refresh,
    retry: false,
  });
}

export function useVoidBookingRefund(requestId: number) {
  const refresh = useRefreshRefundData();
  return useMutation({
    mutationFn: (reason: string) => refundRequest<RefundMutationResult>(`/booking-refunds/${requestId}/void`, {
      method: "POST", body: JSON.stringify({ reason }),
    }),
    onSuccess: refresh,
    retry: false,
  });
}

export async function uploadBookingRefundProof(file: File): Promise<string> {
  const form = new FormData();
  form.append("proof", file);
  const response = await fetch(`${API_BASE}/payments/proof-upload`, {
    method: "POST", headers: { Authorization: `Bearer ${getToken() ?? ""}` }, body: form,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new BookingRefundApiError(data?.error ?? "Bukti transfer belum berhasil diunggah.", response.status, data?.code);
  const proof = data?.objectPath ?? data?.url;
  if (typeof proof !== "string" || !proof.trim()) throw new Error("Unggahan tidak menghasilkan bukti yang dapat disimpan. Coba unggah ulang.");
  const httpsProof = externalRefundProofUrl(proof);
  if (!httpsProof) throw new Error("Bukti unggahan belum memiliki tautan HTTPS yang dapat diverifikasi. Unggah ulang sebelum melanjutkan.");
  return httpsProof;
}

export function externalRefundProofUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

export function refundErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Pengembalian dana belum dapat diproses. Muat ulang dan coba lagi.";
}

export function formatRefundAmount(value: string): string {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 2 }).format(amount)
    : "—";
}

export function formatRefundDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta",
  }).format(date) + " WIB";
}

export function refundFinanceUrl(request: BookingRefundRequest): string {
  return `/admin/bank-reconciliation?tab=refunds&refundId=${request.id}&bookingId=${request.bookingId}`;
}
