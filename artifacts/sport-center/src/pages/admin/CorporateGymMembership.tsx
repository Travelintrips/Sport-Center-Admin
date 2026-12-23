import { useState, type FormEvent } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, Users, ReceiptText, Fingerprint, ArrowLeftRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { getToken } from "@/lib/auth";

type Company = { id: number; name: string; payment_terms_days: number | null };
type Contract = { id: number; company_name: string; company_id: number; contract_number: string; start_date: string; end_date: string; seat_count: number; rate_per_seat: string; top_days: number; billing_cycle: string; assigned_seats: number };
type Roster = { id: number; employee_code: string; employee_name: string; membership_id: number | null; replaced_at: string | null; x904_mapping: string };
type CreditState = { revision:string; approval:{approved_at:string;grace_days:number;proration:string;approved_company_limit:string}|null; requests:{id:number;period_key:string;subtotal_before_tax:string;reserved_gross:string;proposed_due_date:string;status:string;invoice_id:number|null;invoice_number:string|null;issued_on:string|null;due_on:string|null;grand_total:string|null;net_amount:string|null;pph_amount:string|null;public_entry_id:number|null;payment_status:string|null;remaining_amount:string|null;settlement_mutation_id:number|null}[]; replacements:{id:number;old_roster_id:number;new_employee_code:string;new_employee_name:string;desired_effective_date:string;status:string}[] };
type IssueReview={kind:"review";requestId:number;issueDate:string;dueDate:string;periodStart:string;periodEnd:string;reviewRevision:string;tax:{dpp:number;ppn:number;gross:number;pph:number;net:number}};
type IssueReceipt={invoiceId:number;invoiceNumber:string;entryId:number;paymentStatus:string;accessStatus:string;reused:boolean};
type Aging={asOf:string;totals:{gross:string;bankCash:string;withholding:string;outstanding:string;notDue:string;days1to30:string;days31to60:string;days61to90:string;over90:string};invoices:{invoiceId:number;invoiceNumber:string;dueDate:string;outstanding:string;status:string;bucket:string}[]};
type WithholdingProof={documentId:number;invoiceNumber:string;taxType:string;certificateReference:string;certificateDate:string;amount:number;sha256:string;reviewRevision:string;reviewed:boolean;allocated:boolean};
type SettlementReview={kind:"review";requestId:number;invoiceNumber:string;mutationId:number;bankDate:string;amount:number;remainingAfter:number;withholding:WithholdingProof|null;description:string;bankCoa:{code:string;name:string};reviewRevision:string};
type AccessState={queueEnabled:boolean;rows:{roster_id:number;registered:boolean;command_id:string|null;command_state:string|null;ack_group:string|null;target_group:number|null}[];enrollments:{id:number;roster_id:number|null;replacement_id:number|null;user_pin:string;state:string;command_id:string}[]};
type Preview = { contractNumber: string; periodStart: string; periodEnd: string; invoiceDate: string; dueDate: string; seatCount: number; ratePerSeat: number; subtotalBeforeTax: number; roster: Roster[] };
const root = (import.meta.env.VITE_API_BASE_URL ?? "/api") + "/corporate-gym/drafts";
const money = (amount: number | string) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(amount));
const today = () => new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const errText = (error: unknown) => error instanceof Error ? error.message : "Permintaan gagal";
async function api<T>(path = "", body?: object): Promise<T> {
  const response = await fetch(root + path, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data as T;
}
const fieldClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
export default function CorporateGymMembership() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<number | null>(null);
  const [financeOpen, setFinanceOpen] = useState(false);
  const [companyId, setCompanyId] = useState("");
  const [number, setNumber] = useState("");
  const [startDate, setStart] = useState(today);
  const [endDate, setEnd] = useState(today);
  const [seatCount, setSeats] = useState("1");
  const [rate, setRate] = useState("");
  const [top, setTop] = useState("30");
  const [cycle, setCycle] = useState("monthly");
  const [employeeName, setEmployeeName] = useState("");
  const [employeeCode, setEmployeeCode] = useState("");
  const [memberId, setMemberId] = useState("");
  const [replaces, setReplaces] = useState<number | null>(null);
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [month, setMonth] = useState(today().slice(0,7));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [grace,setGrace]=useState("");
  const [proration,setProration]=useState("");
  const [grossReservation,setGrossReservation]=useState("");
  const [effectiveDate,setEffectiveDate]=useState(today);
  const [issueReview,setIssueReview]=useState<IssueReview|null>(null);
  const [bankRequest,setBankRequest]=useState<number|null>(null);
  const [enrollTarget,setEnrollTarget]=useState<{rosterId:number|null;replacementId:number|null}|null>(null);
  const [enrollPin,setEnrollPin]=useState("");
  const [bankMutation,setBankMutation]=useState("");
  const [settlementReview,setSettlementReview]=useState<SettlementReview|null>(null);
  const [proofRequest,setProofRequest]=useState<number|null>(null);
  const [proofType,setProofType]=useState("");
  const [proofRef,setProofRef]=useState("");
  const [proofDay,setProofDay]=useState(today);
  const [proofFile,setProofFile]=useState<File|null>(null);
  const [proofConfirmed,setProofConfirmed]=useState(false);
  const enabled = import.meta.env.VITE_GYM_CORPORATE_DRAFT_ENABLED === "true";
  const companies = useQuery({ queryKey: ["gym-corporate-draft-companies"], queryFn: () => api<Company[]>("/companies"), enabled });
  const contracts = useQuery({ queryKey: ["gym-corporate-drafts"], queryFn: () => api<Contract[]>(), enabled });
  const roster = useQuery({ queryKey: ["gym-corporate-roster", selected], queryFn: () => api<Roster[]>(`/${selected}/roster`), enabled: enabled && selected !== null });
  const contract = contracts.data?.find(c => c.id === selected);
  const credit=useQuery({queryKey:["gym-corporate-credit",selected],queryFn:()=>api<CreditState>(`/${selected}/credit`),enabled:enabled&&selected!==null});
  const approved=!!credit.data?.approval;
  const aging=useQuery({queryKey:["cg-ar-aging",selected],queryFn:()=>api<Aging>(`/${selected}/ar-aging`),enabled:enabled&&selected!==null&&approved&&financeOpen,retry:false});
  const proofPath=`/${selected}/finance-request/${proofRequest}/withholding-proof`;
  const proofQuery=useQuery({queryKey:["cg-withholding-proof",selected,proofRequest],queryFn:()=>api<WithholdingProof|null>(proofPath),enabled:enabled&&selected!==null&&proofRequest!==null});
  const uploadProof=useMutation({mutationFn:async()=>{
    if(!proofFile||proofFile.size>524288)throw new Error("Pilih PDF maksimal 512 KB");
    const buffer=new Uint8Array(await proofFile.arrayBuffer());let binary="";
    for(const byte of buffer)binary+=String.fromCharCode(byte);
    const invoice=credit.data?.requests.find(i=>i.id===proofRequest);
    return api<WithholdingProof>(proofPath,{taxType:proofType,certificateReference:proofRef,certificateDate:proofDay,amount:Number(invoice?.pph_amount),pdfBase64:btoa(binary)});
  },onSuccess:async()=>{setProofFile(null);setProofConfirmed(false);setMessage("Bukti potong tersimpan privat, belum dialokasikan.");await proofQuery.refetch();},onError:e=>setMessage(errText(e))});
  const approveProof=useMutation({mutationFn:()=>api<WithholdingProof>(proofPath+"/confirm",{reviewRevision:proofQuery.data?.reviewRevision,confirmOriginal:proofConfirmed}),onSuccess:async()=>{setMessage("Bukti potong telah diperiksa Owner. Alokasi PPh terjadi bersama pelunasan terakhir.");await proofQuery.refetch();},onError:e=>setMessage(errText(e))});
  async function downloadProof(){
    try{
      const res=await fetch(root+proofPath+"/file",{headers:{Authorization:`Bearer ${getToken()}`}});
      if(!res.ok)throw new Error("Bukti potong tidak dapat diunduh");
      const url=URL.createObjectURL(await res.blob());const a=document.createElement("a");a.href=url;a.download="bukti-potong.pdf";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){setMessage(errText(e));}
  }
  const access=useQuery({queryKey:["gym-corporate-access",selected],queryFn:()=>api<AccessState>(`/${selected}/access`),enabled:enabled&&selected!==null&&approved});
  const refreshAccess=()=>qc.invalidateQueries({queryKey:["gym-corporate-access",selected]});
  const enroll=useMutation({mutationFn:()=>api(`/${selected}/enrollment`,{...enrollTarget,pin:enrollPin}),onSuccess:async()=>{setEnrollTarget(null);setEnrollPin("");setMessage("CREATE_USER masuk antrean QA. Tunggu ACK dan snapshot Group 2 disabled.");await refreshAccess();},onError:e=>setMessage(errText(e))});
  const confirmEnrollment=useMutation({mutationFn:(eid:number)=>api(`/${selected}/enrollment/${eid}/confirm`,{}),onSuccess:async()=>{setMessage("Enrollment terverifikasi, Group 2 dan akun disabled; belum berhak akses fisik.");await refreshAccess();},onError:e=>setMessage(errText(e))});
  const registerAccess=useMutation({mutationFn:(rid:number)=>api(`/${selected}/roster/${rid}/register-x904`,{}),onSuccess:async()=>{setMessage("Mapping corporate terverifikasi. Pendaftaran tidak mengaktifkan akses.");await refreshAccess();},onError:e=>setMessage(errText(e))});
  const reviewAccess=useMutation({mutationFn:(rid:number)=>api<{status:string;targetGroup?:number;reason?:string}>(`/${selected}/roster/${rid}/access-review`,{}),onSuccess:async r=>{setMessage(`X904: ${r.status}${r.targetGroup?` · Group ${r.targetGroup}`:""}${r.reason?` · ${r.reason}`:""}`);await refreshAccess();},onError:e=>setMessage(errText(e))});
  const completeReplace=useMutation({mutationFn:(rid:number)=>api(`/${selected}/replacement-request/${rid}/complete`,{}),onSuccess:async()=>{setPreview(null);setMessage("Slot diganti setelah ACK Group 2; invoice dan kuota tetap.");await Promise.all([refreshCredit(),refreshAccess(),qc.invalidateQueries({queryKey:["gym-corporate-roster",selected]}),qc.invalidateQueries({queryKey:["gym-corporate-drafts"]})]);},onError:e=>setMessage(errText(e))});
  const reviewBank=useMutation({mutationFn:()=>api<SettlementReview|{kind:"settled"}>(`/${selected}/finance-request/${bankRequest}/settlement-review`,{mutationId:Number(bankMutation)}),onSuccess:r=>{if(r.kind==="review"){setSettlementReview(r);setMessage("");}else{setSettlementReview(null);setMessage("Mutasi bank ini sudah direkonsiliasi.");}},onError:e=>{setSettlementReview(null);setMessage(errText(e));}});
  const settleBank=useMutation({mutationFn:(r:SettlementReview)=>api(`/${selected}/finance-request/${r.requestId}/settle`,{mutationId:r.mutationId,reviewRevision:r.reviewRevision}),onSuccess:async()=>{setMessage("Mutasi bank direkonsiliasi dan saldo piutang diperbarui; tidak ada jurnal pendapatan kedua.");setSettlementReview(null);setBankRequest(null);await Promise.all([refreshCredit(),aging.refetch()]);},onError:e=>{setSettlementReview(null);setMessage(errText(e));}});

  const refreshCredit=()=>qc.invalidateQueries({queryKey:["gym-corporate-credit",selected]});
  const approve=useMutation({mutationFn:()=>api(`/${selected}/approve-credit`,{rosterRevision:credit.data?.revision,graceDays:Number(grace),proration}),onSuccess:async()=>{setPreview(null);setMessage("Persetujuan kredit tersimpan. Belum ada penerbitan invoice atau aktivasi X904.");await refreshCredit();},onError:e=>setMessage(errText(e))});
  const requestFinance=useMutation({mutationFn:()=>api(`/${selected}/finance-request`,{rosterRevision:credit.data?.revision,periodMonth:month,grossReservation:Number(grossReservation)}),onSuccess:async()=>{setMessage("Permintaan Finance tersimpan, belum menjadi invoice atau AR.");await refreshCredit();},onError:e=>setMessage(errText(e))});
  const reviewFinance=useMutation({mutationFn:(requestId:number)=>api<IssueReview|{kind:"issued"}>(`/${selected}/finance-request/${requestId}/review`),onSuccess:r=>{if(r.kind==="review"){setIssueReview(r);setMessage("");}else{setIssueReview(null);setMessage("Invoice sudah terbit.");}},onError:e=>{setIssueReview(null);setMessage(errText(e));}});
  const issueFinance=useMutation({mutationFn:(review:IssueReview)=>api<IssueReceipt>(`/${selected}/finance-request/${review.requestId}/issue`,{reviewRevision:review.reviewRevision}),onSuccess:async r=>{setIssueReview(null);setMessage(`Invoice ${r.invoiceNumber} terbit; AR dicatat, pembayaran belum lunas dan akses X904 belum diberikan.`);await Promise.all([refreshCredit(),aging.refetch()]);},onError:e=>{setIssueReview(null);setMessage(errText(e));}});

  const create = useMutation({
    mutationFn: () => api<{ id: number }>("", { companyId: Number(companyId), contractNumber: number, startDate, endDate, seatCount: Number(seatCount), ratePerSeat: Number(rate), topDays: Number(top), billingCycle: cycle }),
    onSuccess: async data => { selectContract(data.id, startDate, endDate); setNumber(""); setPreview(null); setReplaces(null); setMessage("Draft kontrak disimpan"); await qc.invalidateQueries({ queryKey: ["gym-corporate-drafts"] }); },
    onError: error => setMessage(errText(error)),
  });
  const add = useMutation({
    mutationFn: () => approved ? api(`/${selected}/replacement-request`,{employeeCode,employeeName,membershipId:memberId?Number(memberId):null,oldRosterId:replaces,effectiveDate,rosterRevision:credit.data?.revision}) : api(`/${selected}/roster`, { employeeCode, employeeName, membershipId: memberId ? Number(memberId) : null, replacesId: replaces }),
    onSuccess: async () => { setPreview(null); setReplaces(null); setEmployeeName(""); setEmployeeCode(""); setMemberId(""); setMessage(approved?"Permintaan penggantian disimpan; akses lama dan kuota belum diubah.":"Daftar karyawan draft diperbarui; akses mesin tidak berubah"); await Promise.all([qc.invalidateQueries({ queryKey: ["gym-corporate-drafts"] }), qc.invalidateQueries({ queryKey: ["gym-corporate-roster", selected] }),refreshCredit()]); },
    onError: error => setMessage(errText(error)),
  });
  const calculate = useMutation({
    mutationFn: () => api<Preview>(`/${selected}/invoice-preview`, { invoiceDate, periodMonth: month }),
    onSuccess: data => { setPreview(data); setMessage(""); },
    onError: error => { setPreview(null); setMessage(errText(error)); },
  });
  if (!enabled) return <div className="p-6">Modul Corporate Membership belum diaktifkan.</div>;
  function selectContract(id: number, start?: string, end?: string) { setSelected(id); setFinanceOpen(false); const current=today().slice(0,7); const first=start?.slice(0,7); const last=end?.slice(0,7); setMonth(first&&current<first?first:last&&current>last?last:current); setReplaces(null); setPreview(null); setMessage(""); setEmployeeName(""); setEmployeeCode(""); setMemberId(""); setGrace("");setProration("");setGrossReservation("");setIssueReview(null);setBankRequest(null);setBankMutation("");setSettlementReview(null);setProofRequest(null);setProofFile(null);setProofConfirmed(false);setEnrollTarget(null);setEnrollPin(""); }
  function submit(e: FormEvent, callback: () => void) { e.preventDefault(); setMessage(""); callback(); }
  const busy = create.isPending || add.isPending || calculate.isPending || approve.isPending || requestFinance.isPending || reviewFinance.isPending || issueFinance.isPending || registerAccess.isPending || reviewAccess.isPending || completeReplace.isPending || reviewBank.isPending || settleBank.isPending || enroll.isPending || confirmEnrollment.isPending || uploadProof.isPending || approveProof.isPending;
  return <div className="space-y-5 p-4 md:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-bold">GYM Corporate Membership</h1><p className="text-sm text-muted-foreground">Kontrak perusahaan, kuota karyawan, tarif dan TOP</p></div>
      <Badge variant="outline" className="text-amber-700 border-amber-300">QA DEV · Akses fisik OFF</Badge>
    </div>
    {(companies.isError || contracts.isError || roster.isError || credit.isError) && <p role="alert" className="rounded-md border border-red-300 p-3 text-sm text-red-700">{errText(companies.error ?? contracts.error ?? roster.error ?? credit.error)}</p>}
    {message && <p role="status" className="rounded-md border p-3 text-sm">{message}</p>}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Card><CardContent className="space-y-4 p-4">
        <h2 className="flex items-center gap-2 font-semibold"><Building2 size={18}/> Kontrak baru</h2>
        <form onSubmit={e => submit(e, () => create.mutate())} className="space-y-3">
          <div><Label htmlFor="cg-company">Perusahaan</Label><select id="cg-company" className={fieldClass} required value={companyId} onChange={e => { setCompanyId(e.target.value); const found=companies.data?.find(c => c.id === Number(e.target.value)); if (found?.payment_terms_days != null) setTop(String(found.payment_terms_days)); }}><option value="">Pilih perusahaan</option>{companies.data?.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div><Label htmlFor="cg-number">Nomor kontrak</Label><Input id="cg-number" required maxLength={100} value={number} onChange={e => setNumber(e.target.value)}/></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label htmlFor="cg-start">Mulai</Label><Input id="cg-start" type="date" required value={startDate} onChange={e => setStart(e.target.value)}/></div>
            <div><Label htmlFor="cg-end">Berakhir</Label><Input id="cg-end" type="date" required min={startDate} value={endDate} onChange={e => setEnd(e.target.value)}/></div>
            <div><Label htmlFor="cg-seats">Kuota karyawan</Label><Input id="cg-seats" type="number" required min={1} max={10000} step={1} value={seatCount} onChange={e => setSeats(e.target.value)}/></div>
            <div><Label htmlFor="cg-rate">Tarif per karyawan (Rp)</Label><Input id="cg-rate" type="number" required min={1} max={100000000} step={1} value={rate} onChange={e => setRate(e.target.value)}/></div>
            <div><Label htmlFor="cg-top">TOP (hari)</Label><Input id="cg-top" type="number" required min={0} max={365} step={1} value={top} onChange={e => setTop(e.target.value)}/></div>
            <div><Label htmlFor="cg-cycle">Siklus tagihan</Label><select id="cg-cycle" className={fieldClass} value={cycle} onChange={e => setCycle(e.target.value)}><option value="monthly">Bulanan</option><option value="contract">Sekali per kontrak</option></select></div>
          </div>
          <div className="rounded-lg bg-muted p-3 text-sm"><span>Subtotal / siklus sebelum pajak</span><p className="mt-1 text-xl font-bold">{money(Number(rate)*Number(seatCount))}</p><p className="text-xs text-muted-foreground">Kuota tetap; penggantian tidak menambah tarif.</p></div>
          <Button type="submit" disabled={busy || companies.isLoading}>Simpan Draft Kontrak</Button>
        </form>
      </CardContent></Card>
      <Card><CardContent className="space-y-3 p-4">
        <h2 className="flex items-center gap-2 font-semibold"><Users size={18}/> Daftar kontrak</h2>
        {contracts.isLoading ? <p>Memuat...</p> : contracts.data?.length === 0 ? <p className="text-sm text-muted-foreground">Belum ada draft kontrak.</p> : null}
        <div className="space-y-2">
          {contracts.data?.map(c => <button disabled={busy} key={c.id} type="button" onClick={() => selectContract(c.id,c.start_date,c.end_date)} className={`w-full rounded-lg border p-3 text-left text-sm transition-colors ${selected===c.id ? "border-primary bg-primary/5" : "hover:bg-muted"}`}>
            <div className="flex items-center justify-between"><span className="font-semibold">{c.company_name}</span><Badge variant="outline">{c.assigned_seats}/{c.seat_count} karyawan</Badge></div>
            <p className="text-muted-foreground">{c.contract_number} · TOP {c.top_days} hari</p>
            <p>{c.start_date} — {c.end_date} · {money(c.rate_per_seat)}/orang</p>
          </button>)}
        </div>
      </CardContent></Card>
    </div>
    {contract && <>
      <Card><CardContent className="space-y-4 p-4">
        <div><h2 className="flex items-center gap-2 font-semibold"><Fingerprint size={18}/> Daftar karyawan · {contract.company_name}</h2><p className="text-sm text-muted-foreground">Member GYM yang sudah ada dapat dirujuk melalui ID. Mapping X904 tidak berarti akses aktif.</p></div>
        <form onSubmit={e => submit(e, () => add.mutate())} className="grid gap-3 md:grid-cols-4 items-end">
          <div><Label htmlFor="cg-employee-code">NIK karyawan</Label><Input id="cg-employee-code" required maxLength={100} value={employeeCode} onChange={e => setEmployeeCode(e.target.value)}/></div>
          <div><Label htmlFor="cg-employee-name">Nama karyawan</Label><Input id="cg-employee-name" required maxLength={200} value={employeeName} onChange={e => setEmployeeName(e.target.value)}/></div>
          <div><Label htmlFor="cg-member-id">ID member GYM (opsional)</Label><Input id="cg-member-id" type="number" min={1} step={1} value={memberId} onChange={e => setMemberId(e.target.value)}/></div>
          <div className="flex gap-2"><Button type="submit" disabled={busy || credit.isLoading || credit.isError || (replaces===null && (approved||contract.assigned_seats>=contract.seat_count))}>{replaces ? (approved?"Ajukan Penggantian":"Simpan Pengganti Draft") : "Tambah Karyawan"}</Button>{replaces && <Button variant="outline" type="button" disabled={busy} onClick={() => setReplaces(null)}>Batal</Button>}</div>
        </form>
        {approved && replaces!==null && <div><Label htmlFor="cg-effective">Tanggal efektif yang diajukan</Label><Input id="cg-effective" type="date" required min={contract.start_date} max={contract.end_date} value={effectiveDate} onChange={e=>setEffectiveDate(e.target.value)}/></div>}
        {replaces && <p className="text-sm text-amber-700">Mengganti {roster.data?.find(r=>r.id===replaces)?.employee_name}. Histori dipertahankan, belum ada perintah X904.</p>}
        {roster.isLoading && <p>Memuat karyawan...</p>}
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-left text-muted-foreground"><tr><th className="p-2">NIK</th><th className="p-2">Nama</th><th className="p-2">Member ID</th><th className="p-2">Mapping X904</th><th className="p-2">Status draft</th><th className="p-2">Aksi</th></tr></thead>
          <tbody>{roster.data?.map(r => <tr key={r.id} className="border-t"><td className="p-2">{r.employee_code}</td><td className="p-2">{r.employee_name}</td><td className="p-2">{r.membership_id ?? "Belum terhubung"}</td><td className="p-2">{r.x904_mapping==="mapping_exists" ? "Mapping ditemukan" : r.x904_mapping==="review_required" ? "Perlu verifikasi" : "Belum terhubung"}</td><td className="p-2"><Badge variant="outline">{r.replaced_at ? "Diganti · histori" : "Terdaftar di draft"}</Badge></td><td className="p-2">{!r.replaced_at && <Button variant="outline" size="sm" disabled={busy} onClick={() => {setReplaces(r.id);setEmployeeCode("");setEmployeeName("");setMemberId("");}}><ArrowLeftRight size={14} className="mr-1"/> Ganti</Button>}</td></tr>)}</tbody>
        </table></div>
      </CardContent></Card>
      <Card><CardContent className="space-y-4 p-4">
        <div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold">Persetujuan kredit dan kebijakan kontrak</h2><Badge variant="outline">{approved?"Kredit disetujui · akses belum aktif":"Belum disetujui"}</Badge></div>
        {!approved ? <form className="grid gap-3 md:grid-cols-3 items-end" onSubmit={e=>submit(e,()=>approve.mutate())}>
          <div><Label htmlFor="cg-grace">Tenggang setelah jatuh tempo (hari)</Label><Input id="cg-grace" required type="number" min={0} max={30} step={1} value={grace} onChange={e=>setGrace(e.target.value)} placeholder="Pilih 0–30"/></div>
          <div><Label htmlFor="cg-prorata">Periode bulan tidak penuh</Label><select id="cg-prorata" required className={fieldClass} value={proration} onChange={e=>setProration(e.target.value)}><option value="">Pilih kebijakan</option><option value="full_period">Tarif penuh</option>{contract.billing_cycle==="monthly"&&<option value="daily">Prorata harian</option>}</select></div>
          <Button type="submit" disabled={busy||!credit.data||contract.assigned_seats!==contract.seat_count||grace===""||proration===""}>Setujui Kredit (Owner/Super Admin)</Button>
        </form>: <div className="space-y-2 text-sm"><p>Limit disetujui {money(credit.data!.approval!.approved_company_limit)} · Tenggang {credit.data!.approval!.grace_days} hari · {credit.data!.approval!.proration==="daily"?"Prorata harian":"Tarif penuh"}</p><p>Kontrak dan roster sudah terkunci. Penggantian diajukan melalui daftar karyawan; tidak ada tindakan mesin sebelum verifikasi.</p></div>}
        {approved&&<div className="rounded border p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="font-semibold">Finance dan rekonsiliasi</h3><p className="text-sm text-muted-foreground">Terpisah dari kontrak, roster dan preview Sport Center. Buka hanya untuk memproses Finance.</p></div>
            <Button type="button" variant="outline" disabled={busy} aria-expanded={financeOpen} onClick={()=>{setFinanceOpen(v=>!v);setIssueReview(null);setBankRequest(null);setSettlementReview(null);setProofRequest(null);setProofFile(null);setProofConfirmed(false);}}>{financeOpen?"Tutup Finance":"Buka Finance"}</Button>
          </div>
        </div>}
        {approved&&financeOpen&&<>
        <form className="flex flex-wrap gap-3 items-end border-t pt-3" onSubmit={e=>submit(e,()=>requestFinance.mutate())}>
          {contract.billing_cycle==="monthly"&&<div><Label htmlFor="cg-fin-month">Bulan yang diminta</Label><Input id="cg-fin-month" type="month" required disabled={busy} value={month} onChange={e=>{setMonth(e.target.value);setPreview(null);}}/></div>}
          <div><Label htmlFor="cg-reserve">Reservasi bruto maksimum (Rp)</Label><Input id="cg-reserve" type="number" min={1} step={1} required value={grossReservation} onChange={e=>setGrossReservation(e.target.value)}/></div>
          <Button type="submit" disabled={busy}>Ajukan Invoice ke Finance</Button>
        </form>
        {aging.isError&&<p role="alert" className="text-sm text-destructive">Laporan AR tidak tersedia. Kontrak, roster dan preview Sport Center tetap dapat digunakan.</p>}
        {aging.data&&<section className="rounded border p-3 space-y-2 text-sm"><h3 className="font-semibold">AR Aging · {aging.data.asOf}</h3><p>Bruto {money(aging.data.totals.gross)} · Kas {money(aging.data.totals.bankCash)} · Bukti potong {money(aging.data.totals.withholding)}</p><p className="font-semibold">Piutang bruto tersisa {money(aging.data.totals.outstanding)}</p><dl className="grid grid-cols-2 gap-2 md:grid-cols-5">{([["Belum jatuh tempo",aging.data.totals.notDue],["1–30 hari",aging.data.totals.days1to30],["31–60 hari",aging.data.totals.days31to60],["61–90 hari",aging.data.totals.days61to90],[">90 hari",aging.data.totals.over90]]).map(([label,value])=><div key={label} className="rounded bg-muted p-2"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{money(value)}</dd></div>)}</dl><p className="text-muted-foreground">Saldo bruto termasuk PPh yang belum dialokasikan; posisi saat ini, bukan histori tanggal mundur.</p></section>}
        {!!credit.data?.requests.length&&<div className="space-y-2"><h3 className="text-sm font-semibold">Permintaan dan invoice Finance</h3>{credit.data.requests.map(i=><div key={i.id} className="rounded border p-3 text-sm space-y-2"><p>#{i.id} · {i.period_key} · Subtotal {money(i.subtotal_before_tax)} · Reservasi {money(i.reserved_gross)}</p>
          {i.status==="issued"?<p className="font-medium">Invoice {i.invoice_number} · Bruto {money(i.grand_total??0)} · Tagihan {money(i.net_amount??0)} · Jatuh tempo {i.due_on} · AR #{i.public_entry_id} · {i.payment_status==="paid"?"Lunas":i.payment_status==="partial_paid"?`Bayar sebagian · Sisa ${money(i.remaining_amount??0)}`:"Belum lunas"}{i.settlement_mutation_id?` · Mutasi #${i.settlement_mutation_id}`:""}</p>:<Button variant="outline" disabled={busy} onClick={()=>reviewFinance.mutate(i.id)}>Review Penerbitan Invoice</Button>}
        {i.status==="issued"&&i.payment_status!=="paid"&&<Button variant="outline" disabled={busy} onClick={()=>{setBankRequest(i.id);setBankMutation("");setSettlementReview(null);}}>Rekonsiliasi Bank</Button>}
        {i.status==="issued"&&Number(i.pph_amount)>0&&<Button className="ml-2" variant="outline" disabled={busy} onClick={()=>{setProofRequest(i.id);setProofFile(null);setProofType("");setProofRef("");setProofDay(today());setProofConfirmed(false);}}>Bukti Potong PPh</Button>}
        </div>)}</div>}
        {proofRequest!==null&&<div className="rounded border p-3 space-y-3 text-sm">
          <div className="flex items-center justify-between"><h3 className="font-semibold">Bukti potong customer · Invoice {credit.data?.requests.find(i=>i.id===proofRequest)?.invoice_number}</h3><Button variant="outline" size="sm" disabled={busy} onClick={()=>{setProofRequest(null);setProofFile(null);}}>Tutup</Button></div>
          {proofQuery.isError?<p>{errText(proofQuery.error)}</p>:proofQuery.isLoading?<p>Memuat bukti potong…</p>:proofQuery.data?<div className="space-y-2">
            <p>{proofQuery.data.certificateReference} · {proofQuery.data.taxType.toUpperCase()} · {proofQuery.data.certificateDate} · {money(proofQuery.data.amount)}</p>
            <p>{proofQuery.data.allocated?"Sudah dialokasikan":proofQuery.data.reviewed?"Sudah diperiksa Owner":"Menunggu pemeriksaan Owner"}</p>
            <Button variant="outline" onClick={()=>void downloadProof()}>Unduh PDF untuk pemeriksaan</Button>
            {!proofQuery.data.reviewed&&<><label className="flex items-center gap-2"><input type="checkbox" checked={proofConfirmed} onChange={e=>setProofConfirmed(e.target.checked)}/>Saya telah memeriksa dokumen asli, perusahaan, invoice, jenis pajak dan nominal.</label><Button disabled={busy||!proofConfirmed} onClick={()=>approveProof.mutate()}>Konfirmasi Bukti (Owner)</Button></>}
          </div>:<form className="space-y-2" onSubmit={e=>submit(e,()=>uploadProof.mutate())}>
            <p>Nominal sesuai invoice: <strong>{money(credit.data?.requests.find(i=>i.id===proofRequest)?.pph_amount??0)}</strong></p>
            <div><Label htmlFor="cg-proof-type">Jenis sesuai bukti asli</Label><select className={fieldClass} id="cg-proof-type" required value={proofType} onChange={e=>setProofType(e.target.value)}><option value="">Pilih sesuai dokumen</option><option value="pph22">PPh 22</option><option value="pph23">PPh 23</option></select></div>
            <div><Label htmlFor="cg-proof-ref">Nomor bukti potong</Label><Input id="cg-proof-ref" required value={proofRef} onChange={e=>setProofRef(e.target.value)}/></div>
            <div><Label htmlFor="cg-proof-date">Tanggal bukti</Label><Input id="cg-proof-date" required type="date" value={proofDay} onChange={e=>setProofDay(e.target.value)}/></div>
            <div><Label htmlFor="cg-proof-file">PDF asli (maks. 512 KB)</Label><Input id="cg-proof-file" required type="file" accept="application/pdf" onChange={e=>setProofFile(e.target.files?.[0]??null)}/></div>
            <Button disabled={busy||!proofFile||!proofType} type="submit">Simpan Bukti Privat</Button>
          </form>}
        </div>}
        {bankRequest!==null&&<form className="rounded border p-3 flex flex-wrap items-end gap-3" onSubmit={e=>submit(e,()=>reviewBank.mutate())}>
          <div><Label htmlFor="cg-bank">ID mutasi canonical CST</Label><Input id="cg-bank" required type="number" min={1} step={1} value={bankMutation} onChange={e=>{setBankMutation(e.target.value);setSettlementReview(null);}}/></div>
          <Button disabled={busy} type="submit">Review Mutasi Bank</Button><Button variant="outline" type="button" disabled={busy} onClick={()=>{setBankRequest(null);setSettlementReview(null);}}>Batal</Button>
        </form>}
        {settlementReview&&<div className="rounded border p-3 text-sm space-y-2"><h3 className="font-semibold">Konfirmasi rekonsiliasi</h3><p>{settlementReview.invoiceNumber} · Mutasi #{settlementReview.mutationId} · {settlementReview.bankDate}</p><p>{settlementReview.description} · {settlementReview.bankCoa.name}</p><strong>{money(settlementReview.amount)}</strong><p>Sisa tagihan tunai setelah alokasi: {money(settlementReview.remainingAfter)}</p><p>Debit bank / kredit piutang. Tidak membuat mutasi baru.</p>{settlementReview.withholding&&<p>Alokasi PPh terpisah {money(settlementReview.withholding.amount)} · Bukti {settlementReview.withholding.certificateReference}</p>}<Button disabled={busy} onClick={()=>settleBank.mutate(settlementReview)}>Konfirmasi Rekonsiliasi (Owner)</Button></div>}
        {issueReview&&<div className="rounded-lg border p-4 space-y-2"><h3 className="font-semibold">Review invoice sebelum terbit</h3>
          <p className="text-sm">Periode {issueReview.periodStart} — {issueReview.periodEnd} · Terbit {issueReview.issueDate} · TOP sampai {issueReview.dueDate}</p>
          <div className="grid grid-cols-2 gap-2 text-sm"><span>DPP</span><strong>{money(issueReview.tax.dpp)}</strong><span>PPN</span><strong>{money(issueReview.tax.ppn)}</strong><span>Bruto/AR</span><strong>{money(issueReview.tax.gross)}</strong><span>PPh</span><strong>{money(issueReview.tax.pph)}</strong><span>Tagihan bersih</span><strong>{money(issueReview.tax.net)}</strong></div>
          <p className="text-sm text-muted-foreground">Penerbitan akan mencatat piutang, bukan penerimaan bank. Akses X904 tetap belum diaktifkan.</p>
          <div className="flex gap-2"><Button disabled={busy} onClick={()=>issueFinance.mutate(issueReview)}>Terbitkan Invoice dan AR (Owner)</Button><Button variant="outline" disabled={busy} onClick={()=>setIssueReview(null)}>Batal</Button></div>
        </div>}
        </>}
        {!!credit.data?.replacements.length&&<div className="space-y-2"><h3 className="text-sm font-semibold">Penggantian karyawan</h3>{credit.data.replacements.map(r=><div key={r.id} className="rounded border p-2 text-sm space-y-2"><p>#{r.id} · {roster.data?.find(e=>e.id===r.old_roster_id)?.employee_name} → {r.new_employee_name} · {r.desired_effective_date} · {r.status==="completed"?"Selesai":"Menunggu ACK"}</p>{r.status!=="completed"&&<><Button variant="outline" size="sm" disabled={busy||!access.data?.queueEnabled} onClick={()=>completeReplace.mutate(r.id)}>Selesaikan setelah ACK Group 2</Button>{!access.data?.enrollments.some(e=>e.replacement_id===r.id)&&<Button className="ml-2" variant="outline" size="sm" disabled={busy||!access.data?.queueEnabled} onClick={()=>{setEnrollTarget({rosterId:null,replacementId:r.id});setEnrollPin("");}}>Enrollment PIN baru pengganti</Button>}</>}</div>)}</div>}
      </CardContent></Card>
      {approved&&<Card><CardContent className="space-y-3 p-4">
        <h2 className="font-semibold">Akses X904 corporate</h2><p className="text-sm text-muted-foreground">Gunakan mapping membership existing atau CREATE_USER deny-first untuk PIN baru. Command fisik tetap OFF; hanya QA terisolasi dapat mengantrikan perintah.</p>
        {access.isError&&<p className="text-sm text-red-700">{errText(access.error)}</p>}
        {roster.data?.filter(r=>!r.replaced_at).map(r=>{const x=access.data?.rows.find(a=>a.roster_id===r.id);return <div key={r.id} className="rounded border p-3 flex flex-wrap gap-2 items-center justify-between text-sm"><div><strong>{r.employee_name}</strong><p>{x?.registered?"Mapping corporate terdaftar":"Belum diregistrasi"}{x?.command_state?` · ${x.command_state} · target Group ${x.target_group}`:""}{x?.ack_group?` · ACK Group ${x.ack_group} (perlu snapshot baru)`:""}</p></div><div className="flex gap-2">{!x?.registered?(r.membership_id?<Button size="sm" variant="outline" disabled={busy} onClick={()=>registerAccess.mutate(r.id)}>Registrasi Mapping X904</Button>:!access.data?.enrollments.some(e=>e.roster_id===r.id)&&<Button size="sm" variant="outline" disabled={busy||!access.data?.queueEnabled} onClick={()=>{setEnrollTarget({rosterId:r.id,replacementId:null});setEnrollPin("");}}>Enrollment PIN baru</Button>):<Button size="sm" variant="outline" disabled={busy||!access.data?.queueEnabled} onClick={()=>reviewAccess.mutate(r.id)}>Evaluasi Akses / ACK</Button>}</div></div>;})}
        {enrollTarget&&<form className="flex flex-wrap items-end gap-3 rounded border p-3" onSubmit={e=>submit(e,()=>enroll.mutate())}>
          <div><Label htmlFor="cg-enroll-pin">PIN baru 3 digit</Label><Input id="cg-enroll-pin" required inputMode="numeric" pattern="[1-9][0-9]{2}" maxLength={3} value={enrollPin} onChange={e=>setEnrollPin(e.target.value)}/></div>
          <Button type="submit" disabled={busy||!access.data?.queueEnabled}>Ajukan CREATE_USER (QA)</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setEnrollTarget(null);setEnrollPin("");}}>Batal</Button>
        </form>}
        {access.data?.enrollments.map(e=><div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"><p>Enrollment #{e.id} · PIN {e.user_pin} · {e.state} {e.replacement_id?`· Pengganti #${e.replacement_id}`:""}</p><Button variant="outline" size="sm" disabled={busy||e.state!=="completed"} onClick={()=>confirmEnrollment.mutate(e.id)}>Verifikasi ACK dan snapshot</Button></div>)}
      </CardContent></Card>}
      <Card><CardContent className="space-y-4 p-4">
        <h2 className="flex items-center gap-2 font-semibold"><ReceiptText size={18}/> Preview invoice gabungan</h2>
        <form onSubmit={e => submit(e, () => calculate.mutate())} className="flex flex-wrap items-end gap-3">
          <div><Label htmlFor="cg-invoice-date">Tanggal invoice</Label><Input id="cg-invoice-date" type="date" required disabled={busy} value={invoiceDate} onChange={e => { setInvoiceDate(e.target.value); setPreview(null); }}/></div>
          {contract.billing_cycle==="monthly" && <div><Label htmlFor="cg-month">Bulan tagihan</Label><Input id="cg-month" type="month" required disabled={busy} value={month} onChange={e => { setMonth(e.target.value); setPreview(null); }}/></div>}
          <Button type="submit" disabled={busy}>Hitung Preview</Button>
        </form>
        {preview && <div className="rounded-lg border p-4 space-y-2">
          <p className="font-semibold">{contract.company_name} · {preview.contractNumber}</p><p className="text-sm">Periode {preview.periodStart} — {preview.periodEnd}</p><p className="text-sm">Tanggal invoice {preview.invoiceDate} · Jatuh tempo {preview.dueDate}</p>
          <div className="flex justify-between border-y py-3"><span>{preview.seatCount} karyawan × {money(preview.ratePerSeat)}</span><strong>{money(preview.subtotalBeforeTax)}</strong></div>
          <p className="text-sm text-muted-foreground">Subtotal sebelum pajak; nomor invoice, AR, GL, pembayaran dan akses X904 belum diterbitkan. {approved && credit.data?.approval?.proration==="daily" ? "Prorata harian sesuai persetujuan." : "Tarif bulanan tidak diprorata."}</p>
          <ul className="grid sm:grid-cols-2 md:grid-cols-3 gap-1 text-sm">{preview.roster.map(r => <li key={r.id}>{r.employee_code} · {r.employee_name}</li>)}</ul>
        </div>}
      </CardContent></Card>
    </>}
  </div>;
}
