const GYM_OPERATOR_ROLES = new Set(["owner", "super_admin", "admin", "admin_booking", "staff"]);

// All ordinary day-admission entry points reuse the forms that collect PIN/VIS.
// A date is preserved only as a calendar date; authorization remains server-side.
export function gymAdmissionBookingUrl(facilityId: number, date: string, role?: string | null): string {
  const params = new URLSearchParams();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) params.set("date", date);
  if (GYM_OPERATOR_ROLES.has(role ?? "")) {
    params.set("facilityId", String(facilityId));
    return "/admin/checkout?" + params.toString();
  }
  params.set("nonmember", "1");
  params.set("self", "1");
  return "/wa/booking/" + encodeURIComponent(String(facilityId)) + "?" + params.toString();
}
