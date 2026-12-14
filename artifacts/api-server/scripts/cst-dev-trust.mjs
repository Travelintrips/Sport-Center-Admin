// Supabase Root 2021 CA is a public trust anchor, not an application secret.
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { CST_DEV_SHARED_POOLER_HOST } from "./cst-dev-connection.mjs";
const rootCa = readFileSync(new URL("./certs/supabase-root-2021.crt", import.meta.url), "utf8");
export const SUPABASE_2021_ROOT_SHA256 = "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA";
export function verifiedCstDevTlsOptions(normalizedConnectionString) {
  const root = new X509Certificate(rootCa);
  if (root.fingerprint256 !== SUPABASE_2021_ROOT_SHA256) throw new Error("DEV_SUPABASE_CA_FINGERPRINT_MISMATCH");
  if (root.subject !== root.issuer) throw new Error("DEV_SUPABASE_CA_NOT_ROOT");
  if (Date.now() > Date.parse(root.validTo) || Date.now() < Date.parse(root.validFrom)) throw new Error("DEV_SUPABASE_CA_EXPIRED");
  const uri = new URL(normalizedConnectionString);
  if (uri.hostname !== CST_DEV_SHARED_POOLER_HOST || uri.port !== "6543")
    throw new Error("DEV_SUPABASE_TLS_HOST_SCOPE_DENIED");
  // pg-connection-string's sslmode/sslrootcert can silently override the
  // verified ssl object. Remove URL TLS options and enforce strict TLS here.
  for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"]) uri.searchParams.delete(key);
  return {connectionString:uri.toString(),ssl:{ca:rootCa,rejectUnauthorized:true,servername:CST_DEV_SHARED_POOLER_HOST}};
}
