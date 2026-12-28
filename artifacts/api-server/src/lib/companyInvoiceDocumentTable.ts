import { buildCompanyInvoicePresentation, describeInvoiceCharge } from "@workspace/api-zod/company-invoice-presentation";

type Model = ReturnType<typeof buildCompanyInvoicePresentation>;
const currency = (n: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(n);
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => (({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c] ?? c));
const cell = (value: unknown) => '<td style="padding:5px 6px;border-bottom:1px solid #e5e7eb;">' + escape(value) + '</td>';
const th = (value: string) => '<th style="padding:5px 6px;background:#ea580c;color:white;text-align:left;">' + escape(value) + '</th>';
const table = (head: string[], rows: string[]) => '<table style="width:100%;border-collapse:collapse;font-size:11px;margin:6px 0 12px;"><thead><tr>' + head.map(th).join("") + '</tr></thead><tbody>' + rows.join("") + '</tbody></table>';
const amounts = (r: Model["usageTotal"]) => [r.dpp, r.dppNilaiLain, r.ppn, r.gross].map(currency);
const row = (columns: unknown[]) => '<tr style="break-inside:avoid;">' + columns.map(cell).join("") + '</tr>';

export function renderCompanyInvoiceDetails(model: Model): string {
  const sessions = model.usage.map((r, i) => row([i + 1, r.orderNumber || "-", r.facilityName || "-", r.bookingDate || "-", [r.startTime, r.endTime].filter(Boolean).join(" – "), String(r.durationHours ?? 0) + " jam", ...amounts(r)]));
  sessions.push(row(["", "", "", "", "", "Subtotal pemakaian", ...amounts(model.usageTotal)]));
  const usageTable = '<h3>Detail Pemakaian (' + model.usage.length + ' sesi)</h3>' +
    table(["No.", "Order", "Fasilitas", "Tanggal", "Jam", "Durasi", "DPP", "DPP Nilai Lain", "PPN", "Total"], sessions);
  const charges = model.charges.map(r => {
    const c = describeInvoiceCharge(r.charge);
    return row([c.name, r.orderNumber, c.quantity, c.unitPrice == null ? "—" : currency(c.unitPrice), ...amounts(r)]);
  });
  if (charges.length) charges.push(row(["Subtotal biaya tambahan", "", "", "", ...amounts(model.chargeTotal)]));
  const chargeTable = charges.length
    ? '<section style="break-inside:avoid;"><h3>Biaya Tambahan</h3>' + table(["Deskripsi", "Order", "Qty", "Harga satuan", "DPP", "DPP Nilai Lain", "PPN", "Total"], charges) + '</section>'
    : "";
  const rounding = model.hasRounding ? '<p style="font-size:11px;">Penyesuaian pembulatan invoice: DPP ' +
    currency(model.adjustment.dpp) + ', DPP Nilai Lain ' + currency(model.adjustment.dppNilaiLain) +
    ', PPN ' + currency(model.adjustment.ppn) + ', PPh ' + currency(model.adjustment.pph) + ' (Grand Total tidak berubah).</p>' : "";
  return usageTable + chargeTable + rounding + model.warnings.map(w => '<p style="color:#a16207;">' + escape(w) + '</p>').join("");
}
