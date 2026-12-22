import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { assertCorporateOpsEnvironment } from "../lib/devStagingSafety";
import { superAdminMiddleware } from "../lib/auth";
import { getUserFromReq } from "../lib/auditLog";
import { CorporateGymInputError, integer, parseAgreement, parseEmployee, previewAgreement } from "../services/corporateGymDraftPolicy";

const router = Router();
const root = "/corporate-gym/drafts";
class DraftError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
    throw new CorporateGymInputError("Input tidak valid");
  return req.body;
}
function actor(req: Request) {
  return integer(Number(getUserFromReq(req).userId), 1, 2147483647, "Admin");
}
function contractId(req: Request) {
  return integer(Number(req.params.id), 1, 2147483647, "Kontrak");
}
function respondError(req: Request, res: Response, err: unknown) {
  if (err instanceof DraftError) { res.status(err.status).json({ error: err.message }); return; }
  if (err instanceof CorporateGymInputError) { res.status(400).json({ error: err.message }); return; }
  const e = err as { code?: string; cause?: { code?: string } };
  if (e?.code === "23505" || e?.cause?.code === "23505") {
    res.status(409).json({ error: "Nomor kontrak atau karyawan/member sudah terdaftar" }); return;
  }
  req.log.error({ code: e?.code ?? e?.cause?.code ?? "unknown" }, "Corporate GYM draft failed");
  res.status(500).json({ error: "Draft corporate GYM belum dapat diproses" });
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockContract(tx: Tx, id: number, write: boolean) {
  // All roster changes and previews serialize on a contract-specific lock.
  await tx.execute(sql`SELECT ${write ? sql`pg_advisory_xact_lock(904203, ${id})` : sql`pg_advisory_xact_lock_shared(904203, ${id})`}`);
  const result = await tx.execute(sql`
    SELECT id,company_id,contract_number,start_date::text,end_date::text,seat_count,rate_per_seat::text,top_days,billing_cycle
    FROM sport_center.corporate_gym_contract_drafts WHERE id=${id}
  `);
  if (result.rows.length !== 1) throw new DraftError(404, "Draft kontrak tidak ditemukan");
  return result.rows[0]!;
}
async function readRoster(tx: Tx, id: number) {
  // Existing mapping is an operational reference, not authorization. Do not
  // expose PINs, biometric data, or create device commands from this module.
  const result = await tx.execute(sql`
    SELECT r.id,r.employee_code,r.employee_name,r.membership_id,r.replaced_at,r.replaces_id,
      CASE WHEN r.membership_id IS NULL THEN 'not_linked'
           WHEN (SELECT count(*) FROM sport_center.gym_x904_member_mapping m
                 WHERE m.membership_id=r.membership_id AND m.status='verified' AND m.device_serial='TDBD234200545')=1
           THEN 'mapping_exists' ELSE 'review_required' END AS x904_mapping
    FROM sport_center.corporate_gym_roster_drafts r WHERE r.contract_id=${id}
    ORDER BY r.id
  `);
  return result.rows;
}
router.use(root, superAdminMiddleware, (req, res, next) => {
  // Candidate draft module is opt-in and non-production only.
  if (!["test", "development"].includes(process.env.NODE_ENV ?? "") ||
      process.env.GYM_CORPORATE_DRAFT_ENABLED !== "true" ||
      process.env.APP_ENV !== "development") {
    res.status(404).json({ error: "Modul draft corporate GYM belum diaktifkan" }); return;
  }
  if (process.env.NODE_ENV === "test") {
    if (process.env.CORPORATE_GYM_ISOLATED_PG !== "postgresql://postgres:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
        process.env.SUPABASE_DATABASE_URL_DEV !== "postgresql://sc_corporate_ops_dev:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
        process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL) {
      res.status(404).json({ error: "Database uji corporate tidak terisolasi" }); return;
    }
  } else {
    try {
      if (process.env.GYM_CORPORATE_OPS_STAGING_ENABLED !== "true") throw new Error("disabled");
      assertCorporateOpsEnvironment(process.env);
    } catch {
      res.status(404).json({ error: "Corporate GYM hanya tersedia di staging DEV khusus" }); return;
    }
  }
  next();
});

router.get(root + "/companies", async (req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT id,COALESCE(NULLIF(company_name,''),name) AS name,payment_terms_days
      FROM sport_center.users WHERE account_type='company' AND account_status='active' ORDER BY name,id
    `);
    res.json(result.rows);
  } catch (err) { respondError(req, res, err); }
});
router.get(root, async (req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT c.id,c.company_id,c.contract_number,c.start_date::text,c.end_date::text,c.seat_count,
        c.rate_per_seat::text,c.top_days,c.billing_cycle,COALESCE(NULLIF(u.company_name,''),u.name) AS company_name,
        (SELECT count(*)::int FROM sport_center.corporate_gym_roster_drafts r WHERE r.contract_id=c.id AND r.replaced_at IS NULL) AS assigned_seats
      FROM sport_center.corporate_gym_contract_drafts c JOIN sport_center.users u ON u.id=c.company_id ORDER BY c.id DESC
    `);
    res.json(result.rows);
  } catch (err) { respondError(req, res, err); }
});
router.post(root, async (req, res) => {
  try {
    const input = parseAgreement(body(req));
    const userId = actor(req);
    const result = await db.transaction(async tx => {
      const company = await tx.execute(sql`SELECT id FROM sport_center.users
        WHERE id=${input.companyId} AND account_type='company' AND account_status='active'`);
      if (company.rows.length !== 1) throw new DraftError(404, "Perusahaan aktif tidak ditemukan");
      const created = await tx.execute(sql`
        INSERT INTO sport_center.corporate_gym_contract_drafts
          (company_id,contract_number,start_date,end_date,seat_count,rate_per_seat,top_days,billing_cycle,created_by)
        VALUES (${input.companyId},${input.contractNumber},${input.startDate}::date,${input.endDate}::date,${input.seatCount},${input.ratePerSeat},${input.topDays},${input.billingCycle},${userId})
        RETURNING id`);
      const id = Number(created.rows[0]?.id);
      await tx.execute(sql`INSERT INTO sport_center.corporate_gym_draft_audit (contract_id,actor_id,action)
        VALUES (${id},${userId},'CREATE_DRAFT')`);
      return { id };
    });
    res.status(201).json(result);
  } catch (err) { respondError(req, res, err); }
});
router.get(root + "/:id/roster", async (req, res) => {
  try {
    const id = contractId(req);
    const result = await db.transaction(async tx => { await lockContract(tx, id, false); return readRoster(tx, id); });
    res.json(result);
  } catch (err) { respondError(req, res, err); }
});
router.post(root + "/:id/roster", async (req, res) => {
  try {
    const id = contractId(req);
    const userId = actor(req);
    const input = body(req);
    const employee = parseEmployee(input);
    const replaces = input.replacesId == null ? null : integer(input.replacesId, 1, 2147483647, "Karyawan lama");
    const result = await db.transaction(async tx => {
      const contract = await lockContract(tx, id, true);
      if (employee.membershipId !== null) {
        const member = await tx.execute(sql`SELECT id FROM sport_center.sport_memberships
          WHERE id=${employee.membershipId} AND upper(btrim(name))=upper(btrim(${employee.employeeName}))`);
        if (member.rows.length !== 1) throw new DraftError(409, "ID dan nama member GYM tidak cocok");
      }
      if (replaces !== null) {
        const existing = await tx.execute(sql`
          SELECT id,employee_code,membership_id FROM sport_center.corporate_gym_roster_drafts
          WHERE id=${replaces} AND contract_id=${id} AND replaced_at IS NULL FOR UPDATE
        `);
        if (existing.rows.length !== 1) throw new DraftError(409, "Karyawan lama sudah diganti atau bukan bagian kontrak");
        if (existing.rows[0]?.employee_code === employee.employeeCode ||
            (employee.membershipId !== null && Number(existing.rows[0]?.membership_id) === employee.membershipId))
          throw new DraftError(409, "Pengganti harus merupakan karyawan berbeda");
        await tx.execute(sql`UPDATE sport_center.corporate_gym_roster_drafts SET replaced_at=now(),replaced_by=${userId} WHERE id=${replaces}`);
      } else {
        const count = await tx.execute(sql`SELECT count(*)::int AS count FROM sport_center.corporate_gym_roster_drafts WHERE contract_id=${id} AND replaced_at IS NULL`);
        if (Number(count.rows[0]?.count) >= Number(contract.seat_count))
          throw new DraftError(409, "Kuota penuh. Gunakan penggantian karyawan.");
      }
      const created = await tx.execute(sql`INSERT INTO sport_center.corporate_gym_roster_drafts
        (contract_id,employee_code,employee_name,membership_id,added_by,replaces_id)
        VALUES (${id},${employee.employeeCode},${employee.employeeName},${employee.membershipId},${userId},${replaces}) RETURNING id`);
      const rosterId = Number(created.rows[0]?.id);
      await tx.execute(sql`INSERT INTO sport_center.corporate_gym_draft_audit (contract_id,actor_id,action,before_roster_id,after_roster_id)
        VALUES (${id},${userId},${replaces === null ? "ADD_EMPLOYEE" : "REPLACE_DRAFT_EMPLOYEE"},${replaces},${rosterId})`);
      return { id: rosterId, accessStatus: "not_authorized" };
    });
    res.status(201).json(result);
  } catch (err) { respondError(req, res, err); }
});
router.post(root + "/:id/invoice-preview", async (req, res) => {
  try {
    const id = contractId(req);
    const input = body(req);
    const result = await db.transaction(async tx => {
      const c = await lockContract(tx, id, false);
      const agreement = parseAgreement({
        companyId: Number(c.company_id), contractNumber: c.contract_number,
        startDate: c.start_date, endDate: c.end_date, seatCount: Number(c.seat_count),
        ratePerSeat: Number(c.rate_per_seat), topDays: Number(c.top_days), billingCycle: c.billing_cycle,
      });
      const roster = (await readRoster(tx, id)).filter(r => r.replaced_at == null);
      const preview = previewAgreement(agreement, String(input.invoiceDate ?? ""), String(input.periodMonth ?? ""), roster.length);
      return { ...preview, companyId: agreement.companyId, contractNumber: agreement.contractNumber, roster };
    });
    res.json(result);
  } catch (err) { respondError(req, res, err); }
});
export default router;
