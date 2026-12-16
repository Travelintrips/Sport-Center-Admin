import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { eligibleOfficialIncomingPredicate } from "./bankOfficialSource";

type Source = { sheetId: string; worksheetName: string; companyId: number; bankAccountId: string; providerName: string | null };

/**
 * Reuse the existing sheet source mapping and central statement ingestion.
 * Never upgrade raw spreadsheet or uploaded payment rows. The canonical
 * identity is copied from the existing central feed, not manufactured.
 * This writes only the Sport Center matching projection; no GL or central
 * bank mutation writes. Changed/previously imported identities need review.
 */
export async function importOfficialIncomingProjections(source: Source) {
  if (!source.sheetId || !source.worksheetName || !source.bankAccountId || !Number.isSafeInteger(source.companyId))
    return 0;
  return db.transaction(async tx => {
    // Serialize repeated imports for the same registered source even if its
    // central row's date/amount/canonical key was edited between attempts.
    const sourceLock = JSON.stringify(["sc-bank-source",source.sheetId,source.worksheetName]);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${sourceLock},0))`);
    const result = await tx.execute(sql`
    WITH scoped_config AS (
      SELECT cfg.id FROM public.bank_sheet_configs cfg
      JOIN public.company_bank_accounts acct ON acct.id=cfg.bank_account_id
      WHERE cfg.sheet_id=${source.sheetId} AND cfg.tab_name=${source.worksheetName}
        AND cfg.company_id=${source.companyId} AND acct.company_id=cfg.company_id AND acct.is_active IS TRUE
        AND (${source.bankAccountId}=acct.id::text OR ${source.bankAccountId}=acct.account_number)
        AND (SELECT count(*) FROM public.company_bank_accounts aa
          WHERE aa.company_id=cfg.company_id AND aa.is_active IS TRUE
            AND (${source.bankAccountId}=aa.id::text OR ${source.bankAccountId}=aa.account_number))=1
        AND cfg.is_active IS TRUE
        AND EXISTS (
          SELECT 1 FROM sport_center.bank_import_source_mappings sm
          WHERE sm.source_type='google_sheet' AND sm.source_id=cfg.sheet_id
            AND (sm.worksheet_name=cfg.tab_name OR sm.worksheet_name IS NULL)
            AND sm.company_id=cfg.company_id AND sm.bank_account_id=${source.bankAccountId}
            AND sm.is_active IS TRUE
        )
    ), one_config AS (
      SELECT id FROM scoped_config WHERE (SELECT count(*) FROM scoped_config)=1
    )
    INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,
       mutation_key,normalized_description,provider_name,provider_order_id,provider_detection_source,
       raw_payload,status,source_classification,canonical_key,source,source_app,source_module,source_table,source_id)
    SELECT bm.company_id,${source.bankAccountId}::text,bm.transaction_date,bm.description,bm.credit_amount,bm.debit_amount,bm.amount,'IN',
      replace(bm.transaction_date,'-','')||'_'||round(bm.amount)::text||'_IN_BANK_'||bm.id::text,
      bm.normalized_description,COALESCE(${source.providerName},bm.provider_name),bm.provider_order_id,
      CASE WHEN ${source.providerName}::text IS NOT NULL THEN 'provider-specific import source' ELSE NULL END,
      jsonb_build_object('sourceType','central_bank_mutation','publicMutationId',bm.id,'sheetConfigId',cfg.id),
      'unmatched','bank_statement',bm.canonical_key,'google_sheet','bizportal','bank_reconciliation','bank_mutations',bm.id::text
    FROM one_config oc JOIN public.bank_sheet_configs cfg ON cfg.id=oc.id
    JOIN public.bank_mutations bm ON bm.sheet_config_id=cfg.id
    JOIN public.company_bank_accounts acct ON acct.id=cfg.bank_account_id
    WHERE ${sql.raw(eligibleOfficialIncomingPredicate)}
      AND bm.transaction_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND NOT EXISTS (SELECT 1 FROM sport_center.bank_mutations old
        WHERE old.source_app='bizportal' AND old.source_table='bank_mutations' AND old.source_id=bm.id::text)
    ON CONFLICT DO NOTHING RETURNING id
  `);
    return result.rows.length;
  });
}
