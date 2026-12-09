import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RefundAccessNotice, RefundStatusBadge } from "@/components/admin/BookingRefundPanel";
import {
  externalRefundProofUrl, formatRefundAmount, formatRefundDate, refundErrorMessage,
  uploadBookingRefundProof, useBookingRefundQueue, useBookingRefunds, useRefundBankCandidates,
  useVerifyBookingRefund, useVoidBookingRefund,
  type BookingRefundRequest, type RefundStatusFilter,
} from "@/hooks/use-booking-refunds";

function RefundDetail({ request, canVerify, onChanged }: {
  request: BookingRefundRequest;
  canVerify: boolean;
  onChanged: (request: BookingRefundRequest) => void;
}) {
  const candidates = useRefundBankCandidates(request.id, request.status === "pending" && canVerify && request.canVerify);
  const verify = useVerifyBookingRefund(request.id);
  const voidRequest = useVoidBookingRefund(request.id);
  const [bankMutationId, setBankMutationId] = useState<number | null>(null);
  const [transferReference, setTransferReference] = useState("");
  const [proofUrl, setProofUrl] = useState("");
  const [proofLabel, setProofLabel] = useState("");
  const [proofLink, setProofLink] = useState("");
  const [proofError, setProofError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [recipientConfirmed, setRecipientConfirmed] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [noTransferConfirmed, setNoTransferConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const selected = candidates.data?.candidates.find(candidate => candidate.id === bankMutationId);
  const busy = uploading || verify.isPending || voidRequest.isPending;
  const proofHref = externalRefundProofUrl(proofUrl);
  const completedProof = externalRefundProofUrl(request.proofUrl);
  const verificationReady = Boolean(selected && transferReference.trim() && proofHref && recipientConfirmed &&
    canVerify && request.canVerify && request.status === "pending" && !candidates.isError && !busy);

  function chooseMutation(value: string) {
    const id = Number(value);
    const candidate = candidates.data?.candidates.find(row => row.id === id);
    const candidateProof = externalRefundProofUrl(candidate?.uploadedProofUrl ?? null);
    setBankMutationId(candidate ? candidate.id : null);
    setTransferReference(candidate?.transferReference ?? "");
    setProofUrl(candidateProof ?? "");
    setProofLink(candidateProof ?? "");
    setProofLabel(candidateProof ? "Bukti yang tersimpan pada mutasi bank" : "");
    setProofError(candidate?.uploadedProofUrl && !candidateProof ? "Bukti lama belum mempunyai tautan HTTPS. Unggah bukti transfer untuk verifikasi ini." : "");
    setRecipientConfirmed(false);
    setNotice("");
    verify.reset();
  }

  async function uploadProof(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setProofError("Ukuran bukti maksimal 10 MB."); return; }
    if (!/^image\//.test(file.type) && file.type !== "application/pdf") {
      setProofError("Gunakan gambar atau PDF bukti transfer bank."); return;
    }
    setUploading(true);
    setProofError("");
    setProofUrl("");
    setProofLabel("");
    setProofLink("");
    setRecipientConfirmed(false);
    try {
      const uploaded = await uploadBookingRefundProof(file);
      setProofUrl(uploaded);
      setProofLink("");
      setProofLabel(file.name);
    } catch (error) { setProofError(refundErrorMessage(error)); }
    finally { setUploading(false); }
  }

  function updateProofLink(value: string) {
    setProofLink(value);
    const link = externalRefundProofUrl(value.trim());
    setProofUrl(link ?? "");
    setProofLabel(link ? "Tautan bukti transfer" : "");
    setProofError(value.trim() && !link ? "Gunakan tautan HTTPS bukti transfer yang dapat dibuka oleh Finance." : "");
    setRecipientConfirmed(false);
  }

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verificationReady || !selected || !proofHref) return;
    setNotice("");
    try {
      const result = await verify.mutateAsync({
        bankMutationId: selected.id, transferReference: transferReference.trim(), proofUrl: proofHref, recipientConfirmed: true,
      });
      onChanged(result.request);
      setNotice(result.alreadyCompleted ? "Pengembalian ini sudah selesai dengan bukti yang sama." : "Dana kembali telah diverifikasi dan dicatat. Status booking diperbarui oleh sistem.");
    } catch {
      // Keep the selected OUT row and proof visible for inspection and retry.
    }
  }

  async function cancelRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!voidReason.trim() || !noTransferConfirmed || busy) return;
    setNotice("");
    try {
      const result = await voidRequest.mutateAsync(voidReason.trim());
      onChanged(result.request);
      setVoidOpen(false);
      setNotice("Permintaan dibatalkan; riwayat permintaan tetap tersimpan.");
    } catch {
      // Validation and authorization errors remain next to this form.
    }
  }

  return <section aria-label={`Rincian pengembalian ${request.id}`} className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h3 className="font-bold">{request.refundNumber ?? `Permintaan #${request.id}`}</h3>
        <p className="mt-1 text-2xl font-bold tabular-nums">{formatRefundAmount(request.amount)}</p></div>
      <RefundStatusBadge status={request.status} />
    </div>
    <p className="text-sm text-muted-foreground">{request.groupRef ? `Pengembalian penuh grup ${request.groupRef} · ${request.bookingIds.length} sesi` : "Pengembalian penuh booking"}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-1">{request.orderNumbers.map(order => <a key={order} href={`/admin/bookings?search=${encodeURIComponent(order)}`} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline">{order}<ArrowUpRight size={12} /></a>)}</div>
    <div className="grid gap-3 rounded-lg bg-muted/40 p-3 text-sm sm:grid-cols-2">
      <div><p className="text-xs text-muted-foreground">Rekening penerima</p><p className="font-semibold">{request.recipient.name}</p><p>{request.recipient.bankName}</p><p className="break-all font-mono">{request.recipient.accountNumber}</p></div>
      <div><p className="text-xs text-muted-foreground">Diajukan oleh</p><p>{request.requestedBy.name}</p><p className="text-xs text-muted-foreground">{formatRefundDate(request.createdAt)}</p></div>
      <div className="sm:col-span-2"><p className="text-xs text-muted-foreground">Alasan pengembalian</p><p className="whitespace-pre-wrap break-words">{request.reason}</p></div>
    </div>
    {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}

    {request.status === "completed" && <div className="space-y-3">
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
        <p className="flex items-center gap-2 font-semibold"><CheckCircle2 size={16} /> Dana kembali telah diverifikasi</p>
        <p className="mt-1 text-xs">{request.verifiedBy?.name ?? "Finance"} · {formatRefundDate(request.completedAt)}</p>
        <p className="mt-2 break-all text-xs">Referensi transfer: {request.transferReference ?? "—"}</p>
        <p className="text-xs">Mutasi bank keluar #{request.bankMutationId ?? "—"}</p>
        {completedProof && <a href={completedProof} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold underline">Buka bukti transfer<ArrowUpRight size={12} /></a>}
      </div>
      <RefundAccessNotice request={request} />
    </div>}
    {request.status === "voided" && <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">Permintaan ini sudah dibatalkan. Pembatalan permintaan tidak menyatakan dana telah dikembalikan.</p>}

    {request.status === "pending" && <div className="space-y-4">
      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">
        <p className="font-semibold">Transfer melalui kanal bank, lalu verifikasi di sini</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs">
          <li>Periksa nominal penuh dan rekening penerima di atas. Lakukan transfer melalui aplikasi atau kanal bank resmi.</li>
          <li>Impor mutasi rekening pada tab Mutasi, lalu pilih transaksi keluar yang sesuai di bawah. Verifikasi mutasi dilakukan bersama pengembalian ini.</li>
          <li>Periksa referensi serta bukti transfer dan penerima. Verifikasi pengembalian setelah dana benar-benar keluar.</li>
        </ol>
        <p className="mt-2 text-xs">Status booking tetap selama permintaan menunggu. Pengiriman uang dilakukan melalui bank.</p>
      </div>
      {canVerify && request.canVerify ? <form onSubmit={complete} className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={`refund-mutation-${request.id}`}>Mutasi bank keluar yang sesuai</Label>
          <Button type="button" variant="ghost" size="sm" className="gap-1 text-xs" disabled={candidates.isFetching || busy} onClick={() => void candidates.refetch()}><RefreshCw size={12} className={candidates.isFetching ? "animate-spin" : ""} /> Muat Mutasi</Button>
        </div>
        {candidates.isLoading && <p role="status" className="text-xs text-muted-foreground">Mencari bukti mutasi keluar...</p>}
        {candidates.isError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{refundErrorMessage(candidates.error)}</p>}
        {!candidates.isLoading && !candidates.isError && !candidates.data?.candidates.length && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Belum ada mutasi OUT yang memenuhi syarat. Periksa transaksi keluar pada tab Mutasi, kemudian muat ulang kandidat. Permintaan tetap menunggu dan belum dianggap selesai.</p>}
        <select id={`refund-mutation-${request.id}`} className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={bankMutationId ?? ""} onChange={e => chooseMutation(e.target.value)} disabled={busy || candidates.isError || !candidates.data?.candidates.length}>
          <option value="">Pilih mutasi keluar</option>
          {candidates.data?.candidates.map(candidate => <option key={candidate.id} value={candidate.id}>#{candidate.id} · {candidate.transactionDate} · {formatRefundAmount(candidate.amount)} · {candidate.description}</option>)}
        </select>
        {selected && <div className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
          <p className="font-semibold">#{selected.id} · {selected.transactionDate} · {formatRefundAmount(selected.amount)}</p>
          <p className="break-words">{selected.description}</p>
          <p>Rekening sumber: {selected.bankAccountId ?? "—"}</p>
          <p>{selected.approvedAt
            ? `Mutasi disetujui ${selected.approvedBy ?? "Finance"} · ${formatRefundDate(selected.approvedAt)}`
            : "Belum diverifikasi — verifikasi bersama refund"}</p>
        </div>}
        <div className="space-y-1"><Label htmlFor={`refund-reference-${request.id}`}>Referensi transfer bank</Label>
          <Input id={`refund-reference-${request.id}`} value={transferReference} onChange={e => { setTransferReference(e.target.value); setRecipientConfirmed(false); }} maxLength={200} required autoComplete="off" disabled={busy || !selected} placeholder="Nomor referensi pada transaksi bank keluar" /></div>
        <div className="space-y-2 rounded-lg border p-3">
          <Label htmlFor={`refund-proof-${request.id}`}>Bukti transfer kembali</Label>
          <label className={`flex w-fit cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${busy || !selected ? "pointer-events-none opacity-50" : "hover:bg-muted"}`}>
            <Upload size={14} /> {uploading ? "Mengunggah bukti..." : "Unggah Gambar / PDF"}
            <input id={`refund-proof-${request.id}`} type="file" accept="image/*,application/pdf" className="sr-only" disabled={busy || !selected} onChange={event => void uploadProof(event)} />
          </label>
          <p className="text-xs text-muted-foreground">Maksimal 10 MB. Bukti harus memperlihatkan transaksi keluar dan rekening penerima.</p>
          <details className="text-xs"><summary className="cursor-pointer text-blue-700">Gunakan tautan HTTPS bukti yang sudah tersimpan</summary>
            <Label htmlFor={`refund-proof-link-${request.id}`} className="sr-only">Tautan HTTPS bukti transfer</Label>
            <Input id={`refund-proof-link-${request.id}`} className="mt-2" value={proofLink} onChange={e => updateProofLink(e.target.value)} placeholder="https://…" type="url" disabled={busy || !selected} /></details>
          {proofHref && <p className="flex flex-wrap items-center gap-2 text-xs text-emerald-800"><CheckCircle2 size={13} /> {proofLabel || "Bukti tersedia"}<a href={proofHref} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Buka bukti</a></p>}
          {proofError && <p role="alert" className="text-xs text-red-700">{proofError}</p>}
        </div>
        <label className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-sm">
          <input type="checkbox" className="mt-1" checked={recipientConfirmed} onChange={e => setRecipientConfirmed(e.target.checked)} disabled={busy || !selected || !proofHref} />
          <span>Saya telah memeriksa mutasi keluar dan bukti transfer: {formatRefundAmount(request.amount)} dikirim ke {request.recipient.name}, {request.recipient.bankName} {request.recipient.accountNumber}.</span>
        </label>
        {verify.isError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{refundErrorMessage(verify.error)}</p>}
        <Button type="submit" disabled={!verificationReady} className="w-full sm:w-auto">{verify.isPending ? "Memverifikasi dana kembali..." : "Verifikasi Dana Kembali"}</Button>
        <p className="text-xs text-muted-foreground">Sesudah verifikasi, pengembalian dibukukan dan booking diperbarui. Penutupan akses Gym tetap menunggu konfirmasi X904.</p>
      </form> : <p className="text-sm text-muted-foreground">Permintaan menunggu pemeriksaan Finance. Verifikasi pengembalian belum tersedia untuk akun atau status ini.</p>}

      {canVerify && request.canVoid && <div className="border-t pt-3">
        {!voidOpen ? <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setVoidOpen(true); voidRequest.reset(); }}>Batalkan Permintaan</Button> : <form onSubmit={cancelRequest} className="space-y-3">
          <p className="text-sm font-semibold">Batalkan permintaan yang belum ditransfer</p>
          <Label htmlFor={`refund-void-reason-${request.id}`}>Alasan pembatalan permintaan</Label>
          <Textarea id={`refund-void-reason-${request.id}`} value={voidReason} onChange={e => setVoidReason(e.target.value)} required maxLength={2000} disabled={busy} rows={2} />
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={noTransferConfirmed} onChange={e => setNoTransferConfirmed(e.target.checked)} disabled={busy} />Saya sudah memastikan transfer untuk permintaan ini belum dilakukan.</label>
          {voidRequest.isError && <p role="alert" className="text-sm text-red-700">{refundErrorMessage(voidRequest.error)}</p>}
          <div className="flex flex-wrap gap-2"><Button type="submit" variant="outline" disabled={!voidReason.trim() || !noTransferConfirmed || busy}>{voidRequest.isPending ? "Membatalkan..." : "Konfirmasi Pembatalan Permintaan"}</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setVoidOpen(false)}>Tutup</Button></div>
        </form>}
      </div>}
    </div>}
  </section>;
}

export default function BookingRefundQueue({ initialRefundId = null, initialBookingId = null }: {
  initialRefundId?: number | null;
  initialBookingId?: number | null;
}) {
  const [status, setStatus] = useState<RefundStatusFilter>(initialRefundId ? "all" : "pending");
  const [offset, setOffset] = useState(0);
  const [selectedRequest, setSelectedRequest] = useState<BookingRefundRequest | null>(null);
  const queue = useBookingRefundQueue(status, offset, 20);
  const linkedBooking = useBookingRefunds(initialRefundId && initialBookingId ? initialBookingId : 0);

  useEffect(() => {
    const wantedId = selectedRequest?.id ?? initialRefundId;
    if (!wantedId) return;
    const current = queue.data?.requests.find(item => item.id === wantedId) ?? linkedBooking.data?.requests.find(item => item.id === wantedId);
    if (current) setSelectedRequest(current);
  }, [queue.data, linkedBooking.data, selectedRequest?.id, initialRefundId]);

  async function refresh() {
    await queue.refetch();
    if (initialBookingId) await linkedBooking.refetch();
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-bold">Pengembalian Dana Booking</h2><p className="text-sm text-muted-foreground">Permintaan, bukti transfer keluar, dan hasil verifikasi Finance.</p></div>
      <Button type="button" variant="outline" className="gap-2" onClick={() => void refresh()} disabled={queue.isFetching}><RefreshCw size={14} className={queue.isFetching ? "animate-spin" : ""} /> Muat Ulang</Button>
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <Label htmlFor="refund-queue-status">Status permintaan</Label>
      <select id="refund-queue-status" value={status} onChange={e => { setStatus(e.target.value as RefundStatusFilter); setOffset(0); }} className="rounded-md border bg-background px-3 py-2 text-sm">
        <option value="pending">Menunggu verifikasi</option><option value="completed">Dana dikembalikan</option><option value="voided">Permintaan dibatalkan</option><option value="all">Semua status</option>
      </select>
      {queue.data && <span className="text-xs text-muted-foreground">{queue.data.total} permintaan</span>}
    </div>
    {queue.isLoading && <p role="status" className="rounded-lg border p-4 text-sm text-muted-foreground">Memuat permintaan pengembalian...</p>}
    {queue.isError && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertTriangle size={16} className="shrink-0" /><p>{refundErrorMessage(queue.error)}</p></div>}
    {initialRefundId && linkedBooking.isError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Permintaan dari tautan belum dapat dimuat: {refundErrorMessage(linkedBooking.error)}</p>}
    {queue.data && !queue.data.requests.length && <p className="rounded-lg border bg-muted/20 p-4 text-sm text-muted-foreground">Tidak ada permintaan pada filter ini.</p>}
    {queue.data && queue.data.requests.length > 0 && <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{queue.data.requests.map(request => <button key={request.id} type="button" onClick={() => setSelectedRequest(request)} className={`space-y-2 rounded-lg border p-3 text-left transition-colors hover:bg-muted/40 ${selectedRequest?.id === request.id ? "border-primary bg-primary/5 ring-1 ring-primary" : "bg-card"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold">{request.refundNumber ?? `#${request.id}`}</span><RefundStatusBadge status={request.status} /></div>
      <p className="font-bold tabular-nums">{formatRefundAmount(request.amount)}</p><p className="break-words text-sm">{request.recipient.name}</p><p className="text-xs text-muted-foreground">{request.groupRef ? `Grup ${request.groupRef}` : request.orderNumbers[0]}</p><p className="text-[11px] text-muted-foreground">{formatRefundDate(request.createdAt)}</p>
    </button>)}</div>}
    {queue.data && queue.data.total > queue.data.limit && <div className="flex items-center justify-end gap-2 text-sm">
      <span>{queue.data.offset + 1}–{Math.min(queue.data.offset + queue.data.requests.length, queue.data.total)} dari {queue.data.total}</span>
      <Button type="button" variant="outline" size="sm" aria-label="Halaman permintaan sebelumnya" disabled={offset === 0 || queue.isFetching} onClick={() => setOffset(Math.max(0, offset - 20))}><ChevronLeft size={16} /></Button>
      <Button type="button" variant="outline" size="sm" aria-label="Halaman permintaan berikutnya" disabled={offset + 20 >= queue.data.total || queue.isFetching} onClick={() => setOffset(offset + 20)}><ChevronRight size={16} /></Button>
    </div>}
    {initialRefundId && !selectedRequest && !queue.isLoading && !linkedBooking.isLoading && !queue.isError && !linkedBooking.isError && <p className="text-sm text-muted-foreground">Permintaan #{initialRefundId} belum ditemukan pada halaman ini. Gunakan filter atau halaman berikutnya untuk melihat riwayat lainnya.</p>}
    {selectedRequest && <RefundDetail key={selectedRequest.id} request={selectedRequest} canVerify={Boolean(queue.data?.capabilities.canVerify) && !queue.isError} onChanged={setSelectedRequest} />}
  </div>;
}
