/**
 * Existing BizPortal feed is authoritative, not a label on a Sport Center
 * projection. Static SQL only; aliases bm, cfg and acct refer to the central feed and account master.
 */
export const eligibleOfficialIncomingPredicate = `
    bm.canonical_key IS NOT NULL AND btrim(bm.canonical_key)<>''
    AND bm.source_classification='actual_bank_mutation'
    AND bm.source='google_sheet'
    AND bm.direction='IN'
    AND bm.suspected_duplicate IS FALSE
    AND bm.company_id=cfg.company_id
    AND bm.bank_account_id=cfg.bank_account_id::text
    AND acct.id=cfg.bank_account_id AND acct.company_id=cfg.company_id AND acct.is_active IS TRUE
    AND cfg.is_active IS TRUE
    AND EXISTS (
      SELECT 1 FROM sport_center.bank_import_source_mappings sm
      WHERE sm.source_type='google_sheet' AND sm.source_id=cfg.sheet_id
        AND (sm.worksheet_name=cfg.tab_name OR sm.worksheet_name IS NULL)
        AND sm.company_id=cfg.company_id
        AND (sm.bank_account_id=acct.id::text OR sm.bank_account_id=acct.account_number)
        AND sm.is_active IS TRUE
    )
    AND bm.amount>0 AND bm.credit_amount=bm.amount AND bm.debit_amount=0
    AND NOT COALESCE(bm.accounting_posted,false)
    AND bm.linked_transaction_id IS NULL AND bm.journal_entry_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.bank_reconciliation_matches pr
      WHERE pr.mutation_id=bm.id AND lower(pr.status::text) IN ('approved','posted','reconciled')
    )`;

/** Correlated with existing Sport Center projection m, rechecked at approval
 * and posting. Source config and current canonical facts must still agree. */
export const officialIncomingSourcePredicate = `EXISTS (
  SELECT 1 FROM public.bank_mutations bm
  JOIN public.bank_sheet_configs cfg ON cfg.id=bm.sheet_config_id
  JOIN public.company_bank_accounts acct ON acct.id=cfg.bank_account_id
  WHERE ${eligibleOfficialIncomingPredicate}
    AND bm.canonical_key=to_jsonb(m)->>'canonical_key'
    AND to_jsonb(m)->>'source_app'='bizportal'
    AND to_jsonb(m)->>'source_table'='bank_mutations'
    AND to_jsonb(m)->>'source_id'=bm.id::text
    AND bm.company_id=m.company_id
    AND (m.bank_account_id=acct.id::text OR m.bank_account_id=acct.account_number)
    AND (SELECT count(*) FROM public.company_bank_accounts aa
      WHERE aa.company_id=m.company_id AND aa.is_active IS TRUE
        AND (m.bank_account_id=aa.id::text OR m.bank_account_id=aa.account_number))=1
    AND EXISTS (
      SELECT 1 FROM sport_center.bank_import_source_mappings sm
      WHERE sm.source_type='google_sheet' AND sm.source_id=cfg.sheet_id
        AND (sm.worksheet_name=cfg.tab_name OR sm.worksheet_name IS NULL)
        AND sm.company_id=m.company_id AND sm.bank_account_id=m.bank_account_id AND sm.is_active IS TRUE
    )
    AND bm.transaction_date=m.transaction_date
    AND bm.amount=m.amount AND bm.credit_amount=m.credit_amount AND bm.debit_amount=m.debit_amount
)`;
