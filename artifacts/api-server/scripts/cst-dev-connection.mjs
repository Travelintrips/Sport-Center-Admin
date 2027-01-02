// CST-DEV ONLY: convert a verified dedicated (IPv6) Supabase URI to the
// existing, independently verified shared transaction pooler (IPv4).
// This uses the same database password, never logs or stores a credential.
// Dedicated host and shared host formats are documented by Supabase.
// The exact shared cluster hostname is pinned from CST's working VPS config;
// do not derive aws-[INDEX] from the region or guess pooler topology.
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";

export const CST_DEV_PROJECT_REF = "xssrfshdrtdfupgqwfdw";
export const CST_DEV_SHARED_POOLER_HOST = "aws-1-ap-southeast-2.pooler.supabase.com";
const DEDICATED_HOST = `db.${CST_DEV_PROJECT_REF}.supabase.co`;

export function normalizeCstDevTransactionPooler(raw, {ciRoleOnly = false} = {}) {
  let uri, passwordText, user;
  try {
    if (typeof raw !== "string" || /[\u0000-\u001F\u007F]/.test(raw)) throw new Error("INVALID");
    uri = new URL(raw);
    passwordText = decodeURIComponent(uri.password);
    user = decodeURIComponent(uri.username);
    if (/[\u0000-\u001F\u007F]/.test(passwordText + user)) throw new Error("INVALID");
  } catch { throw new Error("CST_DEV_DSN_INVALID"); }
  // A copied Supabase Connect URI contains a placeholder until an operator
  // supplies the existing database password. Refuse it before network access.
  if (/YOUR[-_ ]?(?:DATABASE[-_ ]?)?PASSWORD|YOUR_PASSWORD|\[.*PASSWORD.*\]/i.test(passwordText)) {
    throw new Error("CST_DEV_PASSWORD_PLACEHOLDER_NOT_REPLACED");
  }
  const validProtocol = ["postgresql:", "postgres:"].includes(uri.protocol);
  const sharedUser = ciRoleOnly ? `sport_center_ci_login_1005.${CST_DEV_PROJECT_REF}` : `postgres.${CST_DEV_PROJECT_REF}`;
  const shared = uri.hostname === CST_DEV_SHARED_POOLER_HOST &&
    user === sharedUser &&
    ["5432", "6543"].includes(uri.port);
  const dedicated = !ciRoleOnly && uri.hostname === DEDICATED_HOST &&
    user === "postgres" && uri.port === "6543";
  if (!validProtocol || !uri.password || uri.pathname !== "/postgres" ||
      !(dedicated || shared) || uri.hash) {
    throw new Error("CST_DEV_DSN_SCOPE_OR_FORMAT_DENIED");
  }
  // pg connection-string options can override explicit host/TLS configuration.
  // Accept the legacy SSL intent only, then supply strict TLS independently.
  const entries = [...uri.searchParams.entries()];
  if (entries.length > 1 || entries.some(([key,value]) =>
    key !== "sslmode" || !["require","verify-full"].includes(value.toLowerCase()))) {
    throw new Error("CST_DEV_DSN_OPTIONS_DENIED");
  }
  uri.search = "";
  uri.hostname = CST_DEV_SHARED_POOLER_HOST;
  uri.username = sharedUser;
  uri.port = "6543";
  return { connectionString: uri.toString(), source: dedicated ? "dedicated" : "shared" };
}


// Public trust anchor matching the CA already verified on CST DEV VPS.
// Do not fall back to an untrusted certificate or disable hostname validation.
const CST_DEV_CA_FINGERPRINT =
  "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA";
export function createCstDevTransactionPoolerClientConfig(raw, options) {
  const {connectionString} = normalizeCstDevTransactionPooler(raw, options);
  const ca = readFileSync(new URL("./supabase-root-ca-2021.crt",import.meta.url),"utf8");
  const certificate = new X509Certificate(ca);
  if (!certificate.ca || certificate.fingerprint256 !== CST_DEV_CA_FINGERPRINT ||
      (ca.match(/-----BEGIN CERTIFICATE-----/g) || []).length !== 1) {
    throw new Error("CST_DEV_CA_IDENTITY_DENIED");
  }
  return {
    connectionString,
    ssl: {ca, rejectUnauthorized:true},
    connectionTimeoutMillis:8000,
    statement_timeout:5000,
    query_timeout:8000,
  };
}
