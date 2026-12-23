export interface DocTemplateSettings {
  centerName: string;
  centerAddress: string;
  phone: string;
  logoUrl: string | null;
  bankHolder: string;
  bankName: string;
  bankAccount: string;
  financeName: string;
  financeTitle: string;
  signatureUrl: string | null;
  prefixes: { invoice: string; kwitansi: string; spp: string; lampiran: string; berita_acara: string };
}

function formatCurrency(n: number) {
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(n);
}

function periodLabel(periodMonth: string) {
  const [year, month] = periodMonth.split("-");
  return new Date(parseInt(year), parseInt(month) - 1, 1).toLocaleDateString("id-ID", { year: "numeric", month: "long" });
}

function escapeText(value:unknown) {return String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]!));}
function safeImage(value:string|null) {
  if(!value)return null;
  if(!/^https:\/\//i.test(value)&&!/^\/(?!\/)/.test(value))return null;
  return escapeText(value);
}

export function renderCompanyInvoiceDocument(invoice: any, ds: DocTemplateSettings, today = new Date().toLocaleDateString("id-ID", { day:"numeric", month:"long", year:"numeric" })) {

  const m = invoice.corporateMembership;
  if(m && m.kind!=="corporate_gym")throw Error("Snapshot invoice tidak valid");
  if(m){
    // Escape only the new membership path; leave legacy invoice bytes unchanged.
    invoice={...invoice,status:m.status};
    for(const key of ["invoiceNumber","companyName","picName","picPhone","picEmail","billingAddress","notes"]){
      if(invoice[key])invoice[key]=escapeText(invoice[key]);
    }
    ds={...ds,logoUrl:safeImage(ds.logoUrl),signatureUrl:safeImage(ds.signatureUrl)};
    for(const key of ["centerName","centerAddress","bankHolder","bankName","bankAccount","financeName","financeTitle"] as const)ds[key]=escapeText(ds[key]);
    today=escapeText(today);
  }
  const items: any[] = invoice.items ?? [];
  const periodStr = m ? escapeText(m.periodStart)+" — "+escapeText(m.periodEnd) : periodLabel(invoice.periodMonth);

  // Prefer server snapshots so historical invoices never change when tax
  // settings are edited later.
  const rowDpp   = (i: any) => Math.round(Number(i.subtotal ?? 0) / 1.11);
  const rowDppNL = (i: any) => Math.round(rowDpp(i) * 11 / 12);
  const rowPpn   = (i: any) => Math.round(rowDppNL(i) * 0.12);
  const dpp         = m ? m.subtotal : invoice.dpp ?? items.reduce((s: number, i: any) => s + rowDpp(i), 0);
  const dppNilaiLain = m ? m.dppNilaiLain : invoice.dppNilaiLain ?? items.reduce((s: number, i: any) => s + rowDppNL(i), 0);
  const ppn         = m ? m.ppn : invoice.ppnAmount ?? items.reduce((s: number, i: any) => s + rowPpn(i), 0);
  const pph         = m ? m.pph : Number(invoice.pphAmount ?? items.reduce((s: number, i: any) => s + Number(i.pphAmount ?? 0), 0));
  const pphRate     = m ? m.pphRate : Number(invoice.pphRate ?? 0);
  const grandTotal  = m ? m.gross : invoice.grandTotal ?? invoice.totalAmount ?? 0;
  const netAmount   = m ? m.net : invoice.netAmount ?? Math.max(0, grandTotal - pph);

  const rows = m ? `<tr><td style="padding:7px">1</td><td>GYM Corporate Membership<br/>Kontrak ${escapeText(m.contractNumber)}</td><td>${escapeText(m.seatCount)} karyawan</td><td>${formatCurrency(m.ratePerSeat)} / karyawan / ${m.billingCycle==="monthly"?"bulan":"kontrak"}</td><td>${formatCurrency(dpp)}</td><td>${formatCurrency(ppn)}</td><td>${formatCurrency(grandTotal)}</td></tr>` : items.map((item: any, i: number) => `
    <tr style="border-bottom:1px solid #e5e7eb; ${i % 2 === 1 ? "background:#f9fafb;" : ""}">
      <td style="padding:6px 7px; font-size:11px;">${i + 1}</td>
      <td style="padding:6px 7px; font-size:11px;">${item.customerName ?? "-"}</td>
      <td style="padding:6px 7px; font-size:11px;">${item.customerPhone ?? "-"}</td>
      <td style="padding:6px 7px; font-size:11px;">${item.facilityName ?? "-"}</td>
      <td style="padding:6px 7px; font-size:11px;">${item.bookingDate ?? "-"}</td>
      <td style="padding:6px 7px; font-size:11px;">${item.startTime ?? "-"}–${item.endTime ?? "-"}</td>
      <td style="padding:6px 7px; font-size:11px; text-align:center;">${item.durationHours ?? 0} jam</td>
      <td style="padding:6px 7px; font-size:11px; text-align:right;">${formatCurrency(Math.round((item.subtotal ?? 0) / 1.11))}</td>
      <td style="padding:6px 7px; font-size:11px; text-align:right; color:#6b7280;">${formatCurrency(Math.round(Math.round(Math.round((item.subtotal ?? 0) / 1.11) * 11 / 12) * 0.12))}</td>
       <td style="padding:6px 7px; font-size:11px; text-align:right; font-weight:600;">${formatCurrency(item.totalAmount ?? item.subtotal ?? 0)}</td>
    </tr>
  `).join("");

  const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"/>
  <title>Invoice ${invoice.invoiceNumber}</title>
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    @media print { body { margin: 0; } }
    body { font-family: 'Segoe UI', Arial, sans-serif; margin: 28px 32px; color: #111; font-size:12px; }
    h1 { margin:0; font-size:20px; color:#ea580c; font-weight:900; }
    table { width:100%; border-collapse:collapse; margin-top:12px; }
    th { background:#ea580c; color:#fff; padding:7px 7px; font-size:11px; text-align:left; }
    .total-row td { font-weight:600; background:#fff7ed; }
    .tax-row td { font-size:11px; color:#374151; }
    .grand-row td { font-weight:900; font-size:13px; background:#ea580c; color:#fff; }
    .info-box { background:#f9fafb; border:1px solid #e5e7eb; border-radius:6px; padding:12px; }
    .flex { display:flex; justify-content:space-between; align-items:flex-start; }
    .badge-unpaid { background:#fef9c3; color:#a16207; padding:3px 10px; border-radius:99px; font-size:11px; font-weight:700; }
    .badge-paid { background:#dcfce7; color:#15803d; padding:3px 10px; border-radius:99px; font-size:11px; font-weight:700; }
    .section-title { font-size:11px; color:#9ca3af; font-weight:700; text-transform:uppercase; letter-spacing:.05em; margin-bottom:6px; }
    .payment-box { border:1px solid #e5e7eb; border-radius:6px; padding:12px 14px; background:#f0fdf4; margin-top:14px; }
${m?`    /* Corporate-only print layout. Long content may paginate naturally;
       never truncate any invoice data to force a fixed page count. */
    @page { size: A4; margin: 12mm 14mm; }
    @media print {
      body { margin:0; line-height:1.25; }
      .cg-header, .cg-party { margin-bottom:8px !important; gap:10px !important; }
      .cg-header h1 { font-size:18px; }
      .cg-header img { max-height:36px !important; margin-bottom:3px !important; }
      .cg-header > div, .cg-party > div { min-width:0; overflow-wrap:anywhere; }
      body > hr { margin:6px 0 8px !important; }
      .cg-party .info-box { padding:8px; }
      body > table { margin-top:5px; }
      body > table th, body > table td { padding:4px 6px !important; }
      .cg-summary { margin-top:8px !important; }
      .cg-summary td { padding:4px 9px !important; }
      .cg-summary .grand-row td { padding:6px 9px !important; }
      .payment-box { margin-top:8px; padding:8px 10px; }
      .payment-box > div:last-child { line-height:1.35 !important; overflow-wrap:anywhere; }
      .cg-signature { margin-top:12px !important; }
      .cg-signature img { height:48px !important; margin:2px 0 !important; }
      .cg-signature-space { height:46px !important; }
      .cg-footer { overflow-wrap:anywhere; }
    }\n`:""}  </style></head><body>

  <!-- HEADER -->
  <div class="flex${m?" cg-header":""}" style="margin-bottom:14px;">
    <div>
      ${ds.logoUrl ? `<img src="${ds.logoUrl}" alt="Logo" style="max-height:48px;margin-bottom:6px;display:block;"/>` : ""}
      <h1>${ds.centerName}</h1>
      <div style="color:#6b7280;font-size:11px;margin-top:3px;">${ds.centerAddress}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:20px;font-weight:900;color:#ea580c;">${invoice.invoiceNumber}</div>
      <div style="font-size:11px;color:#6b7280;">Tanggal Terbit: ${m?escapeText(m.issuedOn):today}${m?`<div>Jatuh Tempo: ${escapeText(m.dueOn)} · TOP ${escapeText(m.topDays)} hari</div>`:""}</div>
      <div class="${invoice.status === "paid" ? "badge-paid" : "badge-unpaid"}" style="margin-top:5px;display:inline-block;">${m?.status==="partial_paid"?"BAYAR SEBAGIAN":invoice.status === "paid" ? "✓ LUNAS" : "BELUM LUNAS"}</div>
    </div>
  </div>
  <hr style="margin:0 0 14px;border:none;border-top:2px solid #ea580c;"/>

  <!-- TAGIHAN KEPADA + PERIODE -->
  <div class="flex${m?" cg-party":""}" style="gap:16px;margin-bottom:14px;">
    <div class="info-box" style="flex:1;">
      <div class="section-title">Tagihan Kepada</div>
      <div style="font-weight:700;font-size:13px;">${invoice.companyName}</div>
      ${invoice.picName ? `<div style="font-size:11px;color:#374151;margin-top:3px;">PIC: ${invoice.picName}</div>` : ""}
      ${invoice.picPhone ? `<div style="font-size:11px;color:#374151;">Telp: ${invoice.picPhone}</div>` : ""}
      ${invoice.picEmail ? `<div style="font-size:11px;color:#374151;">Email: ${invoice.picEmail}</div>` : ""}
      ${invoice.billingAddress ? `<div style="font-size:11px;color:#374151;margin-top:2px;">${invoice.billingAddress}</div>` : ""}
    </div>
    <div class="info-box" style="flex:1;">
      <div class="section-title">Periode Tagihan</div>
      <div style="font-weight:700;font-size:13px;">${periodStr}</div>
      <div style="font-size:11px;color:#374151;margin-top:4px;">${m?`Kuota: <strong>${escapeText(m.seatCount)} karyawan</strong> · ${m.proration==="daily"?"Prorata harian":"Tarif penuh"}`:`Jumlah Sesi: <strong>${items.length} sesi</strong>`}</div>
      <div style="font-size:11px;color:#374151;">Tgl Cetak: ${today}</div>
    </div>
  </div>

  <!-- DETAIL PEMAKAIAN -->
  <div style="font-weight:700;font-size:12px;margin-bottom:6px;">${m?"Detail Corporate Membership":"Detail Pemakaian Fasilitas"}</div>
  <table><thead><tr>
    ${m?`<th>No.</th><th>Layanan</th><th>Kuota</th><th>Tarif dasar</th><th>DPP</th><th>PPN</th><th>Total</th>`:`<th style="width:24px;">No.</th>
    <th>Customer</th><th>No. WA</th><th>Fasilitas</th><th>Tanggal</th><th>Jam</th>
    <th style="text-align:center;">Durasi</th>
    <th style="text-align:right;">DPP</th>
    <th style="text-align:right;">PPN 12%</th>
    <th style="text-align:right;">Total</th>`}
  </tr></thead><tbody>
    ${rows || `<tr><td colspan="10" style="text-align:center;padding:16px;color:#9ca3af;">Tidak ada data pemakaian</td></tr>`}
  </tbody><tfoot>
    <tr class="total-row">
      <td colspan="${m?4:7}" style="padding:8px 7px;font-size:12px;border-top:2px solid #ea580c;">Total</td>
      <td style="padding:8px 7px;text-align:right;font-size:12px;border-top:2px solid #ea580c;">${formatCurrency(dpp)}</td>
      <td style="padding:8px 7px;text-align:right;font-size:12px;border-top:2px solid #ea580c;color:#6b7280;">${formatCurrency(ppn)}</td>
       <td style="padding:8px 7px;text-align:right;font-size:12px;border-top:2px solid #ea580c;">${formatCurrency(m?m.gross:items.reduce((s: number, i: any) => s + Number(i.totalAmount ?? i.subtotal ?? 0), 0))}</td>
    </tr>
  </tfoot></table>

  <!-- TAX SUMMARY BOX -->
  <div${m?' class="cg-summary"':""} style="margin-top:14px;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden;">
    <table style="margin:0;">
      <colgroup><col style="width:60%"/><col style="width:40%"/></colgroup>
      <tbody>
        <tr class="tax-row"><td style="padding:7px 12px;">${m?"Subtotal Membership":"Subtotal Pemakaian"}</td><td style="padding:7px 12px;text-align:right;font-weight:600;">${formatCurrency(m?m.subtotal:invoice.totalAmount ?? 0)}</td></tr>
        <tr class="tax-row" style="background:#f9fafb;"><td style="padding:7px 12px;">DPP</td><td style="padding:7px 12px;text-align:right;font-weight:600;">${formatCurrency(dpp)}</td></tr>
        <tr class="tax-row"><td style="padding:7px 12px;">DPP Nilai Lain</td><td style="padding:7px 12px;text-align:right;font-weight:600;">${formatCurrency(dppNilaiLain)}</td></tr>
        <tr class="tax-row" style="background:#f9fafb;"><td style="padding:7px 12px;">${m?"PPN":"PPN 12%"}</td><td style="padding:7px 12px;text-align:right;font-weight:600;">${formatCurrency(ppn)}</td></tr>
        ${pph > 0 ? `<tr class="tax-row"><td style="padding:7px 12px;">${m?"PPh sesuai invoice":"PPh dipotong"} ${pphRate}%</td><td style="padding:7px 12px;text-align:right;font-weight:600;color:#c2410c;">- ${formatCurrency(pph)}</td></tr>` : ""}
        <tr class="grand-row"><td style="padding:10px 12px;font-size:13px;">GRAND TOTAL</td><td style="padding:10px 12px;text-align:right;font-size:15px;font-weight:900;">${formatCurrency(grandTotal)}</td></tr>
        ${pph > 0 ? `<tr class="grand-row" style="background:#f0fdf4;"><td style="padding:10px 12px;font-size:13px;">${m?"TAGIHAN KAS":"NET DIBAYAR"}</td><td style="padding:10px 12px;text-align:right;font-size:15px;font-weight:900;color:#15803d;">${formatCurrency(netAmount)}</td></tr>` : ""}
        ${m?`<tr class="tax-row"><td style="padding:7px 12px;">Kas terverifikasi</td><td style="text-align:right;padding:7px 12px">${formatCurrency(m.cash)}</td></tr>
        <tr class="tax-row"><td style="padding:7px 12px;">PPh teralokasi</td><td style="text-align:right;padding:7px 12px">${formatCurrency(m.withheld)}</td></tr>
        <tr class="total-row"><td style="padding:7px 12px;">Sisa tagihan kas</td><td style="text-align:right;padding:7px 12px">${formatCurrency(m.cashRemaining)}</td></tr>
        <tr class="total-row"><td style="padding:7px 12px;">Sisa piutang bruto</td><td style="text-align:right;padding:7px 12px">${formatCurrency(m.grossRemaining)}</td></tr>`:""}
      </tbody>
    </table>
  </div>

  <!-- INFORMASI PEMBAYARAN -->
  <div class="payment-box">
    <div class="section-title" style="margin-bottom:6px;">Informasi Pembayaran</div>
    <div style="font-size:12px;line-height:1.8;">
      ${m&&m.cashRemaining===0?"Tagihan kas telah lunas.":m&&!ds.bankAccount?"Rekening belum tersedia; hubungi Finance.":`Harap melakukan pembayaran melalui transfer bank ke:<br/>
      <strong>${ds.bankHolder}</strong><br/>
      ${ds.bankName} · No. Rekening: <strong>${ds.bankAccount}</strong><br/>
      Dengan mencantumkan No. Invoice <strong>${invoice.invoiceNumber}</strong> sebagai keterangan transfer.`}
    </div>
  </div>

  ${invoice.notes ? `<div style="margin-top:12px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:10px;font-size:11px;"><strong>Catatan:</strong> ${invoice.notes}</div>` : ""}
  ${invoice.paidAt ? `<div style="margin-top:10px;color:#15803d;font-size:11px;">✓ Dibayar pada ${new Date(invoice.paidAt).toLocaleDateString("id-ID", { day:"numeric", month:"long", year:"numeric" })}</div>` : ""}

  <!-- TANDA TANGAN FINANCE — invoice perusahaan tidak memerlukan TTD PIC/customer -->
  <!-- TANDA TANGAN -->
  <div${m?' class="cg-signature"':""} style="margin-top:28px;display:flex;justify-content:flex-end;page-break-inside:avoid;break-inside:avoid;">
    <div style="text-align:center;min-width:200px;margin-left:auto;">
      <div style="font-size:12px;color:#374151;margin-bottom:4px;">Hormat kami,</div>
      ${ds.signatureUrl
        ? `<img src="${ds.signatureUrl}" alt="Tanda Tangan" style="height:72px;width:auto;object-fit:contain;margin:4px 0;" />`
        : `<div${m?' class="cg-signature-space"':""} style="height:80px;"></div>`
      }
      <div style="border-bottom:1px solid #374151;width:140px;margin:0 auto 6px;"></div>
      <div style="font-weight:700;font-size:11.5px;color:#111827;">${ds.financeName || "Admin Sport Center"}</div>
      <div style="font-size:10.5px;color:#374151;">${ds.financeTitle || "Sport Center Soekarno-Hatta"}</div>

    </div>
  </div>

  <hr style="margin:20px 0 10px;border:none;border-top:1px solid #e5e7eb;"/>
  <div${m?' class="cg-footer"':""} style="font-size:9px;color:#9ca3af;text-align:center;">Dokumen ini diterbitkan secara otomatis oleh sistem ${ds.centerName} · ${invoice.invoiceNumber} · ${today}</div>
  <script>window.onload=function(){window.print();};</script>
</body></html>`;
  return html;
}
