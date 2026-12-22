import { normalizeBayuReviewDevDsn } from "./bayuDelegationDevDsn";

const DEV_PROJECT = "xssrfshdrtdfupgqwfdw";

export const DEV_DISABLED_FLAGS = [
  "GYM_X904_NONMEMBER_ACCESS_ENABLED",
  "GYM_X904_MANUAL_ACCESS_ENABLED",
  "GYM_X904_USER_WRITE_ENABLED",
  "GYM_X904_AUTOMATIC_COMMANDS_ENABLED",
  "GYM_X904_AUTOMATIC_ACCESS_ENABLED",
  "GYM_X904_NEW_USER_DEFAULT_SUSPEND_ENABLED",
  "SHEETS_PAYMENT_EVENTS_ENABLED",
  "SHEETS_BOOKING_AUTO_ENABLED",
  "SC_INCOME_SHEETS_SYNC_ENABLED",
  "SC_FINANCE_TEST_SHEETS_ENABLED",
  "SC_KASBON_POOL_SYNC_ENABLED",
] as const;

/** Validate before importing app: imports construct the database client. */
export function assertDevStagingEnvironment(env: NodeJS.ProcessEnv): {
  port: number;
  revision: string;
} {
  if (env.NODE_ENV !== "development" || env.APP_ENV !== "development") {
    throw new Error("DEV_STAGING_REQUIRES_DEVELOPMENT");
  }
  for (const key of [
    "DATABASE_URL", "SUPABASE_DATABASE_URL", "SUPABASE_SERVICE_ROLE_KEY",
    "SMTP_FROM", "SMTP_PASS", "SMTP_USER", "SMTP_PASSWORD",
    "GOOGLE_SERVICE_ACCOUNT_JSON", "OPENAI_API_KEY",
  ]) {
    if (env[key]) throw new Error("DEV_STAGING_FORBIDDEN_ENV:" + key);
  }
  if (env.ALLOW_DEV_ON_PROD_DB === "true") {
    throw new Error("DEV_STAGING_PRODUCTION_DATABASE_FORBIDDEN");
  }
  let database: URL;
  try {
    database = new URL(env.SUPABASE_DATABASE_URL_DEV ?? "");
  } catch {
    throw new Error("DEV_STAGING_DATABASE_REQUIRED");
  }
  // node-postgres accepts query parameters that override URL host/user.
  // This staging target needs only the standard TLS mode parameter.
  if ([...database.searchParams.keys()].some((key) => key !== "sslmode") || database.hash) {
    throw new Error("DEV_STAGING_DATABASE_QUERY_FORBIDDEN");
  }
  const direct = database.hostname === "db." + DEV_PROJECT + ".supabase.co";
  const pooler = database.hostname.endsWith(".pooler.supabase.com") &&
    decodeURIComponent(database.username).endsWith("." + DEV_PROJECT);
  if (!["postgres:", "postgresql:"].includes(database.protocol) || (!direct && !pooler)) {
    throw new Error("DEV_STAGING_WRONG_DATABASE");
  }
  for (const key of ["SUPABASE_URL", "SUPABASE_URL_DEV"]) {
    if (env[key] && new URL(env[key]!).hostname !== DEV_PROJECT + ".supabase.co") {
      throw new Error("DEV_STAGING_WRONG_SUPABASE_PROJECT");
    }
  }
  if (env.GYM_X904_DEVICE_SERIAL !== "TDBD234200545") {
    throw new Error("DEV_STAGING_DEVICE_SERIAL_REQUIRED");
  }
  for (const key of DEV_DISABLED_FLAGS) {
    if (env[key] !== "false") throw new Error("DEV_STAGING_DISABLED_FLAG_REQUIRED:" + key);
  }
  if (env.WA_DRY_RUN !== "true") throw new Error("DEV_STAGING_WA_DRY_RUN_REQUIRED");
  if (env.DB_POOL_MAX !== "1") throw new Error("DEV_STAGING_SINGLE_DB_CONNECTION_REQUIRED");
  if (!env.SESSION_SECRET) throw new Error("DEV_STAGING_SESSION_SECRET_REQUIRED");
  if (env.HOST && env.HOST !== "127.0.0.1") throw new Error("DEV_STAGING_LOOPBACK_REQUIRED");
  const port = Number(env.PORT ?? "3219");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("DEV_STAGING_INVALID_PORT");
  }
  const revision = env.SC_DEV_REVISION ?? "";
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("DEV_STAGING_REVISION_REQUIRED");
  return { port, revision };
}

/** Corporate-only process must use the exact dedicated DEV role. */
export function assertCorporateOpsEnvironment(env: NodeJS.ProcessEnv) {
  const config=assertDevStagingEnvironment(env);
  const dsn=new URL(env.SUPABASE_DATABASE_URL_DEV!);
  const user=decodeURIComponent(dsn.username);
  const expected=dsn.hostname.endsWith(".pooler.supabase.com") ? "sc_corporate_ops_dev."+DEV_PROJECT : "sc_corporate_ops_dev";
  if (user!==expected || env.GYM_CORPORATE_DRAFT_ENABLED!=="true" || env.GYM_CORPORATE_OPS_STAGING_ENABLED!=="true")
    throw new Error("CORPORATE_OPS_DEDICATED_ROLE_REQUIRED");
  return config;
}

/** Booking QA and persisted LAN reads only; existing application authorization still applies. */
export function isAllowedDevStagingRequest(method: string, rawUrl: string, env?: NodeJS.ProcessEnv): boolean {
  // Corporate operational release is a separate, opt-in staging mode. It
  // must not inherit the general booking/payment mutation allowlist.
  if (env?.GYM_CORPORATE_OPS_STAGING_ENABLED === "true") {
    try {
      assertCorporateOpsEnvironment(env);
    } catch { return false; }
    if (rawUrl.includes("?") || /%|\\|\.\./.test(rawUrl)) return false;
    const root = "/api/corporate-gym/drafts";
    if (method === "GET") {
      return ["/health", "/healthz", "/readiness", "/api/health", "/api/healthz",
        "/api/readiness", root, root + "/companies"].includes(rawUrl) ||
        /^\/api\/corporate-gym\/drafts\/[1-9]\d*\/roster$/.test(rawUrl);
    }
    if (method === "POST") {
      return rawUrl === root ||
        /^\/api\/corporate-gym\/drafts\/[1-9]\d*\/(?:roster|invoice-preview)$/.test(rawUrl);
    }
    return false;
  }
  // Separate opt-in for the exact linked-Owner, read-only case preview.
  // An omitted env preserves the original staging boundary. No broad
  // memberships pattern, HEAD, query, or decision/OTP endpoint is admitted.
  if (rawUrl === "/api/memberships/80/historical-correction-projection-review-preview") {
    if (method !== "GET" || !env || env.BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED !== "true" ||
        env.BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED !== "true" ||
        env.BAYU_PROJECTION_REVIEW_PREVIEW_INGRESS_DEV_ENABLED !== "true") return false;
    try {
      assertDevStagingEnvironment(env);
      normalizeBayuReviewDevDsn(env.BAYU_REVIEW_DATABASE_URL_DEV ?? "");
      return true;
    } catch { return false; }
  }
  const path = rawUrl.split("?")[0];
  if (path.startsWith("/iclock") || /%|\\|\.\./.test(path)) return false;
  if (method === "GET" || method === "HEAD") {
    const formRoutes = new Set([
      "/health", "/healthz", "/readiness", "/api", "/api/health", "/api/healthz",
      "/api/readiness", "/api/auth/me", "/api/admin/dashboard",
      "/api/bookings", "/api/bookings/groups", "/api/facilities", "/api/customers",
      "/api/availability", "/api/admin/gym-x904/users", "/api/wa/x904-identity",
      // These authenticated handlers only SELECT the designated DEV database.
      "/api/admin/gym-x904/lan-status", "/api/admin/gym-x904/lan-users",
      "/api/admin/gym-x904/lan-logs",
      "/api/admin/gym-x904/member-mapping", "/api/admin/gym-x904/cross-system-reconciliation",
      "/api/admin/gym-x904/user-command/capabilities", "/api/admin/gym-x904/live-access-status",
      "/api/admin/gym-x904/observed-pins",
      "/api/admin/bookings/wa-unnotified", "/api/admin/sync-bizportal-payments/pending",
      "/api/admin/wa-bookings", "/api/settings", "/api/admin/paylabs/settings",
    ]);
    return formRoutes.has(path) ||
      /^\/api\/(?:bookings|customers|facilities)\/[1-9]\d*$/.test(path) ||
      /^\/api\/bookings\/[1-9]\d*\/x904-paid-access$/.test(path) ||
      /^\/api\/payments\/[1-9]\d*\/proof-file$/.test(path) ||
      /^\/api\/admin\/wa-bookings\/[A-Za-z0-9_-]+\/(?:detail|x904-monitoring)$/.test(path) ||
      /^\/api\/admin\/bookings\/[1-9]\d*\/(?:qris-email-detection|wa-logs)$/.test(path) ||
      /^\/api\/admin\/bookings\/groups\/[A-Za-z0-9_-]+\/sessions$/.test(path);
  }
  if (method === "POST") {
    return /^\/api\/auth\/(?:admin-login|admin-google|login|logout)$/.test(path) ||
      /^\/api\/(?:bookings|payments)$/.test(path) ||
      path === "/api/payments/proof-upload" ||
      /^\/api\/bookings\/[1-9]\d*\/x904-admin-card-(?:handover|return)$/.test(path);
  }
  return method === "PATCH" && /^\/api\/(?:bookings|payments)\/[1-9]\d*$/.test(path);
}
