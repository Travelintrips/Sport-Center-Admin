import { useState, useEffect } from "react";
import { useParams, useSearch } from "wouter";
import { getToken } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertCircle, CheckCircle, Clock, Upload, MessageCircle, CalendarCheck } from "lucide-react";

interface BookingStatus {
  orderNumber: string;
  customerName: string;
  facilityName: string;
  facilityCategory: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  durationHours: number;
  totalPrice: number;
  ppnRate?: number | null;
  ppnAmount?: number | null;
  grandTotal?: number | null;
  pphRate?: number | null;
  pphAmount?: number | null;
  netAmount?: number | null;
  status: string;
  source: string;
  visitorCard?: { code: string; state: string } | null;
  gymAccessStatus?: "not_active" | "pending" | "active" | "expired" | "needs_resolution" | null;
  gymAccessExpiresAt?: string | null;
  gymAccessProblem?: "missing_grant" | "booking_day_closed" | null;
  notes: string | null;
  paymentDeadline: string | null;
  checkedInAt: string | null;
  completedAt: string | null;
  createdAt: string;
  payment: {
    status: string;
    proofUrl: string | null;
    confirmedAt: string | null;
    confirmedAmount?: number;
    remainingAmount?: number;
    confirmedReceiptCount?: number;
  } | null;
  uploadProofUrl: string | null;
  invoicePdfUrl: string | null;
  supportWhatsapp?: string | null;
}

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "Menunggu Pembayaran",
  waiting_confirmation: "Menunggu Konfirmasi Admin",
  paid: "Pembayaran Diterima",
  confirmed: "Booking Dikonfirmasi",
  completed: "Selesai",
  cancelled: "Dibatalkan",
  rejected: "Ditolak",
  expired: "Kedaluwarsa",
  refunded: "Refund",
};

const STATUS_COLOR: Record<string, string> = {
  pending_payment: "bg-yellow-100 text-yellow-800 border-yellow-200",
  waiting_confirmation: "bg-blue-100 text-blue-800 border-blue-200",
  paid: "bg-green-100 text-green-800 border-green-200",
  confirmed: "bg-green-100 text-green-800 border-green-200",
  completed: "bg-gray-100 text-gray-800 border-gray-200",
  cancelled: "bg-red-100 text-red-800 border-red-200",
  rejected: "bg-red-100 text-red-800 border-red-200",
  expired: "bg-red-100 text-red-800 border-red-200",
  refunded: "bg-purple-100 text-purple-800 border-purple-200",
};

function StatusIcon({ status }: { status: string }) {
  if (["confirmed", "paid"].includes(status)) return <CheckCircle className="w-8 h-8 text-green-500" />;
  if (["completed"].includes(status)) return <CalendarCheck className="w-8 h-8 text-green-600" />;
  if (["cancelled", "rejected", "expired"].includes(status)) return <AlertCircle className="w-8 h-8 text-red-500" />;
  if (["waiting_confirmation"].includes(status)) return <Clock className="w-8 h-8 text-blue-500" />;
  return <Clock className="w-8 h-8 text-yellow-500" />;
}

function formatDate(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString("id-ID", {
      weekday: "long", day: "numeric", month: "long", year: "numeric",
    });
  } catch { return dateStr; }
}

function formatDateTime(dtStr: string): string {
  try {
    return new Date(dtStr).toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      day: "numeric", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    }) + " WIB";
  } catch { return dtStr; }
}

export default function WaBookingStatus() {
  const params = useParams<{ orderNumber: string }>();
  const search = useSearch();
  const ticket = new URLSearchParams(search).get("ticket");
  const [booking, setBooking] = useState<BookingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  async function reloadStatus(initial = false) {
    if (!initial) setRefreshing(true);
    try {
      const token = getToken();
      const response = await fetch(`/api/wa/status/${encodeURIComponent(params.orderNumber)}`, {
        cache: "no-store",
        headers: { ...(ticket ? { "X-Booking-Ticket": ticket } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "Gagal memuat status booking");
      setBooking(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat data booking");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void reloadStatus(true);
  }, [params.orderNumber, ticket]);

  if (loading) {
    return (
      <div className="min-h-screen bg-orange-50 flex items-center justify-center">
        <div className="text-center">
          <div className="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-gray-600">Memuat status booking...</p>
        </div>
      </div>
    );
  }

  if (error || !booking) {
    return (
      <div className="min-h-screen bg-orange-50 flex items-center justify-center p-4">
        <Card className="max-w-sm w-full">
          <CardContent className="pt-6 text-center">
            <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
            <p className="font-bold text-red-600">{error || "Booking tidak ditemukan"}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // A proof that is already waiting for admin review must not be replaced
  // before the review decision. Rejected proofs return to pending_payment and
  // receive a fresh upload link.
  const paymentConfirmed = booking.payment?.status === "confirmed";
  const bookingConfirmed = ["confirmed", "completed"].includes(booking.status);
  const canUploadProof = !paymentConfirmed && booking.status === "pending_payment" && booking.uploadProofUrl;
  const grossAmount = booking.grandTotal ?? booking.totalPrice;
  const publicGymGuest = booking.source === "gym_public_guest";
  const bookingCancelled = ["cancelled", "rejected", "expired", "refunded"].includes(booking.status);
  const paymentDescription = paymentConfirmed ? "Lunas" : bookingCancelled ? "Tidak Aktif" : booking.payment?.status === "partially_paid" ? "Dibayar Sebagian — Menunggu Pelunasan" : booking.status === "pending_payment" ? "Menunggu Pembayaran" : "Menunggu Verifikasi Admin";
  const gymAccessDescription = booking.gymAccessStatus === "active" ? "Aktif — Silakan Scan" : booking.gymAccessStatus === "needs_resolution" ? "Perlu Penyelesaian Admin" : booking.gymAccessStatus === "expired" ? "Masa Akses Berakhir" : booking.gymAccessStatus === "pending" ? "Menunggu Aktivasi X904" : "Belum Aktif";
  const hasWithholding = Number(booking.pphAmount ?? 0) > 0 && booking.netAmount != null;

  return (
    <div className="min-h-screen bg-orange-50 pb-8">
      {/* Header */}
      <div className="bg-gradient-to-r from-orange-500 to-red-500 text-white px-4 pt-8 pb-6">
        <p className="text-orange-100 text-sm font-medium uppercase tracking-wide mb-1">Status Booking</p>
        <h1 className="font-black text-2xl">{booking.facilityName}</h1>
        <p className="text-orange-100 text-sm mt-1">{booking.orderNumber}</p>
      </div>

      <div className="px-4 pt-4 max-w-md mx-auto space-y-4">
        {/* Status card */}
        <Card className="shadow-sm">
          <CardContent className="pt-5 pb-4">
            <div className="flex items-center gap-4">
              <StatusIcon status={booking.status} />
              <div>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wide mb-1">Status Booking</p>
                <Badge className={`font-bold text-sm border ${STATUS_COLOR[booking.status] ?? "bg-gray-100 text-gray-700"}`}>
                  {STATUS_LABEL[booking.status] ?? booking.status}
                </Badge>
              </div>
            </div>

            {booking.status === "pending_payment" && booking.paymentDeadline && (
              <div className="mt-3 bg-yellow-50 border border-yellow-200 rounded-lg px-3 py-2 text-xs text-yellow-800">
                ⏰ Deadline pembayaran: <strong>{formatDateTime(booking.paymentDeadline)}</strong>
              </div>
            )}

            {booking.checkedInAt && (
              <div className="mt-3 bg-green-50 border border-green-200 rounded-lg px-3 py-2 text-xs text-green-800">
                ✅ Check-in: <strong>{formatDateTime(booking.checkedInAt)}</strong>
              </div>
            )}

            {booking.completedAt && (
              <div className="mt-3 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs text-gray-700">
                🏁 Selesai: <strong>{formatDateTime(booking.completedAt)}</strong>
              </div>
            )}
          </CardContent>
        </Card>

        {publicGymGuest && (
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-bold uppercase tracking-wide text-slate-700">Status Booking, Pembayaran & Akses Gym</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-3"><span>Booking</span><strong>{bookingCancelled ? "Tidak Aktif" : "Berhasil Dibuat"}</strong></div>
              <div className="flex items-center justify-between gap-3"><span>Pembayaran</span><strong className={paymentConfirmed ? "text-green-700" : "text-amber-700"}>{paymentDescription}</strong></div>
              <div className="flex items-center justify-between gap-3"><span>Akses X904</span><strong className={booking.gymAccessStatus === "active" && paymentConfirmed ? "text-green-700" : "text-slate-700"}>{bookingConfirmed && paymentConfirmed && booking.gymAccessStatus === "active" ? "Aktif — Silakan Scan" : bookingConfirmed ? gymAccessDescription : "Menunggu Penyelesaian Booking"}</strong></div>
              {paymentConfirmed && booking.gymAccessStatus === "needs_resolution" && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="status">
                  {booking.gymAccessProblem === "missing_grant"
                    ? "Pembayaran sudah lunas, tetapi sistem belum berhasil menautkan booking ini ke hak akses GYM. Ini kegagalan proses sistem, bukan kesalahan pengunjung. Jangan membayar atau membuat booking kedua. Hubungi Sport Center untuk penyelesaian akses pada hari yang sama jika masih buka, atau penjadwalan ulang/pengembalian dana bila tanggal kunjungan sudah berakhir."
                    : "Pembayaran telah diterima, tetapi masa akses tanggal booking sudah berakhir pukul 23.00 WIB tanpa aktivasi. Jangan membayar kedua kali. Hubungi Sport Center untuk penjadwalan ulang yang disepakati atau pengembalian dana sesuai ketentuan."}
                </p>
              )}
              {paymentConfirmed && booking.gymAccessStatus === "active" && booking.gymAccessExpiresAt && (
                <p className="rounded-lg bg-green-50 p-2 text-xs text-green-800">Berlaku hingga {formatDateTime(booking.gymAccessExpiresAt)}. Gunakan identitas yang telah diverifikasi petugas.</p>
              )}
              <p className="border-t border-slate-100 pt-2 text-xs text-slate-500">Status akses hanya aktif setelah pembayaran dan identitas terverifikasi serta aktivasi mesin memiliki read-back berhasil. Status ini bukan bukti pintu sudah terbuka.</p>
              <Button type="button" variant="outline" className="w-full" disabled={refreshing} onClick={() => void reloadStatus()}>
                {refreshing ? "Memperbarui..." : "Perbarui Status"}
              </Button>
            </CardContent>
          </Card>
        )}
        {publicGymGuest && booking.visitorCard && (
          <Card className="overflow-hidden border-orange-200 bg-gradient-to-br from-orange-50 to-white shadow-sm">
            <CardContent className="p-5">
              <p className="text-xs font-bold uppercase tracking-wider text-orange-700">Tiket Kartu Pengunjung Gym</p>
              <p className="mt-2 text-3xl font-black text-[#142441]">{booking.visitorCard.code}</p>
              <p className="mt-2 text-sm font-medium text-slate-700">
                {booking.visitorCard.state === "collected"
                  ? "Kartu sudah Anda terima. Kembalikan kartu kepada petugas setelah selesai menggunakan Gym."
                  : booking.gymAccessStatus === "expired"
                    ? "Masa akses sudah berakhir. Hubungi petugas jika Anda memerlukan bantuan."
                    : "Kartu sudah dialokasikan otomatis. Tunjukkan nomor booking ini saat datang untuk mengambil kartu fisik dari petugas."}
              </p>
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                Nomor VIS bukan kode untuk membuka pintu. Kartu fisik hanya dapat digunakan setelah pemeriksaan kedatangan, jadwal, dan ACK/read-back X904.
              </p>
            </CardContent>
          </Card>
        )}
        {booking.source === "gym_public_guest" && booking.status === "confirmed" && !booking.visitorCard && (
          <Card className="border-blue-200 bg-blue-50">
            <CardContent className="p-4 text-sm text-blue-900">
              Pembayaran sudah dikonfirmasi. Jika hak akses belum terbentuk, gunakan nomor booking ini untuk penyelesaian tanpa pembayaran kedua. Kartu VIS hanya diberikan bila booking memang menggunakan kartu pengunjung.
            </CardContent>
          </Card>
        )}

        {/* Booking details */}
        <Card className="shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold text-gray-700 uppercase tracking-wide">Detail Booking</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <Row label="Pemesan" value={booking.customerName} />
            <Row label="Fasilitas" value={`${booking.facilityName} (${booking.facilityCategory})`} />
            <Row label="Tanggal" value={formatDate(booking.bookingDate)} />
            <Row label="Jam" value={`${booking.startTime} – ${booking.endTime} (${booking.durationHours} jam)`} />
            {hasWithholding && (
              <Row label="Bruto" value={`Rp ${grossAmount.toLocaleString("id-ID")}`} />
            )}
            {hasWithholding && (
              <Row label={`PPh ${booking.pphRate ?? 10}%`} value={`−Rp ${Number(booking.pphAmount).toLocaleString("id-ID")}`} />
            )}
            <Row
              label={hasWithholding ? "Net Dibayar" : "Grand Total"}
              value={`Rp ${Number(hasWithholding ? booking.netAmount : grossAmount).toLocaleString("id-ID")}`}
              bold
              accent
            />
            {booking.notes && <Row label="Catatan" value={booking.notes} />}
          </CardContent>
        </Card>

        {/* Payment status */}
        {booking.payment && (
          <Card className="shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-bold text-gray-700 uppercase tracking-wide">Status Pembayaran</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5">
              <Row
                label="Status"
                value={
                  booking.payment.status === "confirmed" ? "✅ Dikonfirmasi" :
                  booking.payment.status === "partially_paid" ? "Dibayar Sebagian — Menunggu Pelunasan" :
                  booking.payment.status === "rejected" ? "❌ Ditolak" :
                  "⏳ Menunggu verifikasi"
                }
              />
              {booking.payment.confirmedAmount != null && <Row label="Pembayaran Dikonfirmasi" value={`Rp ${booking.payment.confirmedAmount.toLocaleString("id-ID")}`} />}
              {Number(booking.payment.remainingAmount ?? 0) > 0 && <Row label="Sisa Pembayaran" value={`Rp ${Number(booking.payment.remainingAmount).toLocaleString("id-ID")}`} />}
              {booking.payment.confirmedAt && (
                <Row label="Dikonfirmasi" value={formatDateTime(booking.payment.confirmedAt)} />
              )}
              {booking.payment.proofUrl && (
                <div>
                  <p className="text-xs text-gray-500 mb-1">Bukti Transfer</p>
                  {/\.(jpg|jpeg|png|webp)/i.test(booking.payment.proofUrl) ? (
                    <a href={booking.payment.proofUrl} target="_blank" rel="noopener noreferrer">
                      <img
                        src={booking.payment.proofUrl}
                        alt="Bukti pembayaran"
                        className="w-full max-h-40 object-cover rounded-lg border cursor-pointer"
                      />
                    </a>
                  ) : (
                    <a
                      href={booking.payment.proofUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-orange-600 underline text-sm">
                      Lihat Bukti Pembayaran
                    </a>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Action buttons */}
        <div className="space-y-3">
          {paymentConfirmed && !bookingConfirmed && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Pembayaran sudah dikonfirmasi, tetapi status booking masih perlu diselesaikan petugas. Jangan membayar ulang. Hubungi petugas dengan nomor booking ini.
            </p>
          )}
          {!paymentConfirmed && booking.status === "pending_payment" && !booking.uploadProofUrl && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Untuk mengirim bukti pembayaran, buka tautan Upload Bukti yang diterima saat booking atau melalui WhatsApp. Jika tautan tidak tersedia, hubungi petugas dengan nomor booking ini.
            </p>
          )}
          {canUploadProof && (
            <a href={booking.uploadProofUrl!}
              className="flex items-center justify-center gap-2 w-full bg-orange-500 hover:bg-orange-600 text-white font-bold py-4 px-4 rounded-xl text-sm transition-colors">
              <Upload className="w-5 h-5" />
              Upload Bukti Pembayaran
            </a>
          )}

          {booking.invoicePdfUrl && (
            <a
              href={booking.invoicePdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 w-full bg-green-600 hover:bg-green-700 text-white font-bold py-3 px-4 rounded-xl text-sm transition-colors">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
              Download Invoice PDF
            </a>
          )}

          {booking.supportWhatsapp && (
            <a
              href={`https://wa.me/${booking.supportWhatsapp}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 w-full border border-green-500 text-green-700 font-semibold py-3 px-4 rounded-xl text-sm hover:bg-green-50 transition-colors">
              <MessageCircle className="w-5 h-5" />
              Hubungi Admin via WhatsApp
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, bold, accent }: { label: string; value: string; bold?: boolean; accent?: boolean }) {
  return (
    <div className="flex justify-between items-start gap-2">
      <span className="text-xs text-gray-500 shrink-0 pt-0.5">{label}</span>
      <span className={`text-sm text-right ${bold ? "font-bold" : "font-medium"} ${accent ? "text-orange-600" : "text-gray-800"}`}>
        {value}
      </span>
    </div>
  );
}
