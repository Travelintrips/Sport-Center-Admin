-- Captured actual DEV and PROD trigger function (same hash 020899e0125cb64c75c82e2481894e7a).
-- Test-only copy. Never installed by migrations, never alters a live trigger.
DO $$ BEGIN IF current_database()<>'bayu_schema_mirror_ci' OR to_regclass('sport_center.bayu_schema_qa_marker') IS NULL
 THEN RAISE EXCEPTION 'MIRROR_QA_DATABASE_ONLY'; END IF; END $$;
ALTER TABLE public.accounting_payments ADD COLUMN payment_method text,
 ADD COLUMN payment_provider text, ADD COLUMN date date;
CREATE OR REPLACE FUNCTION public.sync_sport_payment_to_accounting()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
    DECLARE
      v_financial_conflict boolean := FALSE;
    BEGIN
      -- Prevent the review marker update below from recursively syncing.
      IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
      END IF;

      IF TG_OP = 'UPDATE'
         AND (
           OLD.amount IS DISTINCT FROM NEW.amount
           OR OLD.status IS DISTINCT FROM NEW.status
           OR OLD.paid_at IS DISTINCT FROM NEW.paid_at
         )
         AND EXISTS (
           SELECT 1
           FROM accounting_payments ap
           LEFT JOIN accounting_entries ae ON ae.id = ap.entry_id
           WHERE ap.source_type = 'sport_center'
             AND ap.source_doc_id = NEW.id
             AND (ap.status::text = 'posted' OR ae.status::text = 'posted')
         )
      THEN
        v_financial_conflict := TRUE;
      END IF;

      -- payment_method is observational metadata and may be corrected even
      -- when the linked journal is posted. Amount/date stay write-once after
      -- posting to preserve the audit trail.
      UPDATE accounting_payments ap
         SET company_id = COALESCE(NEW.company_id, ap.company_id),
             payment_method = COALESCE(NULLIF(BTRIM(NEW.method::text), ''), ap.payment_method),
             payment_provider = COALESCE(NULLIF(BTRIM(NEW.payment_provider::text), ''), ap.payment_provider),
             amount = CASE
               WHEN ap.status::text NOT IN ('posted', 'voided')
                AND NOT EXISTS (
                  SELECT 1 FROM accounting_entries ae
                  WHERE ae.id = ap.entry_id AND ae.status::text = 'posted'
                )
               THEN NEW.amount
               ELSE ap.amount
             END,
             date = CASE
               WHEN ap.status::text NOT IN ('posted', 'voided')
                AND NOT EXISTS (
                  SELECT 1 FROM accounting_entries ae
                  WHERE ae.id = ap.entry_id AND ae.status::text = 'posted'
                )
               THEN COALESCE(NEW.paid_at::date, ap.date)
               ELSE ap.date
             END,
             updated_at = now()
       WHERE ap.source_type = 'sport_center'
         AND ap.source_doc_id = NEW.id;

      -- Keep journal metadata aligned without ever touching posted financial
      -- fields.  The WHERE predicate is important: an MDR/settlement-only
      -- source update must not issue a no-op UPDATE against a posted entry,
      -- because legacy immutability triggers may still reject UPDATEs before
      -- the additive metadata policy has been installed.
      UPDATE accounting_entries ae
         SET company_id = CASE
               WHEN ae.status::text <> 'posted'
               THEN COALESCE(NEW.company_id, ae.company_id)
               ELSE ae.company_id
             END,
             payment_method = COALESCE(NULLIF(BTRIM(NEW.method::text), ''), ae.payment_method),
             payment_provider = COALESCE(NULLIF(BTRIM(NEW.payment_provider::text), ''), ae.payment_provider),
             bank_account_id = COALESCE(
               CASE
                 WHEN ae.status::text <> 'posted'
                 THEN NULLIF(BTRIM(NEW.external_bank_account_id::text), '')
                 ELSE NULL
               END,
               ae.bank_account_id
             ),
             date = CASE
               WHEN ae.status::text <> 'posted'
               THEN COALESCE(NEW.paid_at::date, ae.date)
               ELSE ae.date
             END
       WHERE ae.id IN (
         SELECT ap.entry_id
         FROM accounting_payments ap
         WHERE ap.source_type = 'sport_center'
           AND ap.source_doc_id = NEW.id
           AND ap.entry_id IS NOT NULL
       )
       AND (
         ae.company_id IS DISTINCT FROM CASE
           WHEN ae.status::text <> 'posted'
           THEN COALESCE(NEW.company_id, ae.company_id)
           ELSE ae.company_id
         END
         OR ae.payment_method IS DISTINCT FROM
           COALESCE(NULLIF(BTRIM(NEW.method::text), ''), ae.payment_method)
         OR ae.payment_provider IS DISTINCT FROM
           COALESCE(NULLIF(BTRIM(NEW.payment_provider::text), ''), ae.payment_provider)
         OR ae.bank_account_id IS DISTINCT FROM COALESCE(
           CASE
             WHEN ae.status::text <> 'posted'
             THEN NULLIF(BTRIM(NEW.external_bank_account_id::text), '')
             ELSE NULL
           END,
           ae.bank_account_id
         )
         OR ae.date IS DISTINCT FROM CASE
           WHEN ae.status::text <> 'posted'
           THEN COALESCE(NEW.paid_at::date, ae.date)
           ELSE ae.date
         END
       );

      IF v_financial_conflict THEN
        UPDATE public.sport_payments
           SET posting_status = 'manual_review',
               posting_error = LEFT(
                 'Sumber Sport Center berubah setelah accounting posted; gunakan reversal/correction workflow',
                 1000
               ),
               updated_at = now()
         WHERE id = NEW.id
           AND (
             posting_status IS DISTINCT FROM 'manual_review'
             OR posting_error IS DISTINCT FROM
               'Sumber Sport Center berubah setelah accounting posted; gunakan reversal/correction workflow'
           );
      END IF;

      RETURN NEW;
    EXCEPTION WHEN OTHERS THEN
      -- Do not roll back a valid source/mirror update because an optional
      -- legacy accounting column or trigger is unavailable. The next worker
      -- run can retry and the source remains visible for repair.
      RAISE WARNING 'Sport Center accounting projection failed for payment %: %', NEW.id, SQLERRM;
      RETURN NEW;
    END;
    $function$;
DO $$ BEGIN IF md5(pg_get_functiondef('public.sync_sport_payment_to_accounting()'::regprocedure))
 IS DISTINCT FROM '020899e0125cb64c75c82e2481894e7a' THEN RAISE EXCEPTION 'ACTUAL_MIRROR_FUNCTION_HASH_MISMATCH'; END IF; END $$;
CREATE TRIGGER trg_sync_sport_payment_to_accounting AFTER INSERT OR UPDATE ON public.sport_payments
 FOR EACH ROW EXECUTE FUNCTION public.sync_sport_payment_to_accounting();
