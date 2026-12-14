import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getToken } from "@/lib/auth";

const API = "/api";
const TARGET = {
  repository: "Travelintrips/Sport-Center-Admin",
  pullRequest: 915,
  headSha: "a1ff588f06c78cd87ed3f0d045f9b4533c695809",
  environment: "production",
};
type Stage = "ready" | "otp_sent" | "approved";
type Result = {status?:string;code?:string;approvalId?:string;releaseReference?:string;target?:typeof TARGET};
function targetMatches(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const target = value as Partial<typeof TARGET>;
  return target.repository === TARGET.repository && target.pullRequest === TARGET.pullRequest &&
    target.headSha === TARGET.headSha && target.environment === TARGET.environment;
}
async function post(path:string,body:Record<string,unknown>):Promise<Result>{
  const response=await fetch(API+path,{method:"POST",headers:{Authorization:"Bearer "+getToken(),"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data:Result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.code??"HTTP "+response.status);
  return data;
}
export default function OwnerReleaseApprovalDev(){
  const [stage,setStage]=useState<Stage>("ready");
  const [otp,setOtp]=useState("");
  const [approvalId,setApprovalId]=useState<string|null>(null);
  const [reference,setReference]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [eligible,setEligible]=useState(false);
  const hostname=window.location.hostname.toLowerCase();
  const isDev=hostname==="localhost"||hostname==="127.0.0.1"||(hostname==="dev.cstlogistic.co.id"&&window.location.port==="8443");
  useEffect(()=>{
    if(!isDev)return;
    const controller=new AbortController();
    setEligible(false);
    void (async()=>{
      try {
        const response=await fetch(API+"/admin/release-approval/session-check",{headers:{Authorization:"Bearer "+getToken()},cache:"no-store",signal:controller.signal});
        const data=await response.json();
        if(controller.signal.aborted)return;
        if(!response.ok||data.eligible!==true||!targetMatches(data.target))throw new Error("RELEASE_APPROVAL_SESSION_OR_TARGET_DENIED");
        setEligible(true);
      } catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"SESSION_CHECK_FAILED");}
    })();
    return ()=>controller.abort();
  },[isDev]);
  async function requestOtp(){
    if(!eligible)return;
    setBusy(true);setError("");setMessage("");
    try{
      const result=await post("/admin/release-approval/otp/request",{});
      if(result.status!=="otp_sent"||!targetMatches(result.target))throw new Error("OTP_NOT_CONFIRMED");
      setStage("otp_sent");setOtp("");
      setMessage("OTP release khusus telah dikirim ke email Owner yang tersimpan. Berlaku 5 menit.");
    }catch(e){setError(e instanceof Error?e.message:"REQUEST_FAILED");}
    finally{setBusy(false);}
  }
  async function verifyOtp(){
    if(!eligible)return;
    if(!/^\d{6}$/.test(otp)){setError("Masukkan OTP enam digit.");return;}
    setBusy(true);setError("");setMessage("");
    try{
      const result=await post("/admin/release-approval/otp/verify",{code:otp});
      if(result.status!=="approved"||!targetMatches(result.target)||typeof result.approvalId!=="string"||!/^\d+$/.test(result.approvalId)||!result.releaseReference)throw new Error("APPROVAL_RECEIPT_MISSING");
      setApprovalId(result.approvalId);setReference(result.releaseReference);setStage("approved");setOtp("");
      setMessage("Persetujuan Owner tercatat untuk SHA yang ditampilkan. Ini belum menjalankan merge atau deployment.");
    }catch(e){setError(e instanceof Error?e.message:"VERIFY_FAILED");}
    finally{setBusy(false);}
  }
  if(!isDev)return <Card><CardHeader><CardTitle>Owner Release Approval — DEV only</CardTitle></CardHeader><CardContent>Halaman persetujuan release hanya tersedia pada domain DEV.</CardContent></Card>;
  return <div className="max-w-3xl space-y-4">
    <Card>
      <CardHeader><CardTitle>Persetujuan Owner — Sport Center Release</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">Persetujuan email OTP ini terikat pada satu repository, PR, SHA, dan target. OTP settlement atau OTP login tidak dapat dipakai di sini.</p>
        <dl className="grid gap-2 rounded-md border p-3 text-sm">
          <div><dt className="text-muted-foreground">Repository</dt><dd className="font-medium">{TARGET.repository}</dd></div>
          <div><dt className="text-muted-foreground">Pull Request</dt><dd className="font-medium">#{TARGET.pullRequest}</dd></div>
          <div><dt className="text-muted-foreground">Commit SHA</dt><dd className="break-all font-mono text-xs">{TARGET.headSha}</dd></div>
          <div><dt className="text-muted-foreground">Target</dt><dd className="font-medium">PROD (approval record only)</dd></div>
        </dl>
        {eligible&&stage==="ready"&&<Button onClick={requestOtp} disabled={busy}>{busy?"Mengirim...":"1. Kirim OTP Owner"}</Button>}
        {eligible&&stage==="otp_sent"&&<div className="space-y-2">
          <Label htmlFor="release-owner-otp">OTP email khusus release</Label>
          <Input id="release-owner-otp" value={otp} onChange={e=>setOtp(e.target.value.replace(/\D/g,"").slice(0,6))} inputMode="numeric" autoComplete="one-time-code" type="password" maxLength={6}/>
          <div className="flex flex-wrap gap-2"><Button onClick={verifyOtp} disabled={busy||!/^\d{6}$/.test(otp)}>{busy?"Memverifikasi...":"2. Verifikasi OTP"}</Button><Button variant="outline" onClick={requestOtp} disabled={busy}>Kirim ulang OTP</Button></div>
        </div>}
        {stage==="approved"&&<div className="rounded-md border p-3 space-y-2">
          <p className="font-semibold">Owner approval tercatat</p>
          <p className="text-sm">Approval ID: {approvalId}</p>
          <p className="break-all font-mono text-xs">{reference}</p>
          <p className="text-sm text-muted-foreground">Tidak ada tombol merge atau deployment pada halaman ini. Release tetap menunggu review independen, CI, preflight, dan proses deployment terpisah.</p>
        </div>}
        {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
        {message&&<p role="status" className="text-sm">{message}</p>}
      </CardContent>
    </Card>
  </div>;
}