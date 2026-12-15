import { sql, type SQL } from "drizzle-orm";
import { buildBayuProjectionFinanceReviewCandidate } from "../../scripts/bayu-projection-finance-review.candidate.mjs";

type ReadTransaction = {execute(statement:SQL):PromiseLike<{rows:Record<string,unknown>[]}>};

// Only the fixed Bayu case; all source data and actual catalog hashes come
// from the same caller-owned read-only repeatable-read transaction. Queries
// use exactly the scoped CST-DEV column grants. No fallback on denied reads,
// no approval metadata, no posting or trigger modifications.
export async function readBayuProjectionReviewPreview(tx:ReadTransaction,baseSnapshot:unknown) {
  const result=await tx.execute(sql`
    WITH catalog AS (
      SELECT c.relname,p.proname,md5(pg_get_functiondef(p.oid)) AS function_hash,
             md5(pg_get_triggerdef(t.oid)) AS trigger_hash,t.tgenabled::text AS enabled
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
      JOIN pg_catalog.pg_namespace pn ON pn.oid=p.pronamespace
      WHERE n.nspname='public' AND pn.nspname='public' AND NOT t.tgisinternal
        AND ((c.relname='accounting_entry_lines' AND p.proname='fn_sync_entry_line_to_ledger')
          OR (c.relname='sport_payments' AND p.proname='sync_sport_payment_to_accounting'))
    ), headers AS (
      SELECT id,company_id,source_id,source::text AS source,status::text AS status,date::text AS date,
        entry_number,is_reversed,is_voided,voided_at::text AS voided_at,void_entry_id
      FROM public.accounting_entries WHERE company_id=1 AND id IN (33443,33462)
    ), public_lines AS (
      SELECT id,entry_id,company_id,account_id,debit::text AS debit,credit::text AS credit
      FROM public.accounting_entry_lines WHERE company_id=1 AND entry_id IN(33443,33462)
    ), historical_fleet AS (
      SELECT f.id::text AS id,f.company_id,f.account_id,f.debit::text AS debit,f.credit::text AS credit,
        f.source_type,f.source_id,f.source_ref,f.ledger_date::text AS ledger_date,f.period,f.is_voided
      FROM public.fleet_ledger_entries f WHERE f.company_id=1 AND (
        (f.source_type='sport_center_payment' AND f.source_id IN(530,540))
        OR f.source_ref IN (SELECT entry_number FROM headers))
    )
    SELECT
      jsonb_build_object(
        'entries',(SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.id),'[]'::jsonb) FROM headers h),
        'publicLines',(SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb) FROM public_lines l),
        'fleetLines',(SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.id),'[]'::jsonb) FROM historical_fleet f),
        'existingPublicOffsets',(SELECT count(*)::int FROM public.accounting_entries e WHERE e.company_id=1 AND
          (e.previous_entry_id IN(33443,33462) OR (e.source::text='historical_duplicate_reversal' AND e.source_id IN(33443,33462)))),
        'existingFleetOffsets',(SELECT count(*)::int FROM public.fleet_ledger_entries f WHERE f.company_id=1
          AND f.source_type='historical_duplicate_reversal' AND f.source_id IN(33443,33462))
      ) AS evidence,
      jsonb_build_object(
        'projectorHash',(SELECT CASE WHEN count(*)=1 THEN max(function_hash) END FROM catalog WHERE relname='accounting_entry_lines'),
        'projectorTriggerHash',(SELECT CASE WHEN count(*)=1 THEN max(trigger_hash) END FROM catalog WHERE relname='accounting_entry_lines'),
        'projectorEnabled',(SELECT CASE WHEN count(*)=1 THEN max(enabled) END FROM catalog WHERE relname='accounting_entry_lines'),
        'mirrorSyncHash',(SELECT CASE WHEN count(*)=1 THEN max(function_hash) END FROM catalog WHERE relname='sport_payments'),
        'mirrorSyncTriggerHash',(SELECT CASE WHEN count(*)=1 THEN max(trigger_hash) END FROM catalog WHERE relname='sport_payments'),
        'mirrorSyncEnabled',(SELECT CASE WHEN count(*)=1 THEN max(enabled) END FROM catalog WHERE relname='sport_payments')
      ) AS projection_catalog
  `);
  if(result.rows.length!==1)throw new Error("BAYU_PROJECTION_EVIDENCE_QUERY_INCOMPLETE");
  return buildBayuProjectionFinanceReviewCandidate({baseSnapshot,evidence:result.rows[0].evidence,projectionCatalog:result.rows[0].projection_catalog});
}
