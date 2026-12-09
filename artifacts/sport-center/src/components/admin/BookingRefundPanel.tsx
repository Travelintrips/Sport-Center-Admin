import { useState, type FormEvent } from "react";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  formatRefundAmount, formatRefundDate, refundErrorMessage, refundFinanceUrl,
  useBookingRefunds, useRequestBookingRefund,
  type BookingRefundRequest, type RefundStatus,
} from "@/hooks/use-booking-refunds";

export function RefundStatusBadge({ status }: { status: RefundStatus }) {
  const style = status === "completed" ? "bg-emerald-50 text-emerald-800 border-emerald-200"
    : status === "voided" ? "bg-slate-100 text-slate-600 border-slate-200"
      : "bg-amber-50 text-amber-900 border-amber-200";
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${style}`}>
    {status === "completed" ? "Dana dikembalikan" : status === "voided" ? "Permintaan dibatalkan" : "Menunggu verifikasi dana"}
  </span>;
}

export function RefundAccessNotice({ request }: { request: BookingRefundRequest }) {
  if (request.status !== "completed") return null;
  const pending = request.access.state === "closing_pending" || request.access.state === "review_required";
  const message = request.access.state === "closing_pending"
    ? `Dana telah diverifikasi kembali. ${request.access.pendingCount} akses Gym masih menunggu suspend dan pembacaan ulang X904.`
    : request.access.state === "review_required"
      ? "Dana telah diverifikasi kembali. Akses Gym masih perlu diperiksa petugas; penutupan akses belum terkonfirmasi."
      : request.access.state === "closed" ? "Akses Gym terkait tercatat sudah ditutup."
        : request.access.state === "not_activated" ? "Akses Gym terkait belum pernah aktif."
          : "Tidak ada akses Gym yang terkait dengan pengembalian ini.";
  return <div className={`flex gap-2 rounded-lg border p-2.5 text-xs ${pending ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-600"}`}>
    {pending ? <Clock size={14} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={14} className="mt-0.5 shrink-0" />}
    <p>{message}</p>
  </div>;
}

export default function BookingRefundPanel({ bookingId, onChanged }: {
  bookingId: number;
  onChanged: () => Promise<void>;
}) {
  const summary = useBookingRefunds(bookingId);
  const create = useRequestBookingRefund(bookingId);
  const [formOpen, setFormOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState("");
  const [refreshWarning, setRefreshWarning] = useState("");
  const data = summary.data;
  const canSubmit = Boolean(data?.capabilities.canRequest && data.scope.eligible && reason.trim() &&
    recipientName.trim() && bankName.trim() && accountNumber.trim() && !create.isPending && !summary.isError);

  async function submitRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setNotice("");
    setRefreshWarning("");
    try {
      const result = await create.mutateAsync({
        idempotencyKey, reason: reason.trim(),
        recipient: { name: recipientName.trim(), bankName: bankName.trim(), accountNumber: accountNumber.trim() },
      });
      setFormOpen(false);
      setReason("");
      setIdempotencyKey(crypto.randomUUID());
      setNotice(result.alreadyExists
        ? "Permintaan yang sama sudah tercatat. Lanjutkan melalui permintaan tersebut."
        : "Permintaan pengembalian tercatat. Status booking tetap sampai dana kembali diverifikasi oleh Finance.");
      try { await onChanged(); } catch {
        setRefreshWarning("Permintaan sudah tersimpan. Detail booking belum berhasil dimuat ulang; gunakan Muat Ulang untuk memperbarui tampilan.");
      }
    } catch {
      // Preserve all entered evidence and the idempotency key for a safe retry.
    }
  }

  async function refresh() {
    await summary.refetch();
    try { await onChanged(); setRefreshWarning(""); } catch {
      setRefreshWarning("Detail booking belum dapat dimuat ulang. Status permintaan di panel ini tetap berasal dari server.");
    }
  }

  return <section aria-label="Pengembalian dana booking" className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
    <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
        <RotateCcw size={14} /> Pengembalian Dana
      </h3>
      <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()} disabled={summary.isFetching || create.isPending} className="h-7 gap-1 text-xs">
        <RefreshCw size={12} className={summary.isFetching ? "animate-spin" : ""} /> Muat Ulang
      </Button>
    </div>
    <div className="space-y-4 p-4">
      {summary.isLoading && <p role="status" className="text-xs text-muted-foreground">Memuat kelayakan dan riwayat pengembalian...</p>}
      {summary.isError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
        <p>{refundErrorMessage(summary.error)}</p>
        <p className="mt-1">Muat ulang untuk memastikan status terbaru sebelum membuat permintaan.</p>
      </div>}
      {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">{notice}</p>}
      {refreshWarning && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{refreshWarning}</p>}
      {data && <>
        <div className="space-y-1">
          <p className="text-xs text-slate-500">Pengembalian penuh dari dana yang sudah dikonfirmasi</p>
          <p className="text-xl font-bold tabular-nums">{formatRefundAmount(data.scope.amount)}</p>
          <p className="text-xs text-muted-foreground">
            {data.scope.kind === "group" ? `Seluruh grup ${data.scope.groupRef} · ${data.scope.bookingIds.length} sesi` : "Satu booking"}
            {` · ${data.scope.paymentCount} pembayaran terkonfirmasi`}
          </p>
          {data.scope.kind === "group" && <details className="pt-1 text-xs">
            <summary className="cursor-pointer text-blue-700">Lihat booking yang termasuk</summary>
            <ul className="mt-2 space-y-1 text-slate-600">{data.scope.orderNumbers.map(order => <li key={order}>{order}</li>)}</ul>
          </details>}
        </div>

        {!data.scope.eligible && data.scope.blockers.length > 0 && <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <ul className="space-y-1">{data.scope.blockers.map((blocker, index) => <li key={`${blocker.code}-${index}`}>{blocker.message}</li>)}</ul>
        </div>}

        {data.requests.map(request => <article key={request.id} className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold">{request.refundNumber ?? `Permintaan #${request.id}`}</p>
            <RefundStatusBadge status={request.status} />
          </div>
          <p className="text-sm font-semibold tabular-nums">{formatRefundAmount(request.amount)}</p>
          <p className="whitespace-pre-wrap break-words text-xs text-slate-600 dark:text-slate-300">{request.reason}</p>
          <p className="text-[11px] text-muted-foreground">Diajukan {request.requestedBy.name} · {formatRefundDate(request.createdAt)}</p>
          {request.status === "pending" && <p className="text-xs text-amber-800">Transfer dilakukan melalui kanal bank. Finance memverifikasi mutasi keluar dan penerima sebelum pengembalian dinyatakan selesai.</p>}
          {request.status === "completed" && <p className="text-xs text-emerald-800">
            Diverifikasi {request.verifiedBy?.name ?? "Finance"} · {formatRefundDate(request.completedAt)}
            {request.transferReference && <span className="block break-all">Referensi bank: {request.transferReference}</span>}
          </p>}
          <RefundAccessNotice request={request} />
          {data.capabilities.canVerify && <a href={refundFinanceUrl(request)} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline">
            {request.status === "pending" ? "Proses di Finance" : "Lihat rincian Finance"} <ArrowUpRight size={13} />
          </a>}
        </article>)}

        {!data.requests.length && <p className="text-xs text-muted-foreground">Belum ada permintaan pengembalian untuk booking ini.</p>}
        {data.capabilities.canRequest && data.scope.eligible && !formOpen && <Button type="button" variant="outline" className="w-full gap-2" disabled={summary.isError} onClick={() => { setFormOpen(true); create.reset(); setNotice(""); }}>
          <RotateCcw size={14} /> Ajukan Pengembalian Dana
        </Button>}
        {!data.capabilities.canRequest && <p className="text-xs text-muted-foreground">Akun ini dapat melihat status pengembalian; permintaan diproses oleh petugas yang berwenang.</p>}

        {formOpen && data.scope.eligible && data.capabilities.canRequest && <form onSubmit={submitRequest} className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
          <p className="text-xs text-muted-foreground">Nominal penuh ditetapkan dari pembayaran terkonfirmasi. Rekening berikut adalah tujuan pengembalian kepada pelanggan.</p>
          <div className="space-y-1">
            <Label htmlFor={`refund-reason-${bookingId}`}>Alasan pengembalian</Label>
            <Textarea id={`refund-reason-${bookingId}`} value={reason} onChange={e => setReason(e.target.value)} required maxLength={2000} rows={3} disabled={create.isPending} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`refund-recipient-${bookingId}`}>Nama pemilik rekening penerima</Label>
            <Input id={`refund-recipient-${bookingId}`} value={recipientName} onChange={e => setRecipientName(e.target.value)} required maxLength={160} autoComplete="off" disabled={create.isPending} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor={`refund-bank-${bookingId}`}>Bank penerima</Label>
              <Input id={`refund-bank-${bookingId}`} value={bankName} onChange={e => setBankName(e.target.value)} required maxLength={100} autoComplete="off" disabled={create.isPending} /></div>
            <div className="space-y-1"><Label htmlFor={`refund-account-${bookingId}`}>Nomor rekening penerima</Label>
              <Input id={`refund-account-${bookingId}`} value={accountNumber} onChange={e => setAccountNumber(e.target.value)} required maxLength={60} inputMode="numeric" autoComplete="off" disabled={create.isPending} /></div>
          </div>
          {create.isError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">{refundErrorMessage(create.error)}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!canSubmit}>{create.isPending ? "Menyimpan permintaan..." : "Simpan Permintaan Pengembalian"}</Button>
            <Button type="button" variant="ghost" disabled={create.isPending} onClick={() => setFormOpen(false)}>Tutup Form</Button>
          </div>
          <p className="text-xs text-muted-foreground">Dana ditransfer melalui kanal bank, kemudian Finance mencocokkan bukti transaksi keluar. Status booking baru berubah setelah verifikasi selesai.</p>
        </form>}
      </>}
    </div>
  </section>;
}
