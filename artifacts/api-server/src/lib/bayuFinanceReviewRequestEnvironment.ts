import { assertDevStagingEnvironment } from "./devStagingSafety";

// This flag only enables submission of a non-posting review request. The
// existing staging route allowlist and all financial release gates remain intact.
export function bayuFinanceReviewRequestEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED !== "true") return false;
  try {
    assertDevStagingEnvironment(env);
    return true;
  } catch {
    return false;
  }
}

// Preview is separate from the v9 request/assessment workflow. Both opt-ins
// and the existing DEV checks must hold; neither enables financial execution.
export function bayuProjectionReviewPreviewEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED === "true" && bayuFinanceReviewRequestEnabled(env);
}
