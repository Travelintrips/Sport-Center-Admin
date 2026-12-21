import type { IncomingHttpHeaders } from "node:http";

// Opt-in candidate isolation. This is defense in depth, not a substitute
// for a database login whose privileges are intrinsically read-only.
export const READ_ONLY_PREVIEW_OPTIONS = "-c default_transaction_read_only=on -c statement_timeout=15000";
export const READ_ONLY_PREVIEW_PORT = "3240";

export function readOnlyPreviewRequested(env: NodeJS.ProcessEnv): boolean {
  const flag = env.SC_DEV_READONLY_PREVIEW;
  if (flag === undefined || flag === "false") return false;
  if (flag !== "true") throw new Error("DEV_READONLY_PREVIEW_INVALID_FLAG");
  if (env.NODE_ENV !== "development" || env.APP_ENV !== "development" ||
      env.PORT !== READ_ONLY_PREVIEW_PORT || env.HOST !== "127.0.0.1" ||
      env.PGOPTIONS !== READ_ONLY_PREVIEW_OPTIONS ||
      env.SC_DEV_DATE_CORRECTION_QA_ENABLED !== "false" ||
      env.WA_DRY_RUN !== "true" || env.DB_POOL_MAX !== "1") {
    throw new Error("DEV_READONLY_PREVIEW_UNSAFE_ENV");
  }
  return true;
}

type Readback = { rows: Record<string, unknown>[] };
export async function verifyReadOnlyPreviewConnection(db: { query(sql: string): Promise<Readback> }): Promise<void> {
  const defaults = await db.query("SHOW default_transaction_read_only");
  const transaction = await db.query("SHOW transaction_read_only");
  const timeout = await db.query("SHOW statement_timeout");
  if (defaults.rows[0]?.default_transaction_read_only !== "on" ||
      transaction.rows[0]?.transaction_read_only !== "on" ||
      timeout.rows[0]?.statement_timeout !== "15s") {
    throw new Error("DEV_READONLY_PREVIEW_DATABASE_NOT_READONLY");
  }
}

// Do not admit login, uploads, sync, payment actions, device commands, or
// invoice routes. Existing application authentication/authorization still runs.
const reads = new Set([
  "/api/health", "/api/healthz", "/api/readiness", "/api/auth/me",
  "/api/bookings", "/api/bookings/groups", "/api/facilities",
]);
export function isAllowedReadOnlyPreviewRequest(method: string, rawUrl: string, headers: IncomingHttpHeaders): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (Object.keys(headers).some(key => /^(?:x-http-method|x-http-method-override|x-method-override)$/i.test(key))) return false;
  const path = rawUrl.split("?")[0] ?? "";
  if (!path.startsWith("/") || /[%\\#]|\.\.|\/\//.test(path)) return false;
  const query = new URLSearchParams(rawUrl.includes("?") ? rawUrl.slice(rawUrl.indexOf("?") + 1) : "");
  if ([...query.keys()].some(key => /^(?:_method|method|http_method)$/i.test(key))) return false;
  return reads.has(path) || /^\/api\/bookings\/[1-9]\d*$/.test(path);
}
