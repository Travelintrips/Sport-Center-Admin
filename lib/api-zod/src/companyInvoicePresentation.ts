// Pure read model shared by Company Billing, invoice PDF and usage attachment.
// The header is authoritative; never recompute/overwrite financial snapshots.
export type Charge = { name: string; amount: number };
type Item = Record<string, any>;
const money = (value: unknown) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
};
const text = (value: unknown) => String(value ?? "");
export function buildCompanyInvoicePresentation(invoice: Item) {
  const raw: Item[] = [...(invoice.items ?? [])];
  raw.sort((a, b) => text(a.bookingDate).localeCompare(text(b.bookingDate)) ||
    text(a.startTime).localeCompare(text(b.startTime)) ||
    text(a.orderNumber).localeCompare(text(b.orderNumber)) || money(a.id) - money(b.id));
  const headerGross = money(invoice.grandTotal ?? invoice.totalAmount ?? raw.reduce((s, i) => s + money(i.totalAmount ?? i.subtotal), 0));
  const headerPpn = money(invoice.ppnAmount ?? 0);
  const headerDpp = money(invoice.dpp ?? headerGross - headerPpn);
  const headerNL = money(invoice.dppNilaiLain ?? (headerPpn ? headerDpp * 11 / 12 : 0));
  const headerPph = money(invoice.pphAmount ?? 0);
  const headerNet = money(invoice.netAmount ?? headerGross - headerPph);
  const rows: Array<Item & { gross: number; dpp: number; dppNilaiLain: number; ppn: number; pph: number; net: number }> = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let duplicate = false;
  const knownRates = new Set(raw.map(i => i.ppnRate).filter(r => r != null).map(Number));
  if (knownRates.size > 1 || [...knownRates].some(r => r !== 0 && r !== 11)) warnings.push("Terdapat perlakuan PPN berbeda; verifikasi pajak per item diperlukan.");
  for (const item of raw) {
    const key = String(item.bookingId ?? item.id ?? "");
    if (key && seen.has(key)) { duplicate = true; warnings.push("Item booking ganda; periksa rekonsiliasi invoice."); }
    if (key) seen.add(key);
    // Older additive item totals may differ from the normalized inclusive
    // invoice subtotal. Prefer stored inclusive subtotal; flag divergence.
    const gross = money(item.subtotal ?? item.totalAmount);
    const charges: Charge[] = Array.isArray(item.additionalCharges) ? item.additionalCharges : [];
    const valid = charges.every(c => typeof c?.name === "string" && c.name.trim() && Number.isSafeInteger(c.amount) && c.amount > 0);
    const chargeTotal = valid ? charges.reduce((s, c) => s + c.amount, 0) : 0;
    const split = valid && chargeTotal <= gross;
    if (item.additionalChargesSource === "linked_unpaid_booking" && chargeTotal > 0) warnings.push("Rincian biaya tambahan berasal dari booking terkait yang belum dibayar, bukan snapshot historis invoice.");
    if (!split || item.additionalChargesUnverified) warnings.push("Rincian biaya tambahan tidak dapat diverifikasi untuk " + text(item.orderNumber || item.id) + ".");
    const make = (lineGross: number, charge?: Charge) => {
      const dpp = headerPpn > 0 ? Math.round(lineGross / 1.11) : lineGross;
      const ppn = lineGross - dpp;
      const dppNilaiLain = headerPpn ? Math.round(dpp * 11 / 12) : 0;
      return { ...item, charge, gross: lineGross, dpp, dppNilaiLain, ppn, pph: 0, net: lineGross };
    };
    const itemRows = [make(gross - (split ? chargeTotal : 0)), ...(split ? charges.map(c => make(c.amount, c)) : [])];
    // Allocate only existing withholding to the split of this item, with
    // the last component absorbing the rounding remainder.
    const itemPph = Math.min(gross, money(item.pphAmount));
    let used = 0, running = 0;
    for (const row of itemRows) {
      running += row.gross;
      const cumulative = gross === 0 ? 0 : Math.round(itemPph * running / gross);
      row.pph = cumulative - used;
      used = cumulative;
      row.net = row.gross - row.pph;
      rows.push(row);
    }
  }
  const usage = rows.filter(r => !r.charge);
  const charges = rows.filter(r => !!r.charge);
  const sum = (list: typeof rows) => list.reduce((a, r) => ({
    gross: a.gross + r.gross, dpp: a.dpp + r.dpp, dppNilaiLain: a.dppNilaiLain + r.dppNilaiLain,
    ppn: a.ppn + r.ppn, pph: a.pph + r.pph, net: a.net + r.net,
  }), { gross: 0, dpp: 0, dppNilaiLain: 0, ppn: 0, pph: 0, net: 0 });
  const totals = sum(rows);
  const header = { gross: headerGross, dpp: headerDpp, dppNilaiLain: headerNL, ppn: headerPpn, pph: headerPph, net: headerNet };
  const adjustment = {
    gross: header.gross - totals.gross, dpp: header.dpp - totals.dpp,
    dppNilaiLain: header.dppNilaiLain - totals.dppNilaiLain, ppn: header.ppn - totals.ppn,
    pph: header.pph - totals.pph, net: header.net - totals.net,
  };
  // Do not present a genuine mismatch as rounding.
  const reconciled = !duplicate && adjustment.gross === 0 && header.dpp + header.ppn === header.gross &&
    header.gross - header.pph === header.net &&
    Math.max(Math.abs(adjustment.dpp), Math.abs(adjustment.dppNilaiLain), Math.abs(adjustment.ppn), Math.abs(adjustment.pph), Math.abs(adjustment.net)) <= rows.length;
  if (!reconciled) warnings.push("Rincian dan header invoice tidak cocok; rekonsiliasi diperlukan.");
  const hasRounding = reconciled && Object.values(adjustment).some(v => v !== 0);
  return { usage, charges, usageTotal: sum(usage), chargeTotal: sum(charges), totals, header, adjustment, hasRounding, reconciled, warnings: [...new Set(warnings)] };
}

// The legacy booking contract stores only description and total. Derive a
// quantity only from an explicit terminal quantity/unit and exact division.
export function describeInvoiceCharge(charge: Charge) {
  const match = /^(.*?)\s+(\d+)\s+(dus|pcs|botol|pak|box|unit)$/i.exec(charge.name.trim());
  const quantity = match ? Number(match[2]) : 0;
  return match && quantity > 0 && Number.isSafeInteger(quantity) && charge.amount % quantity === 0
    ? { name: match[1], quantity: quantity + " " + match[3].toLowerCase(), unitPrice: charge.amount / quantity }
    : { name: charge.name, quantity: "—", unitPrice: null };
}
