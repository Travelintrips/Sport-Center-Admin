/** Explicit opt-in for the isolated booking QA frontend, never for PROD. */
export function isRestrictedBookingQa(flag: unknown, origin?: string): boolean {
  return flag === "true" && origin === "https://dev.cstlogistic.co.id:8443";
}
