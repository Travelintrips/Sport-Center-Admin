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
