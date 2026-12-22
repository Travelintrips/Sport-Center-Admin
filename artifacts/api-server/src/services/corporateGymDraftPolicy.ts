/**
 * Corporate GYM agreement draft policy. A commercial preview is NOT a
 * payment, invoice, machine entitlement, or approval to move a machine user.
 * All date calculations use ISO calendar dates (WIB at the caller boundary).
 */
export class CorporateGymInputError extends Error {
  constructor(message: string) { super(message); }
}
export function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
export function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new CorporateGymInputError(field + " tidak valid");
  return value;
}
export function textField(value: unknown, max: number, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    throw new CorporateGymInputError(field + " tidak valid");
  return value.trim();
}
export function addDays(day: string, days: number): string {
  if (!validDay(day)) throw new CorporateGymInputError("Tanggal tidak valid");
  return new Date(Date.parse(day + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}
export function parseAgreement(input: Record<string, unknown>) {
  const companyId = integer(input.companyId, 1, 2147483647, "Perusahaan");
  const contractNumber = textField(input.contractNumber, 100, "Nomor kontrak");
  const { startDate, endDate } = input;
  if (!validDay(startDate) || !validDay(endDate) || startDate > endDate)
    throw new CorporateGymInputError("Periode kontrak tidak valid");
  const seatCount = integer(input.seatCount, 1, 10000, "Kuota");
  const ratePerSeat = integer(input.ratePerSeat, 1, 100000000, "Tarif per karyawan");
  const topDays = integer(input.topDays, 0, 365, "TOP");
  const billingCycle = input.billingCycle;
  if (billingCycle !== "monthly" && billingCycle !== "contract")
    throw new CorporateGymInputError("Siklus penagihan tidak valid");
  if (!Number.isSafeInteger(seatCount * ratePerSeat)) throw new CorporateGymInputError("Total tidak valid");
  return { companyId, contractNumber, startDate, endDate, seatCount, ratePerSeat, topDays, billingCycle };
}
export type Agreement = ReturnType<typeof parseAgreement>;
export function parseEmployee(input: Record<string, unknown>) {
  return {
    employeeCode: textField(input.employeeCode, 100, "NIK karyawan").toUpperCase(),
    employeeName: textField(input.employeeName, 200, "Nama karyawan"),
    membershipId: input.membershipId === null || input.membershipId === undefined
      ? null : integer(input.membershipId, 1, 2147483647, "ID member GYM"),
  };
}
/** Monthly partial periods use the full contracted rate, with no implied prorating. */
export function previewAgreement(agreement: Agreement, invoiceDate: string, periodMonth: string, assignedSeats: number) {
  if (!validDay(invoiceDate)) throw new CorporateGymInputError("Tanggal invoice tidak valid");
  integer(assignedSeats, 0, agreement.seatCount, "Jumlah karyawan");
  if (assignedSeats !== agreement.seatCount) throw new CorporateGymInputError("Lengkapi kuota karyawan sebelum preview");
  let periodStart = agreement.startDate;
  let periodEnd = agreement.endDate;
  if (agreement.billingCycle === "monthly") {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodMonth)) throw new CorporateGymInputError("Bulan tagihan tidak valid");
    const start = periodMonth + "-01";
    if (!validDay(start)) throw new CorporateGymInputError("Bulan tagihan tidak valid");
    const next = new Date(start + "T00:00:00Z");
    next.setUTCMonth(next.getUTCMonth() + 1);
    const end = addDays(next.toISOString().slice(0, 10), -1);
    if (start > agreement.endDate || end < agreement.startDate) throw new CorporateGymInputError("Bulan di luar kontrak");
    periodStart = start > agreement.startDate ? start : agreement.startDate;
    periodEnd = end < agreement.endDate ? end : agreement.endDate;
  }
  return {
    kind: "draft_preview" as const, invoiceDate, dueDate: addDays(invoiceDate, agreement.topDays),
    periodStart, periodEnd, seatCount: agreement.seatCount, ratePerSeat: agreement.ratePerSeat,
    subtotalBeforeTax: agreement.seatCount * agreement.ratePerSeat,
    paymentStatus: "not_issued" as const, accessStatus: "not_authorized" as const,
  };
}
