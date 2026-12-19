import { getBookingPaymentCapture } from "@/lib/bookingPaymentCapture";
import { isRestrictedBookingQa } from "@/lib/bookingQaMode";
import { bookingTableQrisMdr } from "@/lib/bookingTableQrisMdr";
import { useState, useMemo, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import {
  useUpdateBooking,
  useUpdatePayment,
  useUpdatePaymentMetadata,
  useCheckInBooking,
  getListBookingsQueryKey,
  useGetBookingWaLogs,
} from "@workspace/api-client-react";
import { useQueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { motion, AnimatePresence } from "framer-motion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  Download,
  Search,
  Eye,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Clock,
  Ban,
  CalendarCheck,
  CreditCard,
  ExternalLink,
  X,
  User,
  Users,
  Phone,
  Mail,
  Building2,
  Hash,
  CalendarDays,
  AlertTriangle,
  FileImage,
  Trash2,
  FileText,
  Receipt,
  Plane,
  PartyPopper,
  ShieldCheck,
  RefreshCw,
  LogIn,
  Link2,
  Unlink,
  Layers,
  MessageSquare,
  Send,
  ChevronDown,
  ChevronUp,
  MessageCircle,
  CheckCircle,
  AlertCircle,
  Banknote,
  Lock as LockIcon,
  Dumbbell,
} from "lucide-react";
import { getToken, getCurrentRole } from "@/lib/auth";
import {
  calculateBookingWithholdingTax,
  calculateInclusiveInvoiceTax,
  isAdditiveLegacyTaxSnapshot,
} from "@/lib/tax";
import VerifyIdDialog from "@/components/admin/VerifyIdDialog";
import CorporateDocUpload from "@/components/CorporateDocUpload";
import { AdminQrisDetectionBanner } from "@/components/AdminQrisDetectionBanner";
import BookingRefundPanel from "@/components/admin/BookingRefundPanel";

/* ─── Status Config ────────────────────────────────────────────── */

type BookingStatus =
  | "pending_payment"
  | "waiting_confirmation"
  | "waiting_admin_approval"
  | "paid"
  | "confirmed"
  | "completed"
  | "cancelled"
  | "rejected"
  | "expired"
  | "refunded";

type InvoiceTaxSummary = {
  grandTotal: number;
  dpp: number;
  dppNilaiLain: number;
  ppnAmount: number;
  pphRate: number;
  pphAmount: number;
  cashGross: number;
  netAmount: number;
};

function getBookingInvoiceTax(booking: any): InvoiceTaxSummary {
  const totalPrice = Math.max(0, Math.round(Number(booking.totalPrice ?? booking.grandTotal ?? 0)));
  const storedPpn = Math.max(0, Math.round(Number(booking.ppnAmount ?? 0)));
  const storedGrandTotal = Math.max(0, Math.round(Number(booking.grandTotal ?? totalPrice)));
  const legacyAdditiveSnapshot = isAdditiveLegacyTaxSnapshot(booking);
  const hasPpnSnapshot =
    storedPpn > 0 ||
    Number(booking.ppnRate ?? 0) > 0 ||
    booking.ppnTreatment === "inclusive" ||
    legacyAdditiveSnapshot;
  const inclusiveTax = calculateInclusiveInvoiceTax(totalPrice);
  // totalPrice is the facility price entered by the business and is already
  // PPN-inclusive. Never use an additive/legacy grandTotal when both fields
  // exist, otherwise a group can be inflated above its actual facility price.
  const grandTotal = booking.totalPrice != null ? totalPrice : storedGrandTotal;
  const dpp = hasPpnSnapshot
    ? inclusiveTax.dpp
    : grandTotal;
  const dppNilaiLain = hasPpnSnapshot
    ? inclusiveTax.dppNilaiLain
    : 0;
  const ppnAmount = hasPpnSnapshot ? inclusiveTax.ppnAmount : 0;
  const ppnCollectedByCustomer =
    booking.ppnCollectedByCustomer === true ||
    booking.ppnTreatment === "collected_by_customer";
  const withholding = calculateBookingWithholdingTax({
    grossAmount: grandTotal,
    dpp,
    companyCustomerId: booking.companyCustomerId,
    pphRate: booking.pphRate,
    pphAmount: booking.pphAmount,
    netAmount: booking.netAmount,
    ppnCollectedByCustomer,
    ppnTreatment: booking.ppnTreatment,
  });

  return {
    grandTotal,
    dpp,
    dppNilaiLain,
    ppnAmount,
    pphRate: withholding.rate,
    pphAmount: withholding.amount,
    cashGross: withholding.cashGross,
    netAmount: withholding.netAmount,
  };
}

function getGroupInvoiceTax(bookings: any[]): InvoiceTaxSummary | null {
  const rows = bookings.filter(Boolean);
  if (rows.length === 0) return null;

  const rowTaxes = rows.map((row) => getBookingInvoiceTax(row));
  const groupSnapshot = rows.find((row) => row.groupTotalPayment != null);
  const grossAmount = groupSnapshot
    ? Math.max(0, Math.round(Number(groupSnapshot.groupTotalPayment) || 0))
    : rowTaxes.reduce((sum, tax) => sum + tax.grandTotal, 0);
  const groupDppSnapshot = groupSnapshot?.groupDpp;
  const hasPpn = groupSnapshot
    ? Number(groupSnapshot.groupPpnAmount ?? 0) > 0 ||
      groupSnapshot.ppnTreatment === "inclusive"
    : rows.some(
        (row, index) =>
          rowTaxes[index].ppnAmount > 0 ||
          row.ppnTreatment === "inclusive" ||
          isAdditiveLegacyTaxSnapshot(row),
      );
  const tax: Pick<InvoiceTaxSummary, "grandTotal" | "dpp" | "dppNilaiLain" | "ppnAmount"> = hasPpn
    ? groupDppSnapshot != null
      ? {
          grandTotal: grossAmount,
          dpp: Math.max(0, Math.round(Number(groupDppSnapshot))),
          dppNilaiLain: Math.round(Number(groupDppSnapshot) * 11 / 12),
          ppnAmount: Math.max(
            0,
            grossAmount - Math.max(0, Math.round(Number(groupDppSnapshot))),
          ),
        }
      : calculateInclusiveInvoiceTax(grossAmount)
    : {
        grandTotal: grossAmount,
        dpp: grossAmount,
        dppNilaiLain: 0,
        ppnAmount: 0,
      };
  const withholdingSource =
    rows.find(
      (row) =>
        row.companyCustomerId != null &&
        (Number(row.pphRate ?? 0) > 0 || Number(row.pphAmount ?? 0) > 0),
    ) ?? rows[0];
  const storedPphAmount = rows.reduce(
    (sum, row) => sum + Math.max(0, Math.round(Number(row.pphAmount ?? 0))),
    0,
  );
  const withholding = calculateBookingWithholdingTax({
    grossAmount: tax.grandTotal,
    dpp: tax.dpp,
    companyCustomerId: groupSnapshot?.companyCustomerId ?? withholdingSource?.companyCustomerId,
    pphRate: groupSnapshot?.groupPphRate ?? withholdingSource?.pphRate,
    pphAmount: groupSnapshot?.groupPphAmount ?? storedPphAmount,
    ppnCollectedByCustomer: rows.every(
      (row) =>
        row.ppnCollectedByCustomer === true ||
        row.ppnTreatment === "collected_by_customer",
    ),
    ppnTreatment: withholdingSource?.ppnTreatment,
  });

  return {
    ...tax,
    pphRate: withholding.rate,
    pphAmount: withholding.amount,
    cashGross: withholding.cashGross,
    netAmount: withholding.netAmount,
  };
}

const STATUS_CONFIG: Record<
  BookingStatus,
  { label: string; color: string; bg: string; icon: React.ElementType; pill: string }
> = {
  pending_payment: {
    label: "Menunggu Pembayaran",
    color: "text-amber-700 dark:text-amber-300",
    bg: "bg-amber-100 dark:bg-amber-900/30",
    icon: Clock,
    pill: "border-amber-200 dark:border-amber-800",
  },
  waiting_confirmation: {
    label: "Menunggu Verifikasi",
    color: "text-blue-700 dark:text-blue-300",
    bg: "bg-blue-100 dark:bg-blue-900/30",
    icon: Clock,
    pill: "border-blue-200 dark:border-blue-800",
  },
  waiting_admin_approval: {
    label: "Menunggu Persetujuan Admin",
    color: "text-amber-700 dark:text-amber-300",
    bg: "bg-amber-100 dark:bg-amber-900/30",
    icon: Clock,
    pill: "border-amber-200 dark:border-amber-800",
  },
  paid: {
    label: "Pembayaran Selesai",
    color: "text-blue-700 dark:text-blue-300",
    bg: "bg-blue-100 dark:bg-blue-900/30",
    icon: CreditCard,
    pill: "border-blue-200 dark:border-blue-800",
  },
  confirmed: {
    label: "Dikonfirmasi (Booking)",
    color: "text-emerald-700 dark:text-emerald-300",
    bg: "bg-emerald-100 dark:bg-emerald-900/30",
    icon: CheckCircle2,
    pill: "border-emerald-200 dark:border-emerald-800",
  },
  completed: {
    label: "Selesai",
    color: "text-emerald-700 dark:text-emerald-300",
    bg: "bg-emerald-100 dark:bg-emerald-900/30",
    icon: CheckCircle2,
    pill: "border-emerald-200 dark:border-emerald-800",
  },
  cancelled: {
    label: "Dibatalkan",
    color: "text-red-700 dark:text-red-300",
    bg: "bg-red-100 dark:bg-red-900/30",
    icon: XCircle,
    pill: "border-red-200 dark:border-red-800",
  },
  rejected: {
    label: "Ditolak",
    color: "text-red-700 dark:text-red-300",
    bg: "bg-red-100 dark:bg-red-900/30",
    icon: XCircle,
    pill: "border-red-200 dark:border-red-800",
  },
  expired: {
    label: "Kedaluwarsa",
    color: "text-slate-700 dark:text-slate-300",
    bg: "bg-slate-100 dark:bg-slate-900/30",
    icon: Clock,
    pill: "border-slate-200 dark:border-slate-700",
  },
  refunded: {
    label: "Pengembalian Dana",
    color: "text-purple-700 dark:text-purple-300",
    bg: "bg-purple-100 dark:bg-purple-900/30",
    icon: RotateCcw,
    pill: "border-purple-200 dark:border-purple-800",
  },
};

const FILTER_OPTIONS = [
  { value: "all", label: "Semua Status" },
  { value: "waiting_admin_approval", label: "Menunggu Persetujuan" },
  { value: "confirmed", label: "Dikonfirmasi" },
  { value: "completed", label: "Selesai" },
  { value: "cancelled", label: "Dibatalkan" },
  { value: "rejected", label: "Ditolak" },
  { value: "expired", label: "Kedaluwarsa" },
  { value: "refunded", label: "Pengembalian Dana" },
];

const SETTLEMENT_FILTER_OPTIONS = [
  { value: "all", label: "Semua Settlement" },
  { value: "bank_reconciled", label: "Settled · Rekonsil Bank" },
  { value: "outside_bank_reconciliation", label: "Settled · Di luar Rekonsil" },
  { value: "not_settled", label: "Belum Settled" },
];

function getBookingPayments(booking: any): any[] {
  return [
    booking?.payment,
    ...(Array.isArray(booking?.payments) ? booking.payments : []),
  ].filter(Boolean);
}

function bookingHasPaymentFlag(booking: any, flag: string): boolean {
  return getBookingPayments(booking).some((payment) => payment?.[flag] === true);
}

function StatusBadge({ status, isDpPaid }: { status: string; isDpPaid?: boolean }) {
  const cfg = STATUS_CONFIG[status as BookingStatus] ?? STATUS_CONFIG.pending_payment;
  const Icon = cfg.icon;
  if (isDpPaid && status === "pending_payment") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border border-violet-200 dark:border-violet-800 bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-300">
        <CreditCard size={11} />
        Menunggu Sisa
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border ${cfg.bg} ${cfg.color} ${cfg.pill}`}
    >
      <Icon size={11} />
      {cfg.label}
    </span>
  );
}

function formatCurrency(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(n);
}

/**
 * Group/recurring sessions are separate booking rows, but their payment
 * decision is made once for the group. Keep mirrored payment rows for
 * history, but show one representative in the confirmation queue.
 */
function dedupePaymentConfirmationBookings<T extends {
  groupRef?: string | null;
  status?: string;
  payment?: { status?: string; proofUrl?: string | null } | null;
}>(rows: T[]): T[] {
  const representatives = new Map<string, T>();
  const singles: T[] = [];

  for (const row of rows) {
    if (!row.groupRef) {
      singles.push(row);
      continue;
    }

    const current = representatives.get(row.groupRef);
    if (!current) {
      representatives.set(row.groupRef, row);
      continue;
    }

    const isPendingWithProof =
      (row.status === "waiting_confirmation" || row.status === "paid") &&
      row.payment?.status === "pending" &&
      Boolean(row.payment?.proofUrl);
    const currentIsPendingWithProof =
      (current.status === "waiting_confirmation" || current.status === "paid") &&
      current.payment?.status === "pending" &&
      Boolean(current.payment?.proofUrl);

    // Prefer an actionable pending-proof row if the group is temporarily
    // inconsistent between sessions.
    if (isPendingWithProof && !currentIsPendingWithProof) {
      representatives.set(row.groupRef, row);
    }
  }

  return [...singles, ...representatives.values()];
}

function formatDate(d: string) {
  return new Date(d).toLocaleDateString("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function getGroupStatus(rows: any[]): string | null {
  const statuses = [...new Set(rows.map((row) => row.status).filter(Boolean))];
  if (statuses.length === 0) return null;
  if (statuses.length === 1) return statuses[0];
  if (statuses.some((status) => status === "waiting_confirmation" || status === "paid")) {
    return "waiting_confirmation";
  }
  if (statuses.some((status) => status === "pending_payment")) return "pending_payment";
  if (statuses.every((status) => status === "completed")) return "completed";
  if (statuses.some((status) => status === "confirmed" || status === "completed")) {
    return "confirmed";
  }
  return null;
}

/**
 * Read-only contact information for booking detail and group detail.
 * Prefer the contact stored at booking creation, then use the registered
 * customer's profile only when the snapshot is incomplete.
 */
function BookingCustomerContact({
  bookings,
}: {
  bookings: Array<{
    customerPhone?: string | null;
    customerEmail?: string | null;
    customerId?: number | null;
  }>;
}) {
  const phoneFromBooking = bookings.map((b) => b.customerPhone?.trim()).find(Boolean) ?? "";
  const emailFromBooking = bookings.map((b) => b.customerEmail?.trim()).find(Boolean) ?? "";
  const customerId = bookings.map((b) => Number(b.customerId)).find((id) => Number.isInteger(id) && id > 0);
  const needsProfile = Boolean(customerId) && (!phoneFromBooking || !emailFromBooking);
  const profile = useQuery<{
    id: number;
    phone?: string | null;
    email?: string | null;
    picPhone?: string | null;
    picEmail?: string | null;
  }>({
    queryKey: ["admin-booking-customer-contact", customerId],
    enabled: needsProfile,
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/customers/" + customerId, {
        headers: { Authorization: "Bearer " + (getToken() ?? "") },
        signal,
      });
      if (!response.ok) throw new Error("Data kontak pelanggan tidak tersedia");
      const data = await response.json();
      if (Number(data.id) !== customerId) throw new Error("Identitas pelanggan tidak cocok");
      return data;
    },
    staleTime: 60_000,
    retry: false,
  });

  const phone = phoneFromBooking || profile.data?.phone?.trim() || profile.data?.picPhone?.trim() || "Belum tercatat";
  const email = emailFromBooking || profile.data?.picEmail?.trim() || profile.data?.email?.trim() || "Belum tercatat";
  return (
    <>
      <InfoRow icon={Phone} label="No. Telepon / WhatsApp" value={phone} span />
      <InfoRow icon={Mail} label="Email" value={email} span />
    </>
  );
}

function RescheduleBookingAction({ booking }: { booking: any }) {
  const [expanded, setExpanded] = useState(false);
  const [newDate, setNewDate] = useState("");
  const [newStartTime, setNewStartTime] = useState(String(booking.startTime ?? "").slice(0, 5));
  const [reason, setReason] = useState("");
  const { toast } = useToast();
  const qc = useQueryClient();
  const toMinutes = (value: string) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours * 60 + minutes;
  };
  const duration = toMinutes(String(booking.endTime ?? "")) - toMinutes(String(booking.startTime ?? ""));
  const newEnd = toMinutes(newStartTime) + duration;
  const validEnd = Number.isFinite(newEnd) && newEnd > 0 && newEnd <= 1440 && duration > 0;
  const newEndTime = validEnd
    ? String(Math.floor(newEnd / 60)).padStart(2, "0") + ":" + String(newEnd % 60).padStart(2, "0")
    : "";
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const canSubmit = Boolean(newDate && newDate >= today && newStartTime && validEnd && reason.trim());
  const mutation = useMutation({
    mutationFn: async () => {
      if (!canSubmit) throw new Error("Lengkapi jadwal dan alasan reschedule.");
      const response = await fetch(`${API_BASE}/bookings/${booking.id}/reschedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken() ?? ""}` },
        body: JSON.stringify({ newDate, newStartTime, newEndTime, reason: reason.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Gagal mengajukan reschedule");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["reschedule-requests"] });
      setExpanded(false);
      setNewDate("");
      setReason("");
      toast({ title: "Permintaan reschedule dibuat", description: "Tinjau dan setujui di menu Permintaan Reschedule. Jadwal lama masih berlaku sampai disetujui." });
    },
    onError: (error) => toast({ title: "Reschedule belum berhasil", description: error.message, variant: "destructive" }),
  });
  if (!["pending_payment", "paid", "confirmed", "waiting_confirmation"].includes(booking.status) ||
      booking.checkedInAt || booking.completedAt || booking.membershipId || booking.membershipPayment ||
      booking.bookingType === "membership" || !Number.isFinite(duration) || duration <= 0) return null;
  return (
    <div className="space-y-2">
      <Button type="button" size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => setExpanded(!expanded)} disabled={mutation.isPending}>
        <CalendarDays size={13} /> Reschedule
      </Button>
      {expanded && (
        <div className="rounded-lg border p-3 space-y-2">
          <div className="text-xs font-medium">Jadwal baru · fasilitas dan durasi tetap</div>
          <Label>Tanggal baru<Input type="date" min={today} value={newDate} onChange={(e) => setNewDate(e.target.value)} /></Label>
          <Label>Jam mulai<Input type="time" value={newStartTime} onChange={(e) => setNewStartTime(e.target.value)} /></Label>
          <div className="text-xs text-muted-foreground">Jam selesai: {newEndTime || "Di luar jadwal hari yang sama"}</div>
          <Label>Alasan<Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Label>
          <p className="text-xs text-muted-foreground">Pembayaran dan grup tidak berubah. Jadwal baru berlaku setelah disetujui.</p>
          <Button type="button" size="sm" disabled={!canSubmit || mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending ? "Mengirim..." : "Ajukan reschedule"}
          </Button>
        </div>
      )}
    </div>
  );
}

function BookingGroupSessionsDialog({
  groupRef,
  sessions,
  open,
  onClose,
  onSelectSession,
}: {
  groupRef: string | null;
  sessions: any[];
  open: boolean;
  onClose: () => void;
  onSelectSession: (booking: any) => void;
}) {
  const sortedSessions = [...sessions].sort((a, b) => {
    const aKey = `${a.bookingDate ?? ""} ${a.startTime ?? ""}`;
    const bKey = `${b.bookingDate ?? ""} ${b.startTime ?? ""}`;
    return aKey.localeCompare(bKey);
  });
  const total = getGroupInvoiceTax(sortedSessions)?.netAmount ?? 0;
  const isCombinedGym = Boolean(groupRef?.startsWith("GYM-GAB-"));
  const groupCustomerName = isCombinedGym
    ? sortedSessions.map((row) => row.customerName?.trim()).filter(Boolean).join(", ")
    : sortedSessions.map((row) => row.customerName?.trim()).find(Boolean) || "Belum tercatat";


  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers size={17} className="text-violet-600" />
            {isCombinedGym ? "Detail Pembayaran Gabungan Membership Gym" : "Detail Group Booking"}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2.5 dark:border-violet-800 dark:bg-violet-950/30">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-violet-500">
                Group Reference
              </div>
              <div className="font-mono text-sm font-bold text-violet-800 dark:text-violet-200">
                {groupRef}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-violet-500">
                Total {sortedSessions.length} {isCombinedGym ? "member" : "sesi"}
              </div>
              <div className="text-sm font-black text-violet-800 dark:text-violet-200">
                {formatCurrency(total)}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Informasi Customer</span>
            </div>
            <div className="grid grid-cols-2 gap-3 p-4 text-sm">
              <InfoRow icon={User} label="Nama" value={groupCustomerName} span />
              <BookingCustomerContact bookings={sortedSessions} />
            </div>
          </div>

          <div className="space-y-2">
            {sortedSessions.map((session, index) => (
              <div
                key={session.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-3 dark:border-slate-700"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      {isCombinedGym ? "Member" : "Sesi"} {index + 1}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {session.orderNumber}
                    </span>
                    <StatusBadge status={session.status} isDpPaid={session.isDpPaid} />
                  </div>
                  {isCombinedGym && <div className="mt-1 text-xs font-bold text-slate-800 dark:text-slate-200">{session.customerName}</div>}
                  <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
                    {formatDate(session.bookingDate)} ·{" "}
                    {String(session.startTime ?? "").slice(0, 5)} –{" "}
                    {String(session.endTime ?? "").slice(0, 5)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {session.facilityName} · {formatCurrency(getBookingInvoiceTax(session).netAmount)}
                  </div>
                </div>
                <div className="min-w-0 space-y-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5 text-xs"
                    onClick={() => onSelectSession(session)}
                  >
                    <Eye size={12} />
                    Detail
                  </Button>
                  {!isCombinedGym && <RescheduleBookingAction key={session.id} booking={session} />}
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type PaymentMethodOption = {
  value: string;
  label: string;
  providerCode?: string;
};

function PaymentMethodSelect({
  payment,
  options,
  onChange,
  disabled = false,
  lockedReason,
}: {
  payment: any;
  options: PaymentMethodOption[];
  onChange: (paymentId: number, paymentMethod: string) => void;
  disabled?: boolean;
  lockedReason?: string;
}) {
  if (!payment) {
    return <span className="text-xs text-slate-300 dark:text-slate-600">—</span>;
  }

  const storedValue = String(payment.paymentMethod ?? "Transfer Bank");
  const storedCode = storedValue.trim().toLowerCase();
  const isDirectQris = payment.paymentProvider === "mandiri_direct" && storedCode === "qris";
  const configuredOption = options.find(
    (option) =>
      option.providerCode?.trim().toLowerCase() === storedCode &&
      (payment.paymentProvider === "paylabs" || !option.providerCode),
  );
  const standardOption = options.find(
    (option) => !option.providerCode && option.value.trim().toLowerCase() === storedCode,
  );
  const currentValue = configuredOption?.value ?? standardOption?.value ?? storedValue;
  // A QRIS Direct payment must not be changed back to a Paylabs display
  // option. That would change the provider/settlement identity of an already
  // classified payment and is correctly rejected by the accounting guard.
  // Keep the valid direct method visible while hiding only gateway options.
  const availableOptions = isDirectQris
    ? options.filter((option) => !option.providerCode)
    : options;
  const mergedOptions = availableOptions.some((option) => option.value === currentValue)
    ? availableOptions
    : [{ value: currentValue, label: `${storedValue} (tersimpan)` }, ...availableOptions];

  return (
    <div title={lockedReason}>
      <Select
        value={currentValue}
        onValueChange={(value) => onChange(payment.id, value)}
        aria-label={lockedReason ?? "Metode pembayaran"}
        disabled={disabled || Boolean(lockedReason)}
      >
        <SelectTrigger className={`h-8 min-w-[150px] max-w-[190px] text-xs rounded-lg border-slate-200 dark:border-slate-700 ${lockedReason ? "cursor-not-allowed opacity-70" : ""}`}>
          {lockedReason && <LockIcon size={12} className="mr-1.5 shrink-0 text-slate-400" aria-hidden="true" />}
          <SelectValue />
        </SelectTrigger>
      <SelectContent>
        {mergedOptions.map((option) => (
          <SelectItem key={option.value} value={option.value} className="text-xs">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
      </Select>
    </div>
  );
}

/* ─── Invoice / Kwitansi Print ──────────────────────────────────── */

async function printInvoice(booking: any, settings?: any) {
  // Buka window PERTAMA (sinkron) agar tidak diblokir popup blocker
  const w = window.open("about:blank", "_blank");
  if (!w) return;

  const centerName = settings?.centerName ?? "Sport Center";
  const address = settings?.address ?? "";
  const phone = settings?.phone ?? "";

  // Untuk booking grup: fetch semua sesi, tampilkan gabungan dalam satu invoice
  let sessions: any[] = [];
  let isGroup = false;
  let groupFetchFailed = false;
  if (booking.groupRef) {
    try {
      const res = await fetch(`/api/admin/bookings/groups/${booking.groupRef}/sessions`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (res.ok) {
        sessions = await res.json();
        isGroup = sessions.length > 1;
      } else {
        groupFetchFailed = true;
      }
    } catch { groupFetchFailed = true; }
  }
  if (groupFetchFailed) {
    w.document.write("<h2 style='font-family:sans-serif;padding:40px;color:#dc2626'>Gagal mengambil data sesi grup. Silakan coba lagi.</h2>");
    w.document.close();
    return;
  }
  if (!isGroup) sessions = [booking];

  // Hitung total dari semua sesi
  const sessionTaxes = sessions.map((s: any) => getBookingInvoiceTax(s));
  const grossTotalAll = sessionTaxes.reduce((sum, tax) => sum + tax.grandTotal, 0);
  const hasPpn = sessionTaxes.some((tax) => tax.ppnAmount > 0);
  const printTax = hasPpn
    ? calculateInclusiveInvoiceTax(grossTotalAll)
    : { grandTotal: grossTotalAll, dpp: grossTotalAll, dppNilaiLain: 0, ppnAmount: 0 };
  const grandTotalAll = printTax.grandTotal;
  const totalPpnAll = printTax.ppnAmount;
  const dppAll = printTax.dpp;
  const dppNilaiLainAll = printTax.dppNilaiLain;

  // Baris sesi
  const sessionRows = sessions.map((s: any, i: number) => {
    const sTotal = getBookingInvoiceTax(s).grandTotal;
    return `<tr>
      <td>${isGroup ? `Sesi ${i + 1} – ${s.facilityName ?? booking.facilityName}` : s.facilityName ?? booking.facilityName}</td>
      <td>${formatDate(s.bookingDate)}</td>
      <td>${String(s.startTime ?? "").slice(0, 5)} – ${String(s.endTime ?? "").slice(0, 5)}</td>
      <td>${s.durationHours} jam</td>
      <td style="text-align:right;font-weight:600">${formatCurrency(sTotal)}</td>
    </tr>`;
  }).join("\n");

  const docTitle = isGroup ? booking.groupRef : booking.orderNumber;

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8"/>
  <title>Invoice ${docTitle}</title>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #1a1a1a; background: #fff; padding: 40px; max-width: 720px; margin: auto; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #f97316; padding-bottom: 20px; margin-bottom: 28px; }
    .brand { font-size: 24px; font-weight: 900; color: #f97316; letter-spacing: -0.5px; }
    .brand-sub { font-size: 12px; color: #777; margin-top: 2px; }
    .invoice-meta { text-align: right; }
    .invoice-title { font-size: 28px; font-weight: 900; color: #111; letter-spacing: -1px; }
    .invoice-num { font-size: 13px; color: #f97316; margin-top: 4px; font-family: monospace; font-weight: 700; }
    .invoice-date { font-size: 12px; color: #777; margin-top: 2px; }
    .section { margin-bottom: 22px; }
    .section-title { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #999; margin-bottom: 8px; }
    .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 24px; }
    .info-item label { font-size: 11px; color: #888; display: block; margin-bottom: 1px; }
    .info-item span { font-size: 13px; font-weight: 600; color: #222; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 0; }
    thead tr { background: #f97316; }
    th { padding: 10px 12px; text-align: left; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #fff; }
    th:last-child { text-align: right; }
    tbody tr:nth-child(odd) { background: #fff7f3; }
    tbody tr:nth-child(even) { background: #ffeee5; }
    td { padding: 10px 12px; font-size: 13px; border-bottom: 1px solid #f0f0f0; }
    .totals-section { display: flex; justify-content: flex-end; margin-top: 10px; margin-bottom: 16px; }
    .totals-table { width: 300px; }
    .totals-table td { padding: 4px 8px; font-size: 12px; border: none; background: transparent; }
    .totals-table td:first-child { color: #555; text-align: left; }
    .totals-table td:last-child { color: #555; text-align: right; font-weight: 600; }
    .totals-table tr.grand-total td { font-size: 15px; font-weight: 900; color: #f97316; border-top: 2px solid #f97316; padding-top: 8px; }
    .status-badge { display: inline-block; padding: 3px 10px; border-radius: 20px; font-size: 11px; font-weight: 700; }
    .status-completed { background: #d1fae5; color: #065f46; }
    .status-pending { background: #fef3c7; color: #92400e; }
    .status-cancelled { background: #fee2e2; color: #991b1b; }
    .footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid #eee; font-size: 11px; color: #aaa; text-align: center; }
    @media print { body { padding: 20px; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">${centerName}</div>
      <div class="brand-sub">${address}</div>
      <div class="brand-sub">${phone}</div>
    </div>
    <div class="invoice-meta">
      <div class="invoice-title">INVOICE</div>
      <div class="invoice-num">${docTitle}</div>
      <div class="invoice-date">Tanggal: ${new Date().toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })}</div>
    </div>
  </div>

  <div class="section">
    <div class="section-title">Informasi Customer</div>
    <div class="info-grid">
      ${booking.bookerName && booking.bookerName !== booking.customerName
        ? `<div class="info-item"><label>Pemesan</label><span>${booking.bookerName}</span></div><div class="info-item"><label>Yang Akan Main</label><span>${booking.customerName}</span></div>`
        : `<div class="info-item"><label>Nama</label><span>${booking.customerName}</span></div>`}
      <div class="info-item"><label>No. HP</label><span>${booking.customerPhone || "-"}</span></div>
      <div class="info-item"><label>Email</label><span>${booking.customerEmail || "-"}</span></div>
      <div class="info-item"><label>Status</label><span class="status-badge ${
        booking.status === "completed" || booking.status === "confirmed" ? "status-completed" :
        booking.status === "cancelled" ? "status-cancelled" : "status-pending"
      }">${STATUS_CONFIG[booking.status as BookingStatus]?.label ?? booking.status}</span></div>
    </div>
  </div>

  <div class="section">
    <div class="section-title">Detail Pemesanan${isGroup ? ` (${sessions.length} Sesi)` : ""}</div>
    <table>
      <thead>
        <tr>
          <th>Fasilitas</th>
          <th>Tanggal</th>
          <th>Jam</th>
          <th>Durasi</th>
          <th style="text-align:right">Harga (Inc. PPN)</th>
        </tr>
      </thead>
      <tbody>
        ${sessionRows}
      </tbody>
    </table>
    <div class="totals-section">
      <table class="totals-table">
        ${hasPpn ? `
        <tr><td>DPP</td><td>${formatCurrency(dppAll)}</td></tr>
        <tr><td>DPP Nilai Lain (11/12 × DPP)</td><td>${formatCurrency(dppNilaiLainAll)}</td></tr>
        <tr><td>PPN 11%</td><td>${formatCurrency(totalPpnAll)}</td></tr>
        <tr class="grand-total"><td>TOTAL</td><td>${formatCurrency(grandTotalAll)}</td></tr>
        ` : `
        <tr class="grand-total"><td>TOTAL</td><td>${formatCurrency(grandTotalAll)}</td></tr>
        `}
      </table>
    </div>
  </div>

  ${booking.notes ? `<div class="section"><div class="section-title">Catatan</div><p style="font-size:13px;color:#555">${booking.notes}</p></div>` : ""}

  <div class="footer">
    Dokumen ini dicetak secara otomatis oleh sistem ${centerName}. Terima kasih atas kepercayaan Anda.
  </div>
  <script>window.onload = function(){ window.print(); }<\/script>
</body>
</html>`;
  w.document.open();
  w.document.write(html);
  w.document.close();
  // Hapus referensi opener untuk cegah reverse-tabnabbing
  try { w.opener = null; } catch { /* cross-origin, abaikan */ }
}

function terbilang(n: number): string {
  const satuan = ["", "Satu", "Dua", "Tiga", "Empat", "Lima", "Enam", "Tujuh", "Delapan", "Sembilan",
    "Sepuluh", "Sebelas", "Dua Belas", "Tiga Belas", "Empat Belas", "Lima Belas", "Enam Belas",
    "Tujuh Belas", "Delapan Belas", "Sembilan Belas"];
  if (n === 0) return "Nol";
  if (n < 0) return "Minus " + terbilang(-n);
  if (n < 20) return satuan[n];
  if (n < 100) return satuan[Math.floor(n / 10)] + " Puluh" + (n % 10 !== 0 ? " " + satuan[n % 10] : "");
  if (n < 200) return "Seratus" + (n % 100 !== 0 ? " " + terbilang(n % 100) : "");
  if (n < 1000) return satuan[Math.floor(n / 100)] + " Ratus" + (n % 100 !== 0 ? " " + terbilang(n % 100) : "");
  if (n < 2000) return "Seribu" + (n % 1000 !== 0 ? " " + terbilang(n % 1000) : "");
  if (n < 1000000) return terbilang(Math.floor(n / 1000)) + " Ribu" + (n % 1000 !== 0 ? " " + terbilang(n % 1000) : "");
  if (n < 1000000000) return terbilang(Math.floor(n / 1000000)) + " Juta" + (n % 1000000 !== 0 ? " " + terbilang(n % 1000000) : "");
  return terbilang(Math.floor(n / 1000000000)) + " Miliar" + (n % 1000000000 !== 0 ? " " + terbilang(n % 1000000000) : "");
}

async function printKwitansi(booking: any, settings?: any) {
  const centerName = settings?.centerName ?? "Sport Center";
  const address = settings?.address ?? "";
  const phone = settings?.phone ?? "";
  const bankName = settings?.bankName ?? "";
  const bankAccount = settings?.bankAccount ?? "";
  const bankAccountName = settings?.bankAccountName ?? "";
  const logoUrl = settings?.logoUrl ?? "";
  let now = new Date().toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" });
  let receiptNumber = booking.groupRef ?? booking.orderNumber;
  let receiptDraft = false;
  // An official CST receipt number is distinct from the original GRP/CART/SC
  // reference. For unpaid Corporate groups preview is visibly DRAFT, never paid.
  if (booking.payerType === "company" && booking.companyCustomerId != null) {
    const response = await fetch(`/api/admin/bookings/receipt-number/${booking.id}`, {
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      window.alert(problem.error || "Nomor kwitansi perusahaan tidak dapat diverifikasi");
      return;
    }
    const issued = await response.json();
    receiptNumber = String(issued.receiptNumber);
    receiptDraft = issued.draft === true;
    now = new Date(String(issued.issuedAt)).toLocaleDateString("id-ID", {
      day:"numeric", month:"long", year:"numeric", timeZone:"Asia/Jakarta",
    });
  }

  const statusLabel = receiptDraft ? "DRAFT — BELUM LUNAS" :
    booking.status === "completed" ? "Lunas" :
    booking.status === "confirmed" ? "Dikonfirmasi" :
    booking.status === "cancelled" ? "Dibatalkan" : booking.status;

  const logoHtml = logoUrl
    ? `<img src="${logoUrl}" style="width:56px;height:56px;border-radius:50%;object-fit:cover;border:2px solid #e5e7eb;" />`
    : `<div style="width:56px;height:56px;border-radius:50%;background:#f97316;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:900;color:#fff;flex-shrink:0;">SC</div>`;

  // Untuk booking grup/recurring: fetch semua sesi, tampilkan gabungan
  let sessions: any[] = [];
  let isGroup = false;
  if (booking.groupRef) {
    try {
      const res = await fetch(`/api/admin/bookings/groups/${booking.groupRef}/sessions`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (res.ok) {
        sessions = await res.json();
        isGroup = sessions.length > 1;
      }
    } catch { /* fallback ke single session */ }
  }
  if (!isGroup) {
    sessions = [booking];
  }

  // Hitung total gabungan dari semua sesi
  const sessionTaxes = sessions.map((s: any) => getBookingInvoiceTax(s));
  const grossTotalAll = sessionTaxes.reduce((sum, tax) => sum + tax.grandTotal, 0);
  const hasPpnK = sessionTaxes.some((tax) => tax.ppnAmount > 0);
  const printTax = hasPpnK
    ? calculateInclusiveInvoiceTax(grossTotalAll)
    : { grandTotal: grossTotalAll, dpp: grossTotalAll, dppNilaiLain: 0, ppnAmount: 0 };
  const grandTotalAll = printTax.grandTotal;
  const totalPpnAll = printTax.ppnAmount;
  const dppAll = printTax.dpp;
  const dppNilaiLainAll = printTax.dppNilaiLain;
  const terbilangText = terbilang(grandTotalAll) + " Rupiah";

  // Baris tabel sesi
  const sessionRows = sessions.map((s: any, i: number) => {
    const sTotal = getBookingInvoiceTax(s).grandTotal;
    return `<tr>
      <td>${isGroup ? `Sesi ${i + 1}` : s.facilityName ?? booking.facilityName}</td>
      <td>${formatDate(s.bookingDate)}</td>
      <td>${String(s.startTime ?? "").slice(0, 5)} – ${String(s.endTime ?? "").slice(0, 5)}</td>
      <td>${s.durationHours} Jam</td>
      <td>${formatCurrency(sTotal)}</td>
    </tr>`;
  }).join("\n");

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8"/>
  <title>Kwitansi ${receiptNumber}</title>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family: Arial, sans-serif; color: #1a1a1a; background: #fff; padding: 40px; max-width: 720px; margin: auto; font-size: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 18px; }
    .header-left { display: flex; align-items: flex-start; gap: 14px; }
    .brand-name { font-size: 18px; font-weight: 900; color: #1a1a1a; line-height: 1.1; }
    .brand-sub { font-size: 13px; font-weight: 700; color: #f97316; margin: 2px 0 4px; }
    .brand-addr { font-size: 11px; color: #444; line-height: 1.5; }
    .header-right { text-align: right; }
    .kwitansi-title { font-size: 26px; font-weight: 900; color: #1a1a1a; line-height: 1; }
    .kwitansi-num { font-size: 14px; font-weight: 700; color: #f97316; margin-top: 4px; }
    .kwitansi-date { font-size: 11px; color: #666; margin-top: 3px; text-transform: uppercase; letter-spacing: 0.5px; }
    .divider { border: none; border-top: 2.5px solid #f97316; margin: 14px 0; }
    .section-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #1a1a1a; margin-bottom: 10px; }
    .info-grid { display: grid; grid-template-columns: 1fr 1fr; margin-bottom: 20px; border-bottom: 1px solid #ddd; padding-bottom: 10px; }
    .info-cell { padding: 6px 0; border-bottom: 1px solid #eee; }
    .info-cell:nth-child(odd) { padding-right: 20px; border-right: 1px solid #eee; }
    .info-cell:nth-child(even) { padding-left: 20px; }
    .info-label { font-size: 11px; color: #555; margin-bottom: 2px; }
    .info-value { font-size: 12px; color: #1a1a1a; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 0; }
    thead tr { background: #f97316; }
    th { padding: 8px 10px; text-align: left; font-size: 11px; font-weight: 700; text-transform: uppercase; color: #fff; letter-spacing: 0.5px; }
    th:last-child { text-align: right; }
    tbody tr:nth-child(odd) { background: #fff7f3; }
    tbody tr:nth-child(even) { background: #ffeee5; }
    td { padding: 9px 10px; font-size: 12px; color: #1a1a1a; }
    td:last-child { text-align: right; font-weight: 600; }
    .group-label { font-size: 11px; color: #f97316; font-weight: 700; margin-bottom: 6px; }
    .totals-section { display: flex; justify-content: flex-end; margin-top: 8px; margin-bottom: 16px; }
    .totals-table { width: 280px; }
    .totals-table td { padding: 4px 8px; font-size: 12px; border: none; background: transparent; }
    .totals-table td:first-child { color: #f97316; font-weight: 600; text-align: left; }
    .totals-table td:last-child { color: #f97316; font-weight: 700; text-align: right; }
    .totals-table tr.grand-total td { font-size: 13px; font-weight: 900; border-top: 1px solid #f97316; padding-top: 6px; }
    .terbilang { font-style: italic; font-weight: 700; font-size: 12px; color: #1a1a1a; margin-bottom: 18px; }
    .payment-info { font-size: 12px; color: #1a1a1a; line-height: 1.8; margin-bottom: 24px; }
    .sig-row { display: flex; justify-content: flex-end; margin-top: 8px; }
    .sig-box { text-align: center; width: 160px; }
    .sig-space { height: 52px; }
    .sig-line { border-top: 1px solid #aaa; padding-top: 4px; }
    .sig-name { font-size: 12px; font-weight: 700; }
    .footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #ddd; font-size: 10px; color: #888; text-align: center; line-height: 1.6; }
    @media print { body { padding: 20px; } }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-left">
      ${logoHtml}
      <div>
        <div class="brand-name">${centerName}</div>
        <div class="brand-sub">${centerName.toUpperCase()}</div>
        <div class="brand-addr">${address}${phone ? "<br/>" + phone : ""}</div>
      </div>
    </div>
    <div class="header-right">
      <div class="kwitansi-title">KWITANSI</div>
      <div class="kwitansi-num">${receiptNumber}</div>
      <div style="font-size:11px;color:#555;margin-top:3px;">Referensi Booking: ${booking.groupRef && isGroup ? booking.groupRef : booking.orderNumber}</div>
      ${receiptDraft ? '<div style="color:#b91c1c;font-weight:900;margin-top:5px;">DRAFT — BELUM LUNAS (BUKAN BUKTI PEMBAYARAN)</div>' : ''}
      <div class="kwitansi-date">Tanggal Kwitansi</div>
      <div style="font-size:11px;color:#333;margin-top:2px;">${now}</div>
    </div>
  </div>

  <hr class="divider"/>

  <div class="section-title">Informasi Customer</div>
  <div class="info-grid">
    <div class="info-cell">
      <div class="info-label">${booking.bookerName && booking.bookerName !== booking.customerName ? "Yang Akan Main" : "Nama"}</div>
      <div class="info-value">${booking.customerName}${booking.bookerName && booking.bookerName !== booking.customerName ? ` <span style="font-size:10px;color:#666;">(dipesan oleh ${booking.bookerName})</span>` : ""}</div>
    </div>
    <div class="info-cell">
      <div class="info-label">No. HP</div>
      <div class="info-value">${booking.customerPhone || "-"}</div>
    </div>
    <div class="info-cell">
      <div class="info-label">Email</div>
      <div class="info-value">${booking.customerEmail || "-"}</div>
    </div>
    <div class="info-cell">
      <div class="info-label">Status</div>
      <div class="info-value">${statusLabel}</div>
    </div>
    ${isGroup ? `<div class="info-cell">
      <div class="info-label">Fasilitas</div>
      <div class="info-value">${booking.facilityName}</div>
    </div>
    <div class="info-cell">
      <div class="info-label">Total Sesi</div>
      <div class="info-value">${sessions.length} sesi</div>
    </div>` : ""}
  </div>

  <div class="section-title">Detail Pemesanan${isGroup ? ` — ${sessions.length} Sesi (Recurring)` : ""}</div>
  <table>
    <thead>
      <tr>
        <th>${isGroup ? "Sesi" : "Fasilitas"}</th>
        <th>Tanggal</th>
        <th>Jam</th>
        <th>Durasi</th>
        <th>Harga</th>
      </tr>
    </thead>
    <tbody>
      ${sessionRows}
    </tbody>
  </table>

  <div class="totals-section">
    <table class="totals-table">
      ${hasPpnK ? `
      <tr>
        <td>DPP</td>
        <td>${formatCurrency(dppAll)}</td>
      </tr>
      <tr>
        <td style="font-size:11px;color:#999;">DPP Nilai Lain (11/12 × DPP)</td>
        <td style="font-size:11px;color:#999;">${formatCurrency(dppNilaiLainAll)}</td>
      </tr>
      <tr>
        <td>PPN 12%</td>
        <td>${formatCurrency(totalPpnAll)}</td>
      </tr>` : ""}
      <tr class="grand-total">
        <td>${isGroup ? `Total ${sessions.length} Sesi (sudah termasuk PPN)` : "Total (sudah termasuk PPN)"}</td>
        <td>${formatCurrency(grandTotalAll)}</td>
      </tr>
    </table>
  </div>

  <div class="terbilang">Terbilang: ${terbilangText}</div>

  ${bankAccountName || bankName || bankAccount ? `
  <div class="payment-info">
    Pembayaran: ${bankAccountName || centerName}<br/>
    ${bankName ? bankName + "<br/>" : ""}
    ${bankAccount ? "Account No. " + bankAccount : ""}
  </div>` : ""}

  <div class="sig-row">
    <div class="sig-box">
      <div class="sig-space"></div>
      <div class="sig-line">
        <div class="sig-name">Finance</div>
      </div>
    </div>
  </div>

  <div class="footer">
    Dokumen ini dicetak secara otomatis oleh sistem ${centerName}. Terima kasih atas kepercayaan Anda.<br/>
    Dikelola oleh <strong>${bankAccountName || centerName}</strong>
  </div>
  <script>window.onload = function(){ window.print(); }<\/script>
</body>
</html>`;
  const w = window.open("", "_blank");
  if (w) { w.document.write(html); w.document.close(); }
}

/* ─── Summary Stats ─────────────────────────────────────────────── */

function SummaryStats({
  bookings,
  counts,
  activeFilter,
  onStatClick,
}: {
  bookings: any[];
  counts?: {
    total: number;
    verification: number;
    completed: number;
    cancelled: number;
  };
  activeFilter: string;
  onStatClick: (filter: string) => void;
}) {
  const verificationKeys = new Set(
    bookings
      .filter((b) => b.status === "waiting_confirmation" || b.status === "paid")
      .map((b) => b.groupRef ? `group:${b.groupRef}` : `booking:${b.id}`),
  );
  const stats = [
    {
      label: "Total Booking",
      value: counts?.total ?? bookings.length,
      filter: "all",
      icon: CalendarCheck,
      color: "text-blue-600 dark:text-blue-400",
      bg: "bg-blue-50 dark:bg-blue-900/20",
      border: "border-blue-200/60 dark:border-blue-800/40",
      activeBorder: "border-blue-400 dark:border-blue-500",
      activeRing: "ring-2 ring-blue-300/60 dark:ring-blue-600/40",
    },
    {
      label: "Perlu Verifikasi",
      value: counts?.verification ?? verificationKeys.size,
      filter: "needs_verification",
      icon: CreditCard,
      color: "text-amber-600 dark:text-amber-400",
      bg: "bg-amber-50 dark:bg-amber-900/20",
      border: "border-amber-200/60 dark:border-amber-800/40",
      activeBorder: "border-amber-400 dark:border-amber-500",
      activeRing: "ring-2 ring-amber-300/60 dark:ring-amber-600/40",
    },
    {
      label: "Selesai",
      value:
        counts?.completed ??
        bookings.filter((b) => b.status === "completed" || b.status === "confirmed").length,
      filter: "completed",
      icon: CheckCircle2,
      color: "text-emerald-600 dark:text-emerald-400",
      bg: "bg-emerald-50 dark:bg-emerald-900/20",
      border: "border-emerald-200/60 dark:border-emerald-800/40",
      activeBorder: "border-emerald-400 dark:border-emerald-500",
      activeRing: "ring-2 ring-emerald-300/60 dark:ring-emerald-600/40",
    },
    {
      label: "Dibatalkan / Dikembalikan",
      value:
        counts?.cancelled ??
        bookings.filter((b) => b.status === "cancelled" || b.status === "refunded").length,
      filter: "cancelled",
      icon: Ban,
      color: "text-red-600 dark:text-red-400",
      bg: "bg-red-50 dark:bg-red-900/20",
      border: "border-red-200/60 dark:border-red-800/40",
      activeBorder: "border-red-400 dark:border-red-500",
      activeRing: "ring-2 ring-red-300/60 dark:ring-red-600/40",
    },
  ];

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      className="grid grid-cols-2 lg:grid-cols-4 gap-3"
    >
      {stats.map((s, i) => {
        const Icon = s.icon;
        const isActive = activeFilter === s.filter;
        return (
          <motion.button
            key={s.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.07 }}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.97 }}
            onClick={() => onStatClick(s.filter)}
            className={`text-left rounded-2xl border p-4 shadow-sm transition-all duration-150 w-full focus:outline-none
              ${isActive
                ? `${s.activeBorder} ${s.activeRing} ${s.bg}`
                : `${s.border} bg-white dark:bg-slate-900 hover:${s.bg}`
              }`}
          >
            <div className="flex items-start justify-between mb-3">
              <div className={`p-2 rounded-xl ${s.bg} w-fit`}>
                <Icon size={16} className={s.color} />
              </div>
              {isActive && (
                <span className={`text-xs font-semibold px-1.5 py-0.5 rounded-md ${s.bg} ${s.color}`}>
                  aktif
                </span>
              )}
            </div>
            <div className={`text-3xl font-black ${s.color} mb-0.5`}>{s.value}</div>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{s.label}</div>
          </motion.button>
        );
      })}
    </motion.div>
  );
}

/* ─── Proof Image Component ─────────────────────────────────────── */

function ProofImage({
  paymentId,
  membershipId,
}: {
  paymentId: number;
  membershipId?: number | null;
}) {
  const [imgError, setImgError] = useState(false);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setImgError(false);
    setUrl(null);

    const proofEndpoint = membershipId
      ? `${API_BASE}/memberships/${membershipId}/payments/${paymentId}/proof-file`
      : `${API_BASE}/payments/${paymentId}/proof-file`;

    fetch(proofEndpoint, {
      headers: { Authorization: `Bearer ${getToken()}` },
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error || "Bukti pembayaran tidak dapat dimuat");
        }
        return response.blob();
      })
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob);
        if (active) setUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      })
      .catch(() => {
        if (active) setImgError(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [membershipId, paymentId]);

  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-slate-500">Bukti Transfer</div>
      {imgError ? (
        <div
          className="flex items-center gap-2 px-3 py-2.5 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/30"
        >
          <AlertTriangle size={14} />
          File tidak tersedia di Storage. Minta pelanggan upload ulang.
        </div>
      ) : url ? (
        <div className="relative rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 group">
          <img
            src={url}
            alt="Bukti transfer"
            className="w-full max-h-52 object-contain bg-slate-50 dark:bg-slate-800"
            onError={() => setImgError(true)}
          />
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition-colors"
          >
            <span className="opacity-0 group-hover:opacity-100 bg-black/70 text-white text-xs px-3 py-1.5 rounded-full flex items-center gap-1.5 transition-opacity">
              <ExternalLink size={11} /> Buka penuh
            </span>
          </a>
        </div>
      ) : (
        <Skeleton className="h-28 w-full rounded-lg" />
      )}
    </div>
  );
}

/* ─── WA Notif Logs Panel ───────────────────────────────────────── */

const EVENT_LABEL: Record<string, string> = {
  booking_created: "Booking Dibuat",
  payment_confirmed: "Pembayaran Dikonfirmasi",
  booking_cancelled: "Booking Dibatalkan",
  booking_expired: "Booking Kedaluwarsa",
  booking_completed: "Booking Selesai",
  dp_paid: "DP Dibayar",
  resend: "Kirim Ulang",
};

function WaNotifLogsPanel({ bookingId }: { bookingId: number }) {
  const [expanded, setExpanded] = useState(false);
  const { data: logs, isLoading } = useGetBookingWaLogs(bookingId, {
    query: { enabled: expanded, queryKey: ["booking-wa-logs", bookingId] },
  });

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors text-left"
      >
        <div className="flex items-center gap-2">
          <MessageCircle size={13} className="text-emerald-500" />
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wide">Riwayat Notifikasi WA</span>
          {!expanded && logs && logs.length > 0 && (
            <span className="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold px-1.5 py-0.5 rounded-full">{logs.length}</span>
          )}
        </div>
        {expanded ? <ChevronUp size={13} className="text-slate-400" /> : <ChevronDown size={13} className="text-slate-400" />}
      </button>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="p-3 space-y-2">
              {isLoading ? (
                <div className="space-y-2">
                  {[1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}
                </div>
              ) : !logs || logs.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-4 text-slate-400 text-xs">
                  <MessageCircle size={14} />
                  <span>Belum ada log pengiriman WA</span>
                </div>
              ) : (
                logs.map((log) => (
                  <div key={log.id} className="rounded-lg border border-slate-100 dark:border-slate-700 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {log.status === "sent" ? (
                          <CheckCircle size={12} className="text-emerald-500 shrink-0" />
                        ) : (
                          <AlertCircle size={12} className="text-red-500 shrink-0" />
                        )}
                        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                          {log.event ? (EVENT_LABEL[log.event] ?? log.event) : "Notifikasi"}
                        </span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${log.status === "sent" ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400" : "bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400"}`}>
                          {log.status === "sent" ? "Terkirim" : "Gagal"}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-400 shrink-0">
                        {new Date(log.sentAt).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">📱 {log.recipientPhone}</div>
                    {log.messagePreview && (
                      <div className="text-[10px] text-slate-400 bg-slate-50 dark:bg-slate-800 rounded px-2 py-1.5 line-clamp-2 font-mono leading-relaxed">
                        {log.messagePreview}
                      </div>
                    )}
                    {log.status === "failed" && log.errorMessage && (
                      <div className="text-[10px] text-red-500 bg-red-50 dark:bg-red-900/10 rounded px-2 py-1">
                        ⚠ {log.errorMessage}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ─── Booking Detail Drawer ─────────────────────────────────────── */

type GymAccessOutcome = {
  state: "active" | "pending" | "identity_review_required" | "reservation_pending" | "expired" | "review_required";
  code?: string;
  message: string;
  action: "verify_pin_identity" | "wait" | "review" | "none";
};

function readGymAccessOutcome(payment: any): GymAccessOutcome | null {
  const access = payment?.gymAccess;
  if (access && ["active", "pending", "identity_review_required", "reservation_pending", "expired", "review_required"].includes(access.state) &&
      ["verify_pin_identity", "wait", "review", "none"].includes(access.action) && typeof access.message === "string") {
    return access as GymAccessOutcome;
  }
  // Older responses still report an allocation hold. Keep it visible; a
  // missing outcome must never turn this hold into an access-success message.
  if (payment?.visReservation?.status === "needs_review") {
    return { state: "review_required", code: payment.visReservation.code, action: "review",
      message: "Pembayaran sudah dikonfirmasi. Akses Gym masih memerlukan pemeriksaan identitas atau alokasi kartu pada booking ini." };
  }
  return null;
}

async function refreshGymPaidAccess(queryClient: ReturnType<typeof useQueryClient>, bookingId: number, gymAccess: GymAccessOutcome) {
  const queryKey = ["admin-gym-paid-access", bookingId];
  // A response from before confirmation must not overwrite its newer outcome.
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData(queryKey, { paymentConfirmed: true, gymAccess });
  await queryClient.invalidateQueries({ queryKey });
}

function withGymPaymentOutcome(booking: any, payment: any): any {
  const payments = booking.payments ?? (booking.payment ? [booking.payment] : []);
  return {
    ...booking,
    status: booking.status === "completed" ? "completed" : "confirmed",
    payments: payments.some((item: any) => item.id === payment.id)
      ? payments.map((item: any) => item.id === payment.id ? { ...item, ...payment } : item)
      : [...payments, payment],
    payment: booking.payment?.id === payment.id || !booking.payment ? payment : booking.payment,
    gymAccess: readGymAccessOutcome(payment),
  };
}

function BookingDetailDrawer({
  booking,
  groupBookings = [],
  onClose,
  onUpdateStatus,
  onSaveAdminNotes,
  onConfirmPayment,
  onGymPaymentConfirmed,
  onRefundChanged,
  onRejectPayment,
  onSyncCompanyInvoicePayment,
  onConfirmMembershipPayment,
  onRejectMembershipPayment,
  onClearProof,
  onSyncReconciliation,
  reconciliationSyncingPaymentId,
  reconciliationLockedPayments,
  paymentDateChangedIds,
  onDelete,
  paymentMethodOptions,
  onUpdatePaymentMethod,
  isUpdating,
  settings,
  onUpdateDates,
  onUpdateAdditionalCharges,
}: {
  booking: any;
  groupBookings?: any[];
  onClose: () => void;
  onUpdateStatus: (status: string, notes?: string) => void;
  onSaveAdminNotes: (notes: string) => void;
  onConfirmPayment: (paymentId: number) => void;
  onGymPaymentConfirmed: (bookingId: number, payment: any) => Promise<void>;
  onRefundChanged: () => Promise<void>;
  onRejectPayment: (paymentId: number) => void;
  onSyncCompanyInvoicePayment: (bookingId: number) => void;
  onConfirmMembershipPayment: (membershipId: number, settlementProviderCode: string) => void;
  onRejectMembershipPayment: (membershipId: number) => void;
  onClearProof: (paymentId: number) => void;
  onSyncReconciliation: (paymentId: number) => void;
  reconciliationSyncingPaymentId: number | null;
  reconciliationLockedPayments: Record<number, string>;
  paymentDateChangedIds: Set<number>;
  onDelete: (id: number) => void;
  paymentMethodOptions: PaymentMethodOption[];
  onUpdatePaymentMethod: (paymentId: number, paymentMethod: string) => void;
  isUpdating: boolean;
  settings?: any;
  onUpdateDates: (
    bookingId: number,
    bookingDate?: string,
    paymentDate?: string,
    startTime?: string,
    endTime?: string,
  ) => Promise<void>;
  onUpdateAdditionalCharges: (charges: { name: string; amount: number }[]) => void;
}) {
  const membershipPaymentBooking =
    booking.source === "gym_membership_payment" || booking.membershipPaymentId != null;
  const membershipUsageBooking = booking.source === "gym_membership";
  const membershipPayment = booking.membershipPayment
    ? {
        ...booking.membershipPayment,
        id: booking.membershipPayment.id,
        amount: Number(booking.membershipPayment.amount),
        proofUrl: booking.membershipPayment.paymentProofUrl,
        paymentType: "full_payment",
        isMembershipPayment: true,
        membershipId: booking.membershipId,
      }
    : null;
  const allPayments: any[] =
    booking.payments?.length > 0
      ? booking.payments
      : membershipPaymentBooking && membershipPayment
        ? [membershipPayment]
        : booking.payment
          ? [booking.payment]
          : [];
  const {
    canRecord: canRecordGroupPayment,
    paymentType: newPaymentType,
    amount: paymentAmountToRecord,
    total: groupInvoiceAmount,
    confirmedAmount: confirmedGroupTotal,
    hasConfirmedDp: hasConfirmedGroupDp,
    hasConfirmedPartial: hasConfirmedGroupPartial,
  } = getBookingPaymentCapture(booking, allPayments);
  const systemRepairPayments = allPayments.filter((payment: any) =>
    (payment?.status === "rejected" || payment?.status === "cancelled") &&
    String(payment?.notes ?? "").includes("UAT reversal"),
  );
  const operationalPayments = allPayments.filter((payment: any) =>
    !((payment?.status === "rejected" || payment?.status === "cancelled") &&
      String(payment?.notes ?? "").includes("UAT reversal")),
  );
  const editablePayment =
    [...allPayments]
      .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))
      .find((payment) => payment.status === "pending" || payment.status === "confirmed") ??
    [...allPayments].sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))[0] ??
    booking.payment ??
    null;
  const paymentDateValue =
    editablePayment?.paidAt ??
    editablePayment?.confirmedAt ??
    editablePayment?.submittedAt ??
    booking.paidAt;
  const qrisDetectionPayment =
    allPayments.find((payment) => payment?.qrisEmailDetection?.status === "reference_match_review") ??
    allPayments.find((payment) =>
      ["ambiguous", "review_required"].includes(String(payment?.qrisEmailDetection?.status ?? "")),
    ) ??
    null;
  const {
    data: adminQrisDetectionPayload,
    error: adminQrisDetectionError,
  } = useQuery({
    queryKey: ["admin-qris-email-detection", booking.id],
    enabled: Boolean(booking.id),
    staleTime: 0,
    refetchOnMount: "always",
    retry: 1,
    queryFn: async () => {
      const response = await fetch(
        "/api/admin/bookings/" + booking.id + "/qris-email-detection",
        {
          cache: "no-store",
          headers: { Authorization: `Bearer ${getToken() ?? ""}` },
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error ?? `HTTP ${response.status}`);
      }
      return payload;
    },
  });
  // Match the paid-access endpoint scope; web bookings retain their existing
  // monitoring labels and ACK checks below.
  const dailyGymBooking = Number(booking.facilityId) === 6 &&
    ["admin", "gym_public_guest"].includes(String(booking.source)) &&
    !membershipPaymentBooking && !membershipUsageBooking && booking.membershipId == null;
  const { data: gymPaidAccess, isError: gymPaidAccessReadFailed } = useQuery({
    queryKey: ["admin-gym-paid-access", Number(booking.id)],
    enabled: dailyGymBooking && Boolean(booking.id),
    staleTime: 0,
    refetchInterval: 5000,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/bookings/${booking.id}/x904-paid-access`, {
        cache: "no-store", signal,
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload as { paymentConfirmed: boolean; gymAccess: GymAccessOutcome | null };
    },
  });
  const { data: gymGuestAdminDetail } = useQuery({
    queryKey: ["admin-gym-guest-detail", booking.orderNumber],
    enabled: (booking.source === "gym_public_guest" || ((booking.source === "web" || booking.source === "admin") && /gym|fitness/i.test(String(booking.facilityName ?? "")))) && Boolean(booking.orderNumber),
    staleTime: 0,
    refetchInterval: dailyGymBooking && gymPaidAccess?.gymAccess?.action === "verify_pin_identity"
      ? 5000 : booking.source === "admin" ? 15000 : false,
    refetchOnMount: "always",
    queryFn: async () => {
      const response = await fetch(`/api/admin/wa-bookings/${encodeURIComponent(booking.orderNumber)}/detail`, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
  });
  const { data: gymX904Monitoring, isError: gymX904MonitoringFailed, error: gymX904MonitoringError, refetch: retryGymX904Monitoring } = useQuery({
    queryKey: ["admin-gym-x904-monitoring", booking.orderNumber],
    enabled: (booking.source === "gym_public_guest" || (booking.source === "web" && /gym|fitness/i.test(String(booking.facilityName ?? "")))) && Boolean(booking.orderNumber),
    staleTime: 0,
    refetchInterval: 15000,
    refetchOnMount: "always",
    queryFn: async () => {
      const response = await fetch(`/api/admin/wa-bookings/${encodeURIComponent(booking.orderNumber)}/x904-monitoring`, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
  });
  // Monitoring is the current source of truth for VIS reservations on web Gym bookings.
  // Legacy detail may be null or stale; never let it override read-back status.
  const gymVisReservation = gymX904Monitoring?.reservation ?? gymGuestAdminDetail?.visCardReservation ?? null;
  const gymVisAccess = gymX904Monitoring?.access ?? null;
  const gymVisPool = gymX904Monitoring?.pool ?? [];
  // Monitoring refreshes independently of the legacy WA detail request.
  const gymPinGrant = gymX904Monitoring?.pinGrant ?? gymGuestAdminDetail?.x904PinGrant ?? null;
  // A persisted booking-bound X904 PIN grant is stronger identity evidence than
  // a fresh name-registry lookup, which can be temporarily unavailable.
  // This selects the correct UI route only; it never approves ownership or access.
  const gymIdentityRoute = gymPinGrant?.accessId && gymPinGrant?.userPin && gymPinGrant?.deviceUid
    ? "registered"
    : gymGuestAdminDetail?.x904IdentityMatch?.route ?? null;
  // A missing/failed identity response must never be interpreted as proof
  // that this public guest needs a VIS card. Keep that route fail-closed.
  const gymIdentityUnresolved = booking.source === "gym_public_guest" &&
    gymIdentityRoute !== "registered" && !gymVisReservation;
  const adminGymAccess = gymGuestAdminDetail?.adminGymAccess ?? null;
  const adminVisReviewKey = adminGymAccess?.grantRevision && adminGymAccess?.identityLabel
    ? `${booking.id}:${adminGymAccess.identityLabel}:${adminGymAccess.grantRevision}` : "";
  const [adminVisIdentityReview, setAdminVisIdentityReview] = useState("");
  const [adminVisPhysicalReview, setAdminVisPhysicalReview] = useState("");
  const [adminVisReplacement, setAdminVisReplacement] = useState("");
  const [adminVisNotHandedReview, setAdminVisNotHandedReview] = useState("");
  const canReassignAdminVis = booking.source === "admin" && booking.status === "confirmed" &&
    adminGymAccess?.identityType === "card" && adminGymAccess?.verificationState === "pending" &&
    adminGymAccess?.accessState === "pending" && adminGymAccess?.paymentStatus === "confirmed" &&
    !adminGymAccess?.activatedAt && !adminGymAccess?.cardState && Boolean(adminVisReviewKey);
  const {data: adminVisAvailableCards = [], isError: adminVisCardsError} = useQuery<string[]>({
    queryKey: ["admin-vis-card-availability"],
    enabled: canReassignAdminVis,
    staleTime: 0, refetchInterval: 15000, refetchOnMount: "always",
    queryFn: async ({signal}) => {
      const response = await fetch("/api/bookings/x904-admin-card/availability", {
        cache: "no-store", signal, headers: {Authorization: `Bearer ${getToken() ?? ""}`},
      });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.cards)) throw new Error("Ketersediaan VIS belum terverifikasi.");
      return data.cards.filter((card: unknown): card is string => typeof card === "string" && /^VIS00[1-6]$/.test(card));
    },
  });
  useEffect(() => {
    setAdminVisIdentityReview(""); setAdminVisPhysicalReview("");
    setAdminVisReplacement(""); setAdminVisNotHandedReview("");
  }, [adminVisReviewKey]);

  const adminQrisEmailDetection = adminQrisDetectionPayload?.detection ?? null;
  const qrisEmailDetection =
    adminQrisEmailDetection ??
    qrisDetectionPayment?.qrisEmailDetection ??
    null;
  const qrisEmailPaymentStatus =
    adminQrisEmailDetection?.paymentStatus ??
    qrisDetectionPayment?.status ??
    null;
  const [adminNotes, setAdminNotes] = useState(booking.adminNotes ?? "");
  useEffect(() => {
    setAdminNotes(booking.adminNotes ?? "");
  }, [booking.id]);
  const [cancellationNoteError, setCancellationNoteError] = useState("");
  const [cancellationReason, setCancellationReason] = useState("");
  const [newPaymentMethod, setNewPaymentMethod] = useState<"QRIS" | "Transfer Bank">("QRIS");
  const [newPaymentProof, setNewPaymentProof] = useState<File | null>(null);
  const [savingNewPayment, setSavingNewPayment] = useState(false);
  const [newPaymentError, setNewPaymentError] = useState("");
  const [visPhysicalReturned, setVisPhysicalReturned] = useState(false);
  const [visPhysicalHandedOver, setVisPhysicalHandedOver] = useState(false);
  const [visIdentityChecked, setVisIdentityChecked] = useState(false);
  useEffect(() => {
    setVisIdentityChecked(false);
    setVisPhysicalHandedOver(false);
    setVisPhysicalReturned(false);
  }, [booking.id, adminGymAccess?.identityLabel]);
  const paymentToast = useToast();
  const paymentQueryClient = useQueryClient();
  const confirmedGymPayment = operationalPayments.find((payment: any) => payment?.status === "confirmed") ?? null;
  const [gymAccessResponse, setGymAccessResponse] = useState<GymAccessOutcome | null>(
    () => readGymAccessOutcome({ gymAccess: booking.gymAccess }),
  );
  const [pinIdentityChecked, setPinIdentityChecked] = useState(false);
  const [pinAttestedIdentity, setPinAttestedIdentity] = useState<string | null>(null);
  const [pinFundsChecked, setPinFundsChecked] = useState(false);
  const [pinBankReference, setPinBankReference] = useState("");
  const [pinApprovalError, setPinApprovalError] = useState("");
  const gymPinReviewIdentity = gymGuestAdminDetail?.x904IdentityMatch?.route === "registered"
    ? gymGuestAdminDetail.x904IdentityMatch
    : gymPinGrant ? { userPin: gymPinGrant.userPin, deviceUid: gymPinGrant.deviceUid, displayName: gymPinGrant.verifiedName } : null;
  const pinReviewIdentityKey = gymPinReviewIdentity ? JSON.stringify([
    Number(booking.id), gymPinReviewIdentity.userPin, gymPinReviewIdentity.deviceUid, gymPinReviewIdentity.displayName,
  ]) : null;
  const pinIdentityAttested = pinIdentityChecked && pinAttestedIdentity === pinReviewIdentityKey;
  useEffect(() => {
    setGymAccessResponse(readGymAccessOutcome({ gymAccess: booking.gymAccess }));
  }, [booking.id, booking.gymAccess]);
  useEffect(() => {
    setPinIdentityChecked(false);
    setPinFundsChecked(false);
    setPinBankReference("");
    setPinApprovalError("");
  }, [booking.id, gymPinReviewIdentity?.userPin, gymPinReviewIdentity?.deviceUid, gymPinReviewIdentity?.displayName]);

  // The server evaluates current identity, grant and acknowledgement together.
  // A cached active grant alone must never clear an identity review outcome.
  const displayedGymAccess: GymAccessOutcome | null = !dailyGymBooking ? null : gymPaidAccessReadFailed
    ? { state: "review_required", code: "status_unavailable", action: "review",
        message: "Status akses Gym terbaru belum dapat diperiksa. Tunggu pemeriksaan berikutnya sebelum menyatakan akses siap digunakan." }
    : gymPaidAccess
      ? gymPaidAccess.paymentConfirmed ? readGymAccessOutcome(gymPaidAccess) : null
      : gymAccessResponse;
  const gymAccessReady = displayedGymAccess?.state === "active" && !gymPaidAccessReadFailed;
  const gymAccessStatusLabel = gymPaidAccessReadFailed ? "Belum tersedia" : displayedGymAccess ? {
    active: "Aktif", pending: "Menunggu aktivasi", identity_review_required: "Perlu verifikasi identitas",
    reservation_pending: "Menunggu alokasi kartu", expired: "Masa akses berakhir", review_required: "Perlu pemeriksaan",
  }[displayedGymAccess.state] : "Menunggu pemeriksaan";
  const canApproveGymPin = ["owner", "admin", "super_admin", "admin_booking", "staff"].includes(getCurrentRole() ?? "");
  const currentWibDate = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const currentWibHour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta", hour: "2-digit", hourCycle: "h23",
  }).format(new Date()));
  // Reuse the existing staff-only recovery. A fresh exact-name match only
  // makes the verification form available; it never authorizes a PIN.
  const canVerifyGymPin = dailyGymBooking && canApproveGymPin && booking.source === "gym_public_guest" && !gymVisReservation &&
    Boolean(confirmedGymPayment) && Boolean(gymPinReviewIdentity) &&
    String(booking.bookingDate).slice(0, 10) === currentWibDate && currentWibHour >= 6 && currentWibHour < 23 &&
    displayedGymAccess?.action === "verify_pin_identity";
  const pinReferenceValid = /^[A-Z0-9][A-Z0-9 ._/-]{5,79}$/.test(pinBankReference.trim().toUpperCase());
  const approveGymPinMutation = useMutation({
    mutationFn: async () => {
      if (!canVerifyGymPin || !gymPinReviewIdentity || !pinIdentityAttested || !pinFundsChecked || !pinReferenceValid) {
        throw new Error("Periksa identitas pengunjung, dana resmi, dan isi referensi pembayaran sebelum mengesahkan PIN.");
      }
      setPinApprovalError("");
      const response = await fetch(`/api/bookings/${booking.id}/x904-guest-pin-approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken() ?? ""}` },
        body: JSON.stringify({
          identityChecked: pinIdentityChecked,
          officialFundsChecked: pinFundsChecked,
          officialBankReference: pinBankReference.trim().toUpperCase(),
          expectedUserPin: String(gymPinReviewIdentity.userPin),
          expectedDeviceUid: Number(gymPinReviewIdentity.deviceUid),
          expectedDisplayName: String(gymPinReviewIdentity.displayName),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) throw new Error(result.error ?? "Verifikasi PIN belum berhasil.");
      return result;
    },
    onSuccess: async (result: any) => {
      setPinIdentityChecked(false);
      setPinFundsChecked(false);
      setPinBankReference("");
      const approvedAccess: GymAccessOutcome = {
        state: result.accessState === "active" ? "active" : "pending",
        action: result.accessState === "active" ? "none" : "wait",
        message: result.message ?? "Identitas disahkan. Akses menunggu aktivasi dan konfirmasi X904.",
      };
      setGymAccessResponse(approvedAccess);
      await refreshGymPaidAccess(paymentQueryClient, Number(booking.id), approvedAccess);
      await Promise.all([
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] }),
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", booking.orderNumber] }),
        paymentQueryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() }),
      ]);
      paymentToast.toast({ title: "Identitas PIN disahkan", description: "Booking dan pembayaran yang sama tetap digunakan. Periksa status aktivasi di bawah." });
    },
    onError: (error: any) => {
      setPinApprovalError(String(error?.message ?? error));
      setPinIdentityChecked(false);
      setPinFundsChecked(false);
      paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] });
      paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", booking.orderNumber] });
      paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-paid-access", Number(booking.id)] });
    },
  });
  const allocateGymVisMutation = useMutation({
    mutationFn: async () => {
      if (!confirmedGymPayment?.id) throw new Error("Pembayaran confirmed tidak ditemukan");
      const response = await fetch(`/api/admin/wa-bookings/${encodeURIComponent(booking.orderNumber)}/auto-allocate-vis`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken() ?? ""}`,
        },
        body: JSON.stringify({ confirmedPaymentId: confirmedGymPayment.id }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async (payload: any) => {
      await paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] });
      paymentToast.toast({ title: "Kartu VIS dialokasikan", description: `${payload?.cardCode ?? "Kartu"} sekarang menjadi kartu yang harus diserahkan.` });
    },
    onError: (error: any) => {
      paymentToast.toast({ title: "Alokasi kartu VIS belum berhasil", description: String(error?.message ?? error), variant: "destructive" });
    },
  });

  const assignExistingWebVisMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch(`/api/bookings/${booking.id}/x904-vis-reserve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken() ?? ""}` },
        body: JSON.stringify({
          identityChecked: visIdentityChecked,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async (result: any) => {
      await Promise.all([
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", booking.orderNumber] }),
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] }),
      ]);
      paymentToast.toast({
        title: "Kartu VIS disiapkan tanpa booking baru",
        description: `${result?.cardCode ?? "Kartu"} telah direservasi. Serahkan kartu fisik dan verifikasi ACK X904 sebelum menyatakan akses aktif.`,
      });
    },
    onError: (error: any) => paymentToast.toast({
      title: "Kartu VIS belum dapat dialokasikan",
      description: String(error?.message ?? error), variant: "destructive",
    }),
  });

  const refreshAdminVisAfterConflict = async () => {
    // A rejected or interrupted request is not proof of the current card state.
    // Require a fresh operator attestation even if the grant revision is unchanged.
    setAdminVisIdentityReview(""); setAdminVisPhysicalReview("");
    setAdminVisReplacement(""); setAdminVisNotHandedReview("");
    setVisPhysicalReturned(false);
    await Promise.all([
      paymentQueryClient.invalidateQueries({queryKey: ["admin-gym-guest-detail", booking.orderNumber]}),
      paymentQueryClient.invalidateQueries({queryKey: ["admin-gym-paid-access", Number(booking.id)]}),
      paymentQueryClient.invalidateQueries({queryKey: ["admin-vis-card-availability"]}),
    ]);
  };

  const reassignAdminGymVisMutation = useMutation({
    mutationFn: async () => {
      if (!canReassignAdminVis || !adminVisReviewKey || adminVisNotHandedReview !== adminVisReviewKey ||
          adminVisCardsError || !adminVisAvailableCards.includes(adminVisReplacement) ||
          adminVisReplacement === adminGymAccess.identityLabel ||
          adminVisPhysicalReview === adminVisReviewKey) {
        throw new Error("Konfirmasi kartu pengganti dan status fisik belum memenuhi syarat.");
      }
      const response = await fetch(`/api/bookings/${booking.id}/x904-admin-card-reassign`, {
        method: "POST",
        headers: {"Content-Type": "application/json", Authorization: `Bearer ${getToken() ?? ""}`},
        body: JSON.stringify({expectedCardCode: adminGymAccess.identityLabel,
          expectedGrantRevision: adminGymAccess.grantRevision, newCardCode: adminVisReplacement,
          physicalCardNotHandedOver: true}),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async (result: any) => {
      setAdminVisIdentityReview(""); setAdminVisPhysicalReview("");
      setAdminVisReplacement(""); setAdminVisNotHandedReview("");
      await Promise.all([
        paymentQueryClient.invalidateQueries({queryKey: ["admin-gym-guest-detail", booking.orderNumber]}),
        paymentQueryClient.invalidateQueries({queryKey: ["admin-gym-paid-access", Number(booking.id)]}),
        paymentQueryClient.invalidateQueries({queryKey: ["admin-vis-card-availability"]}),
      ]);
      paymentToast.toast({title: `Kartu diganti ke ${result?.cardCode ?? "VIS"}`,
        description: "Pembayaran tetap sama. Periksa identitas dan serahkan kartu baru sebelum konfirmasi."});
    },
    onError: async (error: any) => {
      paymentToast.toast({title: "Penggantian VIS ditahan",
        description: String(error?.message ?? error), variant: "destructive"});
      await refreshAdminVisAfterConflict();
    },
  });

  const handoverAdminGymVisMutation = useMutation({
    mutationFn: async () => {
      if (adminGymAccess?.identityType !== "card" || adminGymAccess?.verificationState !== "pending" ||
          !adminVisReviewKey || adminVisPhysicalReview !== adminVisReviewKey ||
          adminVisIdentityReview !== adminVisReviewKey || reassignAdminGymVisMutation.isPending) {
        throw new Error("Kartu dan bukti serah-terima belum memenuhi syarat.");
      }
      const response = await fetch(`/api/bookings/${booking.id}/x904-admin-card-handover`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken() ?? ""}` },
        body: JSON.stringify({ physicalCardHandedOver: true, identityChecked: true,
          expectedCardCode: adminGymAccess.identityLabel, expectedGrantRevision: adminGymAccess.grantRevision }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async () => {
      setAdminVisIdentityReview(""); setAdminVisPhysicalReview("");
      setAdminVisNotHandedReview(""); setAdminVisReplacement("");
      setVisPhysicalHandedOver(false);
      setVisIdentityChecked(false);
      await Promise.all([
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] }),
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-paid-access", Number(booking.id)] }),
      ]);
      paymentToast.toast({ title: "Serah-terima VIS Admin Lapangan dicatat",
        description: "Menunggu aktivasi worker dan bukti ACK/read-back X904; belum berarti pintu terbuka." });
    },
    onError: async (error: any) => {
      paymentToast.toast({ title: "Serah-terima VIS ditolak",
        description: String(error?.message ?? error), variant: "destructive" });
      await refreshAdminVisAfterConflict();
    },
  });

  const returnAdminGymVisMutation = useMutation({
    mutationFn: async () => {
      if (adminGymAccess?.identityType !== "card" || adminGymAccess?.cardState !== "collected" ||
          adminGymAccess?.returnReady !== true || !visPhysicalReturned) {
        throw new Error("Kartu atau bukti suspend belum siap untuk pengembalian.");
      }
      const response = await fetch(`/api/bookings/${booking.id}/x904-admin-card-return`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken() ?? ""}` },
        body: JSON.stringify({ physicalCardReturned: true }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async (result: any) => {
      setVisPhysicalReturned(false);
      await paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] });
      paymentToast.toast({ title: `${result?.cardCode ?? "VIS"} kembali ke inventaris`,
        description: "Kartu fisik dicatat kembali setelah status aman pada mesin X904 terbukti." });
    },
    onError: async (error: any) => {
      paymentToast.toast({ title: "Pengembalian VIS ditahan",
        description: String(error?.message ?? error), variant: "destructive" });
      await refreshAdminVisAfterConflict();
    },
  });

  const handoverGymVisMutation = useMutation({
    mutationFn: async () => {
      if (gymX904MonitoringFailed || !gymX904Monitoring?.reservation || gymX904Monitoring.reservation.state !== "reserved") {
        throw new Error("Monitoring VIS belum tervalidasi; lakukan pemeriksaan ulang sebelum serah-terima.");
      }
      const response = await fetch(`/api/admin/wa-bookings/${encodeURIComponent(booking.orderNumber)}/collect-vis`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken() ?? ""}`,
        },
        body: JSON.stringify({ physicalCardHandedOver: true }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async (payload: any) => {
      await paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] });
      await paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", booking.orderNumber] });
      setVisPhysicalHandedOver(false);
      paymentToast.toast({
        title: `${payload?.cardCode ?? "Kartu VIS"} diserahkan`,
        description: "Serah-terima tercatat. Worker X904 sekarang boleh menerbitkan perintah ACTIVATE_USER dan menunggu ACK/read-back.",
      });
    },
    onError: (error: any) => {
      paymentToast.toast({ title: "Serah-terima kartu belum berhasil", description: String(error?.message ?? error), variant: "destructive" });
    },
  })
  const returnGymVisMutation = useMutation({
    mutationFn: async () => {
      if (!gymVisAccess?.returnReady) throw new Error("Suspend/read-back Group 2 belum terbukti");
      const response = await fetch(`/api/admin/wa-bookings/${encodeURIComponent(booking.orderNumber)}/return-vis`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken() ?? ""}`,
        },
        body: JSON.stringify({ physicalCardReturned: true, x904ReadbackChecked: true }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
      return payload;
    },
    onSuccess: async (payload: any) => {
      setVisPhysicalReturned(false);
      await Promise.all([
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] }),
        paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", booking.orderNumber] }),
      ]);
      paymentToast.toast({
        title: `${payload?.cardCode ?? "Kartu VIS"} kembali ke pool`,
        description: "Pengembalian diterima setelah suspend dan read-back Group 2 terbukti.",
      });
    },
    onError: (error: any) => {
      paymentToast.toast({ title: "Pengembalian kartu belum aman", description: String(error?.message ?? error), variant: "destructive" });
    },
  });
;
  async function submitNewPaymentProof() {
    if (!newPaymentProof || savingNewPayment || !booking.id) return;
    setSavingNewPayment(true);
    setNewPaymentError("");
    try {
      const auth = { Authorization: `Bearer ${getToken() ?? ""}` };
      const proofForm = new FormData();
      proofForm.append("proof", newPaymentProof);
      const uploaded = await fetch(`${API_BASE}/payments/proof-upload`, {method:"POST",headers:auth,body:proofForm});
      const proofData = await uploaded.json();
      if (!uploaded.ok) throw new Error(proofData.error ?? "Bukti gagal diunggah");
      const detected = String(proofData.ocrScan?.paymentMethod ?? "").toLowerCase();
      if (proofData.ocrScan?.confidence === "high" && detected &&
          ((detected === "qris") !== (newPaymentMethod === "QRIS"))) {
        throw new Error("Metode pembayaran berbeda dari hasil pemeriksaan bukti. Periksa dan pilih metode yang benar.");
      }
      const amount = paymentAmountToRecord;
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("Sisa tagihan tidak valid");
      const saved = await fetch(`${API_BASE}/payments`, {
        method:"POST",headers:{"Content-Type":"application/json",...auth},
        body:JSON.stringify({
          bookingId:booking.id, amount, paymentType: newPaymentType,
          paymentMethod:newPaymentMethod,
          ...(newPaymentMethod==="QRIS"?{paymentProvider:"mandiri_direct"}:{}),
          proofUrl:proofData.objectPath ?? proofData.url,
          ocrScanToken:proofData.ocrScanToken,
        }),
      });
      const savedData = await saved.json();
      if (!saved.ok) throw new Error(savedData.error ?? "Pembayaran gagal dicatat");

      const currentRole = getCurrentRole();
      if (["owner", "super_admin", "admin", "finance"].includes(currentRole ?? "")) {
        const confirmed = await fetch(`${API_BASE}/payments/${savedData.id}`, {
          method: "PATCH",
          headers: {"Content-Type":"application/json", ...auth},
          body: JSON.stringify({ status: "confirmed" }),
        });
        const confirmedData = await confirmed.json();
        if (!confirmed.ok) {
          throw new Error(confirmedData.error ?? "Bukti tersimpan, tetapi konfirmasi pembayaran gagal");
        }
        const gymAccess = readGymAccessOutcome(confirmedData);
        if (gymAccess && gymAccess.state !== "active") {
          setGymAccessResponse(gymAccess);
          setNewPaymentProof(null);
          await refreshGymPaidAccess(paymentQueryClient, Number(booking.id), gymAccess);
          await onGymPaymentConfirmed(Number(booking.id), confirmedData);
          await Promise.all([
            paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", booking.orderNumber] }),
            paymentQueryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", booking.orderNumber] }),
          ]);
          paymentToast.toast({ title: "Pembayaran dikonfirmasi — akses belum aktif", description: gymAccess.message });
          return;
        }
        paymentToast.toast({title:"Pembayaran dikonfirmasi",description:"Bukti tersimpan dan booking telah dikonfirmasi."});
      } else {
        paymentToast.toast({title:"Bukti pembayaran dicatat",description:"Menunggu verifikasi oleh admin/finance."});
      }

      setNewPaymentProof(null);
      await paymentQueryClient.invalidateQueries({queryKey:getListBookingsQueryKey()});
      onClose(); // Reopen to display the refreshed group ledger.
    } catch (error) {
      setNewPaymentError(error instanceof Error ? error.message : "Gagal mencatat pembayaran");
    } finally { setSavingNewPayment(false); }
  }

  const [confirmAction, setConfirmAction] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [bookingDate, setBookingDate] = useState(String(booking.bookingDate ?? ""));
  const [paymentDate, setPaymentDate] = useState(
    paymentDateValue?.slice(0, 10) ?? "",
  );
  const [startTime, setStartTime] = useState(String(booking.startTime ?? "").slice(0, 5));
  const [endTime, setEndTime] = useState(String(booking.endTime ?? "").slice(0, 5));
  const [bookingDateDirty, setBookingDateDirty] = useState(false);
  const [paymentDateDirty, setPaymentDateDirty] = useState(false);
  const [startTimeDirty, setStartTimeDirty] = useState(false);
  const [endTimeDirty, setEndTimeDirty] = useState(false);
  const [savingDates, setSavingDates] = useState(false);
  const displayedAdditionalCharges =
    Array.isArray(booking.groupAdditionalCharges) && booking.groupAdditionalCharges.length > 0
      ? booking.groupAdditionalCharges
      : (booking.additionalCharges ?? []);
  const [chargeDraft, setChargeDraft] = useState<{ name: string; amount: string }[]>(
    displayedAdditionalCharges.map((charge: any) => ({
      name: String(charge.name ?? ""),
      amount: String(Number(charge.amount ?? 0)),
    })),
  );
  const originalBookingDate = String(booking.bookingDate ?? "");
  const originalPaymentDate = paymentDateValue?.slice(0, 10) ?? "";
  const originalStartTime = String(booking.startTime ?? "").slice(0, 5);
  const originalEndTime = String(booking.endTime ?? "").slice(0, 5);

  // The selected booking can be refreshed in-place while this drawer remains
  // mounted. Keep untouched form fields aligned with the newest canonical row
  // so a payment-only edit never accidentally submits an older booking date.
  useEffect(() => {
    setBookingDate(originalBookingDate);
    setPaymentDate(originalPaymentDate);
    setStartTime(originalStartTime);
    setEndTime(originalEndTime);
    setBookingDateDirty(false);
    setPaymentDateDirty(false);
    setStartTimeDirty(false);
    setEndTimeDirty(false);
  }, [booking.id]);

  useEffect(() => {
    if (!bookingDateDirty) setBookingDate(originalBookingDate);
    if (!paymentDateDirty) setPaymentDate(originalPaymentDate);
    if (!startTimeDirty) setStartTime(originalStartTime);
    if (!endTimeDirty) setEndTime(originalEndTime);
  }, [
    originalBookingDate,
    originalPaymentDate,
    originalStartTime,
    originalEndTime,
    bookingDateDirty,
    paymentDateDirty,
    startTimeDirty,
    endTimeDirty,
  ]);

  const hasPendingProofForVerification =
    booking.status === "pending_payment" &&
    allPayments.some((payment) => payment?.status === "pending" && Boolean(payment?.proofUrl));
  const effectiveBookingStatus: BookingStatus = hasPendingProofForVerification
    ? "waiting_confirmation"
    : (booking.status as BookingStatus);
  const cfg = STATUS_CONFIG[effectiveBookingStatus] ?? STATUS_CONFIG.pending_payment;
  const StatusIcon = cfg.icon;
  const bookingTax = getBookingInvoiceTax(booking);
  const isMultiSessionGroup = Boolean(booking.groupRef && groupBookings.length > 1);
  const groupTax = isMultiSessionGroup ? getGroupInvoiceTax(groupBookings) : null;

  const handleAction = (action: string) => {
    if (confirmAction === action) {
      if (action === "cancelled" && !cancellationReason.trim()) {
        setCancellationNoteError("Alasan pembatalan wajib diisi sebelum menyimpan.");
        return;
      }
      if (action === "cancelled") {
        // Keep the reason and confirmation visible while the request is pending.
        // On success the mutation closes the drawer; on error the admin can retry.
        onUpdateStatus(action, cancellationReason.trim());
        setCancellationNoteError("");
        return;
      }
      if (action === "completed" || action === "refunded") {
        onUpdateStatus(action, adminNotes);
      }
      setCancellationNoteError("");
      setConfirmAction(null);
    } else {
      setCancellationNoteError("");
      if (action === "cancelled") setCancellationReason("");
      setConfirmAction(action);
    }
  };

  const isCompleted = booking.status === "completed" || booking.status === "confirmed";
  const hasPaymentData = Boolean(editablePayment || booking.paidAt || booking.membershipPayment);
  const hasConfirmedPaymentBookingMismatch =
    !isCompleted &&
    ["pending_payment", "waiting_confirmation", "paid"].includes(booking.status) &&
    allPayments.some((pmt) => pmt.status === "confirmed" && pmt.proofUrl);
  const bookingDateChanged = bookingDateDirty && bookingDate !== originalBookingDate;
  const paymentDateChanged = paymentDateDirty && paymentDate !== originalPaymentDate;
  const startTimeChanged = startTimeDirty && startTime !== originalStartTime;
  const endTimeChanged = endTimeDirty && endTime !== originalEndTime;
  const datesChanged =
    bookingDateChanged ||
    paymentDateChanged ||
    startTimeChanged ||
    endTimeChanged;

  const saveDates = async () => {
    const nextBookingDate = bookingDateChanged ? bookingDate : undefined;
    const nextPaymentDate = paymentDateChanged ? paymentDate || undefined : undefined;
    const nextStartTime = startTimeChanged ? startTime : undefined;
    const nextEndTime = endTimeChanged ? endTime : undefined;
    const timeChanged = nextStartTime !== undefined || nextEndTime !== undefined;

    if (
      !bookingDate ||
      (paymentDate && !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) ||
      (timeChanged &&
        (!/^\d{2}:\d{2}$/.test(startTime) ||
          !/^\d{2}:\d{2}$/.test(endTime) ||
          startTime >= endTime))
    ) return;
    if (
      nextBookingDate === undefined &&
      nextPaymentDate === undefined &&
      nextStartTime === undefined &&
      nextEndTime === undefined
    ) return;
    setSavingDates(true);
    try {
      await onUpdateDates(
        booking.id,
        nextBookingDate,
        nextPaymentDate,
        nextStartTime,
        nextEndTime,
      );
      if (nextBookingDate !== undefined) setBookingDateDirty(false);
      if (nextPaymentDate !== undefined) setPaymentDateDirty(false);
      if (nextStartTime !== undefined) setStartTimeDirty(false);
      if (nextEndTime !== undefined) setEndTimeDirty(false);
    } finally {
      setSavingDates(false);
    }
  };

  const saveAdditionalCharges = () => {
    const validCharges = chargeDraft
      .filter((charge) => charge.name.trim() && Number(charge.amount) > 0)
      .map((charge) => ({ name: charge.name.trim(), amount: Number(charge.amount) }));
    if (validCharges.length !== chargeDraft.length) return;
    onUpdateAdditionalCharges(validCharges);
  };

  return (
    <AnimatePresence>
      <motion.div
        key="overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 bg-black/25 dark:bg-black/50 z-40"
      />
      <motion.div
        key="drawer"
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "spring", stiffness: 320, damping: 32 }}
        className="fixed right-0 top-0 h-full w-full max-w-md z-50 bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <div className={`p-1.5 rounded-lg ${cfg.bg}`}>
              <StatusIcon size={14} className={cfg.color} />
            </div>
            <div>
              <div className="font-bold text-sm text-slate-800 dark:text-slate-100">
                Detail Booking
              </div>
              <div className="text-xs text-slate-400 font-mono">{booking.orderNumber}</div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {/* Invoice button */}
            <button
              onClick={() => printInvoice(booking, settings)}
              title="Cetak Invoice"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-blue-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
            >
              <FileText size={14} />
            </button>
            {/* Kwitansi button — only for completed */}
            {isCompleted && (
              <button
                onClick={() => printKwitansi(booking, settings)}
                title="Cetak Kwitansi"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-emerald-500 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors"
              >
                <Receipt size={14} />
              </button>
            )}
            {/* Document template preview — kwitansi uses booking.id directly */}
            {booking.id && (
              <button
                onClick={() => {
                  const apiBase = import.meta.env.VITE_API_BASE_URL ?? "/api";
                  const token = getToken() ?? "";
                  window.open(`${apiBase}/admin/documents/kwitansi/${booking.id}/preview?_token=${encodeURIComponent(token)}`, "_blank");
                }}
                title="Preview Kwitansi (Template)"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-violet-500 hover:text-violet-700 hover:bg-violet-50 dark:hover:bg-violet-900/20 transition-colors"
              >
                <Eye size={14} />
              </button>
            )}
            <button
              onClick={onClose}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {(displayedGymAccess || canVerifyGymPin) && (
            <section aria-label="Status pembayaran dan akses Gym"
              className={`rounded-xl border p-4 text-sm space-y-3 ${displayedGymAccess?.state === "active" ? "border-emerald-200 bg-emerald-50 text-emerald-950" : "border-amber-300 bg-amber-50 text-amber-950"}`}>
              <div role="status">
                <p className="font-bold">{gymPaidAccessReadFailed
                  ? "Status akses Gym belum tersedia"
                  : displayedGymAccess?.state === "active"
                    ? "Pembayaran dikonfirmasi — akses Gym aktif"
                    : "Pembayaran dikonfirmasi — akses Gym belum aktif"}</p>
                <p className="mt-1">{displayedGymAccess?.message ??
                  "Identitas X904 perlu diperiksa agar pembayaran pada booking ini tersambung ke hak akses."}</p>
              </div>
              {displayedGymAccess?.action === "verify_pin_identity" && !canApproveGymPin && (
                <p className="text-xs font-medium">Petugas operasional perlu memeriksa identitas pengunjung dan mengesahkan akses pada booking yang sama.</p>
              )}
              {canVerifyGymPin && (
                <div className="space-y-3 border-t border-amber-200 pt-3">
                  <p className="font-semibold">Verifikasi identitas dan pulihkan akses booking ini</p>
                  {gymPinReviewIdentity && (
                    <p className="text-xs">Identitas yang diperiksa: <strong>{gymPinReviewIdentity.displayName}</strong>
                      {" · PIN "}{gymPinReviewIdentity.userPin}{" · UID "}{gymPinReviewIdentity.deviceUid}</p>
                  )}
                  <label className="flex items-start gap-2 text-xs">
                    <input type="checkbox" checked={pinIdentityAttested}
                      onChange={event => { setPinIdentityChecked(event.target.checked); setPinAttestedIdentity(pinReviewIdentityKey); }} />
                    Saya memeriksa identitas pengunjung secara langsung dan mencocokkannya dengan PIN, UID, serta nama pada mesin.
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span>Referensi pembayaran resmi</span>
                    <Input value={pinBankReference} maxLength={80}
                      onChange={event => setPinBankReference(event.target.value.toUpperCase())}
                      placeholder="Referensi transaksi bank / QRIS"
                      aria-label="Referensi pembayaran untuk pemulihan akses Gym" />
                  </label>
                  <label className="flex items-start gap-2 text-xs">
                    <input type="checkbox" checked={pinFundsChecked}
                      onChange={event => setPinFundsChecked(event.target.checked)} />
                    Saya sudah memastikan dana resmi diterima dan cocok dengan pembayaran booking ini.
                  </label>
                  {pinApprovalError && <p role="alert" className="text-xs font-medium text-red-700">{pinApprovalError}</p>}
                  <Button type="button" disabled={!pinIdentityAttested || !pinFundsChecked || !pinReferenceValid || approveGymPinMutation.isPending}
                    onClick={() => approveGymPinMutation.mutate()}>
                    {approveGymPinMutation.isPending ? "Memeriksa identitas..." : "Sahkan identitas untuk booking ini"}
                  </Button>
                  <p className="text-xs">Menggunakan booking dan pembayaran yang sama. Setelah identitas disahkan, aktivasi tetap menunggu konfirmasi X904.</p>
                </div>
              )}
            </section>
          )}
          {/* Status Banner */}
          <div className={`flex items-center gap-3 p-3 rounded-xl border ${cfg.bg} ${cfg.pill}`}>
            <StatusIcon size={16} className={cfg.color} />
            <div>
              <div className={`text-sm font-bold ${cfg.color}`}>{cfg.label}</div>
              <div className="text-xs text-slate-500">
                {booking.status === "pending_payment" && hasPendingProofForVerification && "Bukti pembayaran sudah diterima — menunggu verifikasi Admin/Finance"}
                {booking.status === "pending_payment" && !hasPendingProofForVerification && "Menunggu customer upload bukti pembayaran"}
                {membershipPaymentBooking && (booking.status === "waiting_confirmation" || booking.status === "paid") &&
                  "Bukti pembayaran membership diterima — perlu verifikasi admin"}
                {!membershipPaymentBooking && booking.status === "paid" && "Bukti transfer diterima — perlu verifikasi admin"}
                {!membershipPaymentBooking && booking.status === "waiting_confirmation" && "Bukti pembayaran diterima — perlu verifikasi admin"}
                {(booking.status === "completed" || booking.status === "confirmed") && (
                  booking.payerType === "company"
                    ? "Booking perusahaan — dikonfirmasi otomatis, masuk tagihan bulanan"
                    : dailyGymBooking
                      ? (gymAccessReady
                        ? "Pembayaran terverifikasi; akses Gym aktif dengan ACK X904"
                        : "Pembayaran terverifikasi; akses Gym BELUM aktif — tunggu aktivasi dan ACK X904")
                      : "Pembayaran sudah diverifikasi, booking dikonfirmasi"
                )}
                {booking.status === "cancelled" && "Booking telah dibatalkan"}
                {booking.status === "refunded" && "Dana telah dikembalikan ke customer"}
              </div>
            </div>
          </div>

          <AdminQrisDetectionBanner
            detection={qrisEmailDetection}
            paymentStatus={qrisEmailPaymentStatus}
          />
          {booking.source === "admin" && adminGymAccess && /gym|fitness/i.test(String(booking.facilityName ?? "")) && (
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950 space-y-2">
              <div className="font-bold">Akses Gym — Booking Admin Lapangan</div>
              <div className="text-xs">Identitas: <strong>{adminGymAccess.identityLabel}</strong> · PIN {adminGymAccess.userPin}</div>
              <div className="text-xs">Pembayaran: <strong>{adminGymAccess.paymentStatus ?? "Belum terkonfirmasi"}</strong> · Verifikasi: <strong>{adminGymAccess.verificationState}</strong> · Akses: <strong>{adminGymAccess.accessState}</strong></div>
              {adminGymAccess.activatedAt && adminGymAccess.expiresAt ? <div className="text-xs">Batas akses setelah aktivasi: {new Date(adminGymAccess.expiresAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB</div> : <div className="text-xs">Durasi dihitung setelah ACK aktivasi; akses maksimal sampai 23.00 WIB pada tanggal booking.</div>}
              {adminGymAccess.identityType === "card" && adminGymAccess.verificationState === "pending" &&
                adminGymAccess.accessState === "pending" && booking.status === "confirmed" &&
                adminGymAccess.paymentStatus === "confirmed" && (
                  <div className="space-y-2 border-t border-sky-200 pt-2">
                    <div className="text-xs font-semibold">Kartu tidak akan diaktifkan sampai serah-terima fisik dicatat.</div>
                    {canReassignAdminVis && (
                      <div className="space-y-2 rounded-lg border border-sky-300 bg-white p-3">
                        <Label htmlFor="admin-vis-replacement">Ganti kartu tanpa pembayaran ulang</Label>
                        <select id="admin-vis-replacement" className="w-full rounded-md border p-2 text-sm"
                          value={adminVisReplacement} disabled={adminVisCardsError || reassignAdminGymVisMutation.isPending ||
                            handoverAdminGymVisMutation.isPending || adminVisPhysicalReview === adminVisReviewKey}
                          onChange={event => {setAdminVisReplacement(event.target.value);setAdminVisNotHandedReview("");}}>
                          <option value="">Pilih kartu yang tersedia</option>
                          {adminVisAvailableCards.filter(card => card !== adminGymAccess.identityLabel)
                            .map(card => <option key={card} value={card}>{card}</option>)}
                        </select>
                        {adminVisCardsError && <p className="text-xs text-amber-700">Ketersediaan kartu belum dapat diverifikasi.</p>}
                        <label className="flex items-start gap-2 text-xs">
                          <input type="checkbox" checked={Boolean(adminVisReviewKey) && adminVisNotHandedReview === adminVisReviewKey}
                            disabled={!adminVisReplacement || adminVisPhysicalReview === adminVisReviewKey}
                            onChange={e => setAdminVisNotHandedReview(e.target.checked ? adminVisReviewKey : "")} />
                          Booking ini belum menerima kartu fisik apa pun.
                        </label>
                        <button type="button" className="rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50"
                          disabled={!adminVisReplacement || !adminVisAvailableCards.includes(adminVisReplacement) ||
                            adminVisCardsError || adminVisNotHandedReview !== adminVisReviewKey ||
                            adminVisPhysicalReview === adminVisReviewKey || reassignAdminGymVisMutation.isPending || handoverAdminGymVisMutation.isPending}
                          onClick={() => reassignAdminGymVisMutation.mutate()}>
                          {reassignAdminGymVisMutation.isPending ? "Mengganti..." : "Konfirmasi penggantian VIS"}
                        </button>
                      </div>
                    )}
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" checked={Boolean(adminVisReviewKey) && adminVisIdentityReview === adminVisReviewKey}
                        disabled={!adminVisReviewKey || reassignAdminGymVisMutation.isPending}
                        onChange={e => setAdminVisIdentityReview(e.target.checked ? adminVisReviewKey : "")} />
                      Identitas pengunjung sudah diperiksa secara langsung.
                    </label>
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" checked={Boolean(adminVisReviewKey) && adminVisPhysicalReview === adminVisReviewKey}
                        disabled={!adminVisReviewKey || reassignAdminGymVisMutation.isPending}
                        onChange={e => {setAdminVisPhysicalReview(e.target.checked ? adminVisReviewKey : "");setAdminVisNotHandedReview("");}} />
                      Kartu fisik {adminGymAccess.identityLabel} telah diserahkan kepada pengunjung.
                    </label>
                    <button type="button" disabled={!adminVisReviewKey || adminVisIdentityReview !== adminVisReviewKey ||
                      adminVisPhysicalReview !== adminVisReviewKey || handoverAdminGymVisMutation.isPending || reassignAdminGymVisMutation.isPending}
                      onClick={() => handoverAdminGymVisMutation.mutate()}
                      className="rounded-lg bg-sky-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      {handoverAdminGymVisMutation.isPending ? "Memeriksa..." : "Konfirmasi Penyerahan VIS"}
                    </button>
                  </div>
                )}
              {adminGymAccess.identityType === "card" && (
                <div className="space-y-2 border-t border-sky-200 pt-2 text-xs">
                  <div>Status fisik VIS: <strong>{adminGymAccess.cardState === "collected" ? "Diserahkan ke pengunjung" :
                    adminGymAccess.cardState === "returned" ? "Sudah kembali ke petugas" : "Belum diserahkan"}</strong></div>
                  <div>Mesin: Grup {adminGymAccess.currentMachineGroup ?? "belum terbukti Grup 2"} ·
                    Perintah terakhir: {adminGymAccess.latestCommand ?? "-"} ·
                    ACK/read-back: {adminGymAccess.readBackConfirmed ? "terkonfirmasi" : "belum terkonfirmasi"}</div>
                  {adminGymAccess.cardState === "collected" && (
                    <div className="space-y-2 rounded-lg border border-sky-300 bg-white p-3">
                      <div className="font-semibold">{adminGymAccess.returnReady ?
                        "Akses sudah aman — kartu dapat dikembalikan secara fisik." :
                        "Kartu masih di tangan pengunjung atau bukti suspend X904 belum lengkap."}</div>
                      <label className="flex items-start gap-2">
                        <input type="checkbox" checked={visPhysicalReturned}
                          onChange={event => setVisPhysicalReturned(event.target.checked)}
                          disabled={!adminGymAccess.returnReady} />
                        Saya menyaksikan kartu fisik telah dikembalikan ke petugas.
                      </label>
                      <button type="button"
                        disabled={!adminGymAccess.returnReady || !visPhysicalReturned ||
                          returnAdminGymVisMutation.isPending}
                        onClick={() => returnAdminGymVisMutation.mutate()}
                        className="rounded bg-sky-800 px-3 py-2 font-semibold text-white disabled:opacity-50">
                        {returnAdminGymVisMutation.isPending ? "Memeriksa mesin..." : "Konfirmasi Pengembalian VIS"}
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="text-xs font-medium">Akses aktif dan suspend hanya sah setelah ACK/read-back serta snapshot Grup 1/2 cocok.</div>
            </div>
          )}
          {(booking.source === "gym_public_guest" || (booking.source === "web" && /gym|fitness/i.test(String(booking.facilityName ?? "")))) && gymX904MonitoringFailed && (
            <div role="alert" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              <div className="font-semibold">Status kartu VIS/X904 belum dapat diverifikasi.</div>
              <p>{String((gymX904MonitoringError as Error)?.message ?? "Monitoring tidak tersedia")}. Jangan serahkan atau menetapkan kartu sebelum status terbaru terbaca.</p>
              <button type="button" onClick={() => void retryGymX904Monitoring()}
                className="rounded-lg border border-amber-400 bg-white px-3 py-2 font-semibold">Coba lagi monitoring VIS</button>
            </div>
          )}
          {booking.source === "web" &&
            /gym|fitness/i.test(String(booking.facilityName ?? "")) &&
            booking.status === "confirmed" && !gymVisReservation && !gymX904MonitoringFailed &&
            String(booking.bookingDate ?? "").slice(0, 10) === new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }) && (
            <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950">
              <div className="font-semibold">Tetapkan kartu VIS ke booking ini</div>
              <p className="text-xs leading-relaxed">Gunakan booking yang sudah dibayar, tanpa membuat booking atau pembayaran kedua. Petugas cukup mencocokkan identitas pengunjung. Sistem membaca pembayaran yang sudah dikonfirmasi dan bukti tersimpan; tidak perlu mengunggah ulang bukti atau mengakses mutasi bank. Status pembayaran terkonfirmasi bukan bukti settlement bank. Aktivasi tetap menunggu serah-terima fisik dan ACK mesin.</p>
              <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" checked={visIdentityChecked} onChange={event => setVisIdentityChecked(event.target.checked)} />
                Saya sudah mencocokkan identitas pengunjung secara fisik.
              </label>
              <button type="button" disabled={!visIdentityChecked || assignExistingWebVisMutation.isPending}
                onClick={() => assignExistingWebVisMutation.mutate()}
                className="rounded-lg bg-sky-800 px-3 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
                {assignExistingWebVisMutation.isPending ? "Memeriksa dan mereservasi..." : "Reservasi VIS untuk booking ini"}
              </button>
            </div>
          )}
          {(booking.source === "gym_public_guest" || (booking.source === "web" && gymVisReservation)) && (
            <div className={`rounded-xl border p-4 text-sm ${gymVisReservation ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
              <div className="font-bold">{gymIdentityRoute === "registered" ? "Akses Gym — PIN X904" : gymIdentityUnresolved ? "Akses Gym — Identitas belum terverifikasi" : "Akses Gym — Kartu / X904"}</div>
              {gymIdentityRoute === "registered" ? (
                <div className="mt-2 space-y-2 text-xs">
                  <div>Booking memakai PIN X904 terdaftar. Tidak perlu kartu VIS; verifikasi identitas fisik dan dana resmi sebelum pengesahan akses.</div>
                  {gymPinGrant && (
                    <div className="rounded border border-sky-200 bg-white/70 p-2">
                      <div><strong>PIN {gymPinGrant.userPin}</strong> · UID {gymPinGrant.deviceUid} · {gymPinGrant.verifiedName}</div>
                      <div>Verifikasi: {gymPinGrant.verificationState} · Akses: {dailyGymBooking ? gymAccessStatusLabel : gymPinGrant.accessState}</div>
                      <div>Aktivasi harus dibuktikan dengan ACK/read-back X904.</div>
                    </div>
                  )}
                </div>
              ) : gymIdentityUnresolved ? (
                <div className="mt-2 space-y-2 text-xs">
                  <div>Data identitas PIN/Kartu belum terbaca. Jangan mengalokasikan VIS atau mengaktifkan PIN sebelum identitas booking terverifikasi.</div>
                  <div>Status monitoring: {gymX904MonitoringFailed ? "gagal" : gymX904Monitoring ? "PIN belum ditemukan pada respons" : "menunggu respons"}.</div>
                  <button type="button" onClick={() => void retryGymX904Monitoring()}
                    className="rounded border border-amber-400 bg-white px-3 py-2 font-semibold">Muat ulang identitas X904</button>
                </div>
              ) : gymVisReservation ? (
                <>
                  <div className="mt-2 text-xs">Kartu VIS dialokasikan otomatis</div>
                  <div className="mt-1 text-2xl font-black">{gymVisReservation.cardCode}</div>
                  <div className="mt-1 text-xs">Status kartu: {gymVisReservation.state}. Serahkan hanya kartu ini kepada pengunjung.</div>
                  <div className="mt-2 text-xs font-semibold">{(dailyGymBooking ? gymAccessReady :
                    gymVisAccess?.accessState === "active" && gymVisAccess?.latestCommand?.readBackConfirmed)
                    ? "Akses X904 aktif dan ACK telah diverifikasi. Serahkan kartu yang dialokasikan; catat serah-terima fisik secara terpisah."
                    : "Alokasi otomatis bukan bukti pintu aktif. Tunggu ACK dan read-back X904."}</div>
                  {gymVisReservation.state === "reserved" && (
                    <div className="mt-3 space-y-2">
                      <label className="flex items-start gap-2 text-xs">
                        <input type="checkbox" checked={visPhysicalHandedOver}
                          onChange={event => setVisPhysicalHandedOver(event.target.checked)} />
                        Saya menyaksikan kartu fisik benar-benar diserahkan kepada pengunjung.
                      </label>
                      <button
                        type="button"
                        onClick={() => handoverGymVisMutation.mutate()}
                        disabled={!visPhysicalHandedOver || gymX904MonitoringFailed || !gymX904Monitoring?.reservation || handoverGymVisMutation.isPending}
                        className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                      >
                        {handoverGymVisMutation.isPending
                          ? "Mencatat serah-terima..."
                          : `Konfirmasi serah-terima ${gymVisReservation.cardCode}`}
                      </button>
                    </div>
                  )}
                  {(gymVisReservation.state === "collected" ||
                    (gymVisReservation.state === "reserved" && (gymVisAccess?.accessState === "active" || gymVisAccess?.returnReady))) && (
                    <div className="mt-3 space-y-2 rounded-lg border border-emerald-300 bg-white/60 px-3 py-2 text-xs">
                      <div className="font-semibold">
                        {(dailyGymBooking ? gymAccessReady : gymVisAccess?.accessState === "active") ? "Akses aktif — read-back X904 sudah diterima." :
                          dailyGymBooking && gymPaidAccessReadFailed ? "Status akses terbaru belum tersedia." :
                          gymVisAccess?.returnReady ? "Akses sudah disuspend — kartu siap dikembalikan ke pool." :
                          gymVisReservation.state === "reserved" ? "VIS sudah dialokasikan; akses dan serah-terima fisik dicatat secara terpisah." :
                          "Kartu sudah diserahkan. Menunggu worker / suspend / ACK dan read-back X904."}
                      </div>
                      {gymVisAccess && (
                        <div className="grid grid-cols-2 gap-1 text-[11px]">
                          <span>Access ID</span><strong>{gymVisAccess.accessId}</strong>
                          <span>Status akses</span><strong>{dailyGymBooking ? gymAccessStatusLabel : gymVisAccess.accessState}</strong>
                          <span>Verifikasi</span><strong>{gymVisAccess.verificationState}</strong>
                          <span>Expiry</span><strong>{gymVisAccess.expiresAt ? new Date(gymVisAccess.expiresAt).toLocaleString("id-ID") : "-"}</strong>
                          <span>Command</span><strong>{gymVisAccess.latestCommand ? `${gymVisAccess.latestCommand.type} / ${gymVisAccess.latestCommand.state}` : "-"}</strong>
                          <span>{dailyGymBooking ? "ACK / read-back terakhir" : "ACK / read-back"}</span><strong>{dailyGymBooking
                            ? gymPaidAccessReadFailed ? "Belum tersedia" : gymVisAccess.latestCommand?.readBackConfirmed ? "Tercatat" : "Menunggu"
                            : gymVisAccess.latestCommand?.readBackConfirmed ? "PASS" : "Menunggu"}</strong>
                          <span>Group mesin</span><strong>{gymVisAccess.latestSnapshot?.group ?? "-"}</strong>
                        </div>
                      )}
                      {gymVisAccess?.returnReady && (
                        <div className="space-y-2 rounded border border-sky-200 bg-sky-50 p-2 text-sky-900">
                          <label className="flex items-start gap-2">
                            <input type="checkbox" checked={visPhysicalReturned} onChange={(e) => setVisPhysicalReturned(e.target.checked)} />
                            Kartu fisik sudah benar-benar kembali ke petugas.
                          </label>
                          <button type="button" disabled={!visPhysicalReturned || gymX904MonitoringFailed || !gymX904Monitoring?.access?.returnReady || returnGymVisMutation.isPending}
                            onClick={() => returnGymVisMutation.mutate()}
                            className="rounded bg-sky-700 px-3 py-2 font-semibold text-white disabled:opacity-50">
                            {returnGymVisMutation.isPending ? "Memverifikasi..." : "Kembalikan Kartu ke Pool"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {gymVisReservation.state === "returned" && (
                    <div className="mt-3 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-900">
                      Kartu sudah returned dan tersedia kembali untuk alokasi berikutnya.
                    </div>
                  )}
                </>
              ) : gymIdentityRoute === "registered" ? (
                <div className="mt-2 space-y-2 text-xs">
  <div>Nama ditemukan di X904. Jalur PIN harus diverifikasi petugas; jangan serahkan kartu VIS atau aktifkan PIN hanya karena pembayaran confirmed.</div>
  {gymPinGrant && (
    <div className="rounded border border-sky-200 bg-sky-50 p-2 text-sky-900">
      <div><strong>PIN {gymPinGrant.userPin}</strong> · UID {gymPinGrant.deviceUid} · {gymPinGrant.verifiedName}</div>
      <div>Pembayaran: <strong>{gymPinGrant.paymentStatus ?? "-"}</strong> · Verifikasi: <strong>{gymPinGrant.verificationState}</strong> · Akses: <strong>{dailyGymBooking ? gymAccessStatusLabel : gymPinGrant.accessState}</strong></div>
      <div className="mt-1">Pengesahan PIN memerlukan pemeriksaan identitas fisik + dana resmi dan tetap menunggu worker serta ACK/read-back X904.</div>
    </div>
  )}
</div>
              ) : (
                <>
                  <div className="mt-2 text-xs">Belum ada kartu VIS yang dialokasikan. Setelah pembayaran benar-benar diverifikasi Admin/Finance, sistem harus otomatis memilih satu VIS001–VIS006 yang tersedia.</div>
                  {booking.status === "confirmed" && confirmedGymPayment && (
                    <button
                      type="button"
                      onClick={() => allocateGymVisMutation.mutate()}
                      disabled={allocateGymVisMutation.isPending}
                      className="mt-3 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      {allocateGymVisMutation.isPending ? "Mengalokasikan..." : "Alokasikan Kartu VIS"}
                    </button>
                  )}
                </>
              )}
              {gymIdentityRoute !== "registered" && !gymIdentityUnresolved && gymVisPool.length > 0 && (
                <div className="mt-4 border-t border-emerald-200 pt-3">
                  <div className="mb-2 text-xs font-bold">Pool VIS / X904</div>
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                    {gymVisPool.map((card: any) => (
                      <div key={card.cardCode} className={`rounded border px-2 py-1 text-[11px] ${card.available ? "border-emerald-300 bg-white" : "border-slate-200 bg-slate-50"}`}>
                        <div className="font-bold">{card.cardCode} · PIN {card.userPin}</div>
                        <div>Group {card.group ?? "-"} · {card.available ? "AVAILABLE" : card.status}</div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 text-[10px] text-slate-600">AVAILABLE hanya jika snapshot X904 ≤5 menit, role 0, enabled, Group 2, dan tidak sedang reserved/active.</div>
                </div>
              )}
            </div>
          )}

          {adminQrisDetectionError && (
            <div
              data-testid="admin-qris-detection-error"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-900/20 dark:text-rose-300"
            >
              Status QRIS Mandiri gagal dimuat. Coba tutup lalu buka kembali Detail Booking.
            </div>
          )}

          {/* Invoice-level proof is evidence, not a payment confirmation. */}
          {booking.payerType === "company" && (booking as any).companyInvoicePaymentProofUrl && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 space-y-1 dark:border-amber-900 dark:bg-amber-950/10">
              <div className="text-sm font-semibold">Bukti transfer tagihan perusahaan</div>
              <a
                href={(booking as any).companyInvoicePaymentProofUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-blue-600 underline"
              >
                Lihat bukti transfer {(booking as any).companyInvoiceNumber || ""}
              </a>
              <div className="text-xs text-amber-800 dark:text-amber-300">
                Bukti transfer telah diunggah. Status pelunasan harus diverifikasi dengan mutasi bank dan data invoice.
              </div>
            </div>
          )}

          {/* Event Discount Banner */}
          {(booking as any).bookingType === "event" && (
            <div className="flex items-center gap-3 p-3 rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-900/20">
              <PartyPopper size={16} className="text-purple-600 dark:text-purple-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold text-purple-700 dark:text-purple-300">Booking Event — Diskon 21,4%</div>
                <div className="text-xs text-purple-500 dark:text-purple-400">
                  {(booking as any).eventDiscountAmount != null && Number((booking as any).eventDiscountAmount) > 0
                    ? `Diskon diterapkan: ${formatCurrency(Number((booking as any).eventDiscountAmount))} dari harga normal ${formatCurrency(Number((booking as any).basePrice ?? booking.totalPrice) + Number((booking as any).eventDiscountAmount))}`
                    : "Diskon event sudah diterapkan ke harga"}
                </div>
              </div>
            </div>
          )}

          {/* Gym membership usage */}
          {membershipUsageBooking && (
            <div className="flex items-center gap-3 p-3 rounded-xl border border-cyan-200 dark:border-cyan-800 bg-cyan-50 dark:bg-cyan-900/20">
              <Dumbbell size={16} className="text-cyan-600 dark:text-cyan-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold text-cyan-700 dark:text-cyan-300">Pemakaian Member Gym</div>
                <div className="text-xs text-cyan-600 dark:text-cyan-400">
                  Membership #{(booking as any).membershipId ?? "—"} — kunjungan sudah termasuk membership (Rp0)
                </div>
              </div>
            </div>
          )}
          {membershipPaymentBooking && membershipPayment && (
            <div className="flex items-center gap-3 p-3 rounded-xl border border-cyan-200 dark:border-cyan-800 bg-cyan-50 dark:bg-cyan-900/20">
              <Dumbbell size={16} className="text-cyan-600 dark:text-cyan-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold text-cyan-700 dark:text-cyan-300">Pembayaran Membership Gym</div>
                <div className="text-xs text-cyan-600 dark:text-cyan-400">
                  Membership #{booking.membershipId ?? "—"} · Periode {membershipPayment.periodStart} s/d {membershipPayment.periodEnd}
                </div>
              </div>
            </div>
          )}

          {/* Company Billing Banner */}
          {booking.payerType === "company" && (
            <div className="flex items-center gap-3 p-3 rounded-xl border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-900/20">
              <Building2 size={16} className="text-orange-600 dark:text-orange-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold text-orange-700 dark:text-orange-300">Tagihan Bulanan Perusahaan</div>
                <div className="text-xs text-orange-500 dark:text-orange-400">
                  Status tagihan: {" "}
                  {booking.billingStatus === "unbilled" && <span className="font-semibold">Belum Ditagih</span>}
                  {booking.billingStatus === "billed" && <span className="font-semibold text-blue-600">Sudah Ditagih</span>}
                  {booking.billingStatus === "paid" && (booking.companyInvoicePaymentConfirmed
                    ? <span className="font-semibold text-emerald-600">✓ Lunas</span>
                    : <span className="font-semibold text-amber-700">Perlu verifikasi invoice</span>)}
                  {!booking.billingStatus && "—"}
                </div>
              </div>
            </div>
          )}

          {/* Dokumentasi Corporate */}
          {booking.payerType === "company" && (
            <CorporateDocUpload
              bookingId={booking.id}
              isAdmin={true}
              canUpload={true}
            />
          )}

          {/* Customer Info */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-700">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Informasi Customer</span>
            </div>
            <div className="p-4 grid grid-cols-2 gap-3 text-sm">
              {booking.bookerName && booking.bookerName !== booking.customerName ? (
                <>
                  <InfoRow icon={User} label="Pemesan (WA)" value={booking.bookerName} span />
                  <InfoRow icon={Users} label="Yang Akan Main" value={booking.customerName} span />
                </>
              ) : (
                <InfoRow icon={User} label="Nama" value={booking.customerName} span />
              )}
              <BookingCustomerContact bookings={[booking]} />
              <InfoRow icon={Building2} label="Fasilitas" value={booking.facilityName} span />
              <div className="col-span-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-900/20 p-3 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                  <CalendarDays size={13} /> Koreksi tanggal & jam
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-slate-500">Tanggal booking</Label>
                    <Input
                      type="date"
                      value={bookingDate}
                      onChange={(event) => {
                        setBookingDate(event.target.value);
                        setBookingDateDirty(true);
                      }}
                      className="h-8 text-xs bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-slate-500">Tanggal pembayaran</Label>
                    <Input
                      type="date"
                      value={paymentDate}
                      onChange={(event) => {
                        setPaymentDate(event.target.value);
                        setPaymentDateDirty(true);
                      }}
                      disabled={!hasPaymentData}
                      className="h-8 text-xs bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-slate-500">Jam mulai</Label>
                    <Input
                      type="time"
                      value={startTime}
                      onChange={(event) => {
                        setStartTime(event.target.value);
                        setStartTimeDirty(true);
                      }}
                      className="h-8 text-xs bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-slate-500">Jam selesai</Label>
                    <Input
                      type="time"
                      value={endTime}
                      onChange={(event) => {
                        setEndTime(event.target.value);
                        setEndTimeDirty(true);
                      }}
                      className="h-8 text-xs bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
                {!hasPaymentData && <div className="text-[10px] text-slate-500">Belum ada pembayaran untuk dikoreksi.</div>}
                <Button
                  size="sm"
                  onClick={saveDates}
                  disabled={!datesChanged || savingDates || !bookingDate}
                  className="h-8 text-xs"
                >
                  {savingDates ? "Menyimpan..." : "Simpan tanggal"}
                </Button>
              </div>
              <InfoRow icon={Clock} label="Waktu" value={`${booking.startTime?.slice(0, 5)} – ${booking.endTime?.slice(0, 5)}`} />
              <InfoRow icon={Hash} label="Durasi" value={`${booking.durationHours} jam`} />
              {/* Breakdown harga event */}
              {(booking as any).bookingType === "event" && (booking as any).eventDiscountAmount != null && Number((booking as any).eventDiscountAmount) > 0 && (
                <div className="col-span-2 border-t border-purple-100 dark:border-purple-800 pt-2.5 mt-1 space-y-1">
                  <div className="flex justify-between items-center text-sm">
                    <span className="text-slate-500">Harga Normal</span>
                    <span className="line-through text-slate-400">{formatCurrency(Number((booking as any).basePrice ?? booking.totalPrice) + Number((booking as any).eventDiscountAmount))}</span>
                  </div>
                  <div className="flex justify-between items-center text-sm">
                    <span className="flex items-center gap-1 text-purple-600"><PartyPopper size={11} />Diskon Event 21,4%</span>
                    <span className="font-semibold text-purple-600">−{formatCurrency(Number((booking as any).eventDiscountAmount))}</span>
                  </div>
                  <div className="flex justify-between items-center text-sm border-t border-purple-100 dark:border-purple-800 pt-1.5 mt-1">
                    <span className="font-bold text-slate-700 dark:text-slate-200">Harga Setelah Diskon</span>
                    <span className="font-black text-purple-700 dark:text-purple-300">{formatCurrency(booking.totalPrice)}</span>
                  </div>
                </div>
              )}
              {bookingTax.ppnAmount > 0 ||
              bookingTax.pphAmount > 0 ||
              (groupTax?.ppnAmount ?? 0) > 0 ||
              (groupTax?.pphAmount ?? 0) > 0 ? (
                <div className="col-span-2 border-t border-slate-100 dark:border-slate-700 pt-3 mt-1 space-y-1.5">
                  {groupTax && (
                    <div className="mb-3 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2.5 dark:border-violet-800 dark:bg-violet-900/20">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-violet-800 dark:text-violet-200">
                          Total seluruh grup
                        </span>
                        <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-300">
                          {groupBookings.length} sesi
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-xs text-violet-700 dark:text-violet-300">Net grup dibayar</span>
                        <span className="text-base font-black text-violet-800 dark:text-violet-200">
                          {formatCurrency(groupTax.netAmount)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-violet-600 dark:text-violet-300">
                        <span>Total DPP + PPN grup</span>
                        <span className="font-semibold">{formatCurrency(groupTax.grandTotal)}</span>
                      </div>
                    </div>
                  )}
                  {(() => {
                    const { grandTotal: gt, dpp: dppCard, dppNilaiLain: dppNilaiLainCard, ppnAmount: ppnCard, pphRate, pphAmount, netAmount } = bookingTax;
                    return (<>
                      {groupTax && (
                        <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                          Rincian sesi ini
                        </div>
                      )}
                      <div className="flex justify-between items-center text-sm">
                        <span className="flex items-center gap-1 text-slate-500"><CreditCard size={11} />DPP</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-300">{formatCurrency(dppCard)}</span>
                      </div>
                      <div className="flex justify-between items-center text-xs text-slate-400">
                        <span className="pl-3.5">DPP Nilai Lain (11/12 × DPP)</span>
                        <span>{formatCurrency(dppNilaiLainCard)}</span>
                      </div>
                      <div className="flex justify-between items-center text-sm">
                        <span className="text-slate-500 pl-3.5">PPN 12%</span>
                        <span className="text-orange-600 font-semibold">+{formatCurrency(ppnCard)}</span>
                      </div>
                      <div className="flex justify-between items-center text-sm border-t border-slate-100 dark:border-slate-700 pt-1.5 mt-1">
                        <span className="font-bold text-slate-700 dark:text-slate-200">Total DPP + PPN</span>
                        <span className="font-black text-emerald-600 dark:text-emerald-400 text-base">{formatCurrency(gt)}</span>
                      </div>
                      {pphAmount > 0 && (
                        <>
                          <div className="flex justify-between items-center text-sm">
                            <span className="text-orange-700 dark:text-orange-300 pl-3.5">PPh dipotong {pphRate}%</span>
                            <span className="text-orange-700 dark:text-orange-300 font-semibold">−{formatCurrency(pphAmount)}</span>
                          </div>
                          <div className="flex justify-between items-center text-sm border-t border-slate-100 dark:border-slate-700 pt-1.5 mt-1">
                            <span className="font-bold text-slate-700 dark:text-slate-200">
                              {groupTax ? "Net sesi ini" : "Net dibayar"}
                            </span>
                            <span className="font-black text-green-700 dark:text-green-400 text-base">{formatCurrency(netAmount)}</span>
                          </div>
                        </>
                      )}
                      <div className="flex items-center gap-2 pt-1">
                        <span className="text-[10px] bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300 px-2 py-0.5 rounded font-semibold">PPN_OUT_12</span>
                        <span className="text-[10px] bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded font-semibold">DPP Nilai Lain</span>
                      </div>
                    </>);
                  })()}
                </div>
              ) : (
                <InfoRow
                  icon={CreditCard}
                  label="Total"
                  value={formatCurrency(booking.totalPrice)}
                  highlight
                />
              )}
              {booking.isDpPaid && (
                <div className="col-span-2 border-t border-violet-100 dark:border-violet-800 pt-2.5 mt-1 space-y-1">
                  <div className="flex justify-between items-center text-sm">
                    <span className="flex items-center gap-1 text-violet-600 dark:text-violet-400"><CreditCard size={11} />DP Dibayar</span>
                    <span className="font-bold text-violet-700 dark:text-violet-300">{formatCurrency(Number(booking.downPayment || 0))}</span>
                  </div>
                  <div className="flex justify-between items-center text-sm">
                    <span className="text-slate-500">Sisa Pembayaran</span>
                    <span className="font-bold text-amber-600 dark:text-amber-400">{formatCurrency(Math.max(0, Number(booking.grandTotal ?? booking.totalPrice) - Number(booking.downPayment || 0)))}</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {typeof booking.notes === "string" && /Pemakai kartu VIS[0-9]{3}: [^|]+/.test(booking.notes) && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 p-4">
              <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Pemakai Kartu Pengunjung X904</div>
              <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {booking.notes.match(/Pemakai kartu (VIS[0-9]{3}): ([^|]+)/)?.[2]?.trim()}
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                Kartu: {booking.notes.match(/Pemakai kartu (VIS[0-9]{3}): ([^|]+)/)?.[1]}
                {" · "}Nama mesin dan nomor kartu tidak berubah
              </div>
            </div>
          )}
          {booking.notes && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
              <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Catatan Customer</div>
              <div className="text-sm text-slate-700 dark:text-slate-300">{booking.notes}</div>
            </div>
          )}

          <RescheduleBookingAction key={booking.id} booking={booking} />

          {/* Show remaining-balance collection after any confirmed partial payment,
              including an original full_payment followed by added booking hours. */}
              {canRecordGroupPayment && (
                <div className="rounded-lg border p-3 space-y-3 mb-3">
                  <div className="font-semibold text-sm">{hasConfirmedGroupPartial ? "Catat Pelunasan" : "Catat Pembayaran Pelanggan"}</div>
                  <p className="text-xs text-muted-foreground">
                    {booking.groupRef ? "Grup " + booking.groupRef : "Order " + booking.orderNumber}
                    {" · "} {hasConfirmedGroupPartial ? "Sisa pelunasan " : "Tagihan "}
                    {paymentAmountToRecord.toLocaleString("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0})}
                  </p>
                  {hasConfirmedGroupPartial && (
                    <p className="text-xs text-muted-foreground">
                      Total {formatCurrency(groupInvoiceAmount)} · Pembayaran terkonfirmasi {formatCurrency(confirmedGroupTotal)}.
                      {booking.groupRef ? " Satu bukti pelunasan berlaku untuk seluruh grup." : " Bukti pembayaran sebelumnya tetap tersimpan."}
                    </p>
                  )}
                  <Label>Metode pembayaran</Label>
                  <Select value={newPaymentMethod} onValueChange={(v)=>setNewPaymentMethod(v as "QRIS"|"Transfer Bank")}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="QRIS">QRIS</SelectItem><SelectItem value="Transfer Bank">Transfer Bank</SelectItem></SelectContent>
                  </Select>
                  <Label htmlFor="new-booking-proof">Bukti pembayaran</Label>
                  <Input id="new-booking-proof" type="file" accept="image/*,.pdf" onChange={e=>setNewPaymentProof(e.target.files?.[0]??null)} />
                  {newPaymentError && <p className="text-xs text-destructive">{newPaymentError}</p>}
                  <Button type="button" className="w-full" disabled={!newPaymentProof||savingNewPayment} onClick={submitNewPaymentProof}>
                    {savingNewPayment?"Menyimpan...":(!["owner", "super_admin", "admin", "finance"].includes(getCurrentRole() ?? "")?"Unggah Bukti & Kirim Verifikasi":"Unggah Bukti & Konfirmasi")}
                  </Button>
                  <p className="text-xs text-muted-foreground">{!["owner", "super_admin", "admin", "finance"].includes(getCurrentRole() ?? "") ? "Bukti dikirim untuk diverifikasi oleh admin/finance." : "Bukti akan disimpan dan pembayaran langsung dikonfirmasi setelah validasi berhasil."}</p>
                </div>
              )}

          {/* Payment Proof Section — multi-payment (DP + Pelunasan) */}
          {allPayments.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Riwayat Pembayaran</span>
                {booking.groupRef && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300">
                    🏷️ Group Booking
                  </span>
                )}
              </div>
              {/* Group Booking banner */}
              {booking.groupRef && (
                <div className="px-4 py-2.5 bg-violet-50 dark:bg-violet-900/20 border-b border-violet-100 dark:border-violet-800">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-violet-700 dark:text-violet-300 font-medium">
                      Grup: <span className="font-bold font-mono">{booking.groupRef}</span>
                    </span>
                    <span className="text-[10px] text-violet-600 dark:text-violet-400">
                      Konfirmasi 1 booking = konfirmasi seluruh sesi dalam grup
                    </span>
                  </div>
                </div>
              )}
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {hasConfirmedPaymentBookingMismatch && (
                  <div className="m-4 p-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                    <div className="flex items-start gap-2">
                      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                      <div className="text-xs leading-relaxed">
                        Pembayaran sudah dikonfirmasi, tetapi status booking belum sinkron.
                        Gunakan tombol <span className="font-semibold">Sinkronkan Booking</span> di bawah.
                      </div>
                    </div>
                  </div>
                )}
                {operationalPayments.map((pmt: any) => {
                  const typeLabel =
                    pmt.paymentType === "dp"
                      ? "DP"
                      : pmt.paymentType === "pelunasan"
                      ? "Pelunasan"
                      : "Full Payment";
                  const typeColor =
                    pmt.paymentType === "dp"
                      ? "bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300"
                      : pmt.paymentType === "pelunasan"
                      ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
                      : "bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300";
                  const statusColor =
                    pmt.status === "confirmed"
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300"
                      : pmt.status === "rejected" || pmt.status === "cancelled"
                      ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300"
                      : "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300";
                  const isSystemRepairPayment =
                    (pmt.status === "rejected" || pmt.status === "cancelled") &&
                    String(pmt.notes ?? "").includes("UAT reversal");
                  const statusLabel =
                    pmt.status === "confirmed"
                      ? "Dikonfirmasi"
                      : isSystemRepairPayment
                        ? "Dibatalkan Sistem (Repair)"
                        : pmt.status === "rejected" || pmt.status === "cancelled"
                          ? "Ditolak"
                          : "Menunggu Verifikasi";
                  const recurringSeriesId =
                    pmt.recurringSeriesId ??
                    pmt.recurring_series_id ??
                    booking.recurringSeriesId ??
                    booking.recurring_series_id ??
                    booking.groupRef ??
                    null;
                  const groupId =
                    pmt.groupId ??
                    pmt.group_id ??
                    booking.groupId ??
                    booking.group_id ??
                    booking.groupRef ??
                    null;
                  const memberId =
                    pmt.memberId ??
                    pmt.member_id ??
                    booking.memberId ??
                    booking.member_id ??
                    booking.membershipId ??
                    null;
                  const rawRelatedBookingNumbers =
                    pmt.relatedBookingNumbers ??
                    pmt.related_booking_numbers ??
                    [];
                  const relatedBookingNumbers = Array.isArray(rawRelatedBookingNumbers)
                    ? rawRelatedBookingNumbers.map((number: unknown) => String(number))
                    : [];
                  const isRepairingBooking =
                    pmt.status === "confirmed" &&
                    pmt.proofUrl &&
                    !isCompleted &&
                    ["pending_payment", "waiting_confirmation", "paid"].includes(booking.status);
                  const confirmLabel = isRepairingBooking
                    ? "Sinkronkan Booking"
                    : booking.source === "gym_public_guest" && pmt.status === "pending"
                      ? gymIdentityRoute === "registered" ? "Konfirmasi Pembayaran PIN" : "Konfirmasi Pembayaran & Alokasikan Kartu"
                      : pmt.paymentType === "dp"
                        ? "Konfirmasi DP"
                        : "Konfirmasi → Selesai";
                   const isSyntheticPayment =
                     Boolean(pmt.isMembershipPayment || pmt.isCompanyInvoicePayment);
                   const paymentDate = pmt.paidAt ?? pmt.confirmedAt ?? pmt.submittedAt;
                   const canSyncReconciliation =
                     !isSyntheticPayment &&
                     Boolean(paymentDate) &&
                     (pmt.status === "confirmed" || paymentDateChangedIds.has(Number(pmt.id)));
                    const settlementLocked =
                      String(pmt.settlementStatus ?? "").toLowerCase() === "settled";
                    const reconciliationLockReason =
                      reconciliationLockedPayments[Number(pmt.id)] ??
                      (settlementLocked
                        ? "Settlement sudah final/settled"
                        : undefined);
                  return (
                    <div key={pmt.id} className="p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${typeColor}`}>
                            {typeLabel}
                          </span>
                          <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${statusColor}`}>
                            {statusLabel}
                          </span>
                        </div>
                        <span className="font-bold text-sm">{formatCurrency(pmt.amount)}</span>
                      </div>
                      {(recurringSeriesId || groupId || memberId || relatedBookingNumbers.length > 0) && (
                        <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-2.5 dark:border-violet-800 dark:bg-violet-950/20">
                          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
                            Metadata recurring
                          </div>
                          <div className="grid gap-1.5 sm:grid-cols-3">
                            {[
                              ["Recurring Series ID", recurringSeriesId],
                              ["Group ID", groupId],
                              ["Member ID", memberId],
                            ].map(([label, value]) => (
                              <div key={label} className="min-w-0">
                                <div className="text-[9px] font-medium text-violet-700/75 dark:text-violet-300/75">{label}</div>
                                <div className="truncate font-mono text-[10px] text-violet-900 dark:text-violet-100">
                                  {value || "—"}
                                </div>
                              </div>
                            ))}
                          </div>
                          {relatedBookingNumbers.length > 0 && (
                            <div className="mt-2 text-[10px] text-violet-700 dark:text-violet-300">
                              Sesi terkait ({relatedBookingNumbers.length}):{" "}
                              <span className="font-mono">{relatedBookingNumbers.join(", ")}</span>
                            </div>
                          )}
                          {pmt.relatedPaymentCount != null && (
                            <div className="mt-1 text-[10px] text-violet-700 dark:text-violet-300">
                              Jumlah payment terkait: {pmt.relatedPaymentCount}
                            </div>
                          )}
                        </div>
                      )}
                      {booking.companyInvoicePaymentProofUrl && pmt.isCompanyInvoicePayment && (
                        <a href={booking.companyInvoicePaymentProofUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 underline">
                          Lihat bukti transfer invoice perusahaan
                        </a>
                      )}
                      <div className="space-y-1">
                        <Label className="text-[10px] text-slate-500 uppercase tracking-wide">
                          Metode Pembayaran
                        </Label>
                        <PaymentMethodSelect
                          payment={pmt}
                          options={paymentMethodOptions}
                          onChange={onUpdatePaymentMethod}
                          disabled={isUpdating}
                          lockedReason={
                            pmt.isMembershipPayment
                              ? "Metode pembayaran membership dikelola dari data membership"
                              : pmt.isCompanyInvoicePayment
                                ? "Metode pembayaran dikelola dari pelunasan invoice perusahaan"
                                : undefined
                          }
                        />
                        {(() => {
                          const ocr = pmt.ocrData as {
                            paymentMethod?: string;
                            confidence?: number;
                            signals?: string[];
                            methodMatch?: boolean | null;
                            engine?: string;
                          } | null | undefined;
                          if (!ocr || ocr.engine !== "tesseract" || !ocr.paymentMethod || ocr.paymentMethod === "unknown") {
                            return (
                              <div className="text-[11px] text-slate-400">
                                OCR metode: belum dapat dibaca
                              </div>
                            );
                          }
                          const mismatch = ocr.methodMatch === false;
                          return (
                            <div className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                              mismatch
                                ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300"
                                : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300"
                            }`}>
                              <div className="flex items-center gap-1 font-semibold">
                                {mismatch ? <AlertTriangle size={12} /> : <CheckCircle2 size={12} />}
                                OCR mendeteksi: {ocr.paymentMethod}
                                {typeof ocr.confidence === "number" && ocr.confidence > 0
                                  ? ` (${Math.round(ocr.confidence * 100)}%)`
                                  : ""}
                              </div>
                              {mismatch && (
                                <div className="mt-0.5">
                                  Sesuaikan metode sebelum konfirmasi pembayaran.
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                      {pmt.isCompanyInvoicePayment && pmt.proofUrl ? (
                        <a href={pmt.proofUrl} target="_blank" rel="noopener noreferrer" className="block text-xs text-blue-600 underline">
                          Buka bukti transfer invoice
                        </a>
                      ) : null}
                      {pmt.isCompanyInvoicePayment && (booking.companyInvoicePaymentProofUrl || pmt.proofUrl) ? (
                        <div className="space-y-2">
                          <div className="text-xs font-medium text-slate-500">Bukti Transfer Invoice</div>
                          <a href={booking.companyInvoicePaymentProofUrl || pmt.proofUrl} target="_blank" rel="noopener noreferrer" className="block rounded-lg border p-2">
                            <img src={booking.companyInvoicePaymentProofUrl || pmt.proofUrl} alt="Bukti transfer invoice perusahaan" className="w-full max-h-52 object-contain" />
                          </a>
                        </div>
                      ) : null}
                      {pmt.proofUrl && !pmt.isCompanyInvoicePayment && (
                        <ProofImage
                          paymentId={pmt.id}
                          membershipId={pmt.isMembershipPayment ? pmt.membershipId : null}
                        />
                      )}
                       {!isSyntheticPayment && canSyncReconciliation && (
                         <div className="space-y-1.5 pt-1">
                           {reconciliationLockReason && (
                             <div
                               data-testid={`status-reconciliation-locked-${pmt.id}`}
                               className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                             >
                               <LockIcon size={12} className="mt-0.5 shrink-0" />
                               <span>
                                 Rekonsiliasi terkunci: {reconciliationLockReason}. Posting final tidak
                                 diubah otomatis.
                               </span>
                             </div>
                           )}
                           <button
                             type="button"
                             data-testid={`button-sync-reconciliation-${pmt.id}`}
                             onClick={() => onSyncReconciliation(Number(pmt.id))}
                              disabled={
                                isUpdating ||
                                settlementLocked ||
                                reconciliationSyncingPaymentId === Number(pmt.id)
                              }
                             className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-indigo-800 dark:bg-indigo-950/30 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
                           >
                             <RefreshCw
                               size={13}
                               className={reconciliationSyncingPaymentId === Number(pmt.id) ? "animate-spin" : ""}
                             />
                             {reconciliationSyncingPaymentId === Number(pmt.id)
                               ? "Menyinkronkan rekonsiliasi..."
                               : "Sinkronkan Rekonsiliasi"}
                           </button>
                         </div>
                       )}
                      {(["owner", "super_admin", "admin", "finance"].includes(getCurrentRole() ?? "") && (((pmt.status === "pending" || pmt.status === "waiting_confirmation" || pmt.status === "pending_payment") && pmt.proofUrl) || isRepairingBooking)) && (
                        <div className="flex gap-2 pt-1">
                          <button
                             onClick={() =>
                               pmt.isMembershipPayment
                                 ? onConfirmMembershipPayment(pmt.membershipId,"mandiri_direct")
                                 : pmt.isCompanyInvoicePayment
                                   ? onSyncCompanyInvoicePayment(booking.id)
                                   : onConfirmPayment(pmt.id)
                             }
                            disabled={isUpdating}
                            className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
                          >
                            <CheckCircle2 size={13} />
                            {confirmLabel}
                          </button>
                          {booking.source === "gym_public_guest" && pmt.status === "pending" && (
                            <div className="w-full rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] leading-relaxed text-emerald-800">
                              {gymIdentityRoute === "registered"
                                ? "Setelah dana resmi diverifikasi, sahkan identitas PIN melalui panel Akses Gym Mandiri. PIN tetap suspend sampai persetujuan petugas dan ACK/read-back X904. Tidak ada alokasi kartu VIS."
                                : "Setelah dikonfirmasi, sistem otomatis mengalokasikan satu kartu VIS001–VIS006 yang tersedia. Serahkan hanya kartu yang muncul di panel Akses Gym Mandiri."}
                            </div>
                          )}
                          {!pmt.isCompanyInvoicePayment &&
                            (pmt.status === "pending" || pmt.status === "waiting_confirmation" ||
                              (pmt.isMembershipPayment && pmt.status === "pending_payment")) && (
                            <button
                              onClick={() =>
                                pmt.isMembershipPayment
                                  ? onRejectMembershipPayment(pmt.membershipId)
                                  : onRejectPayment(pmt.id)
                              }
                              disabled={isUpdating}
                              className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold border border-red-200 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50 transition-colors"
                            >
                              <XCircle size={13} />
                              Tolak
                            </button>
                          )}
                          {!pmt.isMembershipPayment && !pmt.isCompanyInvoicePayment && (
                            <button
                              onClick={() => onClearProof(pmt.id)}
                              disabled={isUpdating}
                              title="Hapus bukti transfer"
                              className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-600 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {systemRepairPayments.length > 0 && (
                  <div className="m-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
                    Riwayat sistem: {systemRepairPayments.length} transaksi repair tersimpan untuk audit dan tidak termasuk pembayaran aktif customer.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick Actions - Invoice / Kwitansi */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-700">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Dokumen</span>
            </div>
            <div className="p-3 flex flex-col gap-2">
              <a
                href={`/admin/invoice/${booking.orderNumber}`}
                className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-orange-200 dark:border-orange-800 text-left hover:bg-orange-50 dark:hover:bg-orange-900/20 transition-colors no-underline"
              >
                <FileText size={15} className="text-orange-500 shrink-0" />
                <div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">Invoice Template Baru</div>
                  <div className="text-[11px] text-slate-400">Preview · PDF · WhatsApp · Email</div>
                </div>
                <ExternalLink size={11} className="ml-auto text-slate-400" />
              </a>
              <button
                onClick={() => printInvoice(booking, settings)}
                className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-blue-200 dark:border-blue-800 text-left hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
              >
                <FileText size={15} className="text-blue-500 shrink-0" />
                <div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">Cetak Invoice (Lama)</div>
                  <div className="text-[11px] text-slate-400">Dokumen tagihan untuk semua status</div>
                </div>
              </button>
              {isCompleted ? (
                <button
                  onClick={() => printKwitansi(booking, settings)}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 text-left hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors"
                >
                  <Receipt size={15} className="text-emerald-500 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">Cetak Kwitansi</div>
                    <div className="text-[11px] text-slate-400">Bukti pembayaran lunas (completed)</div>
                  </div>
                </button>
              ) : (
                <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 opacity-50">
                  <Receipt size={15} className="text-slate-400 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-slate-500">Kwitansi (khusus Completed)</div>
                    <div className="text-[11px] text-slate-400">Tersedia setelah pembayaran dikonfirmasi</div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Admin Notes */}
          <div className="space-y-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-4">
            <div>
              <label className="text-xs font-semibold text-amber-800 dark:text-amber-200 uppercase tracking-wide">
                 {booking.groupRef ? "Biaya Tambahan (sekali untuk seluruh grup)" : "Biaya Tambahan"}
              </label>
              <p className="mt-1 text-[11px] text-amber-700/80 dark:text-amber-300/80">
                {booking.groupRef
                  ? "Biaya dihitung sekali untuk seluruh grup. Untuk Corporate, dapat diubah selama belum dibayar dan belum ditagih. Nominal harus sudah termasuk PPN."
                  : "Hanya dapat diubah sebelum booking memiliki pembayaran. Nominal sudah termasuk PPN."}
              </p>
            </div>
            {chargeDraft.map((charge, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  value={charge.name}
                  onChange={(event) => setChargeDraft((current) => current.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, name: event.target.value } : item,
                  ))}
                  placeholder="Nama biaya"
                  className="h-8 bg-white dark:bg-slate-900 text-xs"
                />
                <Input
                  value={charge.amount ? Number(charge.amount).toLocaleString("id-ID") : ""}
                  onChange={(event) => setChargeDraft((current) => current.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, amount: event.target.value.replace(/[^0-9]/g, "") } : item,
                  ))}
                  placeholder="Total inc. PPN"
                  className="h-8 w-28 bg-white dark:bg-slate-900 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={() => setChargeDraft((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                  className="rounded p-1.5 text-slate-400 hover:bg-red-100 hover:text-red-600"
                  aria-label="Hapus biaya tambahan"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setChargeDraft((current) => [...current, { name: "", amount: "" }])}
                className="text-xs font-semibold text-amber-700 hover:underline dark:text-amber-300"
              >
                + Tambah biaya
              </button>
              <button
                type="button"
                onClick={saveAdditionalCharges}
                disabled={isUpdating}
                className="ml-auto rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                Simpan biaya
              </button>
            </div>
          </div>

          {/* Admin Notes */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
              Catatan Admin (internal)
            </label>
            <Textarea
              value={adminNotes}
              onChange={(e) => setAdminNotes(e.target.value)}
              placeholder="Catatan internal admin..."
              rows={2}
              className="text-sm rounded-xl border-slate-200 dark:border-slate-700 resize-none"
            />
            <button
              onClick={() => onSaveAdminNotes(adminNotes)}
              disabled={isUpdating}
              className="text-xs text-blue-600 hover:text-blue-700 font-medium disabled:opacity-50"
            >
              Simpan catatan
            </button>
          </div>

          <BookingRefundPanel
            key={booking.id}
            bookingId={Number(booking.id)}
            onChanged={onRefundChanged}
          />

          {/* Admin Status Actions */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-700">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Aksi Admin</span>
            </div>
            <div className="p-4 space-y-4">
              {/* Status Dropdown */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-500">Ubah Status Langsung</label>
                <p className="text-[11px] text-slate-500">Perubahan status bukan verifikasi pembayaran atau bukti pengembalian dana.</p>
                <Select
                  value={booking.status}
                  onValueChange={(val) => {
                    setConfirmAction(val);
                  }}
                  disabled={isUpdating}
                >
                  <SelectTrigger className="h-9 text-xs rounded-xl border-slate-200 dark:border-slate-700">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[
                      { value: "pending_payment", label: "⏳ Menunggu Pembayaran" },
                      { value: "paid",            label: "💳 Menunggu Verifikasi" },
                      { value: "confirmed",       label: "✅ Dikonfirmasi" },
                      { value: "completed",       label: "✅ Selesai" },
                      { value: "cancelled",       label: "❌ Dibatalkan" },
                      ...(booking.status === "refunded" ? [{ value: "refunded", label: "↩️ Dikembalikan" }] : []),
                    ].map((o: {value:string;label:string}) => (
                      <SelectItem key={o.value} value={o.value} className="text-xs">
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {confirmAction && confirmAction !== booking.status && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="flex flex-col gap-2 mt-2"
                  >
                    {confirmAction === "cancelled" && (
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-red-600">Note / Alasan Pembatalan (wajib)</label>
                        <Textarea
                          value={cancellationReason}
                          onChange={(event) => {
                            setCancellationReason(event.target.value);
                            if (event.target.value.trim()) setCancellationNoteError("");
                          }}
                          placeholder={isMultiSessionGroup
                            ? "Alasan ini akan dicatat pada semua sesi dalam grup..."
                            : "Tuliskan alasan pembatalan booking..."}
                          rows={3}
                          maxLength={2000}
                        />
                        <p className={cancellationNoteError ? "text-xs text-red-600" : "text-xs text-muted-foreground"}>
                          {cancellationNoteError || (isMultiSessionGroup
                            ? `Wajib diisi. Catatan akan dicatat ke ${groupBookings.length} sesi dan histori masing-masing.`
                            : "Wajib diisi. Catatan akan dicatat pada booking dan booking_history.")}
                        </p>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleAction(confirmAction)}
                      disabled={isUpdating || (confirmAction === "cancelled" && !cancellationReason.trim())}
                      className="flex-1 h-8 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 transition-colors"
                    >
                      {isUpdating ? "Memproses pembatalan..." : confirmAction === "cancelled" ? "Konfirmasi Pembatalan" : `Simpan → ${STATUS_CONFIG[confirmAction as BookingStatus]?.label ?? confirmAction}`}
                    </button>
                    <button
                      onClick={() => setConfirmAction(null)}
                      className="h-8 px-3 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                    >
                      Batal
                    </button>
                    </div>
                  </motion.div>
                )}
              </div>

              <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2">
                {booking.status === "paid" && (
                  <ActionButton
                    action="completed"
                    label="Tandai Selesai"
                    description="Lewati verifikasi pembayaran → Selesai"
                    icon={CheckCircle2}
                    confirmAction={confirmAction}
                    onClick={() => handleAction("completed")}
                    isUpdating={isUpdating}
                    variant="success"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Riwayat Notifikasi WA */}
          <WaNotifLogsPanel bookingId={booking.id} />

          {/* Delete Booking */}
          <div className="rounded-xl border border-red-200 dark:border-red-900/40 overflow-hidden">
            <div className="px-4 py-2.5 bg-red-50 dark:bg-red-900/10 border-b border-red-200 dark:border-red-900/40">
              <span className="text-xs font-semibold text-red-500 uppercase tracking-wide">Zona Bahaya</span>
            </div>
            <div className="p-4">
              {!confirmDelete ? (
                <button
                  onClick={() => setConfirmDelete(true)}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border border-red-200 dark:border-red-800 text-left hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                >
                  <Trash2 size={14} className="text-red-500 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-red-600">Hapus Booking</div>
                    <div className="text-[11px] text-slate-400">Menghapus permanen booking ini beserta data pembayaran</div>
                  </div>
                </button>
              ) : (
                <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="space-y-2">
                  <p className="text-xs text-red-600 font-semibold">Yakin ingin menghapus booking ini? Tindakan ini tidak dapat dibatalkan.</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => { onDelete(booking.id); setConfirmDelete(false); }}
                      disabled={isUpdating}
                      className="flex-1 h-8 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white disabled:opacity-50 transition-colors"
                    >
                      Ya, Hapus
                    </button>
                    <button
                      onClick={() => setConfirmDelete(false)}
                      className="h-8 px-3 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                    >
                      Batal
                    </button>
                  </div>
                </motion.div>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}

function InfoRow({
  icon: Icon,
  label,
  value,
  span,
  highlight,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  span?: boolean;
  highlight?: boolean;
}) {
  return (
    <div className={span ? "col-span-2" : ""}>
      <div className="flex items-center gap-1 text-xs text-slate-400 mb-0.5">
        <Icon size={11} />
        {label}
      </div>
      <div className={`text-sm font-semibold ${highlight ? "text-emerald-600 dark:text-emerald-400" : "text-slate-800 dark:text-slate-200"}`}>
        {value}
      </div>
    </div>
  );
}

function ActionButton({
  action,
  label,
  description,
  icon: Icon,
  confirmAction,
  onClick,
  isUpdating,
  variant,
}: {
  action: string;
  label: string;
  description: string;
  icon: React.ElementType;
  confirmAction: string | null;
  onClick: () => void;
  isUpdating: boolean;
  variant: "danger" | "purple" | "success";
}) {
  const isPending = confirmAction === action;
  const variantStyles = {
    danger: isPending
      ? "bg-red-600 text-white border-red-600"
      : "border-red-200 dark:border-red-900/40 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20",
    purple: isPending
      ? "bg-purple-600 text-white border-purple-600"
      : "border-purple-200 dark:border-purple-900/40 text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/20",
    success: isPending
      ? "bg-emerald-600 text-white border-emerald-600"
      : "border-emerald-200 dark:border-emerald-900/40 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/20",
  };

  return (
    <button
      onClick={onClick}
      disabled={isUpdating}
      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border text-left transition-all disabled:opacity-50 ${variantStyles[variant]}`}
    >
      <Icon size={14} className="shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-semibold">
          {isPending ? `Klik lagi untuk konfirmasi ${label}` : label}
        </div>
        <div className={`text-[11px] ${isPending ? "opacity-80" : "opacity-60"}`}>{description}</div>
      </div>
      {isPending && (
        <span className="text-[10px] font-bold bg-white/20 px-1.5 py-0.5 rounded">KONFIRMASI</span>
      )}
    </button>
  );
}

/* ─── Inline Status Select ──────────────────────────────────────── */

const STATUS_OPTIONS = [
  { value: "pending_payment", label: "⏳ Menunggu Pembayaran" },
  { value: "paid",            label: "💳 Pembayaran Selesai" },
  { value: "confirmed",       label: "✅ Dikonfirmasi" },
  { value: "cancelled",       label: "❌ Dibatalkan" },
];

function isBookingTimePast(bookingDate: string, endTime: string): boolean {
  const nowJKT = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const todayJKT = nowJKT.toISOString().split("T")[0];
  if (bookingDate < todayJKT) return true;
  if (bookingDate > todayJKT) return false;
  const nowMinutes = nowJKT.getUTCHours() * 60 + nowJKT.getUTCMinutes();
  const [endH, endM] = endTime.split(":").map(Number);
  return nowMinutes >= endH * 60 + endM;
}

function getNowJKT() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000);
}

function isTimeReached(bookingDate: string, time: string): boolean {
  const nowJKT = getNowJKT();
  const todayJKT = nowJKT.toISOString().split("T")[0];
  if (bookingDate < todayJKT) return true;
  if (bookingDate > todayJKT) return false;
  const nowMin = nowJKT.getUTCHours() * 60 + nowJKT.getUTCMinutes();
  const [h, m] = time.split(":").map(Number);
  return nowMin >= h * 60 + m;
}

function InlineCheckInSelect({
  booking,
  onCheckIn,
  onComplete,
  isCheckingIn,
  isCompleting,
}: {
  booking: any;
  onCheckIn: (id: number) => void;
  onComplete: (id: number) => void;
  isCheckingIn: boolean;
  isCompleting: boolean;
}) {
  const [, setTick] = useState(0);

  // Re-render setiap 30 detik agar status berubah otomatis saat jam booking tiba
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const nowJKT = getNowJKT();
  const todayJKT = nowJKT.toISOString().split("T")[0];
  const isToday = booking.bookingDate === todayJKT;
  const isPast  = booking.bookingDate < todayJKT;
  const hasStarted = isTimeReached(booking.bookingDate, booking.startTime);
  const hasEnded   = isTimeReached(booking.bookingDate, booking.endTime);
  const isLoading  = isCheckingIn || isCompleting;
  const minutesWib = nowJKT.getUTCHours() * 60 + nowJKT.getUTCMinutes();
  const gymAdmissionDayOpen = isToday && /gym|fitness/i.test(String(booking.facilityName ?? "")) &&
    minutesWib >= 6 * 60 && minutesWib < 23 * 60;

  // Sudah selesai / completed
  if (booking.status === "completed") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-400 dark:border-emerald-800">
        <CheckCircle2 size={11} />
        Selesai
      </span>
    );
  }

  // Sudah check-in → sedang berlangsung, bisa tandai selesai
  if (booking.checkedInAt) {
    return (
      <Select
        value=""
        onValueChange={(val) => { if (val === "complete") onComplete(booking.id); }}
        disabled={isLoading}
      >
        <SelectTrigger
          className="h-7 min-w-[110px] gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-400 dark:border-emerald-800"
          style={{ outline: "none" }}
        >
          {isLoading && <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />}
          <span>✓ Check-in {new Date(booking.checkedInAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="complete" className="text-xs">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 size={11} className="text-emerald-600" />
              Tandai Selesai
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    );
  }

  // Gym daily admission: the displayed 1-hour booking slot is an arrival estimate,
  // not a reason to mark the ticket late before the booked WIB day closes.
  // This is an admin check-in action only, never a door activation or ACK claim.
  if (gymAdmissionDayOpen && booking.status === "confirmed") {
    return (
      <Select value="" onValueChange={(val) => { if (val === "checkin") onCheckIn(booking.id); }} disabled={isLoading}>
        <SelectTrigger
          className="h-7 min-w-[110px] gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-400 dark:border-emerald-800"
          title="GYM berlaku pada tanggal booking selama 06:00–23:00 WIB. Akses pintu tetap memerlukan pembayaran, identitas, dan ACK X904."
          style={{ outline: "none" }}
        >
          {isLoading && <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />}
          <span>🏋️ GYM · Hari Ini</span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="checkin" className="text-xs">
            <span className="flex items-center gap-1.5"><LogIn size={11} />Check-in Manual</span>
          </SelectItem>
        </SelectContent>
      </Select>
    );
  }

  // Sudah lewat jam selesai → perlu ditandai selesai
  if (hasEnded && booking.status === "confirmed") {
    return (
      <Select
        value=""
        onValueChange={(val) => { if (val === "complete") onComplete(booking.id); }}
        disabled={isLoading}
      >
        <SelectTrigger
          className="h-7 min-w-[110px] gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 bg-red-50 text-red-600 border-red-200 dark:bg-red-900/20 dark:text-red-400 dark:border-red-800"
          style={{ outline: "none" }}
        >
          {isLoading && <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />}
          <span>⏰ Sudah Lewat</span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="complete" className="text-xs">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 size={11} className="text-emerald-600" />
              Selesaikan tanpa check-in...
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    );
  }

  // Sedang berlangsung → check-in tersedia
  const isOngoing = isToday && hasStarted && !hasEnded;
  if (isOngoing && booking.status === "confirmed") {
    return (
      <Select
        value=""
        onValueChange={(val) => { if (val === "checkin") onCheckIn(booking.id); }}
        disabled={isLoading}
      >
        <SelectTrigger
          className="h-7 min-w-[110px] gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 bg-green-50 text-green-700 border-green-300 dark:bg-green-900/20 dark:text-green-400 dark:border-green-800 animate-pulse"
          style={{ outline: "none" }}
        >
          {isLoading && <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />}
          <span>🟢 Berlangsung</span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="checkin" className="text-xs">
            <span className="flex items-center gap-1.5">
              <LogIn size={11} className="text-emerald-600" />
              Check-in Sekarang
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    );
  }

  // Hari ini, belum mulai → menunggu jam booking
  if (isToday && !hasStarted && booking.status === "confirmed") {
    return (
      <Select
        value=""
        onValueChange={(val) => { if (val === "checkin") onCheckIn(booking.id); }}
        disabled={isLoading}
      >
        <SelectTrigger
          className="h-7 min-w-[110px] gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-900/20 dark:text-blue-400 dark:border-blue-800"
          style={{ outline: "none" }}
        >
          {isLoading && <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />}
          <span>🕐 Mulai {booking.startTime?.slice(0, 5)}</span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="checkin" disabled className="text-xs text-slate-400">
            <span className="flex items-center gap-1.5">
              <LogIn size={11} />
              Check-in (mulai {booking.startTime?.slice(0, 5)})
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    );
  }

  // Booking belum hari ini (masa depan) atau booking lampau dikonfirmasi
  if (booking.status === "confirmed") {
    const label = isPast ? "📅 Lewat" : `📅 ${booking.bookingDate}`;
    return (
      <Select
        value=""
        onValueChange={(val) => {
          if (val === "checkin") onCheckIn(booking.id);
          else if (val === "complete" && hasEnded) onComplete(booking.id);
        }}
        disabled={isLoading}
      >
        <SelectTrigger
          className="h-7 min-w-[110px] gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-800/30 dark:text-slate-400 dark:border-slate-700"
          style={{ outline: "none" }}
        >
          {isLoading && <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />}
          <span>{label}</span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="checkin" className="text-xs">
            <span className="flex items-center gap-1.5">
              <LogIn size={11} className="text-emerald-600" />
              Check-in Manual
            </span>
          </SelectItem>
          {hasEnded && (
            <SelectItem value="complete" className="text-xs">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 size={11} className="text-blue-600" />
                Selesaikan tanpa check-in...
              </span>
            </SelectItem>
          )}
        </SelectContent>
      </Select>
    );
  }

  return null;
}

function InlineStatusSelect({
  bookingId,
  status,
  onUpdate,
  isUpdating,
}: {
  bookingId: number;
  status: string;
  onUpdate: (id: number, status: string) => void;
  isUpdating: boolean;
}) {
  const cfg = STATUS_CONFIG[status as BookingStatus] ?? STATUS_CONFIG.pending_payment;
  const Icon = cfg.icon;

  return (
    <Select
      value={status}
      onValueChange={(val) => {
        if (val !== status) onUpdate(bookingId, val);
      }}
      disabled={isUpdating}
    >
      <SelectTrigger
        className={`h-7 w-auto min-w-0 gap-1.5 border rounded-full px-2.5 text-[11px] font-semibold shadow-none focus:ring-0 focus:ring-offset-0 ${cfg.bg} ${cfg.color} ${cfg.pill} disabled:opacity-70`}
        style={{ outline: "none" }}
      >
        <Icon size={11} className="shrink-0" />
        <SelectValue />
        {isUpdating && (
          <span className="ml-1 w-3 h-3 border border-current border-t-transparent rounded-full animate-spin shrink-0" />
        )}
      </SelectTrigger>
      <SelectContent>
        {STATUS_OPTIONS.map((o) => (
          <SelectItem key={o.value} value={o.value} className="text-xs">
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ─── ExtendDialogBody ───────────────────────────────────────────── */

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api";

function ExtendDialogBody({
  booking,
  extendHours,
  setExtendHours,
  onCancel,
  onSubmit,
  isPending,
}: {
  booking: { id: number; endTime: string; startTime: string; bookingDate: string; facilityName: string; orderNumber: string; customerName: string };
  extendHours: string;
  setExtendHours: (v: string) => void;
  onCancel: () => void;
  onSubmit: (extraHours: number) => void;
  isPending: boolean;
}) {
  const { data: options, isLoading } = useQuery({
    queryKey: ["extend-options", booking.id],
    queryFn: () =>
      fetch(`${API_BASE}/bookings/${booking.id}/extend-options`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("sport_center_token")}` },
      }).then((r) => r.json()),
    enabled: !!booking.id,
  });

  const availableHours: number[] = options?.availableHours ?? [];

  useEffect(() => {
    if (availableHours.length > 0 && !availableHours.includes(parseInt(extendHours))) {
      setExtendHours(String(availableHours[0]));
    }
  }, [availableHours.join(",")]);

  const extra = parseInt(extendHours) || 1;
  const newEndTime = (() => {
    const [h] = booking.endTime.split(":").map(Number);
    return `${String(h + extra).padStart(2, "0")}:00`;
  })();

  return (
    <div className="space-y-4">
      <div className="bg-muted/40 rounded-lg p-3 text-sm space-y-0.5">
        <p className="font-semibold">{booking.customerName}</p>
        <p className="text-muted-foreground">{booking.orderNumber} · {booking.facilityName}</p>
        <p className="text-muted-foreground">{booking.bookingDate} · {booking.startTime}–<span className="font-semibold text-foreground">{booking.endTime}</span></p>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground text-center py-2">Mengecek ketersediaan slot...</p>
      ) : availableHours.length === 0 ? (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700 text-center">
          Tidak ada slot tersedia — jadwal berikutnya sudah penuh atau telah mencapai jam tutup.
        </div>
      ) : (
        <>
          <div className="space-y-1.5">
            <Label>Tambah Durasi</Label>
            <Select value={extendHours} onValueChange={setExtendHours}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {availableHours.map((n) => (
                  <SelectItem key={n} value={String(n)}>+ {n} jam</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="bg-primary/5 border border-primary/20 rounded-lg p-3 text-sm">
            <p className="text-xs text-primary font-semibold mb-1">Jadwal setelah diperpanjang</p>
            <p>
              <span className="text-muted-foreground line-through">{booking.endTime}</span>
              {" → "}
              <span className="font-bold text-primary">{newEndTime}</span>
            </p>
          </div>
        </>
      )}

      <div className="flex gap-3">
        <Button variant="outline" className="flex-1" onClick={onCancel} disabled={isPending}>
          Batal
        </Button>
        {availableHours.length > 0 && (
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            disabled={isPending}
            onClick={() => onSubmit(extra)}
          >
            {isPending ? "Menyimpan..." : "Perpanjang"}
          </Button>
        )}
      </div>
    </div>
  );
}

/* ─── Merge Group Dialog ─────────────────────────────────────────── */

function MergeGroupDialog({
  open,
  onClose,
  selectedBookings,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  selectedBookings: any[];
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const autoTotal = selectedBookings.reduce((s, b) => s + Number(b.grandTotal ?? b.totalPrice), 0);
  const [totalInput, setTotalInput] = useState(String(autoTotal));
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setTotalInput(String(selectedBookings.reduce((s, b) => s + Number(b.grandTotal ?? b.totalPrice), 0)));
    setNotes("");
  }, [selectedBookings]);

  const handleSubmit = async () => {
    if (!selectedBookings.length) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/bookings/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({
          customer_phone: selectedBookings[0].customerPhone,
          booking_ids: selectedBookings.map((b) => b.orderNumber),
          total_payment: Number(totalInput),
          notes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Gagal membuat grup");
      toast({ title: `Grup ${data.groupRef} berhasil dibuat`, description: `${selectedBookings.length} booking digabung` });
      onCreated();
      onClose();
    } catch (err: any) {
      toast({ title: "Gagal", description: err.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers size={18} className="text-primary" /> Gabung Pembayaran
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
            {selectedBookings.map((b) => (
              <div key={b.id} className="flex items-center justify-between px-3 py-2.5">
                <div>
                  <div className="font-mono text-xs font-bold text-slate-600 dark:text-slate-400">{b.orderNumber}</div>
                  <div className="text-xs text-slate-500">{b.facilityName} · {b.bookingDate} {b.startTime?.slice(0,5)}–{b.endTime?.slice(0,5)}</div>
                </div>
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {formatCurrency(Number(b.grandTotal ?? b.totalPrice))}
                </div>
              </div>
            ))}
            <div className="flex items-center justify-between px-3 py-2.5 bg-slate-50 dark:bg-slate-800/50">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">Subtotal otomatis</span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">{formatCurrency(autoTotal)}</span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Total Pembayaran (bisa diubah)</Label>
            <Input
              type="number"
              value={totalInput}
              onChange={(e) => setTotalInput(e.target.value)}
              className="text-sm"
              placeholder="Total yang harus dibayar customer"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Catatan (opsional)</Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="text-xs resize-none"
              rows={2}
              placeholder="Misal: Bayar sekalian untuk 2 sesi..."
            />
          </div>
          <div className="flex gap-2 pt-1">
            <Button variant="outline" className="flex-1" onClick={onClose} disabled={submitting}>Batal</Button>
            <Button className="flex-1 bg-primary" onClick={handleSubmit} disabled={submitting}>
              {submitting ? "Memproses..." : "Buat Grup Bayar"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Human card holder is kept in each booking's notes, never the X904 card name. */
function getVisCardHolder(notes: unknown): { card: string; name: string } | null {
  if (typeof notes !== "string") return null;
  const match = notes.match(/(?:^|\\s*\\|\\s*)Pemakai kartu (VIS00[1-6]): ([^|\\r\\n]+)/);
  if (!match) return null;
  const name = match[2].trim();
  return name ? { card: match[1], name } : null;
}

/* ─── Main Component ────────────────────────────────────────────── */

type BookingPageData = {
  items: any[];
  totalRows: number;
  totalBookings: number;
  groupCount: number;
  groupSessions: number;
  individualSessions: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: {
    total: number;
    verification: number;
    completed: number;
    cancelled: number;
  };
  paymentPeriod?: { amount: number; count: number };
  revenue: {
    total: number;
    lunas: number;
    companyBelumInvoice: number;
    menunggu: number;
    belumBayar: number;
    lunasCount: number;
    companyBelumInvoiceCount: number;
    menungguCount: number;
    belumBayarCount: number;
  };
};

export default function AdminBookings() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [statusFilter, setStatusFilter] = useState("all");
  const [settlementFilter, setSettlementFilter] = useState("all");
  const [groupFilter, setGroupFilter] = useState("all");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [billingFilter, setBillingFilter] = useState("all");
  const [paymentFilter, setPaymentFilter] = useState("all");
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get("search") ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(() => new URLSearchParams(window.location.search).get("search") ?? "");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [paidDateFrom, setPaidDateFrom] = useState("");
  const [paidDateTo, setPaidDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<10 | 25 | 50 | 100 | 200 | 300>(25);
  const [selectedBooking, setSelectedBooking] = useState<any>(null);
  const [selectedGroupRef, setSelectedGroupRef] = useState<string | null>(null);
  const [tableCancellation, setTableCancellation] = useState<{
    bookingId: number;
    groupCount: number;
    isGroup: boolean;
  } | null>(null);
  const [tableCancellationReason, setTableCancellationReason] = useState("");
  const [completionWithoutCheckin, setCompletionWithoutCheckin] = useState<{
    id: number; orderNumber: string; customerName: string;
  } | null>(null);
  const [completionWithoutCheckinReason, setCompletionWithoutCheckinReason] = useState("");
  // Paginated group rows are summaries. Always load the authoritative booking
  // detail, including payment rows linked to *any* member of the group.
  useEffect(() => {
    const id = selectedBooking?.id;
    if (!id) return;
    const controller = new AbortController();
    fetch(`/api/bookings/${id}`, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${getToken() ?? ""}` },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((detail) => {
        if (!controller.signal.aborted) {
          setSelectedBooking((current: any) =>
            current?.id === id ? { ...current, ...detail } : current
          );
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error("Failed to refresh booking payment details", error);
        }
      });
    return () => controller.abort();
  }, [selectedBooking?.id]);

  const [verifyBooking, setVerifyBooking] = useState<any>(null);
  const [fixDiscountId, setFixDiscountId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const [extendBooking, setExtendBooking] = useState<any>(null);
  const [extendHours, setExtendHours] = useState("1");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [showMergeDialog, setShowMergeDialog] = useState(false);
  const [dissolvingRef, setDissolvingRef] = useState<string | null>(null);
  const [reapplyingRef, setReapplyingRef] = useState<string | null>(null);
  const [waAlertOpen, setWaAlertOpen] = useState(true);
  const [sendingWaId, setSendingWaId] = useState<number | null>(null);
  const [reconciliationSyncingPaymentId, setReconciliationSyncingPaymentId] = useState<number | null>(null);
  const [reconciliationLockedPayments, setReconciliationLockedPayments] = useState<Record<number, string>>({});
  const [paymentDateChangedIds, setPaymentDateChangedIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
    setSelectedIds(new Set());
  }, [statusFilter, settlementFilter, groupFilter, facilityFilter, billingFilter, paymentFilter, debouncedSearch, dateFrom, dateTo, paidDateFrom, paidDateTo, pageSize]);

  const bookingQueryKey = useMemo(
    () => [
      ...getListBookingsQueryKey(),
      "paged",
      page,
      pageSize,
      statusFilter,
      settlementFilter,
      groupFilter,
      billingFilter,
      paymentFilter,
      facilityFilter,
      debouncedSearch,
      dateFrom,
      dateTo,
      paidDateFrom,
      paidDateTo,
    ],
    [
      page,
      pageSize,
      statusFilter,
      settlementFilter,
      groupFilter,
      billingFilter,
      paymentFilter,
      facilityFilter,
      debouncedSearch,
      dateFrom,
      dateTo,
      paidDateFrom,
      paidDateTo,
    ],
  );

  const { data: activeFacilities = [] } = useQuery<Array<{ id: number; name: string; isActive: boolean }>>({
    queryKey: ["admin-bookings-active-facilities"],
    queryFn: async () => {
      const response = await fetch("/api/facilities?activeOnly=true");
      if (!response.ok) throw new Error("Gagal memuat fasilitas aktif");
      return response.json();
    },
    staleTime: 60_000,
  });

  const {
    data: bookingPage,
    isLoading,
    error: bookingsError,
    refetch: refetchBookings,
  } = useQuery<BookingPageData>({
    queryKey: bookingQueryKey,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        status: statusFilter,
        settlement: settlementFilter,
        groupFilter,
        billingFilter,
        paymentFilter,
      });
      if (facilityFilter !== "all") params.set("facilityId", facilityFilter);
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);
      if (paidDateFrom) params.set("paidDateFrom", paidDateFrom);
      if (paidDateTo) params.set("paidDateTo", paidDateTo);

      const response = await fetch(`/api/bookings?${params.toString()}`, {
        signal,
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error ?? `HTTP ${response.status}`);
      }
      const items = await response.json();
      const numberHeader = (name: string, fallback = 0) => {
        const value = Number(response.headers.get(name));
        return Number.isFinite(value) ? value : fallback;
      };

      return {
        items: Array.isArray(items) ? items : [],
        totalRows: numberHeader("X-Total-Count"),
        totalBookings: numberHeader("X-Total-Bookings"),
        groupCount: numberHeader("X-Group-Count"),
        groupSessions: numberHeader("X-Group-Sessions"),
        individualSessions: numberHeader("X-Individual-Sessions"),
        page: numberHeader("X-Page", page),
        pageSize: numberHeader("X-Page-Size", pageSize),
        totalPages: Math.max(1, numberHeader("X-Total-Pages", 1)),
        summary: {
          total: numberHeader("X-Stats-Total"),
          verification: numberHeader("X-Stats-Verification"),
          completed: numberHeader("X-Stats-Completed"),
          cancelled: numberHeader("X-Stats-Cancelled"),
        },
        paymentPeriod: paidDateFrom || paidDateTo ? {
          amount: numberHeader("X-Payment-Period-Amount"),
          count: numberHeader("X-Payment-Period-Count"),
        } : undefined,
        revenue: {
          total: numberHeader("X-Revenue-Total"),
          lunas: numberHeader("X-Revenue-Lunas"),
          companyBelumInvoice: numberHeader("X-Revenue-Company-Outstanding"),
          menunggu: numberHeader("X-Revenue-Waiting"),
          belumBayar: numberHeader("X-Revenue-Pending"),
          lunasCount: numberHeader("X-Revenue-Lunas-Count"),
          companyBelumInvoiceCount: numberHeader("X-Revenue-Company-Outstanding-Count"),
          menungguCount: numberHeader("X-Revenue-Waiting-Count"),
          belumBayarCount: numberHeader("X-Revenue-Pending-Count"),
        },
      };
    },
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  useEffect(() => {
    if (bookingPage && bookingPage.page !== page) setPage(bookingPage.page);
  }, [bookingPage, page]);

  const bookings = bookingPage?.items ?? [];
  // Deep link from the public schedule: prefilter and open the exact existing
  // admin editor. This never bypasses the bookings API's admin middleware.
  const [calendarBookingOpened, setCalendarBookingOpened] = useState(false);
  useEffect(() => {
    if (calendarBookingOpened || !bookingPage || !debouncedSearch) return;
    const linkedOrder = new URLSearchParams(window.location.search).get("search");
    if (!linkedOrder || debouncedSearch !== linkedOrder) return;
    const target = bookings.find((b: any) => b.orderNumber === linkedOrder);
    if (target) {
      setSelectedBooking(target);
      setCalendarBookingOpened(true);
    }
  }, [bookingPage, bookings, debouncedSearch, calendarBookingOpened]);
  const totalRows = bookingPage?.totalRows ?? 0;
  const totalBookings = bookingPage?.totalBookings ?? 0;
  const groupCount = bookingPage?.groupCount ?? 0;
  const groupSessions = bookingPage?.groupSessions ?? 0;
  const individualSessions = bookingPage?.individualSessions ?? 0;
  const totalPages = bookingPage?.totalPages ?? 1;
  const paginationItems = useMemo<Array<number | "ellipsis">>(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, index) => index + 1);
    }

    const items: Array<number | "ellipsis"> = [1];
    const windowStart = Math.max(2, Math.min(page - 2, totalPages - 4));
    const windowEnd = Math.min(totalPages - 1, windowStart + 4);

    if (windowStart > 2) items.push("ellipsis");
    for (let current = windowStart; current <= windowEnd; current += 1) {
      items.push(current);
    }
    if (windowEnd < totalPages - 1) items.push("ellipsis");
    items.push(totalPages);

    return items;
  }, [page, totalPages]);
  const bookingErrorMessage =
    (bookingsError as any)?.message ?? "Gagal mengambil data booking dari server.";

  const bookingQa = isRestrictedBookingQa(import.meta.env.VITE_SC_BOOKING_QA, typeof window === "undefined" ? undefined : window.location.origin);
  const { data: paymentSettings } = useQuery<any>({
    queryKey: ["paylabs-settings-payment-methods"],
    enabled: !bookingQa,
    queryFn: async () => {
      const response = await fetch("/api/admin/paylabs/settings", {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!response.ok) throw new Error("Gagal mengambil metode pembayaran");
      return response.json();
    },
    staleTime: 60_000,
  });

  const paymentMethodOptions = useMemo<PaymentMethodOption[]>(() => {
    const options: PaymentMethodOption[] = [
      { value: "Transfer Bank", label: "Transfer Bank" },
      { value: "QRIS", label: "QRIS" },
      { value: "Cash", label: "Cash / Tunai" },
    ];
    const configured = !bookingQa && Array.isArray(paymentSettings?.paymentMethodsConfig)
      ? paymentSettings.paymentMethodsConfig
      : [];

    for (const method of configured) {
      if (!method?.active || typeof method.name !== "string" || !method.name.trim()) continue;
      const id = String(method.id ?? "").trim().toLowerCase();
      const label = method.name.trim();
      if (!options.some((option) => option.value === label)) {
        options.push({ value: label, label, providerCode: id });
      }
    }
    return options;
  }, [paymentSettings, bookingQa]);

  const {
    data: waUnnotified = [],
    isLoading: waUnnotifiedLoading,
    refetch: refetchWaUnnotified,
  } = useQuery<any[]>({
    queryKey: ["wa-unnotified"],
    queryFn: () =>
      fetch("/api/admin/bookings/wa-unnotified", {
        headers: { Authorization: `Bearer ${getToken()}` },
      }).then((r) => r.json()),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const handleResendWa = async (bookingId: number) => {
    setSendingWaId(bookingId);
    try {
      const res = await fetch(`/api/admin/bookings/${bookingId}/resend-wa`, {
        method: "POST",
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      toast({ title: "WA berhasil dikirim ke admin" });
      refetchWaUnnotified();
    } catch (err: any) {
      toast({ title: "Gagal kirim WA", description: err?.message, variant: "destructive" });
    } finally {
      setSendingWaId(null);
    }
  };

  const { data: groupsData, refetch: refetchGroups } = useQuery({
    queryKey: ["booking-groups"],
    queryFn: () =>
      fetch("/api/bookings/groups", { headers: { Authorization: `Bearer ${getToken()}` } }).then((r) => r.json()),
    staleTime: 30_000,
  });
  const groups: any[] = Array.isArray(groupsData) ? groupsData : [];

  const groupsByRef = useMemo(() => {
    const m: Record<string, any> = {};
    for (const g of groups) m[g.groupRef] = g;
    return m;
  }, [groups]);

  const bookingCountByGroupRef = useMemo(() => {
    const m: Record<string, number> = {};
    for (const b of bookings as any[]) {
      if (b.groupRef) m[b.groupRef] = (m[b.groupRef] ?? 0) + 1;
    }
    return m;
  }, [bookings]);

  const bookingsByGroupRef = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const b of bookings as any[]) {
      if (b.groupRef) (m[b.groupRef] ??= []).push(b);
    }
    return m;
  }, [bookings]);

  // Only collapse a receipt when ALL allocations are on the current page.
  // A paginated/incomplete result must never show a misleading partial total.
  const combinedGymCountByReceiptId = useMemo(() => {
    const counts = new Map<number, number>();
    for (const row of bookings as any[]) {
      if (row.source !== "gym_membership_payment" || row.combinedGymReceipt?.id == null) continue;
      const id = Number(row.combinedGymReceipt.id);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [bookings]);

  // Corporate monthly invoices can contain several recurring groups across
  // different facilities. They represent one payment obligation in the list,
  // so collapse those rows by companyInvoiceId rather than by groupRef.
  const bookingDisplayGroupKey = (booking: any): string | null => {
    if (booking?.payerType === "company" && booking?.companyInvoiceId != null) {
      return `company-invoice:${booking.companyInvoiceId}`;
    }
    if (booking?.combinedGymReceipt?.id != null && booking.source === "gym_membership_payment") {
      const id = Number(booking.combinedGymReceipt.id);
      if (combinedGymCountByReceiptId.get(id) === Number(booking.combinedGymReceipt.allocationCount))
        return `gym-receipt:${id}`;
    }
    return booking?.groupRef ? `group:${booking.groupRef}` : null;
  };

  const bookingsByDisplayGroupKey = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const b of bookings as any[]) {
      const key = bookingDisplayGroupKey(b);
      if (key) (m[key] ??= []).push(b);
    }
    return m;
  }, [bookings]);

  const dissolveGroup = async (groupRef: string) => {
    setDissolvingRef(groupRef);
    try {
      const res = await fetch(`/api/bookings/groups/${groupRef}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error("Gagal membubarkan grup");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() }),
        refetchGroups(),
      ]);
      toast({ title: `Grup ${groupRef} dibubarkan` });
    } catch (err: any) {
      toast({ title: "Gagal", description: err.message, variant: "destructive" });
    } finally {
      setDissolvingRef(null);
    }
  };

  const reapplyGroupDiscount = async (groupRef: string) => {
    setReapplyingRef(groupRef);
    try {
      const res = await fetch(`/api/bookings/groups/${groupRef}/reapply-discount`, {
        method: "POST",
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      toast({
        title: `Diskon diterapkan ke ${data.updatedCount} sesi`,
        description: data.message,
      });
    } catch (err: any) {
      toast({ title: "Gagal re-apply diskon", description: err.message, variant: "destructive" });
    } finally {
      setReapplyingRef(null);
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleFixDiscount = async (booking: any) => {
    if (fixDiscountId !== null) return;
    const isMultiguna = `${booking.facilityName ?? ""} ${booking.facilityCategory ?? ""}`
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .includes("multiguna");
    const priceLabel = isMultiguna ? "Rp300.000/jam" : "diskon AP 20%";
    const confirmed = window.confirm(
      `Terapkan Fix Diskon untuk ${booking.orderNumber}?\n\n` +
      `Harga akan diubah menjadi ${priceLabel}. Status verifikasi ID Card tetap ${booking.verificationStatus ?? "pending"} ` +
      `dan tindakan ini dicatat sebagai override admin.`,
    );
    if (!confirmed) return;

    setFixDiscountId(booking.id);
    try {
      const res = await fetch(`/api/bookings/${booking.id}/fix-discount`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Gagal menerapkan fix diskon");
      await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      toast({
        title: "Fix Diskon berhasil",
        description: data.message ?? "Harga AP sudah diterapkan.",
      });
    } catch (err: any) {
      toast({
        title: "Fix Diskon gagal",
        description: err.message,
        variant: "destructive",
      });
    } finally {
      setFixDiscountId(null);
    }
  };


  const updateBookingMutation = useUpdateBooking({
    mutation: {
      onSuccess: async (data, variables) => {
        await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
        const refreshed = await refetchBookings();
        if (variables?.data?.status === "cancelled") {
          setSelectedBooking(null);
          setTableCancellation(null);
          setTableCancellationReason("");
          toast({
            title: "Pembatalan berhasil",
            description: (data as any)?.groupRef
              ? "Seluruh sesi dalam grup telah dibatalkan dan alasannya dicatat."
              : "Booking dibatalkan dan alasannya dicatat.",
          });
          return;
        }
        toast({ title: variables?.data?.adminNotes !== undefined && variables?.data?.status === undefined ? "Catatan admin tersimpan" : "Status booking diperbarui" });
        setSelectedBooking(
          (refreshed.data?.items as any[] | undefined)?.find((booking) => booking.id === data?.id) ?? data,
        );
      },
      onError: (error: any) => toast({
        title: "Gagal memperbarui booking",
        description: error?.message?.replace(/^HTTP \\d+ [^:]+:\\s*/, "") || "Periksa pembayaran, invoice, dan alasan pembatalan.",
        variant: "destructive",
      }),
    },
  });

  const updatePaymentMutation = useUpdatePayment({
    mutation: {
      onSuccess: async (data: any, variables: any) => {
        const gymAccess = variables.data.status === "confirmed" ? readGymAccessOutcome(data) : null;
        if (gymAccess) await refreshGymPaidAccess(queryClient, Number(data.bookingId), gymAccess);
        // Konfirmasi payment grup memperbarui semua sibling di server. Tunggu
        // refetch selesai sebelum menutup drawer agar tabel tidak sempat
        // menampilkan tombol verifikasi untuk sesi-sesi yang sudah ikut
        // terkonfirmasi.
        await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
        const refreshed = await refetchBookings();
        if (gymAccess && gymAccess.state !== "active") {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["admin-gym-guest-detail", selectedBooking?.orderNumber] }),
            queryClient.invalidateQueries({ queryKey: ["admin-gym-x904-monitoring", selectedBooking?.orderNumber] }),
          ]);
          setSelectedBooking((current: any) => {
            if (!current || Number(current.id) !== Number(data.bookingId)) return current;
            const latest = (refreshed.data?.items as any[] | undefined)?.find(row => row.id === current.id) ?? current;
            return withGymPaymentOutcome(latest, data);
          });
          toast({ title: "Pembayaran dikonfirmasi — akses belum aktif", description: gymAccess.message });
          return;
        }
        toast({
          title: "Pembayaran diperbarui",
          description: variables.data.status === "confirmed" && selectedBooking?.groupRef
            ? "Status seluruh sesi dalam grup sudah disinkronkan."
            : undefined,
        });
        if (variables.data.paymentMethod !== undefined) {
          setSelectedBooking((current: any) => {
            if (!current) return current;
            const currentPayments = current.payments ?? (current.payment ? [current.payment] : []);
            const updatedPayments = currentPayments.map((payment: any) =>
              payment.id === data.id ? data : payment,
            );
            return {
              ...current,
              payments: updatedPayments,
              payment: current.payment?.id === data.id ? data : current.payment,
            };
          });
        } else {
          setSelectedBooking(null);
        }
      },
      onError: (error: any) =>
        toast({
          title: "Gagal memperbarui pembayaran",
          description: error?.message?.replace(/^HTTP \d+ [^:]+:\s*/, "") || "Terjadi kesalahan pada server.",
          variant: "destructive",
        }),
    },
  });

  const syncCompanyInvoicePaymentMutation = useMutation({
    mutationFn: async (bookingId: number) => {
      const response = await fetch(`${API_BASE}/bookings/${bookingId}/sync-company-invoice`, {
        method: "POST",
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error ?? `HTTP ${response.status}`);
      return data;
    },
    onSuccess: async (data: any) => {
      await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      const refreshed = await refetchBookings();
      setSelectedBooking((current: any) =>
        (refreshed.data?.items as any[] | undefined)?.find((booking) => booking.id === current?.id) ?? current,
      );
      toast({
        title: "Booking perusahaan berhasil disinkronkan",
        description: `${data.updatedBookingCount ?? 0} booking terkait invoice diperbarui.`,
      });
    },
    onError: (error: Error) =>
      toast({
        title: "Gagal menyinkronkan booking perusahaan",
        description: error.message,
        variant: "destructive",
      }),
  });

  const membershipPaymentMutation = useMutation({
    mutationFn: async ({
      membershipId,
      status,
      settlementProviderCode,
    }: {
      membershipId: number;
      status: "active" | "cancelled";
      settlementProviderCode?: string;
    }) => {
      const response = await fetch(`${API_BASE}/memberships/${membershipId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken() ?? ""}`,
        },
        body: JSON.stringify({ status, ...(status === "active" ? {settlementProviderCode} : {}) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error ?? `HTTP ${response.status}`);
      }
      return { data, status };
    },
    onSuccess: async ({ status }) => {
      await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      const refreshed = await refetchBookings();
      setSelectedBooking((current: any) => {
        if (!current) return current;
        return (
          (refreshed.data?.items as any[] | undefined)?.find((booking) => booking.id === current.id) ??
          current
        );
      });
      toast({
        title: status === "active"
          ? "Pembayaran membership dikonfirmasi"
          : "Pembayaran membership ditolak",
        description: status === "active"
          ? "Membership dan booking pembayaran sudah diaktifkan."
          : "Membership dibatalkan dan booking pembayaran ditolak.",
      });
    },
    onError: (error: Error) =>
      toast({
        title: "Gagal memperbarui pembayaran membership",
        description: error.message,
        variant: "destructive",
      }),
  });

  // Edit metadata pembayaran (metode/provider) memakai endpoint khusus yang
  // tidak menyentuh status, konfirmasi, settlement, atau akuntansi finansial.
  const updatePaymentMetadataMutation = useUpdatePaymentMetadata({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
        toast({ title: "Metadata pembayaran diperbarui" });
        setSelectedBooking((current: any) => {
          if (!current) return current;
          const currentPayments = current.payments ?? (current.payment ? [current.payment] : []);
          const updatedPayments = currentPayments.map((payment: any) =>
            payment.id === data.id ? data : payment,
          );
          return {
            ...current,
            payments: updatedPayments,
            payment: current.payment?.id === data.id ? data : current.payment,
          };
        });
      },
      onError: (error: any) =>
        toast({
          title: "Gagal memperbarui metadata pembayaran",
          description: error?.message?.replace(/^HTTP \d+ [^:]+:\s*/, "") || "Terjadi kesalahan pada server.",
          variant: "destructive",
        }),
    },
  });

  const updateDates = async (
    bookingId: number,
    bookingDate?: string,
    paymentDate?: string,
    startTime?: string,
    endTime?: string,
  ) => {
    const response = await fetch(`${API_BASE}/bookings/${bookingId}/dates`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getToken()}`,
      },
      body: JSON.stringify({
        ...(bookingDate !== undefined ? { bookingDate } : {}),
        ...(paymentDate !== undefined ? { paymentDate } : {}),
        ...(startTime !== undefined ? { startTime } : {}),
        ...(endTime !== undefined ? { endTime } : {}),
        paymentDateOnly:
          paymentDate !== undefined &&
          bookingDate === undefined &&
          startTime === undefined &&
          endTime === undefined,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = data.error ?? "Gagal memperbarui tanggal";
      toast({ title: "Tanggal tidak dapat diperbarui", description: message, variant: "destructive" });
      throw new Error(message);
    }
    queryClient.setQueryData(getListBookingsQueryKey(), (current: any) =>
      Array.isArray(current)
        ? current.map((item) => item.id === data.id ? data : item)
        : current,
    );
    setSelectedBooking(data);
    // The date PATCH is already committed. Refresh every paginated/filtered
    // list even if the separate reconciliation request is locked or fails.
    await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
    // The explicit staging fixture test verifies dates and list filtering only.
    // Never trigger the separately protected reconciliation endpoint in this QA mode.
    if (data.devDateCorrectionQaOnly === true) {
      toast({
        title: "Tanggal berhasil diperbarui",
        description: "QA DEV: tanggal tersimpan; rekonsiliasi tidak dijalankan.",
      });
      return;
    }
    // The PATCH returns the exact sport receipt changed by the server.
    // Never choose a different receipt from the drawer's payment ordering.
    const paymentId = data.dateCorrectionPaymentId;
    if (typeof paymentId === "number" && Number.isInteger(paymentId) && paymentId > 0) {
      setPaymentDateChangedIds((current) => {
        const next = new Set(current);
        next.add(paymentId);
        return next;
      });
      // A payment-date correction must immediately flow through to the
      // reconciliation projection. Keep the manual retry button as fallback
      // when the candidate is locked or the automatic sync fails.
      syncReconciliationMutation.mutate(paymentId);
      toast({
        title: "Tanggal berhasil diperbarui",
        description: "Rekonsiliasi sedang disinkronkan otomatis dengan tanggal pembayaran terbaru.",
      });
      return;
    }
    toast({ title: "Tanggal berhasil diperbarui" });
  };

  const syncReconciliationMutation = useMutation({
    mutationFn: async (paymentId: number) => {
      const response = await fetch(`${API_BASE}/payments/${paymentId}/reconciliation-sync`, {
        method: "POST",
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data?.error ?? `HTTP ${response.status}`) as Error & {
          status?: number;
          code?: string;
          lockReason?: string;
        };
        error.status = response.status;
        error.code = data?.code;
        error.lockReason = data?.lockReason;
        throw error;
      }
      return data;
    },
    onMutate: (paymentId) => {
      setReconciliationSyncingPaymentId(paymentId);
    },
    onSuccess: async (data: any, paymentId) => {
      setReconciliationLockedPayments((current) => {
        if (!(paymentId in current)) return current;
        const next = { ...current };
        delete next[paymentId];
        return next;
      });
      setPaymentDateChangedIds((current) => {
        if (!current.has(paymentId)) return current;
        const next = new Set(current);
        next.delete(paymentId);
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      await queryClient.invalidateQueries({ queryKey: ["bank-reconciliation"] });
      const refreshed = await refetchBookings();
      setSelectedBooking((current: any) =>
        (refreshed.data?.items as any[] | undefined)?.find((booking) => booking.id === current?.id) ?? current,
      );
      toast({
        title: "Rekonsiliasi berhasil disinkronkan",
        description:
          data?.message ??
          `Payment #${paymentId} diproses ulang dengan tanggal, nominal, dan metode terbaru.`,
      });
    },
    onError: (error: any, paymentId) => {
      if (error?.status === 423 || error?.code === "RECONCILIATION_LOCKED") {
        const reason = error.lockReason || error.message || "transaksi sudah final";
        setReconciliationLockedPayments((current) => ({ ...current, [paymentId]: reason }));
        toast({
          title: "Rekonsiliasi terkunci",
          description:
            "Transaksi final/approved/posted/reconciled tidak dapat diubah diam-diam. " +
            reason,
          variant: "destructive",
        });
        return;
      }
      toast({
        title: "Gagal menyinkronkan rekonsiliasi",
        description: error?.message ?? "Terjadi kesalahan pada server.",
        variant: "destructive",
      });
    },
    onSettled: () => {
      setReconciliationSyncingPaymentId(null);
    },
  });

  const clearProofMutation = useMutation({
    mutationFn: async (paymentId: number) => {
      const res = await fetch(`${API_BASE}/payments/${paymentId}/proof`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Gagal menghapus bukti transfer");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      toast({ title: "Bukti transfer berhasil dihapus" });
      setSelectedBooking(null);
    },
    onError: (err: Error) =>
      toast({ title: err.message, variant: "destructive" }),
  });

  const checkInMutation = useCheckInBooking({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
        toast({ title: "Check-in berhasil dicatat" });
      },
      onError: () => toast({ title: "Gagal check-in", variant: "destructive" }),
    },
  });

  const filtered = useMemo(() => {
    const matching = bookings.filter((b: any) => {
      // Check-in member Gym tetap disimpan sebagai booking mirror untuk audit
      // operasional, tetapi bukan transaksi pemesanan yang perlu ditampilkan.
      // Untuk entri membership, hanya pendaftaran/perpanjangan yang memiliki
      // membershipPaymentId yang boleh tampil, termasuk pada data legacy.
      const isMembershipCheckIn =
        b.source === "gym_membership" ||
        (b.membershipId != null && b.membershipPaymentId == null);
      if (isMembershipCheckIn) return false;

      // This filter describes booking workflow only. Payment review states
      // belong exclusively to the separate payment filter.
      if (statusFilter === "needs_verification") {
        if (b.status !== "waiting_confirmation" && b.status !== "paid") return false;
      } else if (statusFilter !== "all" && b.status !== statusFilter) return false;
      const isSettled = bookingHasPaymentFlag(b, "isSettled");
      const isBankReconciled = bookingHasPaymentFlag(b, "isBankReconciled");
      const isSettledOutsideBankReconciliation = bookingHasPaymentFlag(
        b,
        "isSettledOutsideBankReconciliation",
      );
      if (settlementFilter === "bank_reconciled" && !isBankReconciled) return false;
      if (
        settlementFilter === "outside_bank_reconciliation" &&
        !isSettledOutsideBankReconciliation
      ) return false;
      if (settlementFilter === "not_settled" && isSettled) return false;
      if (dateFrom && b.bookingDate < dateFrom) return false;
      if (dateTo && b.bookingDate > dateTo) return false;
      if (search) {
        const q = search.toLowerCase();
        return (
          b.customerName?.toLowerCase().includes(q) ||
          b.companyName?.toLowerCase().includes(q) ||
          b.orderNumber?.toLowerCase().includes(q) ||
          b.facilityName?.toLowerCase().includes(q) ||
          b.customerPhone?.toLowerCase().includes(q)
        );
      }
      return true;
    });
    const sorted = matching.sort(
      (a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    return statusFilter === "all" ? sorted : sorted;
  }, [bookings, statusFilter, settlementFilter, search, dateFrom, dateTo]);

  // Source sessions remain separate for audit/detail, but the main table shows
  // one representative per payment obligation. A company invoice is one
  // obligation even when it contains several groupRefs/facilities.
  const displayRows = useMemo(() => {
    const seenGroups = new Set<string>();
    return filtered.filter((booking: any) => {
      const key = bookingDisplayGroupKey(booking);
      if (!key || (bookingsByDisplayGroupKey[key] ?? []).length <= 1) {
        return true;
      }
      if (seenGroups.has(key)) return false;
      seenGroups.add(key);
      return true;
    });
  }, [filtered, bookingsByDisplayGroupKey]);

  // Satu groupRef hanya boleh memiliki satu entry aksi verifikasi pada
  // tampilan saat ini. Memilih row dengan bukti pembayaran membuat aksi tetap
  // tersedia walaupun admin sedang memakai pencarian/filter.
  const groupVerificationRowByRef = useMemo(() => {
    const m: Record<string, any> = {};
    for (const b of filtered as any[]) {
      if (!b.groupRef || m[b.groupRef]) continue;
      const isWaiting = b.status === "waiting_confirmation" || b.status === "paid";
      if (isWaiting && b.payment?.proofUrl) m[b.groupRef] = b;
    }
    for (const b of filtered as any[]) {
      if (b.groupRef && !m[b.groupRef] &&
          (b.status === "waiting_confirmation" || b.status === "paid")) {
        m[b.groupRef] = b;
      }
    }
    return m;
  }, [filtered]);

  const openTableCancellation = (bookingId: number, groupCount = 1, isGroup = false) => {
    setTableCancellation({ bookingId, groupCount, isGroup });
    setTableCancellationReason("");
  };

  const confirmTableCancellation = () => {
    const reason = tableCancellationReason.trim();
    if (!tableCancellation || !reason || updateBookingMutation.isPending) return;
    updateBookingMutation.mutate({
      id: tableCancellation.bookingId,
      data: { status: "cancelled" as any, adminNotes: reason },
    });
  };

  const handleStatusUpdate = (status: string, adminNotes?: string) => {
    if (!selectedBooking) return;
    if (status === "cancelled" && !String(adminNotes ?? "").trim()) {
      toast({ title: "Alasan pembatalan wajib diisi", variant: "destructive" });
      return;
    }
    updateBookingMutation.mutate({
      id: selectedBooking.id,
      data: { status: status as any, adminNotes },
    });
  };

  const handleSaveAdminNotes = (notes: string) => {
    if (!selectedBooking) return;
    updateBookingMutation.mutate({
      id: selectedBooking.id,
      data: { adminNotes: notes } as any,
    });
  };

  const handleAdditionalChargesUpdate = (charges: { name: string; amount: number }[]) => {
    if (!selectedBooking) return;
    updateBookingMutation.mutate({
      id: selectedBooking.id,
      data: { additionalCharges: charges } as any,
    });
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      const token = getToken();
      const res = await fetch(`/api/bookings/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token ?? ""}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const error = new Error(body?.error ?? `HTTP ${res.status}`) as Error & {
          code?: string;
        };
        error.code = body?.code;
        throw error;
      }
      queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      toast({ title: "Booking berhasil dihapus" });
      setSelectedBooking(null);
    } catch (err: any) {
      const hasPostedAccounting = err?.code === "BOOKING_HAS_POSTED_ACCOUNTING";
      toast({
        title: hasPostedAccounting
          ? "Booking tidak dapat dihapus permanen"
          : "Gagal menghapus booking",
        description: err?.message ?? "Terjadi kesalahan",
        variant: "destructive",
      });
    } finally {
      setDeletingId(null);
    }
  };

  // --- CSV Export with month filter ---
  const now = new Date();
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportMonth, setExportMonth] = useState(String(now.getMonth() + 1).padStart(2, "0"));
  const [exportYear, setExportYear] = useState(String(now.getFullYear()));
  const [exportAllData, setExportAllData] = useState(false);
  const [exportDateBasis, setExportDateBasis] = useState<"booking" | "payment">("booking");
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async () => {
    const token = getToken();
    setIsExporting(true);
    try {
      let url = `/api/admin/bookings/export?dateBasis=${exportDateBasis}`;
      let filename = "bookings.csv";
      if (!exportAllData) {
        const y = exportYear;
        const m = exportMonth;
        const lastDay = new Date(Number(y), Number(m), 0).getDate();
        const startDate = `${y}-${m}-01`;
        const endDate = `${y}-${m}-${String(lastDay).padStart(2, "0")}`;
        const monthNames = ["Jan","Feb","Mar","Apr","Mei","Jun","Jul","Agu","Sep","Okt","Nov","Des"];
        filename = `bookings-${monthNames[Number(m) - 1]}-${y}.csv`;
        url += `&startDate=${startDate}&endDate=${endDate}`;
      }
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const blob = await r.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setShowExportModal(false);
    } finally {
      setIsExporting(false);
    }
  };

  const MONTHS = [
    { value: "01", label: "Januari" }, { value: "02", label: "Februari" },
    { value: "03", label: "Maret" }, { value: "04", label: "April" },
    { value: "05", label: "Mei" }, { value: "06", label: "Juni" },
    { value: "07", label: "Juli" }, { value: "08", label: "Agustus" },
    { value: "09", label: "September" }, { value: "10", label: "Oktober" },
    { value: "11", label: "November" }, { value: "12", label: "Desember" },
  ];
  const YEARS = Array.from({ length: 5 }, (_, i) => String(now.getFullYear() - 2 + i));

  const [isSyncing, setIsSyncing] = useState(false);
  const { data: syncPendingData, refetch: refetchPending } = useQuery({
    queryKey: ["sync-bizportal-pending"],
    queryFn: async () => {
      const res = await fetch("/api/admin/sync-bizportal-payments/pending", {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      return res.ok ? res.json() : { pending: 0 };
    },
    refetchInterval: 5 * 60 * 1000, // auto-refresh every 5 min
    staleTime: 60 * 1000,
  });
  const pendingSyncCount: number = syncPendingData?.pending ?? 0;
  const handleSyncBizportal = async () => {
    setIsSyncing(true);
    try {
      const token = getToken();

      // 1. Sync booking data
      const bookingRes = await fetch("/api/admin/sync-bizportal", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const bookingData = await bookingRes.json();
      if (!bookingRes.ok) throw new Error(bookingData.error || "Sync booking gagal");

      // 2. Sync payment data (jalankan di background, polling sampai selesai)
      await fetch("/api/admin/sync-bizportal-payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      let paymentDone = false;
      let paymentResult: any = {};
      for (let i = 0; i < 30 && !paymentDone; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const statusRes = await fetch("/api/admin/sync-bizportal-payments/status", {
          headers: { Authorization: `Bearer ${token}` },
        });
        paymentResult = await statusRes.json();
        if (!paymentResult.running) paymentDone = true;
      }

      const pushedPayments = paymentResult.pushed ?? 0;
      const desc = pushedPayments > 0
        ? `${bookingData.total} booking + ${pushedPayments} payment baru dikirim ke Bizportal.`
        : `${bookingData.total} booking tersinkronkan (payment sudah up-to-date).`;
      toast({ title: "Sync ke Bizportal selesai", description: desc });
    } catch (err: any) {
      toast({ title: "Sync gagal", description: err.message, variant: "destructive" });
    } finally {
      setIsSyncing(false);
    }
  };


  const extendMutation = useMutation({
    mutationFn: ({ id, extraHours }: { id: number; extraHours: number }) =>
      fetch(`/api/bookings/${id}/extend-direct`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ extraHours }),
      }).then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Gagal memperpanjang");
        return data;
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
      toast({ title: `Waktu diperpanjang +${extendHours} jam`, description: `Selesai pukul ${data.booking?.endTime ?? ""}` });
      setExtendBooking(null);
      setExtendHours("1");
    },
    onError: (err: Error) => toast({ title: "Gagal", description: err.message, variant: "destructive" }),
  });

  const isUpdating =
    updateBookingMutation.isPending ||
    updatePaymentMutation.isPending ||
    syncCompanyInvoicePaymentMutation.isPending ||
    membershipPaymentMutation.isPending ||
    updatePaymentMetadataMutation.isPending ||
    deletingId !== null;
  const pendingVerification =
    bookingPage?.summary.verification ??
    new Set(
      bookings
        .filter((b: any) => b.status === "waiting_confirmation" || b.status === "paid")
        .map((b: any) => b.groupRef ? `group:${b.groupRef}` : `booking:${b.id}`),
    ).size;

  const mergeSelectedBookings = useMemo(
    () => filtered.filter((b: any) => selectedIds.has(b.id)),
    [filtered, selectedIds],
  );

  const toggleRowSelection = (booking: any, groupRows: any[]) => {
    const ids = groupRows.length > 1
      ? groupRows.map((row: any) => row.id)
      : [booking.id];
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const shouldSelect = ids.some((id) => !next.has(id));
      ids.forEach((id) => shouldSelect ? next.add(id) : next.delete(id));
      return next;
    });
  };

  const canMerge = useMemo(() => {
    if (mergeSelectedBookings.length < 2) return false;
    const phones = new Set(mergeSelectedBookings.map((b: any) => b.customerPhone));
    return phones.size === 1;
  }, [mergeSelectedBookings]);

  const revenueStats = useMemo(() => {
    if (bookingPage?.revenue) return bookingPage.revenue;

    const getAmount = (b: any) =>
      b.grandTotal != null ? Number(b.grandTotal) : Number(b.totalPrice);
    const lunasBookings = filtered.filter((b: any) =>
      b.payerType === "company"
        ? b.companyInvoicePaymentConfirmed === true
        : b.status === "confirmed" || b.status === "completed"
    );
    const companyBelumInvoiceBookings = filtered.filter((b: any) =>
      b.payerType === "company" &&
      (b.status === "confirmed" || b.status === "completed") &&
      b.companyInvoicePaymentConfirmed !== true
    );
    const menungguBookings = filtered.filter((b: any) =>
      b.status === "waiting_confirmation" || b.status === "paid"
    );
    const belumBayarBookings = filtered.filter((b: any) =>
      b.status === "pending_payment"
    );
    const totalLunas = lunasBookings.reduce((s: number, b: any) => s + getAmount(b), 0);
    const totalCompanyBelumInvoice = companyBelumInvoiceBookings.reduce(
      (s: number, b: any) => s + getAmount(b),
      0,
    );
    const totalMenunggu = menungguBookings.reduce((s: number, b: any) => s + getAmount(b), 0);
    const totalBelumBayar = belumBayarBookings.reduce((s: number, b: any) => s + getAmount(b), 0);
    return {
      lunas: totalLunas,
      companyBelumInvoice: totalCompanyBelumInvoice,
      menunggu: totalMenunggu,
      belumBayar: totalBelumBayar,
      total: totalLunas + totalMenunggu + totalBelumBayar + totalCompanyBelumInvoice,
      lunasCount: lunasBookings.length,
      companyBelumInvoiceCount: companyBelumInvoiceBookings.length,
      menungguCount: menungguBookings.length,
      belumBayarCount: belumBayarBookings.length,
    };
  }, [bookingPage?.revenue, filtered]);

  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-start justify-between gap-4 flex-wrap"
      >
        <div>
          <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
            Pemesanan
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Kelola semua booking dan verifikasi pembayaran
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" onClick={() => window.location.assign("/admin/checkout")} className="h-9 text-xs">+ Buat Booking</Button>
          {pendingVerification > 0 && (
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-100 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg text-xs font-semibold text-amber-700 dark:text-amber-300"
            >
              <AlertTriangle size={12} />
              {pendingVerification} perlu verifikasi
            </motion.div>
          )}
          <button
            onClick={() => { handleSyncBizportal().then(() => refetchPending()); }}
            disabled={isSyncing}
            className="relative flex items-center gap-1.5 h-9 px-3 rounded-xl border border-blue-200 dark:border-blue-700 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw size={13} className={isSyncing ? "animate-spin" : ""} />
            {isSyncing ? "Syncing..." : "Sync Bizportal"}
            {!isSyncing && pendingSyncCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-white text-[10px] font-bold leading-none">
                {pendingSyncCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setShowExportModal(true)}
            className="flex items-center gap-1.5 h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <Download size={13} />
            Ekspor CSV
          </button>
        </div>
      </motion.div>

      {/* Export CSV Modal */}
      <Dialog open={showExportModal} onOpenChange={setShowExportModal}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Download size={16} className="text-slate-500" />
              Ekspor CSV Pemesanan
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-500">Dasar tanggal ekspor</Label>
              <Select value={exportDateBasis} onValueChange={(v) => setExportDateBasis(v as "booking" | "payment")}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="booking">Tanggal bermain</SelectItem>
                  <SelectItem value="payment">Tanggal pembayaran</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Toggle: per-bulan vs semua */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
              <input
                type="checkbox"
                id="export-all"
                checked={exportAllData}
                onChange={(e) => setExportAllData(e.target.checked)}
                className="w-4 h-4 rounded accent-emerald-500"
              />
              <Label htmlFor="export-all" className="text-sm cursor-pointer">
                Ekspor semua data (tanpa filter bulan)
              </Label>
            </div>

            {/* Month / Year pickers */}
            {!exportAllData && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs text-slate-500">Bulan</Label>
                    <Select value={exportMonth} onValueChange={setExportMonth}>
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MONTHS.map((m) => (
                          <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs text-slate-500">Tahun</Label>
                    <Select value={exportYear} onValueChange={setExportYear}>
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {YEARS.map((y) => (
                          <SelectItem key={y} value={y}>{y}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  Akan mengekspor booking berdasarkan {exportDateBasis === "payment" ? "tanggal pembayaran" : "tanggal bermain"} di bulan {MONTHS.find(m => m.value === exportMonth)?.label} {exportYear}.
                </p>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <Button
                variant="outline"
                className="flex-1 h-9 text-sm"
                onClick={() => setShowExportModal(false)}
              >
                Batal
              </Button>
              <Button
                className="flex-1 h-9 text-sm gap-1.5 bg-emerald-600 hover:bg-emerald-700"
                onClick={handleExport}
                disabled={isExporting}
              >
                <Download size={14} />
                {isExporting ? "Mengunduh..." : "Unduh CSV"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Stats */}
      {!isLoading && !bookingsError && (
        <SummaryStats
          bookings={bookings}
          counts={bookingPage?.summary}
          activeFilter={statusFilter}
          onStatClick={(filter) => {
            setStatusFilter(filter);
            setTimeout(() => {
              document.getElementById("bookings-table")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }, 80);
          }}
        />
      )}

      {bookingsError && (
        <div className="flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          <AlertCircle size={19} className="shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Data booking gagal dimuat</p>
            <p className="mt-0.5 truncate text-sm text-red-700/80 dark:text-red-300/80">
              {bookingErrorMessage}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 border-red-300 bg-transparent text-red-800 hover:bg-red-100 dark:border-red-800 dark:text-red-200 dark:hover:bg-red-950/60"
            onClick={() => refetchBookings()}
          >
            <RefreshCw size={14} className="mr-1.5" />
            Coba lagi
          </Button>
        </div>
      )}

      {/* Revenue Summary */}
      {!isLoading && !bookingsError && filtered.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.08 }}
          className="rounded-2xl border border-emerald-200/70 dark:border-emerald-800/50 bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-950/40 dark:to-teal-950/30 px-5 py-4"
        >
          <div className="flex flex-wrap items-center gap-4 justify-between">
            {/* Total utama */}
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-emerald-500/15 dark:bg-emerald-500/20">
                <Receipt size={18} className="text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 uppercase tracking-wide">
                  {paidDateFrom || paidDateTo
                    ? "Total Pembayaran Diterima"
                    : paymentFilter === "confirmed" ? "Total Nilai Booking Lunas" : "Total Nilai Booking"} ({paidDateFrom || paidDateTo ? bookingPage?.paymentPeriod?.count ?? 0 : totalBookings} {paidDateFrom || paidDateTo ? "transaksi" : "booking"})
                </div>
                <div className="text-2xl font-black text-emerald-800 dark:text-emerald-300">
                  {formatCurrency(paidDateFrom || paidDateTo ? bookingPage?.paymentPeriod?.amount ?? 0 : revenueStats.total)}
                </div>
                <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-emerald-800/80 dark:text-emerald-200/80">
                  {paidDateFrom || paidDateTo
                    ? "Total pembayaran yang dikonfirmasi pada rentang tanggal pembayaran WIB. Satu booking dapat memiliki beberapa transaksi pada tanggal berbeda; tidak termasuk settlement bank yang belum terbukti."
                    : paymentFilter === "confirmed"
                      ? "Nilai booking dengan pembayaran lunas dan terkonfirmasi sesuai filter tanggal booking."
                      : "Total nilai seluruh booking sesuai filter, termasuk booking yang sudah lunas, belum lunas, dan masih menunggu pembayaran."}
                </p>
              </div>
            </div>

            {(paidDateFrom || paidDateTo) && bookingPage?.paymentPeriod && (
              <div className="rounded-lg border border-emerald-200 bg-white/70 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
                <span className="font-semibold">Total nilai booking terkait: </span>
                <span className="font-bold">{formatCurrency(revenueStats.total)}</span>
                <span className="ml-1 text-xs">({totalBookings} booking; bukan total kas pada tanggal terpilih)</span>
              </div>
            )}
            {/* Breakdown */}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {revenueStats.lunas > 0 && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 border border-emerald-200 dark:border-emerald-800">
                  <CheckCircle2 size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                    {paidDateFrom || paidDateTo ? "Nilai Booking Lunas" : "Lunas"}
                  </span>
                  <span className="font-black text-emerald-800 dark:text-emerald-200">
                    {formatCurrency(revenueStats.lunas)}
                  </span>
                  <span className="text-emerald-500 dark:text-emerald-500">
                    ({revenueStats.lunasCount})
                  </span>
                </div>
              )}
              {revenueStats.companyBelumInvoice > 0 && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-100 dark:bg-blue-900/40 border border-blue-200 dark:border-blue-800">
                  <CreditCard size={12} className="text-blue-600 dark:text-blue-400 shrink-0" />
                  <span className="text-blue-700 dark:text-blue-300 font-medium">
                    Perusahaan Belum Invoice
                  </span>
                  <span className="font-black text-blue-800 dark:text-blue-200">
                    {formatCurrency(revenueStats.companyBelumInvoice)}
                  </span>
                  <span className="text-blue-500 dark:text-blue-500">
                    ({revenueStats.companyBelumInvoiceCount})
                  </span>
                </div>
              )}
              {revenueStats.menunggu > 0 && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-900/40 border border-amber-200 dark:border-amber-800">
                  <Clock size={12} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="text-amber-700 dark:text-amber-300 font-medium">
                    Menunggu Konfirmasi
                  </span>
                  <span className="font-black text-amber-800 dark:text-amber-200">
                    {formatCurrency(revenueStats.menunggu)}
                  </span>
                  <span className="text-amber-500 dark:text-amber-500">
                    ({revenueStats.menungguCount})
                  </span>
                </div>
              )}
              {revenueStats.belumBayar > 0 && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <CreditCard size={12} className="text-slate-500 dark:text-slate-400 shrink-0" />
                  <span className="text-slate-600 dark:text-slate-400 font-medium">
                    Belum Bayar
                  </span>
                  <span className="font-black text-slate-700 dark:text-slate-300">
                    {formatCurrency(revenueStats.belumBayar)}
                  </span>
                  <span className="text-slate-400">
                    ({revenueStats.belumBayarCount})
                  </span>
                </div>
              )}
            </div>
          </div>
          {paymentFilter !== "confirmed" && <p className="mt-3 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">Keterangan: <strong>Booking Lunas</strong> = nominal booking dalam kategori lunas; <strong>Perusahaan Belum Lunas</strong> = nilai booking perusahaan yang tagihannya belum berstatus lunas (termasuk belum/sudah ditagih); <strong>Menunggu Konfirmasi</strong> = bukti atau pembayaran menanti verifikasi; <strong>Menunggu Pembayaran</strong> = booking belum memiliki pelunasan terkonfirmasi. Angka dalam kurung adalah jumlah booking per kategori, bukan jumlah transaksi bank.</p>}
        </motion.div>
      )}

      <p className="text-xs text-slate-600 dark:text-slate-300">Rincian sesuai filter: <strong>{groupCount} group</strong> berisi <strong>{groupSessions} sesi anak</strong>, ditambah <strong>{individualSessions} sesi non-group</strong>. Angka sesi dihitung per booking, sedangkan tabel menggabungkan group menjadi satu baris ringkasan. Total sesi: <strong>{groupSessions+individualSessions}</strong>.</p>
            {/* WA Belum Terkirim Panel */}
      {!waUnnotifiedLoading && waUnnotified.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl border border-orange-200 dark:border-orange-800/60 bg-orange-50 dark:bg-orange-950/30 overflow-hidden"
        >
          {/* Header */}
          <button
            onClick={() => setWaAlertOpen((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-orange-100/60 dark:hover:bg-orange-900/20 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-orange-500 flex items-center justify-center shrink-0">
                <MessageSquare size={14} className="text-white" />
              </div>
              <div>
                <span className="font-bold text-sm text-orange-800 dark:text-orange-200">
                  WA Belum Terkirim
                </span>
                <span className="ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-orange-500 text-white">
                  {waUnnotified.length}
                </span>
              </div>
              <span className="text-xs text-orange-600 dark:text-orange-400 hidden sm:block">
                — Booking menunggu konfirmasi namun notifikasi WA ke admin belum terkirim
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={(e) => { e.stopPropagation(); refetchWaUnnotified(); }}
                className="p-1.5 rounded-lg text-orange-500 hover:bg-orange-100 dark:hover:bg-orange-900/40 transition-colors"
                title="Refresh"
              >
                <RefreshCw size={13} />
              </button>
              {waAlertOpen ? (
                <ChevronUp size={16} className="text-orange-500 shrink-0" />
              ) : (
                <ChevronDown size={16} className="text-orange-500 shrink-0" />
              )}
            </div>
          </button>

          {/* List */}
          <AnimatePresence>
            {waAlertOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="overflow-hidden"
              >
                <div className="divide-y divide-orange-100 dark:divide-orange-900/40 border-t border-orange-200 dark:border-orange-800/60">
                  {waUnnotified.map((b: any) => (
                    <div
                      key={b.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-orange-50/80 dark:hover:bg-orange-950/40"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="shrink-0 w-2 h-2 rounded-full bg-orange-400 animate-pulse" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black text-slate-800 dark:text-white">
                              {b.orderNumber}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              {b.customerName}
                            </span>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {b.facilityName}
                            </span>
                          </div>
                          <div className="text-xs text-slate-400 mt-0.5">
                            {b.bookingDate} · {b.startTime}–{b.endTime} ·{" "}
                            <span className="font-semibold text-slate-600 dark:text-slate-300">
                              Rp {Number(b.totalPrice).toLocaleString("id-ID")}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => setSelectedBooking(bookings.find((bk: any) => bk.id === b.id) ?? b)}
                          className="h-7 px-2.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors flex items-center gap-1"
                        >
                          <Eye size={11} />
                          Detail
                        </button>
                        <button
                          onClick={() => handleResendWa(b.id)}
                          disabled={sendingWaId === b.id}
                          className="h-7 px-3 text-xs font-bold rounded-lg bg-orange-500 hover:bg-orange-600 text-white flex items-center gap-1.5 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {sendingWaId === b.id ? (
                            <>
                              <RefreshCw size={11} className="animate-spin" />
                              Mengirim...
                            </>
                          ) : (
                            <>
                              <Send size={11} />
                              Kirim WA
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}

      {/* Table Card */}
      <motion.div
        id="bookings-table"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.12 }}
        className="rounded-2xl border border-slate-200/80 dark:border-slate-700/60 bg-white dark:bg-slate-900 shadow-sm"
      >
        {/* Filters — sticky saat scroll */}
        <div className="sticky top-0 z-20 rounded-t-2xl px-4 lg:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap gap-2.5 items-center">
          <div className="relative flex-1 min-w-44">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <Input
              className="pl-8 h-8 text-xs rounded-lg border-slate-200 dark:border-slate-700"
              placeholder="Cari nama, order, fasilitas..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-44 text-xs rounded-lg border-slate-200 dark:border-slate-700">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FILTER_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={settlementFilter} onValueChange={setSettlementFilter}>
            <SelectTrigger className="h-8 w-52 text-xs rounded-lg border-slate-200 dark:border-slate-700">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SETTLEMENT_FILTER_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={paymentFilter} onValueChange={setPaymentFilter}>
            <SelectTrigger aria-label="Filter Status Pembayaran" className="h-8 w-52 text-xs rounded-lg border-slate-200 dark:border-slate-700"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Semua Pembayaran</SelectItem>
              <SelectItem value="unpaid">Belum Dibayar</SelectItem>
              <SelectItem value="waiting_verification">Menunggu Verifikasi</SelectItem>
              <SelectItem value="partial">Dibayar Sebagian / DP</SelectItem>
              <SelectItem value="confirmed">Lunas (nominal terbayar mencukupi)</SelectItem>
              <SelectItem value="rejected">Ditolak</SelectItem>
              <SelectItem value="refunded">Dikembalikan</SelectItem>
              <SelectItem value="needs_review">Perlu Pemeriksaan</SelectItem>
            </SelectContent>
          </Select>
          <Select value={groupFilter} onValueChange={setGroupFilter}>
            <SelectTrigger className="h-8 w-36 text-xs rounded-lg border-slate-200 dark:border-slate-700" aria-label="Filter Group"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Semua Booking</SelectItem>
              <SelectItem value="group">Group</SelectItem>
              <SelectItem value="individual">Non-Group</SelectItem>
            </SelectContent>
          </Select>
          <Select value={facilityFilter} onValueChange={(value) => { setFacilityFilter(value); setPage(1); }}>
            <SelectTrigger className="h-8 w-44 text-xs rounded-lg border-slate-200 dark:border-slate-700" aria-label="Filter Fasilitas Aktif"><SelectValue placeholder="Semua Fasilitas" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Semua Fasilitas</SelectItem>
              {[...activeFacilities].sort((a, b) => a.name.localeCompare(b.name, "id")).map((facility) => (
                <SelectItem key={facility.id} value={String(facility.id)}>{facility.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={billingFilter} onValueChange={setBillingFilter}>
            <SelectTrigger className="h-8 w-40 text-xs rounded-lg border-slate-200 dark:border-slate-700" aria-label="Filter Status Tagihan"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Semua Tagihan</SelectItem>
              <SelectItem value="unbilled">Belum Ditagih</SelectItem>
              <SelectItem value="billed">Sudah Ditagih</SelectItem>
              <SelectItem value="paid">Lunas (Invoice)</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex items-center gap-1.5">
            <CalendarDays size={13} className="text-slate-400 shrink-0" />
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-8 px-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
            <span className="text-xs text-slate-400">—</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-8 px-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
            {(dateFrom || dateTo) && (
              <button
                onClick={() => { setDateFrom(""); setDateTo(""); }}
                className="w-5 h-5 flex items-center justify-center rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X size={11} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5" aria-label="Filter tanggal pembayaran">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">Tanggal Pembayaran</span>
            <input
              type="date"
              aria-label="Tanggal pembayaran dari"
              value={paidDateFrom}
              max={paidDateTo || undefined}
              onChange={(e) => setPaidDateFrom(e.target.value)}
              className="h-8 px-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
            <span className="text-xs text-slate-400">—</span>
            <input
              type="date"
              aria-label="Tanggal pembayaran sampai"
              value={paidDateTo}
              min={paidDateFrom || undefined}
              onChange={(e) => setPaidDateTo(e.target.value)}
              className="h-8 px-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
            {(paidDateFrom || paidDateTo) && (
              <button type="button" aria-label="Hapus filter tanggal pembayaran"
                onClick={() => { setPaidDateFrom(""); setPaidDateTo(""); }}
                className="w-5 h-5 flex items-center justify-center rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
                <X size={11} />
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-2 shrink-0">
            <span className="text-xs text-slate-400">
              {bookingsError
                ? "Data tidak tersedia"
                : `${totalRows} baris ringkasan · ${totalBookings} sesi booking`}
            </span>
            <Select
              value={String(pageSize)}
              onValueChange={(value) => setPageSize(Number(value) as 10 | 25 | 50)}
            >
              <SelectTrigger className="h-8 w-28 text-xs rounded-lg border-slate-200 dark:border-slate-700">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10" className="text-xs">10 / halaman</SelectItem>
                <SelectItem value="25" className="text-xs">25 / halaman</SelectItem>
                <SelectItem value="50" className="text-xs">50 / halaman</SelectItem>
                <SelectItem value="100" className="text-xs">100 / halaman</SelectItem>
                <SelectItem value="200" className="text-xs">200 / halaman</SelectItem>
                <SelectItem value="300" className="text-xs">300 / halaman</SelectItem>
              </SelectContent>
            </Select>
          </div>
           <div className="w-full flex items-center gap-3 text-[10px] text-slate-500 dark:text-slate-400 lg:w-auto lg:ml-2">
             <span className="inline-flex items-center gap-1">
               <span className="h-2 w-2 rounded-full bg-yellow-400 ring-1 ring-yellow-600/30" />
               Settled · Rekonsil Bank
             </span>
             <span className="inline-flex items-center gap-1">
               <span className="h-2 w-2 rounded-full bg-sky-400 ring-1 ring-sky-600/30" />
               Settled · Di luar Rekonsil
             </span>
           </div>
        </div>

        {/* Table */}
        {isLoading ? (
          <div className="p-5 space-y-3">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-14 rounded-xl" />
            ))}
          </div>
        ) : bookingsError ? (
          <div className="flex min-h-40 items-center justify-center px-5 text-sm text-slate-500">
            Perbaiki koneksi server lalu tekan &quot;Coba lagi&quot;.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800">
                  <th className="px-3 py-3 w-8">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300 dark:border-slate-600 accent-primary w-3.5 h-3.5 cursor-pointer"
                       checked={
                         displayRows.length > 0 &&
                         displayRows.every((row: any) => {
                           const displayKey = bookingDisplayGroupKey(row);
                           const groupRows = displayKey
                             ? (bookingsByDisplayGroupKey[displayKey] ?? [])
                             : [];
                           const ids = groupRows.length > 1
                             ? groupRows.map((groupRow: any) => groupRow.id)
                             : [row.id];
                           return ids.every((id: number) => selectedIds.has(id));
                         })
                       }
                      onChange={(e) => {
                         if (!e.target.checked) {
                           setSelectedIds(new Set());
                           return;
                         }
                         const ids = new Set<number>();
                         displayRows.forEach((row: any) => {
                           const displayKey = bookingDisplayGroupKey(row);
                           const groupRows = displayKey
                             ? (bookingsByDisplayGroupKey[displayKey] ?? [])
                             : [];
                           const rows = groupRows.length > 1 ? groupRows : [row];
                           rows.forEach((groupRow: any) => ids.add(groupRow.id));
                         });
                         setSelectedIds(ids);
                      }}
                    />
                  </th>
                  {["Order", "Customer", "Fasilitas", "Tanggal & Waktu", "Durasi", "Metode", "Tgl Bayar", "Total", "Pembayaran", "Status", ""].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 text-left text-xs font-semibold text-slate-400 uppercase tracking-wide whitespace-nowrap"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <AnimatePresence mode="popLayout">
                   {displayRows.map((b: any, i: number) => {
                    const displayGroupKey = bookingDisplayGroupKey(b);
                    const groupRows = displayGroupKey
                      ? (bookingsByDisplayGroupKey[displayGroupKey] ?? [])
                      : [];
                    const isCombinedGymGroup = Boolean(
                      b.combinedGymReceipt?.id &&
                      groupRows.length >= 2 &&
                      groupRows.length === Number(b.combinedGymReceipt.allocationCount) &&
                      groupRows.every((row: any) => row.source === "gym_membership_payment" &&
                        Number(row.combinedGymReceipt?.id) === Number(b.combinedGymReceipt.id)),
                    );
                    const isMultiSessionGroup = groupRows.length > 1;
                    const isCompanyInvoiceAggregate = Boolean(
                      isMultiSessionGroup &&
                      b.payerType === "company" &&
                      b.companyInvoiceId != null &&
                      groupRows.every(
                        (row: any) => Number(row.companyInvoiceId) === Number(b.companyInvoiceId),
                      ),
                    );
                    const groupPendingRows = groupRows.filter(
                      (row: any) => row.status === "waiting_confirmation" || row.status === "paid",
                    );
                    const isPendingVerificationBooking =
                      b.status === "waiting_confirmation" || b.status === "paid";
                    const groupVerificationRow = b.groupRef
                      ? groupVerificationRowByRef[b.groupRef]
                      : undefined;
                    const isGroupVerificationRow =
                      isMultiSessionGroup &&
                      groupPendingRows.length > 0 &&
                       Boolean(groupVerificationRow);
                     const isRowSelected = isMultiSessionGroup
                       ? groupRows.every((row: any) => selectedIds.has(row.id))
                       : selectedIds.has(b.id);
                     const groupTaxRows = groupRows.length > 0 ? groupRows : [b];
                     const groupFacilityNames = [
                       ...new Set(groupTaxRows.map((row: any) => row.facilityName).filter(Boolean)),
                     ];
                     const groupDates = groupTaxRows
                       .map((row: any) => row.bookingDate)
                       .filter(Boolean)
                       .sort();
                     const groupPaymentMethods = [
                       ...new Set(
                         groupTaxRows
                           .map(
                             (row: any) =>
                               row.companyInvoicePaymentMethod ??
                               row.membershipPayment?.paymentMethod ??
                               row.payment?.paymentMethod,
                           )
                           .filter(Boolean),
                       ),
                     ];
                     const groupStatus = isMultiSessionGroup ? getGroupStatus(groupRows) : b.status;
                    const groupPayments = b.groupRef && Array.isArray(b.groupPayments)
                      ? b.groupPayments
                      : isMultiSessionGroup
                        ? groupRows.flatMap((row: any) => [
                            ...(Array.isArray(row.payments) ? row.payments : []),
                            row.membershipPayment,
                            row.payment,
                          ]).filter(Boolean)
                        : [];
                    // A group payment is duplicated onto each session for legacy compatibility.
                    // The admin correction is written to the canonical/representative booking payment,
                    // so the group row must prefer that payment instead of picking the latest timestamp
                    // from a sibling session (which can preserve an old paidAt value).
                    const bookingPaymentsNewestFirst = [
                      b.payment,
                      ...(Array.isArray(b.payments) ? b.payments : []),
                    ]
                      .filter(Boolean)
                      .filter(
                        (payment: any, index: number, rows: any[]) =>
                          rows.findIndex((candidate: any) => candidate.id === payment.id) === index,
                      )
                      .sort((a: any, b: any) => Number(b.id ?? 0) - Number(a.id ?? 0));
                    const representativePayment =
                      b.membershipPayment ??
                      bookingPaymentsNewestFirst.find(
                        (payment: any) =>
                          payment.status === "pending" || payment.status === "confirmed",
                      ) ??
                      bookingPaymentsNewestFirst[0] ??
                      null;
                    const groupPayment = representativePayment ?? groupPayments[0] ?? null;
                    const listPayment = isMultiSessionGroup
                      ? groupPayment
                      : (b.membershipPayment ?? b.payment);
                    const listPaymentDate =
                      listPayment?.paidAt ??
                      listPayment?.confirmedAt ??
                      listPayment?.submittedAt ??
                      b.paidAt ??
                      listPayment?.updatedAt ??
                      listPayment?.createdAt;
                    const paymentHistoryForTable = (isMultiSessionGroup
                      ? groupPayments
                      : (Array.isArray(b.payments) ? b.payments : []))
                      .filter((p: any) => p?.id != null && p.status === "confirmed")
                      .filter((p: any, idx: number, arr: any[]) =>
                        arr.findIndex((row: any) => row.id === p.id) === idx)
                      .sort((a: any, b: any) =>
                        new Date(a.paidAt ?? a.confirmedAt ?? 0).getTime() -
                        new Date(b.paidAt ?? b.confirmedAt ?? 0).getTime());
                    const paymentHistoryInPeriod = paymentHistoryForTable.filter((payment: any) => {
                      if (!paidDateFrom && !paidDateTo) return true;
                      const timestamp = payment.paidAt ?? payment.confirmedAt;
                      if (!timestamp) return false;
                      const date = new Date(timestamp);
                      if (Number.isNaN(date.getTime())) return false;
                      const paymentDay = new Intl.DateTimeFormat("sv-SE", {
                        timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
                      }).format(date);
                      return (!paidDateFrom || paymentDay >= paidDateFrom) &&
                        (!paidDateTo || paymentDay <= paidDateTo);
                    });
                    const isMembershipPayment = Boolean(b.membershipPayment);
                    const isBankReconciled = Boolean(
                      listPayment?.isBankReconciled ||
                      (Array.isArray(b.payments) && b.payments.some((payment: any) => payment.isBankReconciled)),
                    );
                    const isSettledOutsideBankReconciliation = Boolean(
                      listPayment?.isSettledOutsideBankReconciliation ||
                      (Array.isArray(b.payments) &&
                        b.payments.some((payment: any) => payment.isSettledOutsideBankReconciliation)),
                    );
                     const bookingTax = getBookingInvoiceTax(b);
                      const isPaidCompanyInvoice =
                        b.payerType === "company" &&
                        b.billingStatus === "paid" &&
                        b.companyInvoicePaymentConfirmed === true &&
                        Number(b.companyInvoiceTotal ?? 0) > 0;
                      const companyInvoiceNetTotal = Number(
                        b.companyInvoiceNetAmount ?? b.companyInvoiceTotal ?? 0,
                      );
                      // For one corporate invoice, show the single cash amount
                      // expected in bank reconciliation across all facilities.
                      const sessionDisplayTotal =
                        isCompanyInvoiceAggregate && companyInvoiceNetTotal > 0
                          ? companyInvoiceNetTotal
                          : bookingTax.netAmount;
                      const companyInvoiceDisplayTotal = isPaidCompanyInvoice
                        ? companyInvoiceNetTotal
                        : 0;
                     const groupTaxSummary = isMultiSessionGroup ? getGroupInvoiceTax(groupRows) : null;
                    // Use the full group payment set supplied by the API. It includes payments
                    // whose representative booking is outside the current date filter.
                    const paymentCandidatesForTruth = b.groupRef && Array.isArray(b.groupPayments)
                      ? b.groupPayments.map((payment: any) => ({ payment, kind: "sport" as const }))
                      : (isMultiSessionGroup
                          ? groupRows.flatMap((row: any) => [
                              ...(Array.isArray(row.payments) ? row.payments : []),
                              row.payment,
                            ].filter(Boolean).map((payment: any) => ({ payment, kind: "sport" as const })))
                          : [
                              ...(Array.isArray(b.payments) ? b.payments : []),
                              b.payment,
                            ].filter(Boolean).map((payment: any) => ({ payment, kind: "sport" as const })));
                    const membershipPaymentCandidates = (isMultiSessionGroup ? groupRows : [b])
                      .map((row: any) => row.membershipPayment)
                      .filter(Boolean)
                      .map((payment: any) => ({ payment, kind: "membership" as const }));
                    const uniquePaymentRepresentations = new Map<string, any>();
                    for (const candidate of [...paymentCandidatesForTruth, ...membershipPaymentCandidates]) {
                      const payment = candidate.payment;
                      if (payment?.id == null) continue;
                      const sourceMembershipPaymentId =
                        payment.sourceMembershipPaymentId ?? payment.source_membership_payment_id;
                      const identity = candidate.kind === "membership"
                        ? `membership:${payment.id}`
                        : sourceMembershipPaymentId != null
                          ? `membership:${sourceMembershipPaymentId}`
                          : `sport:${payment.id}`;
                      const existing = uniquePaymentRepresentations.get(identity);
                      // Keep the sport-payment mirror when available because it carries
                      // settlement and bank-reconciliation enrichment for the source payment.
                      if (!existing || (candidate.kind === "sport" && sourceMembershipPaymentId != null)) {
                        uniquePaymentRepresentations.set(identity, payment);
                      }
                    }
                    const uniquePaymentRowsForTruth = [...uniquePaymentRepresentations.values()];
                    const tableHasPendingProofForVerification =
                      !isMultiSessionGroup &&
                      b.status === "pending_payment" &&
                      uniquePaymentRowsForTruth.some((payment: any) =>
                        payment?.status === "pending" && Boolean(payment?.proofUrl),
                      );
                    const effectiveTableStatus = tableHasPendingProofForVerification
                      ? "waiting_confirmation"
                      : groupStatus;
                    const uniqueConfirmedPayments = uniquePaymentRowsForTruth
                      .filter((payment: any) => payment.status === "confirmed");
                    // Corporate bookings are settled once at invoice level.
                    // Never derive paid cash for the collapsed invoice row by summing
                    // per-booking synthetic payment mirrors, which may be missing
                    // from an older API response or duplicated across five sessions.
                    const hasCompanyInvoice = b.payerType === "company" && b.companyInvoiceId != null;
                    const verifiedCompanyInvoice = hasCompanyInvoice && b.companyInvoicePaymentConfirmed === true;
                    const paymentRecordedAmount = hasCompanyInvoice
                      ? (verifiedCompanyInvoice ? Math.max(0, Number(b.companyInvoicePaidAmount ?? 0)) : 0)
                      : uniqueConfirmedPayments.reduce(
                          (sum: number, payment: any) => sum + Math.max(0, Number(payment.amount ?? 0)),
                          0,
                        );
                    const paymentDueAmount = hasCompanyInvoice && companyInvoiceNetTotal > 0
                      ? companyInvoiceNetTotal
                      : b.groupRef && Number(b.groupTotalPayment ?? 0) > 0
                        ? Number(b.groupTotalPayment)
                        : isMultiSessionGroup
                          ? Number(groupTaxSummary?.grandTotal ??
                              groupRows.reduce((sum: number, row: any) =>
                                sum + Number(row.grandTotal ?? row.totalPrice ?? 0), 0))
                          : Number(b.grandTotal ?? b.totalPrice ?? 0);
                    const paymentRemainingAmount = Math.max(0, paymentDueAmount - paymentRecordedAmount);
                    const paymentIsFullyCovered = paymentDueAmount > 0 &&
                      paymentRecordedAmount >= paymentDueAmount - 0.005;
                    const paymentSettlementLabel = hasCompanyInvoice
                      ? null // Invoice cash is linked to the bank reconciliation independently.
                      : uniqueConfirmedPayments.length === 0
                        ? null
                      : uniqueConfirmedPayments.every((payment: any) => payment.isBankReconciled)
                        ? "Rekonsiliasi bank cocok"
                        : uniqueConfirmedPayments.every((payment: any) => payment.isSettledOutsideBankReconciliation)
                          ? "Settled di luar rekonsiliasi bank"
                          : "Settlement bank belum terverifikasi";
                     const groupDisplayTotal = isMultiSessionGroup
                        ? isCompanyInvoiceAggregate && companyInvoiceNetTotal > 0
                          ? companyInvoiceNetTotal
                          : (groupTaxSummary?.netAmount ?? 0)
                        : sessionDisplayTotal;
                      // A collapsed group row represents all sessions. Never
                      // show the first session's net as the main total.
                      const bookingDisplayTotal = isMultiSessionGroup
                        ? groupDisplayTotal
                        : sessionDisplayTotal;
                      const groupSummaryTotal = isMultiSessionGroup
                        ? groupDisplayTotal
                        : isPaidCompanyInvoice
                          ? companyInvoiceDisplayTotal
                          : bookingDisplayTotal;
                      const isGroupTotalRow =
                        isMultiSessionGroup && groupRows[0]?.id === b.id;
                      // Display only; canonical confirmed receipts avoid repeating a group payment per session.
                      const qrisMdrSummary = !hasCompanyInvoice
                        ? bookingTableQrisMdr(uniqueConfirmedPayments, bookingDisplayTotal)
                        : null;

                    return (
                    <motion.tr
                      key={b.id}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ delay: i * 0.03, duration: 0.2 }}
                      className={`border-b border-slate-50 dark:border-slate-800/50 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors group ${isRowSelected ? "bg-primary/5 dark:bg-primary/10" : ""}`}
                    >
                      <td className="px-3 py-3">
                        <input
                          type="checkbox"
                          className="rounded border-slate-300 dark:border-slate-600 accent-primary w-3.5 h-3.5 cursor-pointer"
                           checked={isRowSelected}
                           onChange={() => toggleRowSelection(b, groupRows)}
                        />
                      </td>
                        <td className="px-4 py-3">
                          <div className="flex min-w-[112px] flex-col items-start gap-1">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-xs font-bold ${
                                isBankReconciled
                                  ? "bg-yellow-100 text-yellow-800 ring-1 ring-inset ring-yellow-300 dark:bg-yellow-900/40 dark:text-yellow-200 dark:ring-yellow-700"
                                  : "text-slate-600 dark:text-slate-400"
                              }`}
                            >
                               {isCompanyInvoiceAggregate
                                 ? (b.companyInvoiceNumber ?? `INV-${b.companyInvoiceId}`)
                                 : isMultiSessionGroup
                                   ? (isCombinedGymGroup ? `GYM-GAB-${b.combinedGymReceipt.id}` : b.groupRef)
                                   : b.orderNumber}
                            </span>
                            {(isBankReconciled || isSettledOutsideBankReconciliation) && (
                              <div className="flex flex-wrap gap-1">
                                {isBankReconciled && (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-yellow-300 bg-yellow-50 px-1.5 py-0.5 text-[9px] font-bold text-yellow-800 dark:border-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-200"
                                    title="Payment settled dan matched dengan mutasi bank melalui rekonsiliasi"
                                  >
                                    <CheckCircle2 size={10} />
                                    Rekonsil
                                  </span>
                                )}
                                {isSettledOutsideBankReconciliation && (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[9px] font-bold text-sky-800 dark:border-sky-700 dark:bg-sky-900/30 dark:text-sky-200"
                                    title="Payment settled tetapi tidak memiliki match rekonsiliasi bank final"
                                  >
                                    <Banknote size={10} />
                                    Non-rekon
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-400 to-indigo-500 flex items-center justify-center text-white text-xs font-bold shrink-0">
                            {b.customerName?.charAt(0)?.toUpperCase()}
                          </div>
                          <div>
                           <div className="font-semibold text-slate-800 dark:text-slate-200 text-xs leading-tight">
                              {b.payerType === "company" && (b as any).companyName
                                ? (b as any).companyName
                                : b.customerName}
                            </div>
                            {b.payerType === "company" && (b as any).companyName && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                                a/n {b.customerName}
                              </div>
                            )}
                            {getVisCardHolder(b.notes) && (
                              <div className="mt-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 leading-tight">
                                Pemakai kartu: {getVisCardHolder(b.notes)?.name}
                              </div>
                            )}
                            <div className="text-[11px] text-slate-400">{b.customerPhone}</div>
                            {b.customerType === "angkasa_pura" && (
                              <div className="mt-0.5 flex items-center gap-1">
                                <Badge className="bg-primary/10 text-primary border-primary/20 text-[9px] px-1 py-0 gap-0.5 font-semibold">
                                  <Plane size={9} /> AP
                                </Badge>
                                {b.verificationStatus === "verified" && <span className="text-[9px] text-green-600 font-semibold">✓ Terverifikasi</span>}
                                {b.verificationStatus === "pending" && <span className="text-[9px] text-amber-600 font-semibold">Menunggu</span>}
                                {b.verificationStatus === "rejected" && <span className="text-[9px] text-red-500 font-semibold">Ditolak</span>}
                              </div>
                            )}
                            {(b as any).bookingType === "event" && (
                              <div className="mt-0.5 flex items-center gap-1">
                                <Badge className="bg-purple-100 text-purple-700 border-purple-200 text-[9px] px-1 py-0 gap-0.5 font-semibold">
                                  <PartyPopper size={9} /> Event
                                </Badge>
                              </div>
                            )}
                            {b.payerType === "company" && (
                              <div className="mt-0.5 flex items-center gap-1 flex-wrap">
                                <Badge className="bg-orange-100 text-orange-700 border-orange-200 text-[9px] px-1 py-0 gap-0.5 font-semibold">
                                  <Building2 size={9} /> Perusahaan
                                </Badge>
                                {b.billingStatus === "unbilled" && <span className="text-[9px] text-amber-600 font-semibold">Belum Ditagih</span>}
                                {b.billingStatus === "billed" && <span className="text-[9px] text-blue-600 font-semibold">Sudah Ditagih</span>}
                                {b.billingStatus === "paid" && (b.companyInvoicePaymentConfirmed
                                  ? <span className="text-[9px] text-green-600 font-semibold">✓ Lunas</span>
                                  : <span className="text-[9px] text-amber-700 font-semibold">Perlu verifikasi invoice</span>)}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                           {isMultiSessionGroup
                             ? groupFacilityNames.join(", ") || "Beberapa fasilitas"
                             : b.facilityName}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                           {isMultiSessionGroup && groupDates.length > 1
                             ? `${groupDates[0]} – ${groupDates[groupDates.length - 1]}`
                             : b.bookingDate}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {isMultiSessionGroup
                            ? (isCombinedGymGroup ? `${groupRows.length} member Gym` : `${groupRows.length} sesi recurring`)
                            : `${b.startTime?.slice(0, 5)} – ${b.endTime?.slice(0, 5)}`}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                          {isCombinedGymGroup ? "Membership" : isMultiSessionGroup
                            ? `${groupRows.reduce((sum: number, row: any) => sum + Number(row.durationHours ?? 0), 0)} jam total`
                            : `${b.durationHours} jam`}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {paymentHistoryForTable.length > 1 ? (
                          <div className="flex flex-col gap-1.5 text-xs">
                            {paymentHistoryInPeriod.map((payment: any) => (
                              <div key={payment.id} className="whitespace-nowrap text-slate-700 dark:text-slate-300">
                                <span className="font-semibold">{payment.paymentMethod ?? "—"}</span>
                                <span className="ml-1 text-[10px] text-slate-400">#{payment.id}</span>
                              </div>
                            ))}
                          </div>
                        ) : isMultiSessionGroup ? (
                          <span className="text-xs font-medium text-violet-600 dark:text-violet-300">
                            {groupPaymentMethods.length === 0
                              ? (b.payerType === "company" ? "Menunggu Pembayaran Invoice" : "Belum Ada Pembayaran")
                              : groupPaymentMethods.length === 1 ? groupPaymentMethods[0] : "Campuran"}
                          </span>
                        ) : (
                          <PaymentMethodSelect
                            payment={listPayment}
                           options={paymentMethodOptions}
                           onChange={(paymentId, paymentMethod) =>
                              !isMembershipPayment &&
                              updatePaymentMetadataMutation.mutate({
                                id: paymentId,
                                data: { paymentMethod },
                              })
                           }
                           disabled={updatePaymentMetadataMutation.isPending}
                             lockedReason={
                               isMembershipPayment
                                 ? "Metode pembayaran dikelola dari data membership"
                                 : listPayment?.isCompanyInvoicePayment
                                   ? "Metode pembayaran dikelola dari pelunasan invoice perusahaan"
                                   : undefined
                             }
                         />
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {paymentHistoryForTable.length > 1 ? (
                          <div className="flex flex-col gap-1.5">
                            {paymentHistoryInPeriod.map((payment: any) => {
                              const when = payment.paidAt ?? payment.confirmedAt;
                              return (
                                <div key={payment.id} className="whitespace-nowrap">
                                  <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                                    {when ? new Date(when).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric" }) : "—"}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {formatCurrency(Number(payment.amount ?? 0))}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : listPaymentDate ? (
                          <div>
                            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              {new Date(listPaymentDate).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric" })}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {new Date(listPaymentDate).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" })}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-300 dark:text-slate-600">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="space-y-0.5">
                          {/* Nominal utama selalu nominal sesi ini. Total group ditampilkan sekali di bawah. */}
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                             {formatCurrency(bookingDisplayTotal)}
                          </span>
                           {qrisMdrSummary && (
                             <div className="mt-1 space-y-0.5 border-t border-slate-100 pt-1 dark:border-slate-700" data-testid="booking-qris-mdr-breakdown">
                               <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                 MDR QRIS ({qrisMdrSummary.rule}){qrisMdrSummary.estimated ? " seharusnya" : ""}: -{formatCurrency(qrisMdrSummary.fee)}
                               </div>
                               <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                                 {qrisMdrSummary.estimated ? "Estimasi setelah MDR" : "Total setelah MDR"}: {formatCurrency(qrisMdrSummary.net)}
                               </div>
                               {(qrisMdrSummary.mismatch || qrisMdrSummary.estimated) && (
                                 <div className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                                   {qrisMdrSummary.mismatch
                                     ? `Perlu rekonsiliasi MDR: tercatat ${formatCurrency(qrisMdrSummary.recordedMdr ?? 0)}; bank belum terverifikasi`
                                     : "MDR belum tercatat — estimasi, bukan settlement bank"}
                                 </div>
                               )}
                             </div>
                           )}
                          {isGroupTotalRow && groupTaxSummary && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              Bruto: {formatCurrency(groupTaxSummary.grandTotal)}
                            </div>
                          )}
                          {isMultiSessionGroup && (
                            <div className="flex flex-col gap-0.5 mt-0.5">
                              <div className="flex items-center gap-1 flex-wrap">
                                <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-violet-600 text-white dark:bg-violet-500">
                                  {isCombinedGymGroup ? "Membership Gabungan" : isCompanyInvoiceAggregate ? "Tagihan Perusahaan" : "Group Booking"}
                                </span>
                                <span className="text-[10px] text-violet-500 dark:text-violet-400 font-semibold">
                                  {groupRows.length} Booking
                                </span>
                              </div>
                              <div className="flex items-center gap-1 flex-wrap">
                                <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-700">
                                  <Link2 size={9} />{" "}
                                  {isCompanyInvoiceAggregate
                                    ? (b.companyInvoiceNumber ?? `INV-${b.companyInvoiceId}`)
                                    : isCombinedGymGroup ? `GYM-GAB-${b.combinedGymReceipt.id}` : b.groupRef}
                                </span>
                                {isGroupTotalRow && (
                                  <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-400">
                                    {isCompanyInvoiceAggregate ? "total invoice" : "total group"}:{" "}
                                    {formatCurrency(groupSummaryTotal)}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="min-w-[175px] space-y-1">
                          {paymentIsFullyCovered ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 size={11} /> Lunas
                            </span>
                          ) : paymentRecordedAmount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-700">
                              <AlertCircle size={11} /> Dibayar sebagian
                            </span>
                          ) : !hasCompanyInvoice && uniquePaymentRowsForTruth.some((payment: any) => payment?.status === "pending") ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700">
                              <Clock size={11} /> Menunggu verifikasi
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-600">
                              <AlertCircle size={11} /> {b.payerType === "company" && b.companyInvoicePaymentProofUrl
                                ? "Bukti transfer ada · belum terverifikasi"
                                : "Belum ada pembayaran sah"}
                            </span>
                          )}
                          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            Terbayar: {formatCurrency(paymentRecordedAmount)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Tagihan: {formatCurrency(paymentDueAmount)}
                          </div>
                          {paymentRemainingAmount > 0.005 && paymentRecordedAmount > 0 && (
                            <div className="text-[10px] font-semibold text-amber-700">
                              Sisa: {formatCurrency(paymentRemainingAmount)}
                            </div>
                          )}
                          {paymentDueAmount > 0 && paymentRecordedAmount > paymentDueAmount + 0.005 && (
                            <div className="text-[10px] font-semibold text-red-600">
                              Kelebihan: {formatCurrency(paymentRecordedAmount - paymentDueAmount)}
                            </div>
                          )}
                          {paymentSettlementLabel && (
                            <div className="text-[10px] text-slate-500">
                              Bank: {paymentSettlementLabel}
                            </div>
                          )}
                          {(b.status === "confirmed" || b.status === "completed") && !paymentIsFullyCovered && (
                            <div className="text-[10px] text-amber-700">
                              Booking disetujui; belum lunas
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-2">
                          <div>
                            {isCombinedGymGroup ? (
                              <span className="text-xs font-semibold text-slate-500">Status per member di Detail Grup</span>
                            ) : isMultiSessionGroup ? (
                              groupStatus ? (
                                <InlineStatusSelect
                                  bookingId={(groupVerificationRow ?? b).id}
                                  status={effectiveTableStatus}
                                  onUpdate={(_id, status) => {
                                    if (status === "cancelled") {
                                      // The API detects groupRef and cancels every sibling
                                      // atomically; do not issue one request per session.
                                      openTableCancellation((groupVerificationRow ?? b).id, groupRows.length, true);
                                      return;
                                    }
                                    groupRows.forEach((row: any) => {
                                      if (row.status !== status) {
                                        updateBookingMutation.mutate({ id: row.id, data: { status: status as any } });
                                      }
                                    });
                                  }}
                                  isUpdating={updateBookingMutation.isPending}
                                />
                              ) : (
                                <span className="text-xs font-semibold text-slate-500">Status booking campuran</span>
                              )
                            ) : b.source === "gym_public_guest" && tableHasPendingProofForVerification ? (
                              <span
                                className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-300"
                                title="Bukti pembayaran sudah diterima. Verifikasi pembayaran dan alokasi kartu hanya dilakukan dari Detail Booking."
                              >
                                <CreditCard size={11} />
                                Menunggu Verifikasi
                              </span>
                            ) : (
                              <InlineStatusSelect
                                bookingId={b.id}
                                status={effectiveTableStatus}
                                onUpdate={(id, status) => {
                                  if (status === "cancelled") {
                                    openTableCancellation(id, 1, false);
                                    return;
                                  }
                                  updateBookingMutation.mutate({ id, data: { status: status as any } });
                                }}
                                isUpdating={updateBookingMutation.isPending && updateBookingMutation.variables?.id === b.id}
                              />
                            )}
                          </div>
                          {isCombinedGymGroup ? (
                            <span className="text-[11px] text-slate-500">Kelola per member melalui Detail Grup</span>
                          ) : isMultiSessionGroup && groupPendingRows.length > 0 ? (
                            isGroupVerificationRow ? (
                              <button
                                onClick={() => setSelectedBooking(groupVerificationRow ?? b)}
                                className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-800 dark:hover:bg-amber-900/40 transition-colors"
                                title="Verifikasi satu kali untuk seluruh sesi dalam grup"
                              >
                                <CreditCard size={11} />
                                Verifikasi Grup
                                <span className="text-[10px] opacity-70">({groupRows.length} sesi)</span>
                              </button>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-900/20 dark:text-violet-300 dark:border-violet-800"
                                title="Sesi ini ikut terverifikasi saat pembayaran grup dikonfirmasi"
                              >
                                <Users size={11} />
                                Ikut Grup
                              </span>
                            )
                          ) : (b.status === "confirmed" || b.status === "completed" || b.checkedInAt) ? (
                            <InlineCheckInSelect
                              booking={b}
                              onCheckIn={(id) => checkInMutation.mutate({ id })}
                              onComplete={(id) => {
                                if (!b.checkedInAt) {
                                  if (b.source === "gym_public_guest" &&
                                      b.bookingDate >= "2026-11-13" &&
                                      isTimeReached(b.bookingDate, b.endTime)) {
                                    // Existing completion service verifies payment and grant.
                                    // No attendance is invented; backend audits administrative close.
                                    updateBookingMutation.mutate({ id, data: { status: "completed" } });
                                    return;
                                  }
                                  setCompletionWithoutCheckin({
                                    id, orderNumber: b.orderNumber ?? String(id),
                                    customerName: b.customerName ?? "Pelanggan",
                                  });
                                  setCompletionWithoutCheckinReason("");
                                } else {
                                  updateBookingMutation.mutate({ id, data: { status: "completed" } });
                                }
                              }}
                              isCheckingIn={checkInMutation.isPending && checkInMutation.variables?.id === b.id}
                              isCompleting={updateBookingMutation.isPending && updateBookingMutation.variables?.id === b.id}
                            />
                          ) : tableHasPendingProofForVerification ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400">
                              <CreditCard size={11} /> Verifikasi
                            </span>
                          ) : b.status === "pending_payment" ? (
                            b.isDpPaid ? (
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-900/20 dark:text-violet-400 dark:border-violet-800">
                                <CreditCard size={11} /> Sisa DP
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400">
                                <Clock size={11} /> Menunggu Bayar
                              </span>
                            )
                          ) : b.status === "waiting_confirmation" || b.status === "paid" ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400">
                              <CreditCard size={11} /> Verifikasi
                            </span>
                          ) : b.status === "cancelled" ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400">
                              <XCircle size={11} /> Dibatalkan
                            </span>
                          ) : b.status === "refunded" ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-purple-50 text-purple-700 dark:bg-purple-900/20 dark:text-purple-400">
                              <RotateCcw size={11} /> Refund
                            </span>
                          ) : (
                            <span className="text-xs text-slate-300 dark:text-slate-600">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                           <motion.button
                            whileHover={{ scale: 1.04 }}
                            whileTap={{ scale: 0.96 }}
                             onClick={() => {
                               if (isMultiSessionGroup) {
                                 setSelectedGroupRef(isCombinedGymGroup ? `GYM-GAB-${b.combinedGymReceipt.id}` : b.groupRef);
                               } else {
                                 setSelectedBooking(b);
                               }
                             }}
                             className={`flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ${Number(b.facilityId) === 6 && b.source === "admin" ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
                          >
                            <Eye size={12} />
                             {isMultiSessionGroup ? "Detail Grup" : "Detail"}
                          </motion.button>
                           {!isMultiSessionGroup && (b.status === "confirmed" || b.status === "paid") && (
                            <motion.button
                              whileHover={{ scale: 1.04 }}
                              whileTap={{ scale: 0.96 }}
                              onClick={() => { setExtendBooking(b); setExtendHours("1"); }}
                              className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-orange-600 border border-orange-300 hover:bg-orange-50 transition-colors whitespace-nowrap"
                            >
                              <Clock size={12} />
                              +Waktu
                            </motion.button>
                          )}
                          {b.customerType === "angkasa_pura" && b.verificationStatus !== "verified" && (
                            <motion.button
                              whileHover={{ scale: 1.04 }}
                              whileTap={{ scale: 0.96 }}
                              onClick={() => setVerifyBooking(b)}
                              className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-primary border border-primary/30 hover:bg-primary/10 transition-colors whitespace-nowrap"
                            >
                              <ShieldCheck size={12} />
                              {b.verificationStatus === "rejected" ? "Verifikasi Ulang" : "Verifikasi ID"}
                            </motion.button>
                          )}
                          {b.customerType === "angkasa_pura"
                            && b.verificationStatus !== "verified"
                            && !["cancelled", "expired", "refunded"].includes(b.status)
                            && (
                              <motion.button
                                whileHover={{ scale: 1.04 }}
                                whileTap={{ scale: 0.96 }}
                                onClick={() => void handleFixDiscount(b)}
                                disabled={fixDiscountId === b.id}
                                className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-emerald-600 border border-emerald-300 hover:bg-emerald-50 transition-colors whitespace-nowrap disabled:opacity-50"
                              >
                                {fixDiscountId === b.id ? (
                                  <span className="w-3 h-3 border border-emerald-400 border-t-transparent rounded-full animate-spin" />
                                ) : (
                                  <CheckCircle2 size={12} />
                                )}
                                {fixDiscountId === b.id ? "Memproses..." : "Fix Diskon"}
                              </motion.button>
                            )}
                          {b.groupRef && (
                            <>
                              <motion.button
                                whileHover={{ scale: 1.04 }}
                                whileTap={{ scale: 0.96 }}
                                title={`Invoice Grup ${b.groupRef}`}
                                className="flex items-center gap-1 h-7 px-2 rounded-lg text-xs font-semibold text-violet-700 border border-violet-400 bg-violet-50 hover:bg-violet-100 dark:border-violet-600 dark:bg-violet-900/30 dark:hover:bg-violet-900/50 transition-colors opacity-0 group-hover:opacity-100 whitespace-nowrap"
                                onClick={() => {
                                  // Keep popup creation in the click event (popup blockers). Do not
                                  // document.write() a fetched document into about:blank: browsers
                                  // can leave the tab white when its document changes asynchronously.
                                  const win = window.open("about:blank", "_blank");
                                  if (!win) {
                                    toast({ title: "Invoice grup tidak terbuka", description: "Izinkan pop-up untuk situs Sport Center, lalu coba lagi.", variant: "destructive" });
                                    return;
                                  }
                                  win.document.title = "Memuat invoice grup";
                                  win.document.body.style.cssText = "font:16px system-ui,sans-serif;padding:36px;color:#334155";
                                  win.document.body.textContent = "Sedang memuat invoice grup...";
                                  void (async () => {
                                    try {
                                      const token = getToken();
                                      if (!token) throw new Error("Sesi Admin tidak tersedia. Silakan login ulang.");
                                      const response = await fetch(`/api/invoices/group/${encodeURIComponent(b.groupRef)}/html`, {
                                        headers: { Authorization: `Bearer ${token}` },
                                        cache: "no-store",
                                      });
                                      if (!response.ok) {
                                        throw new Error(response.status === 401 || response.status === 403
                                          ? "Sesi Admin tidak memiliki akses invoice. Silakan login ulang."
                                          : response.status === 404
                                            ? "Data invoice grup tidak ditemukan."
                                            : `Server invoice gagal (HTTP ${response.status}).`);
                                      }
                                      const html = await response.text();
                                      if (!html.toLowerCase().includes("<html") || !html.includes("Invoice")) {
                                        throw new Error("Respons invoice bukan dokumen HTML yang valid.");
                                      }
                                      const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
                                      if (win.closed) {
                                        URL.revokeObjectURL(url);
                                        return;
                                      }
                                      try { win.opener = null; } catch { /* tab can be closed independently */ }
                                      win.location.replace(url);
                                    } catch (error) {
                                      const message = error instanceof Error ? error.message : "Gagal memuat invoice grup.";
                                      if (!win.closed) {
                                        try {
                                          win.document.title = "Invoice grup gagal dibuka";
                                          win.document.body.style.cssText = "font:16px system-ui,sans-serif;padding:36px;color:#b91c1c";
                                          win.document.body.textContent = message;
                                        } catch { /* popup may have been navigated away */ }
                                      }
                                      toast({ title: "Invoice grup gagal dibuka", description: message, variant: "destructive" });
                                    }
                                  })();
                                }}
                              >
                                <FileText size={12} />
                                Inv. Grup
                              </motion.button>
                              {b.customerType === "angkasa_pura" && (
                                <motion.button
                                  whileHover={{ scale: 1.04 }}
                                  whileTap={{ scale: 0.96 }}
                                  onClick={() => reapplyGroupDiscount(b.groupRef!)}
                                  disabled={reapplyingRef === b.groupRef}
                                  title="Terapkan ulang diskon AP ke semua sesi grup"
                                  className="flex items-center gap-1 h-7 px-2 rounded-lg text-xs font-semibold text-emerald-700 border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-900/20 dark:hover:bg-emerald-900/40 transition-colors opacity-0 group-hover:opacity-100 whitespace-nowrap disabled:opacity-50"
                                >
                                  {reapplyingRef === b.groupRef ? (
                                    <span className="w-3 h-3 border border-emerald-500 border-t-transparent rounded-full animate-spin" />
                                  ) : (
                                    <ShieldCheck size={12} />
                                  )}
                                  Fix Diskon
                                </motion.button>
                              )}
                              <motion.button
                                whileHover={{ scale: 1.04 }}
                                whileTap={{ scale: 0.96 }}
                                onClick={() => dissolveGroup(b.groupRef!)}
                                disabled={dissolvingRef === b.groupRef}
                                title="Bubarkan grup bayar"
                                className="flex items-center gap-1 h-7 px-2 rounded-lg text-xs font-semibold text-violet-600 border border-violet-300 hover:bg-violet-50 dark:border-violet-700 dark:hover:bg-violet-900/20 transition-colors opacity-0 group-hover:opacity-100 whitespace-nowrap disabled:opacity-50"
                              >
                                {dissolvingRef === b.groupRef ? (
                                  <span className="w-3 h-3 border border-violet-400 border-t-transparent rounded-full animate-spin" />
                                ) : (
                                  <Unlink size={12} />
                                )}
                                Pisah
                              </motion.button>
                            </>
                          )}
                           {!isMultiSessionGroup && (deleteConfirmId === b.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => { handleDelete(b.id); setDeleteConfirmId(null); }}
                                disabled={deletingId === b.id}
                                className="h-7 px-2 rounded-lg text-[11px] font-bold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                              >
                                Hapus?
                              </button>
                              <button
                                onClick={() => setDeleteConfirmId(null)}
                                className="h-7 px-1.5 rounded-lg text-[11px] border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                              >
                                <X size={10} />
                              </button>
                            </div>
                          ) : (
                            <motion.button
                              whileHover={{ scale: 1.04 }}
                              whileTap={{ scale: 0.96 }}
                              onClick={() => setDeleteConfirmId(b.id)}
                              title="Hapus booking"
                              disabled={deletingId === b.id}
                              className="flex items-center justify-center h-7 w-7 rounded-lg border border-red-200 dark:border-red-900/50 text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-50 opacity-0 group-hover:opacity-100"
                            >
                              {deletingId === b.id ? (
                                <span className="w-3 h-3 border border-red-400 border-t-transparent rounded-full animate-spin" />
                              ) : (
                                <Trash2 size={12} />
                               )}
                             </motion.button>
                           ))}
                        </div>
                      </td>
                    </motion.tr>
                    );
                  })}
                </AnimatePresence>
                {displayRows.length === 0 && (
                  <tr>
                    <td colSpan={13} className="py-16 text-center text-slate-400 text-sm">
                      <CalendarCheck size={32} className="mx-auto mb-3 opacity-30" />
                      Tidak ada booking yang ditemukan
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {!isLoading && !bookingsError && totalRows > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 dark:border-slate-800 lg:px-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Halaman <span className="font-semibold">{page}</span> dari{" "}
              <span className="font-semibold">{totalPages}</span>
              {" · "}
              {Math.min((page - 1) * pageSize + 1, totalRows)}–
              {Math.min(page * pageSize, totalRows)} dari {totalRows} baris
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                disabled={page <= 1}
                onClick={() => {
                  setSelectedIds(new Set());
                  setPage((current) => Math.max(1, current - 1));
                }}
              >
                Sebelumnya
              </Button>

              <div className="flex items-center gap-1" aria-label="Navigasi halaman booking">
                {paginationItems.map((item, index) =>
                  item === "ellipsis" ? (
                    <span
                      key={`ellipsis-${index}`}
                      className="flex h-8 min-w-6 items-center justify-center px-1 text-xs text-slate-400"
                      aria-hidden="true"
                    >
                      …
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      aria-current={item === page ? "page" : undefined}
                      onClick={() => {
                        if (item === page) return;
                        setSelectedIds(new Set());
                        setPage(item);
                      }}
                      className={`h-8 min-w-8 rounded-md border px-2 text-xs font-semibold transition-colors ${
                        item === page
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                      }`}
                    >
                      {item}
                    </button>
                  ),
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                disabled={page >= totalPages}
                onClick={() => {
                  setSelectedIds(new Set());
                  setPage((current) => Math.min(totalPages, current + 1));
                }}
              >
                Berikutnya
              </Button>
            </div>
          </div>
        )}
      </motion.div>

      {/* Floating Action Bar for bulk-select */}
      <AnimatePresence>
        {selectedIds.size > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-5 py-3 rounded-2xl shadow-2xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700"
          >
            <span className="text-sm font-semibold">{selectedIds.size} booking dipilih</span>
            <button
              onClick={() => setSelectedIds(new Set())}
              className="flex items-center justify-center h-8 w-8 rounded-xl border border-slate-600 hover:bg-slate-700 transition-colors"
            >
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <BookingGroupSessionsDialog
        groupRef={selectedGroupRef}
        sessions={selectedGroupRef
          ? (selectedGroupRef.startsWith("GYM-GAB-")
            ? (bookingsByDisplayGroupKey[`gym-receipt:${selectedGroupRef.slice("GYM-GAB-".length)}`] ?? [])
            : (bookingsByGroupRef[selectedGroupRef] ?? []))
          : []}
        open={Boolean(selectedGroupRef)}
        onClose={() => setSelectedGroupRef(null)}
        onSelectSession={(session) => {
          setSelectedGroupRef(null);
          setSelectedBooking(session);
        }}
      />

      {/* Detail Drawer */}
      {selectedBooking && (
        <BookingDetailDrawer
          booking={selectedBooking}
          groupBookings={
            selectedBooking.groupRef
              ? bookings.filter((row: any) => row.groupRef === selectedBooking.groupRef)
              : []
          }
          onClose={() => setSelectedBooking(null)}
          onUpdateStatus={handleStatusUpdate}
          onSaveAdminNotes={handleSaveAdminNotes}
          onConfirmPayment={(paymentId) =>
            updatePaymentMutation.mutate({ id: paymentId, data: { status: "confirmed" } })
          }
          onGymPaymentConfirmed={async (bookingId, payment) => {
            await queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
            const refreshed = await refetchBookings();
            setSelectedBooking((current: any) => {
              if (!current || Number(current.id) !== bookingId) return current;
              const latest = (refreshed.data?.items as any[] | undefined)?.find(row => row.id === bookingId) ?? current;
              return withGymPaymentOutcome(latest, payment);
            });
          }}
          onRefundChanged={async () => {
            const bookingId = Number(selectedBooking.id);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() }),
              queryClient.invalidateQueries({ queryKey: ["booking-groups"] }),
              refetchBookings(),
            ]);
            const response = await fetch(`${API_BASE}/bookings/${bookingId}`, {
              headers: { Authorization: `Bearer ${getToken() ?? ""}` },
            });
            const detail = await response.json();
            if (!response.ok) throw new Error(detail?.error ?? "Detail booking belum dapat dimuat ulang.");
            setSelectedBooking((current: any) =>
              Number(current?.id) === bookingId ? { ...current, ...detail } : current,
            );
          }}
          onRejectPayment={(paymentId) =>
            updatePaymentMutation.mutate({ id: paymentId, data: { status: "rejected" } })
          }
           onSyncCompanyInvoicePayment={(bookingId) =>
             syncCompanyInvoicePaymentMutation.mutate(bookingId)
           }
          onConfirmMembershipPayment={(membershipId, settlementProviderCode) =>
            membershipPaymentMutation.mutate({ membershipId, status: "active", settlementProviderCode })
          }
          onRejectMembershipPayment={(membershipId) =>
            membershipPaymentMutation.mutate({ membershipId, status: "cancelled" })
          }
           paymentMethodOptions={paymentMethodOptions}
           onUpdatePaymentMethod={(paymentId, paymentMethod) =>
             updatePaymentMetadataMutation.mutate({ id: paymentId, data: { paymentMethod } })
           }
          onClearProof={(paymentId) => clearProofMutation.mutate(paymentId)}
          onSyncReconciliation={(paymentId) => syncReconciliationMutation.mutate(paymentId)}
          reconciliationSyncingPaymentId={reconciliationSyncingPaymentId}
          reconciliationLockedPayments={reconciliationLockedPayments}
           paymentDateChangedIds={paymentDateChangedIds}
          onDelete={handleDelete}
          isUpdating={isUpdating || clearProofMutation.isPending}
           onUpdateDates={updateDates}
           onUpdateAdditionalCharges={handleAdditionalChargesUpdate}
        />
      )}

      <Dialog
        open={Boolean(completionWithoutCheckin)}
        onOpenChange={(open) => {
          if (!open && !updateBookingMutation.isPending) {
            setCompletionWithoutCheckin(null);
            setCompletionWithoutCheckinReason("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle size={18} className="text-amber-600" />
              Selesaikan Booking Tanpa Check-in
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {completionWithoutCheckin?.orderNumber} — {completionWithoutCheckin?.customerName}
            </p>
            <p className="text-sm text-amber-700 dark:text-amber-300">
              Booking ini belum tercatat check-in resmi. Pesan pemakaian atau scan
              X904 di WhatsApp bukan otomatis check-in untuk booking ini.
              Tindakan ini hanya menutup status booking; tidak mengubah kehadiran,
              transaksi pembayaran, ataupun waktu scan mesin.
            </p>
            <Label htmlFor="booking-complete-without-checkin-reason">
              Alasan penyelesaian administratif (wajib)
            </Label>
            <Textarea
              id="booking-complete-without-checkin-reason"
              value={completionWithoutCheckinReason}
              maxLength={1000}
              onChange={(event) => setCompletionWithoutCheckinReason(event.target.value)}
              placeholder="Contoh: Sesi telah lewat, petugas mengonfirmasi penggunaan lapangan tetapi check-in tidak tercatat."
              rows={3}
            />
            <p className="text-xs text-slate-500">
              Minimal 12 karakter. Alasan, identitas admin, dan perubahan status tersimpan dalam riwayat audit.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={updateBookingMutation.isPending}
                onClick={() => { setCompletionWithoutCheckin(null); setCompletionWithoutCheckinReason(""); }}>
                Batal
              </Button>
              <Button disabled={!completionWithoutCheckin ||
                completionWithoutCheckinReason.trim().replace(/\s+/g, " ").length < 12 ||
                updateBookingMutation.isPending}
                onClick={() => {
                  if (!completionWithoutCheckin) return;
                  updateBookingMutation.mutate({
                    id: completionWithoutCheckin.id,
                    data: {
                      status: "completed",
                      withoutCheckInReason: completionWithoutCheckinReason.trim(),
                    } as any,
                  }, {
                    onSuccess: () => {
                      setCompletionWithoutCheckin(null);
                      setCompletionWithoutCheckinReason("");
                    },
                  });
                }}>
                {updateBookingMutation.isPending ? "Menyimpan..." : "Konfirmasi Selesai"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(tableCancellation)}
        onOpenChange={(open) => {
          if (!open && !updateBookingMutation.isPending) {
            setTableCancellation(null);
            setTableCancellationReason("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <XCircle size={18} />
              Konfirmasi Pembatalan {tableCancellation?.isGroup ? "Grup" : "Booking"}
            </DialogTitle>
          </DialogHeader>
          {tableCancellation && (
            <div className="space-y-3">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {tableCancellation.isGroup
                  ? `Seluruh ${tableCancellation.groupCount} sesi dalam grup akan dibatalkan dalam satu transaksi.`
                  : "Booking ini akan dibatalkan."}
                {" "}Server tetap memeriksa pembayaran, invoice, dan status final sebelum memproses pembatalan.
              </p>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-red-600">Note / Alasan Pembatalan (wajib)</label>
                <Textarea
                  value={tableCancellationReason}
                  onChange={(event) => setTableCancellationReason(event.target.value)}
                  placeholder="Tuliskan alasan pembatalan..."
                  rows={4}
                  maxLength={2000}
                  disabled={updateBookingMutation.isPending}
                />
                <p className="text-xs text-slate-500">
                  Wajib diisi, maksimal 2.000 karakter. Catatan disimpan pada booking dan riwayat pembatalan.
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={updateBookingMutation.isPending}
                  onClick={() => {
                    setTableCancellation(null);
                    setTableCancellationReason("");
                  }}
                >
                  Kembali
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!tableCancellationReason.trim() || updateBookingMutation.isPending}
                  onClick={confirmTableCancellation}
                >
                  {updateBookingMutation.isPending ? "Memproses..." : "Konfirmasi Pembatalan"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <VerifyIdDialog booking={verifyBooking} onClose={() => setVerifyBooking(null)} />

      <MergeGroupDialog
        open={showMergeDialog}
        onClose={() => setShowMergeDialog(false)}
        selectedBookings={mergeSelectedBookings}
        onCreated={() => {
          setSelectedIds(new Set());
          queryClient.invalidateQueries({ queryKey: getListBookingsQueryKey() });
          refetchGroups();
        }}
      />

      {/* Extend Time Dialog */}
      <Dialog open={!!extendBooking} onOpenChange={(o) => !o && setExtendBooking(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Clock size={18} className="text-primary" /> Tambah Waktu Booking
            </DialogTitle>
          </DialogHeader>
          {extendBooking && (
            <ExtendDialogBody
              booking={extendBooking}
              extendHours={extendHours}
              setExtendHours={setExtendHours}
              onCancel={() => setExtendBooking(null)}
              onSubmit={(extraHours) => extendMutation.mutate({ id: extendBooking.id, extraHours })}
              isPending={extendMutation.isPending}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
