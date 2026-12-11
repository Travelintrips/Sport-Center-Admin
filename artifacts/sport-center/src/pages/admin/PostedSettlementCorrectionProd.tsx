import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getToken } from "@/lib/auth";

const API = import.meta.env.VITE_API_BASE_URL ?? "/api";
const isProdHost = () => {
  const host = window.location.hostname.toLowerCase();
  return host === "sc.travelintrips.co.id";
};
type Stage = "ready" | "otp_sent" | "approved" | "recorded";
type ApiResponse = { status?: string; code?: string; error?: string; stage?: string; diagnosticCode?: string; diagnosticResponseCode?: number; approvalId?: number; correctionId?: number | null };
async function post(path: string, data: Record<string, unknown>): Promise<ApiResponse> {
  const response = await fetch(API + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + getToken(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  const result: ApiResponse = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = result.code ?? result.error ?? "HTTP " + response.status;
    const stage = typeof result.stage === "string" && /^[A-Z0-9_]{1,64}$/.test(result.stage)
      ? result.stage : "";
    const diagnosticCode = typeof result.diagnosticCode === "string"
      && /^[A-Za-z0-9_-]{1,32}$/.test(result.diagnosticCode) ? result.diagnosticCode : "";
    const responseCode = Number.isInteger(result.diagnosticResponseCode)
      && Number(result.diagnosticResponseCode) >= 400
      && Number(result.diagnosticResponseCode) <= 599
      ? String(result.diagnosticResponseCode) : "";
    const details = [stage, diagnosticCode, responseCode].filter(Boolean);
    throw new Error(details.length ? code + " [" + details.join(" / ") + "]" : code);
  }
  return result;
}
export default function PostedSettlementCorrectionProd() {
  const [batch, setBatch] = useState("5738");
  const [payment, setPayment] = useState("856");
  const [mutation, setMutation] = useState("434462");
  const [otp, setOtp] = useState("");
  const [stage, setStage] = useState<Stage>("ready");
  const [approvalId, setApprovalId] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  const scope = () => {
    const numbers = [batch, payment, mutation].map((x) => Number(x));
    if (numbers.some((n) => !Number.isSafeInteger(n) || n <= 0)) {
      throw new Error("ID batch, pembayaran, dan mutasi harus bilangan bulat positif.");
    }
    return { sourceBatchId: numbers[0], sourcePaymentId: numbers[1], bankMutationId: numbers[2] };
  };
  async function action(which: "request" | "verify" | "execute") {
    setError("");
    setResult("");
    setLoading(true);
    try {
      const source = scope();
      if (which === "request") {
        const response = await post("/admin/settlement-corrections/prod/otp/request", source);
        if (response.status !== "otp_sent") throw new Error("OTP belum terkonfirmasi terkirim");
        setStage("otp_sent");
        setOtp("");
        setApprovalId(null);
        setConfirm(false);
        setResult("Kode OTP khusus koreksi ini telah dikirim ke email akun Owner yang sedang login. Berlaku 5 menit.");
      } else if (which === "verify") {
        if (!/^\d{6}$/.test(otp)) throw new Error("Masukkan 6 digit OTP.");
        const response = await post("/admin/settlement-corrections/prod/otp/verify", { ...source, code: otp });
        if (response.status !== "approved" || !Number.isSafeInteger(response.approvalId)) throw new Error("Persetujuan belum valid.");
        setApprovalId(response.approvalId!);
        setStage("approved");
        setConfirm(false);
        setResult("OTP Owner terverifikasi. Koreksi belum diposting; periksa rincian sebelum melanjutkan.");
        setOtp("");
      } else {
        if (stage !== "approved" || !confirm || !approvalId) throw new Error("OTP Owner dan konfirmasi eksplisit diperlukan.");
        const response = await post("/admin/settlement-corrections/prod/execute", { ...source, approvalRequestId: approvalId });
        if (!["recorded", "already_corrected"].includes(response.status ?? "")) throw new Error("Executor belum mengonfirmasi penyelesaian.");
        setStage("recorded");
        setResult("Koreksi PROD terkonfirmasi: " + response.status + ". Periksa jurnal kompensasi dan registry sebelum melakukan rekonsiliasi bank terpisah.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terjadi kegagalan");
    } finally {
      setLoading(false);
    }
  }

  if (!isProdHost()) {
    return (
      <Card className="max-w-2xl">
        <CardHeader><CardTitle>Koreksi Settlement — PROD Saja</CardTitle></CardHeader>
        <CardContent>Halaman ini hanya tersedia di domain produksi Sport Center dan tetap memerlukan OTP Owner khusus serta gate server.</CardContent>
      </Card>
    );
  }
  return (
    <div className="max-w-3xl space-y-5">
      <Card>
        <CardHeader><CardTitle>Koreksi Settlement QRIS — CST-PROD</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">Hanya Owner/Super Admin dengan sesi aktif dan OTP email khusus transaksi yang dapat melanjutkan. Ini bukan tombol approval mutasi bank dan akan mengubah PROD hanya setelah OTP dan persetujuan terverifikasi.</p>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1"><Label htmlFor="correction-batch">Batch sumber</Label><Input id="correction-batch" value={batch} onChange={(e) => {setBatch(e.target.value);setStage("ready");setApprovalId(null);setConfirm(false);setOtp("");}} disabled={true}/></div>
            <div className="space-y-1"><Label htmlFor="correction-payment">Payment ID</Label><Input id="correction-payment" value={payment} onChange={(e) => {setPayment(e.target.value);setStage("ready");setApprovalId(null);setConfirm(false);setOtp("");}} disabled={true}/></div>
            <div className="space-y-1"><Label htmlFor="correction-mutation">Mutasi bank ID</Label><Input id="correction-mutation" value={mutation} onChange={(e) => {setMutation(e.target.value);setStage("ready");setApprovalId(null);setConfirm(false);setOtp("");}} disabled={true}/></div>
          </div>
          <p className="text-xs text-muted-foreground">Kasus PROD tunggal: SC-1707 BUAN / batch 5738 / payment 856 / mutasi 434462. Periksa sumber dan persetujuan; proses ini tidak membuat MATCH otomatis.</p>
          <div className="space-y-2">
            <Button onClick={() => action("request")} disabled={loading || stage !== "ready"}>1. Kirim OTP Owner</Button>
          </div>
          {stage === "otp_sent" && <div className="space-y-2">
            <Label htmlFor="correction-otp">OTP email khusus koreksi</Label>
            <Input id="correction-otp" value={otp} onChange={(e) => setOtp(e.target.value)} inputMode="numeric" maxLength={6} autoComplete="one-time-code" type="password"/>
            <Button onClick={() => action("verify")} disabled={loading || !/^\d{6}$/.test(otp)}>2. Verifikasi OTP</Button>
            <Button type="button" variant="outline" onClick={() => action("request")} disabled={loading}>Minta OTP baru jika kode kedaluwarsa atau habis percobaan</Button>
          </div>}
          {stage === "approved" && <div className="space-y-2 border rounded-md p-3">
            <p className="font-medium">Persetujuan Owner diterima, belum ada jurnal yang diposting.</p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-1"/>
              Saya memahami bahwa langkah berikutnya mencatat dua jurnal kompensasi pada database PROD khusus payment #856; ini belum mengubah mutasi bank menjadi MATCHED.
            </label>
            <Button onClick={() => action("execute")} disabled={loading || !confirm}>3. Eksekusi koreksi PROD</Button>
          </div>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {result && <p role="status" className="text-sm">{result}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
