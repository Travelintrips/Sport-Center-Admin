import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { isAllowedReadOnlyPreviewRequest, verifyReadOnlyPreviewConnection } from "./devReadOnlyPreview";

export const PREVIEW_DB_ROLE = "sc_booking_dev_readonly_958";
export function previewAdminId(env: NodeJS.ProcessEnv): number {
  const raw = env.SC_DEV_READONLY_PREVIEW_ADMIN_ID ?? "";
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new Error("DEV_READONLY_PREVIEW_ADMIN_ID_REQUIRED");
  }
  return Number(raw);
}

export type PreviewCredential = Readonly<{ digest: string; expiresAt: number }>;
const MAX_PREVIEW_LIFETIME_MS = 15 * 60 * 1000;
function credentialValid(credential: PreviewCredential): boolean {
  const now = Date.now();
  return /^[a-f0-9]{64}$/.test(credential.digest) &&
    Number.isSafeInteger(credential.expiresAt) &&
    credential.expiresAt > now && credential.expiresAt <= now + MAX_PREVIEW_LIFETIME_MS;
}
export function previewCredential(env: NodeJS.ProcessEnv): PreviewCredential {
  const raw = env.SC_DEV_READONLY_PREVIEW_EXPIRES_AT ?? "";
  const credential = {digest: env.SC_DEV_READONLY_PREVIEW_TOKEN_SHA256 ?? "", expiresAt: Number(raw)};
  if (!/^[1-9]\d*$/.test(raw) || !credentialValid(credential)) {
    throw new Error("DEV_READONLY_PREVIEW_CREDENTIAL_REQUIRED");
  }
  return Object.freeze(credential);
}
function acceptsCredential(header: string | undefined, credential: PreviewCredential): boolean {
  if (!credentialValid(credential) || !header || !/^Bearer [a-f0-9]{64}$/.test(header)) return false;
  const actual = createHash("sha256").update(header.slice(7)).digest();
  return timingSafeEqual(actual, Buffer.from(credential.digest, "hex"));
}

// Fail closed if connected with a shared writer or if the intended role gains
// persistent table/column/sequence/schema privileges, membership or reachable
// non-system SECURITY DEFINER execution. This is not a general SQL sandbox.
export async function verifyReadOnlyProjectionRole(pool: Pick<Pool, "query">): Promise<void> {
  const { rows } = await pool.query(`
    SELECT current_user = $1 AND session_user = $1
      AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
      AND NOT r.rolcreatedb AND NOT r.rolreplication AND NOT r.rolinherit
      AND r.rolcanlogin AND r.rolconnlimit = 1
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
      AND NOT has_database_privilege(current_user,current_database(),'CREATE')
      AND NOT EXISTS (
        SELECT 1 FROM pg_namespace n
        WHERE n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname NOT LIKE 'pg_%'
          AND has_schema_privilege(current_user,n.oid,'CREATE')
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname NOT LIKE 'pg_%'
          AND (c.relowner=r.oid OR CASE WHEN c.relkind IN ('r','p','v','m','f') THEN
            has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
          WHEN c.relkind='S' THEN has_sequence_privilege(current_user,c.oid,'USAGE,UPDATE')
          ELSE false END)
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname NOT LIKE 'pg_%' AND p.prosecdef
          AND has_schema_privilege(current_user,n.oid,'USAGE')
          AND has_function_privilege(current_user,p.oid,'EXECUTE')
      ) AS safe
    FROM pg_roles r WHERE r.rolname=current_user
  `, [PREVIEW_DB_ROLE]);
  if (rows.length !== 1 || rows[0]?.safe !== true) throw new Error("DEV_READONLY_PREVIEW_ROLE_UNSAFE");
}

const FIXTURE_SQL = `
SELECT b.id, b.order_number AS "orderNumber", b.booking_date AS "bookingDate",
       b.start_time AS "startTime", b.end_time AS "endTime", b.status::text AS "status",
       b.total_price::text AS "totalPrice", f.name AS "facilityName",
       COALESCE(
         (COALESCE(p.paid_at,p.confirmed_at) AT TIME ZONE 'Asia/Jakarta')::date::text,
         NULLIF(m.payment_date,''),
         (m.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date::text
       ) AS "paymentDate",
       CASE WHEN COALESCE(p.paid_at,p.confirmed_at) IS NOT NULL THEN 'canonical'
            WHEN m.id IS NOT NULL THEN 'membership'
            ELSE NULL END AS "dateSource"
FROM sport_center.sport_bookings b
JOIN sport_center.sport_facilities f ON f.id=b.facility_id
LEFT JOIN sport_center.sport_payments p ON p.id=20 AND p.booking_id=b.id
  AND p.source_membership_payment_id=3 AND p.status='confirmed'
LEFT JOIN sport_center.sport_membership_payments m ON m.id=b.membership_payment_id
  AND m.id=3 AND m.membership_id=644 AND m.status='confirmed'
WHERE b.id=161 AND b.order_number='SC-0278' AND b.customer_name LIKE 'E2E-DEV-%'
  AND b.source='gym_membership_payment' AND b.membership_id=644
  AND b.membership_payment_id=3 AND b.company_invoice_id IS NULL
  AND b.company_customer_id IS NULL AND b.group_ref IS NULL AND b.status='confirmed'
`;

function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function range(req: Request): { from: string | null; to: string | null } | null {
  const q = new URL(req.originalUrl, "http://127.0.0.1").searchParams;
  if ([...q.keys()].some(k => k !== "paidDateFrom" && k !== "paidDateTo") ||
      q.getAll("paidDateFrom").length > 1 || q.getAll("paidDateTo").length > 1) return null;
  const from = q.get("paidDateFrom"), to = q.get("paidDateTo");
  if ((from !== null && !isDate(from)) || (to !== null && !isDate(to)) ||
      (from && to && from > to)) return null;
  return {from, to};
}

function page(nonce: string): string {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sport Center DEV — Preview read-only</title>
<style nonce="${nonce}">body{font:16px system-ui,sans-serif;background:#f5f7fa;color:#172536;margin:0}main{max-width:850px;margin:3rem auto;padding:1.3rem;background:white;border:1px solid #dde3eb;border-radius:12px}h1{font-size:1.6rem}form{display:flex;gap:1rem;flex-wrap:wrap;align-items:end;padding:1rem 0}label{display:grid;gap:.3rem}input,button{font:inherit;padding:.6rem;border:1px solid #a6b5c6;border-radius:6px}button{background:#173b62;color:white}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.6rem;border-bottom:1px solid #ddd}#status{min-height:1.5rem}.scroll{overflow:auto}</style></head>
<body><main><h1>Sport Center DEV — Preview read-only</h1><p>Fixture uji SC-0278 saja. Tidak ada tindakan perubahan pembayaran.</p>
<form id="connect"><label>Token preview<input id="credential" type="password" autocomplete="off" required></label><button type="submit">Buka preview</button></form>
<form id="filters"><label>Tanggal bayar dari<input id="from" type="date"></label><label>Tanggal bayar sampai<input id="to" type="date"></label><button type="submit">Filter</button></form>
<p id="status" role="status"></p><div class="scroll"><table><thead><tr><th>Order</th><th>Fasilitas</th><th>Tanggal booking</th><th>Jam</th><th>Tanggal bayar</th><th>Sumber tanggal</th><th>Total</th></tr></thead><tbody id="rows"></tbody></table></div></main>
<script nonce="${nonce}">
const status = document.getElementById("status"), rows = document.getElementById("rows");
let token = null, requestId = 0;
async function load() {
  const id=++requestId;
  rows.replaceChildren();
  if (!token) { status.textContent="Token preview sementara diperlukan."; return; }
  status.textContent="Memuat...";
  const q = new URLSearchParams();
  const from=document.getElementById("from").value,to=document.getElementById("to").value;
  if(from)q.set("paidDateFrom",from); if(to)q.set("paidDateTo",to);
  try {
    const r=await fetch("/api/sc958-preview/bookings?"+q,{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"omit",redirect:"error"});
    if(id!==requestId)return;
    if(!r.ok){if(r.status===401||r.status===403)token=null;status.textContent=r.status===401||r.status===403?"Sesi preview tidak diizinkan.":"Preview tidak tersedia.";return;}
    const data=await r.json();
    if(id!==requestId)return;
    for(const b of data.bookings){const tr=document.createElement("tr");
      for(const v of [b.orderNumber,b.facilityName,b.bookingDate,b.startTime+"–"+b.endTime,b.paymentDate,b.dateSource,b.totalPrice]){const td=document.createElement("td");td.textContent=v??"—";tr.append(td);}rows.append(tr);}
    status.textContent=data.bookings.length ? "1 booking fixture" : "Tidak ada booking pada filter.";
  }catch{if(id===requestId)status.textContent="Preview tidak tersedia.";}
}
document.getElementById("connect").addEventListener("submit",e=>{e.preventDefault();const input=document.getElementById("credential");token=input.value;input.value="";load();});
document.getElementById("filters").addEventListener("submit",e=>{e.preventDefault();load();});
load();
</script></body></html>`;
}

export function createReadOnlyProjectionApp(pool: Pool, allowedAdminId: number, credential: PreviewCredential): Express {
  if (!Number.isSafeInteger(allowedAdminId) || allowedAdminId <= 0) throw new Error("DEV_READONLY_PREVIEW_ADMIN_ID_REQUIRED");
  if (!credentialValid(credential)) throw new Error("DEV_READONLY_PREVIEW_CREDENTIAL_REQUIRED");
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
    if (!isAllowedReadOnlyPreviewRequest(req.method, req.originalUrl, req.headers)) {
      res.status(403).json({code:"DEV_READONLY_PREVIEW_OPERATION_DISABLED"}); return;
    }
    next();
  });
  const fail = (_err: unknown, res: Response) => res.status(503).json({code:"DEV_READONLY_PREVIEW_UNAVAILABLE"});
  app.get(["/api/health","/api/healthz"], (_req,res) => res.json({status:"ok",readOnlyPreview:true}));
  app.get("/api/readiness", async (_req,res) => {
    try { await verifyReadOnlyPreviewConnection(pool); await verifyReadOnlyProjectionRole(pool); res.json({status:"ready",readOnlyPreview:true}); }
    catch(e) { fail(e,res); }
  });
  app.get("/api/sc958-preview", (_req,res) => {
    const nonce=randomBytes(18).toString("base64");
    res.set("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    res.type("html").send(page(nonce));
  });
  async function designatedAdmin(req: Request, res: Response, next: NextFunction) {
    if (!acceptsCredential(req.get("Authorization"), credential)) {
      res.status(401).json({code:"DEV_READONLY_PREVIEW_ADMIN_REQUIRED"}); return;
    }
    try {
      const result = await pool.query(
        "SELECT id FROM sport_center.users WHERE id = $1 AND role = 'admin_booking' AND account_status = 'preview_only'",
        [allowedAdminId],
      );
      if (result.rows.length !== 1 || !acceptsCredential(req.get("Authorization"), credential)) {
        res.status(401).json({code:"DEV_READONLY_PREVIEW_ADMIN_REQUIRED"}); return;
      }
      next();
    } catch(e) { fail(e,res); }
  }
  app.get("/api/sc958-preview/session", designatedAdmin, (_req,res) => {
    res.json({role:"admin_booking",readOnlyPreview:true});
  });
  app.get(["/api/sc958-preview/bookings","/api/sc958-preview/bookings/161"], designatedAdmin, async (req,res) => {
    const dates=range(req);
    if (!dates) {res.status(400).json({code:"INVALID_PAID_DATE_RANGE"});return;}
    try {
      await verifyReadOnlyPreviewConnection(pool);
      const result=await pool.query(FIXTURE_SQL);
      if (result.rows.length > 1) throw new Error("DEV_READONLY_PREVIEW_FIXTURE_AMBIGUOUS");
      const bookings=result.rows.filter(b => {
        const day=b.paymentDate;
        if (typeof day !== "string" || !isDate(day)) return !dates.from&&!dates.to;
        return (!dates.from||day>=dates.from)&&(!dates.to||day<=dates.to);
      });
      if(req.path.endsWith("/161")) {
        if(!bookings.length){res.status(404).json({code:"DEV_READONLY_PREVIEW_NOT_FOUND"});return;}
        res.json({booking:bookings[0],readOnlyPreview:true});return;
      }
      res.json({bookings,readOnlyPreview:true});
    } catch(e) { fail(e,res); }
  });
  app.use((_req,res) => {res.status(404).json({code:"DEV_READONLY_PREVIEW_NOT_FOUND"});});
  return app;
}
