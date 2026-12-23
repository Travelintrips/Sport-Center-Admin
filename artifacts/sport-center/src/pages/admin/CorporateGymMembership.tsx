import { useState, type FormEvent } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, Users, ReceiptText, Fingerprint, ArrowLeftRight, Printer } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { getToken } from "@/lib/auth";

type Company = { id: number; name: string; payment_terms_days: number | null };
type Contract = { id: number; company_name: string; company_id: number; contract_number: string; start_date: string; end_date: string; seat_count: number; rate_per_seat: string; top_days: number; billing_cycle: string; assigned_seats: number };
type Roster = { id: number; employee_code: string; employee_name: string; membership_id: number | null; replaced_at: string | null; x904_mapping: string };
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
// Build a standalone document from the existing preview; never copy employee identifiers or issue an invoice.
function printDraft(company: string, preview: Preview) {
  const popup = window.open("", "_blank", "popup,width=900,height=700");
  if (!popup) return false;
  popup.opener = null;
  const doc = popup.document;
  doc.title = "DRAFT — Preview invoice Corporate Membership";
  doc.documentElement.lang = "id";
  const style = doc.createElement("style");
  style.textContent = "@page{size:A4 portrait;margin:12mm}*{box-sizing:border-box}body{font:14px/1.45 system-ui,sans-serif;color:#171717;background:#fff;max-width:186mm;margin:24px auto;padding:0 16px}h1{font-size:20px;line-height:1.25;margin:0 0 8px;padding:10px 12px;border:2px solid #9b2c2c;color:#7a1e1e;overflow-wrap:anywhere}h2{font-size:19px;line-height:1.3;margin:16px 0 12px;overflow-wrap:anywhere}dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0;margin:0 0 14px;border-top:1px solid #aaa}dt,dd{margin:0;padding:8px 4px;border-bottom:1px solid #ddd;overflow-wrap:anywhere;min-width:0}dd{text-align:right;font-variant-numeric:tabular-nums}dt:last-of-type,dd:last-of-type{font-weight:700;border-bottom:2px solid #555}small{display:block;font-size:12px;line-height:1.45;padding:10px 12px;border:1px solid #999;overflow-wrap:anywhere;break-inside:avoid}@media print{body{font-size:12px;margin:0;padding:0;max-width:none}h1{font-size:18px}h2{font-size:16px}small{font-size:11px}h1,h2{break-after:avoid}dt,dd{break-inside:avoid}}";
  doc.head.append(style);
  const append = (tag: string, value: string) => {
    const el = doc.createElement(tag);
    el.textContent = value;
    doc.body.append(el);
  };
  append("h1", "DRAFT — BUKAN INVOICE RESMI");
  append("h2", company);
  const details = doc.createElement("dl");
  for (const [label, value] of [
    ["Nomor kontrak", preview.contractNumber],
    ["Periode", preview.periodStart + " — " + preview.periodEnd],
    ["Tanggal invoice (rencana)", preview.invoiceDate],
    ["Jatuh tempo (rencana)", preview.dueDate],
    ["Kuota kontrak", String(preview.seatCount)],
    ["Karyawan terdaftar", String(preview.roster.length)],
    ["Tarif per karyawan", money(preview.ratePerSeat)],
    ["Subtotal sebelum pajak", money(preview.subtotalBeforeTax)],
  ]) {
    const term = doc.createElement("dt");
    const description = doc.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    details.append(term, description);
  }
  doc.body.append(details);
  append("small", "Hanya preview. Belum ada nomor invoice, pajak final, AR, GL, pembayaran atau aktivasi X904. Jangan digunakan sebagai permintaan pembayaran.");
  popup.focus();
  popup.print();
  return true;
}
const fieldClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
export default function CorporateGymMembership() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<number | null>(null);
  const [contractSearch, setContractSearch] = useState("");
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
  const enabled = import.meta.env.VITE_GYM_CORPORATE_DRAFT_ENABLED === "true";
  const companies = useQuery({ queryKey: ["gym-corporate-draft-companies"], queryFn: () => api<Company[]>("/companies"), enabled });
  const contracts = useQuery({ queryKey: ["gym-corporate-drafts"], queryFn: () => api<Contract[]>(), enabled });
  const roster = useQuery({ queryKey: ["gym-corporate-roster", selected], queryFn: () => api<Roster[]>(`/${selected}/roster`), enabled: enabled && selected !== null });
  const contract = contracts.data?.find(c => c.id === selected);
  const search = contractSearch.trim().toLocaleLowerCase("id-ID");
  const filteredContracts = contracts.data?.filter(c => [c.company_name, c.contract_number].some(value => value.toLocaleLowerCase("id-ID").includes(search)));
  const create = useMutation({
    mutationFn: () => api<{ id: number }>("", { companyId: Number(companyId), contractNumber: number, startDate, endDate, seatCount: Number(seatCount), ratePerSeat: Number(rate), topDays: Number(top), billingCycle: cycle }),
    onSuccess: async data => { setSelected(data.id); setContractSearch(""); setMonth(startDate.slice(0,7)); setNumber(""); setPreview(null); setReplaces(null); setMessage("Draft kontrak disimpan"); await qc.invalidateQueries({ queryKey: ["gym-corporate-drafts"] }); },
    onError: error => setMessage(errText(error)),
  });
  const add = useMutation({
    mutationFn: () => api(`/${selected}/roster`, { employeeCode, employeeName, membershipId: memberId ? Number(memberId) : null, replacesId: replaces }),
    onSuccess: async () => { setPreview(null); setReplaces(null); setEmployeeName(""); setEmployeeCode(""); setMemberId(""); setMessage("Daftar karyawan draft diperbarui; akses mesin tidak berubah"); await Promise.all([qc.invalidateQueries({ queryKey: ["gym-corporate-drafts"] }), qc.invalidateQueries({ queryKey: ["gym-corporate-roster", selected] })]); },
    onError: error => setMessage(errText(error)),
  });
  const calculate = useMutation({
    mutationFn: () => api<Preview>(`/${selected}/invoice-preview`, { invoiceDate, periodMonth: month }),
    onSuccess: data => { setPreview(data); setMessage(""); },
    onError: error => { setPreview(null); setMessage(errText(error)); },
  });
  if (!enabled) return <div className="p-6">Modul Corporate Membership belum diaktifkan.</div>;
  function selectContract(id: number) { const c=contracts.data?.find(row=>row.id===id); if(c){const current=today().slice(0,7),start=c.start_date.slice(0,7),end=c.end_date.slice(0,7); setMonth(current<start?start:current>end?end:current);} setSelected(id); setReplaces(null); setPreview(null); setMessage(""); setEmployeeName(""); setEmployeeCode(""); setMemberId(""); }
  function submit(e: FormEvent, callback: () => void) { e.preventDefault(); if(busy)return; setMessage(""); callback(); }
  const busy = create.isPending || add.isPending || calculate.isPending;
  return <div className="space-y-5 p-4 md:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-bold">GYM Corporate Membership</h1><p className="text-sm text-muted-foreground">Kontrak perusahaan, kuota karyawan, tarif dan TOP. Penyimpanan draft tidak menerbitkan tagihan atau mengubah akses.</p></div>
      <Badge variant="outline" className="text-amber-700 border-amber-300">Operasional DEV · Akses belum aktif</Badge>
    </div>
    {(companies.isError || contracts.isError || roster.isError) && <p role="alert" className="rounded-md border border-red-300 p-3 text-sm text-red-700">{errText(companies.error ?? contracts.error ?? roster.error)}</p>}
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
          <div className="rounded-lg bg-muted p-3 text-sm"><span>Subtotal / siklus sebelum pajak</span><p className="mt-1 text-xl font-bold">{money(Number(rate)*Number(seatCount))}</p><p className="text-xs text-muted-foreground">Kuota tetap; penggantian tidak menambah tarif. Belum ada prorata.</p></div>
          <Button type="submit" disabled={busy || companies.isLoading}>Simpan Draft Kontrak</Button>
        </form>
      </CardContent></Card>
      <Card><CardContent className="space-y-3 p-4">
        <h2 className="flex items-center gap-2 font-semibold"><Users size={18}/> Daftar kontrak</h2>
        <div><Label htmlFor="cg-contract-search">Cari kontrak</Label>
          <div className="flex gap-2"><Input id="cg-contract-search" type="search" placeholder="Perusahaan atau nomor kontrak" value={contractSearch} onChange={e => setContractSearch(e.target.value)}/>{contractSearch && <Button type="button" variant="outline" onClick={() => setContractSearch("")}>Hapus</Button>}</div>
        </div>
        {search && contracts.data?.length && !filteredContracts?.length ? <p role="status" className="text-sm text-muted-foreground">Tidak ada kontrak yang cocok.</p> : null}
        {contracts.isLoading ? <p>Memuat...</p> : contracts.data?.length === 0 ? <p className="text-sm text-muted-foreground">Belum ada draft kontrak.</p> : null}
        <div className="space-y-2">
          {filteredContracts?.map(c => <button disabled={busy} key={c.id} type="button" onClick={() => selectContract(c.id)} className={`w-full rounded-lg border p-3 text-left text-sm transition-colors ${selected===c.id ? "border-primary bg-primary/5" : "hover:bg-muted"}`}>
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
        <form onSubmit={e => submit(e, () => add.mutate())} className="grid min-w-0 gap-3 lg:grid-cols-2 2xl:grid-cols-4 items-end">
          <div><Label htmlFor="cg-employee-code">NIK karyawan</Label><Input id="cg-employee-code" required disabled={busy} maxLength={100} value={employeeCode} onChange={e => setEmployeeCode(e.target.value)}/></div>
          <div><Label htmlFor="cg-employee-name">Nama karyawan</Label><Input id="cg-employee-name" required disabled={busy} maxLength={200} value={employeeName} onChange={e => setEmployeeName(e.target.value)}/></div>
          <div><Label htmlFor="cg-member-id">ID member GYM (opsional)</Label><Input id="cg-member-id" type="number" min={1} step={1} disabled={busy} value={memberId} onChange={e => setMemberId(e.target.value)}/></div>
          <div className="flex min-w-0 flex-wrap gap-2 lg:col-span-2 2xl:col-span-1"><Button type="submit" disabled={busy || (replaces===null && contract.assigned_seats>=contract.seat_count)}>{replaces ? "Simpan Pengganti Draft" : "Tambah Karyawan"}</Button>{replaces && <Button variant="outline" type="button" disabled={busy} onClick={() => setReplaces(null)}>Batal</Button>}</div>
        </form>
        {replaces && <p className="text-sm text-amber-700">Mengganti {roster.data?.find(r=>r.id===replaces)?.employee_name}. Histori dipertahankan, belum ada perintah X904.</p>}
        {roster.isLoading && <p>Memuat karyawan...</p>}
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-left text-muted-foreground"><tr><th className="p-2">NIK</th><th className="p-2">Nama</th><th className="p-2">Member ID</th><th className="p-2">Mapping X904</th><th className="p-2">Status draft</th><th className="p-2">Aksi</th></tr></thead>
          <tbody>{roster.data?.map(r => <tr key={r.id} className="border-t"><td className="p-2">{r.employee_code}</td><td className="p-2">{r.employee_name}</td><td className="p-2">{r.membership_id ?? "Belum terhubung"}</td><td className="p-2">{r.x904_mapping==="mapping_exists" ? "Mapping ditemukan" : r.x904_mapping==="review_required" ? "Perlu verifikasi" : "Belum terhubung"}</td><td className="p-2"><Badge variant="outline">{r.replaced_at ? "Diganti · histori" : "Terdaftar di draft"}</Badge></td><td className="p-2">{!r.replaced_at && <Button variant="outline" size="sm" disabled={busy} onClick={() => {setReplaces(r.id);setEmployeeCode("");setEmployeeName("");setMemberId("");}}><ArrowLeftRight size={14} className="mr-1"/> Ganti</Button>}</td></tr>)}</tbody>
        </table></div>
      </CardContent></Card>
      <Card><CardContent className="space-y-4 p-4">
        <h2 className="flex items-center gap-2 font-semibold"><ReceiptText size={18}/> Preview invoice gabungan</h2>
        <form onSubmit={e => submit(e, () => calculate.mutate())} className="flex flex-wrap items-end gap-3">
          <div><Label htmlFor="cg-invoice-date">Tanggal invoice</Label><Input id="cg-invoice-date" type="date" required disabled={busy} value={invoiceDate} onChange={e => { setInvoiceDate(e.target.value); setPreview(null); }}/></div>
          {contract.billing_cycle==="monthly" && <div><Label htmlFor="cg-month">Bulan tagihan</Label><Input id="cg-month" type="month" required min={contract.start_date.slice(0,7)} max={contract.end_date.slice(0,7)} disabled={busy} value={month} onChange={e => { setMonth(e.target.value); setPreview(null); }}/></div>}
          <Button type="submit" disabled={busy}>Hitung Preview</Button>
        </form>
        {preview && <div className="rounded-lg border p-4 space-y-2">
          <div className="flex flex-wrap justify-between items-center gap-2"><Badge variant="outline">DRAFT · Bukan invoice resmi</Badge><Button type="button" variant="outline" disabled={busy} onClick={() => { if (!printDraft(contract.company_name, preview)) setMessage("Jendela cetak diblokir. Izinkan pop-up lalu coba lagi."); }}><Printer size={16} className="mr-1"/> Cetak Preview</Button></div>
          <p className="font-semibold">{contract.company_name} · {preview.contractNumber}</p><p className="text-sm">Periode {preview.periodStart} — {preview.periodEnd}</p><p className="text-sm">Tanggal invoice {preview.invoiceDate} · Jatuh tempo {preview.dueDate}</p>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-y py-3"><span>{preview.seatCount} karyawan × {money(preview.ratePerSeat)}</span><strong>{money(preview.subtotalBeforeTax)}</strong></div>
          <p className="text-sm text-muted-foreground">Subtotal sebelum pajak; nomor invoice, AR, GL, pembayaran dan akses X904 belum diterbitkan. Tarif bulanan tidak diprorata.</p>
          <ul className="grid sm:grid-cols-2 md:grid-cols-3 gap-1 text-sm">{preview.roster.map(r => <li key={r.id}>{r.employee_code} · {r.employee_name}</li>)}</ul>
        </div>}
      </CardContent></Card>
    </>}
  </div>;
}
