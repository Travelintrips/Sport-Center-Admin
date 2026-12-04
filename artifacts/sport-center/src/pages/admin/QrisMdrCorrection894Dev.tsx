import { useEffect,useState } from "react";
import { Card,CardHeader,CardTitle,CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getToken } from "@/lib/auth";

const apiBase = import.meta.env.VITE_API_BASE_URL ?? "/api";
const allowedDevHost = () => {
  const host=window.location.hostname.toLowerCase();
  return host==="localhost" || host.startsWith("dev-") || host.startsWith("dev.");
};
type Result = {status?:string;code?:string;approvalId?:number;auditId?:number};
type Readiness = {readyForOtp:boolean;reasons:string[];environment?:string};
async function action(path:string,body:Record<string,unknown>):Promise<Result>{
  const response=await fetch(apiBase+path,{
    method:"POST",
    headers:{"Authorization":"Bearer "+getToken(),"Content-Type":"application/json"},
    body:JSON.stringify(body)
  });
  const data:Result=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.code??"HTTP "+response.status);
  return data;
}
export default function QrisMdrCorrection894Dev(){
  const [stage,setStage]=useState<"ready"|"otp_sent"|"approved"|"recorded">("ready");
  const [code,setCode]=useState("");
  const [approvalId,setApprovalId]=useState<number|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const [readiness,setReadiness]=useState<Readiness|null>(null);
  const [checkingReadiness,setCheckingReadiness]=useState(true);
  const endpoint="/admin/qris-mdr-corrections/dev";
  useEffect(()=>{
    if(!allowedDevHost()){setCheckingReadiness(false);return;}
    let active=true;
    fetch(apiBase+endpoint+"/readiness",{
      headers:{"Authorization":"Bearer "+getToken()}
    }).then(async response=>{
      const body:Readiness&{code?:string}=await response.json().catch(()=>({readyForOtp:false,reasons:["READINESS_UNAVAILABLE"]}));
      if(!response.ok)throw Error(body.code??"READINESS_HTTP_"+response.status);
      if(active)setReadiness(body);
    }).catch(err=>{
      if(active)setReadiness({readyForOtp:false,reasons:[err instanceof Error?err.message:"READINESS_UNAVAILABLE"]});
    }).finally(()=>{if(active)setCheckingReadiness(false);});
    return ()=>{active=false;};
  },[]);
  async function proceed(kind:"request"|"verify"|"execute"){
    setError("");setMessage("");setBusy(true);
    try{
      if(kind==="request"){
        if(readiness?.readyForOtp!==true)throw Error("Sumber DEV atau bukti laporan belum siap.");
        const result=await action(endpoint+"/otp/request",{});
        if(result.status!=="otp_sent")throw Error("QRIS894_OTP_NOT_SENT");
        setStage("otp_sent");setApprovalId(null);setConfirmed(false);setCode("");
        setMessage("OTP koreksi khusus dikirim ke email Owner. Berlaku 5 menit.");
      }else if(kind==="verify"){
        if(!/^\d{6}$/.test(code))throw Error("Masukkan 6 angka OTP yang benar.");
        const result=await action(endpoint+"/otp/verify",{code});
        if(result.status!=="approved" || !Number.isSafeInteger(result.approvalId))throw Error("QRIS894_APPROVAL_NOT_VERIFIED");
        setStage("approved");setApprovalId(result.approvalId!);setCode("");setConfirmed(false);
        setMessage("OTP terverifikasi. Belum ada jurnal atau pembayaran yang diubah.");
      }else{
        if(stage!=="approved" || !confirmed || !approvalId)throw Error("Perlu OTP Owner dan persetujuan koreksi eksplisit.");
        const result=await action(endpoint+"/execute",{approvalRequestId:approvalId});
        if(!["recorded_dev","already_corrected"].includes(result.status??""))throw Error("QRIS894_EXECUTION_NOT_CONFIRMED");
        setStage("recorded");setMessage("Koreksi DEV selesai: "+result.status+". Periksa ledger audit dan jurnal sebelum tindakan lain.");
      }
    }catch(e){setError(e instanceof Error?e.message:"Terjadi masalah.");}
    finally{setBusy(false);}
  }
  if(!allowedDevHost())return <Card className="max-w-2xl"><CardHeader><CardTitle>Koreksi QRIS — DEV Saja</CardTitle></CardHeader><CardContent>Halaman koreksi MDR tidak tersedia pada domain produksi.</CardContent></Card>;
  return <Card className="max-w-3xl">
    <CardHeader><CardTitle>Koreksi MDR QRIS Mandiri — DEV</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm">Khusus Owner/Super Admin. Angka bersumber dari laporan Mandiri 14 November 2026. Tindakan ini tidak menyetujui mutasi bank dan tidak mengubah PROD.</p>
      <div className="grid gap-2 rounded border p-3 text-sm sm:grid-cols-2">
        <span>Mutasi bank #434494</span><strong>Rp506.850</strong>
        <span>Gross keempat pembayaran</span><strong>Rp510.000</strong>
        <span>Diskon/MDR laporan Mandiri</span><strong>Rp3.150</strong>
        <span>Payment #895 / SC-1778</span><strong>MDR Rp0 → Rp700, Netto Rp99.300</strong>
        <span>Payment #896 / SC-1779</span><strong>Netto Rp0 → Rp30.000</strong>
      </div>
      <p className="text-sm">Bukti screenshot Mandiri sudah dikonfirmasi valid oleh pengguna untuk total settlement secara agregat. MDR Rp700 pada payment #895 adalah atribusi berdasarkan tarif Mandiri 0,7% dan total laporan; laporan tidak mencantumkan MDR per payment. OTP Owner khusus transaksi tetap wajib.</p>
      <div role="status" className="rounded border p-3 text-sm">
        {checkingReadiness ? "Memeriksa kesiapan CST-DEV (baca-saja)..." :
          readiness?.readyForOtp ? "Sumber DEV ditemukan; OTP dapat diminta setelah memeriksa bukti." :
          "Koreksi belum tersedia: "+(readiness?.reasons.join(", ")??"READINESS_UNAVAILABLE")}
      </div>
      <Button disabled={busy||checkingReadiness||!readiness?.readyForOtp||stage!=="ready"} onClick={()=>proceed("request")}>1. Kirim OTP Owner</Button>
      {stage==="otp_sent" && <div className="space-y-2">
        <label className="block text-sm" htmlFor="qris894-otp">OTP khusus koreksi</label>
        <Input id="qris894-otp" value={code} onChange={e=>setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" type="password" maxLength={6}/>
        <div className="flex gap-2">
          <Button disabled={busy||!/^\d{6}$/.test(code)} onClick={()=>proceed("verify")}>2. Verifikasi OTP</Button>
          <Button disabled={busy} variant="outline" onClick={()=>proceed("request")}>Kirim ulang OTP</Button>
        </div>
      </div>}
      {stage==="approved" && <div className="space-y-2 rounded border p-3">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          Saya menyetujui koreksi jurnal metadata MDR dan netto hanya pada CST-DEV, dengan audit lengkap dan tanpa persetujuan bank otomatis.
        </label>
        <Button disabled={busy||!confirmed} onClick={()=>proceed("execute")}>3. Eksekusi koreksi DEV</Button>
      </div>}
      {message && <p role="status" className="text-sm">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </CardContent>
  </Card>;
}
