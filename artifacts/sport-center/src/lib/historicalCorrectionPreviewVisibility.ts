/** UI visibility only. Existing server authorization and review gates remain authoritative. */
export function isSharedDevHistoricalCorrectionReviewOrigin(origin: unknown): boolean {
  return origin === "https://dev.cstlogistic.co.id:8443";
}
