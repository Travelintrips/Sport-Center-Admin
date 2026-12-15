-- Actual candidate view objects now installed in the disposable DB only.
DO $$ BEGIN
 IF EXISTS (
 SELECT 1 FROM (VALUES(49109,-29730),(72354,-269770),(75590,299500)) expected(account_id,net)
 LEFT JOIN public.accounting_trial_balance_v v ON v.company_id=1 AND v.account_id=expected.account_id
 WHERE v.balance IS DISTINCT FROM expected.net::numeric
 ) THEN RAISE EXCEPTION 'scoped trial balance mismatch'; END IF;
 IF (SELECT net_amount FROM public.accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-09') IS DISTINCT FROM 269770::numeric
 THEN RAISE EXCEPTION 'scoped PL mismatch'; END IF;
 IF (SELECT balance FROM public.accounting_balance_sheet_v WHERE company_id=1 AND account_id=49109) IS DISTINCT FROM 29730::numeric
 THEN RAISE EXCEPTION 'scoped balance sheet mismatch'; END IF;
 IF EXISTS ((SELECT * FROM qa_legacy_trial WHERE company_id<>1 EXCEPT ALL SELECT * FROM public.accounting_trial_balance_v WHERE company_id<>1)
 UNION ALL (SELECT * FROM public.accounting_trial_balance_v WHERE company_id<>1 EXCEPT ALL SELECT * FROM qa_legacy_trial WHERE company_id<>1))
 OR EXISTS ((SELECT * FROM qa_legacy_pl WHERE company_id<>1 EXCEPT ALL SELECT * FROM public.accounting_profit_loss_v WHERE company_id<>1)
 UNION ALL (SELECT * FROM public.accounting_profit_loss_v WHERE company_id<>1 EXCEPT ALL SELECT * FROM qa_legacy_pl WHERE company_id<>1))
 OR EXISTS ((SELECT * FROM qa_legacy_bs WHERE company_id<>1 EXCEPT ALL SELECT * FROM public.accounting_balance_sheet_v WHERE company_id<>1)
 UNION ALL (SELECT * FROM public.accounting_balance_sheet_v WHERE company_id<>1 EXCEPT ALL SELECT * FROM qa_legacy_bs WHERE company_id<>1))
 THEN RAISE EXCEPTION 'other company changed'; END IF;
 IF EXISTS(SELECT 1 FROM qa_view_access_before b LEFT JOIN pg_class c ON c.relname=b.relname AND c.relnamespace='public'::regnamespace
 WHERE c.relowner IS DISTINCT FROM b.relowner OR c.relacl::text IS DISTINCT FROM b.acl OR c.reloptions IS DISTINCT FROM b.reloptions)
 THEN RAISE EXCEPTION 'view ownership/ACL/options modified'; END IF;
END $$;
SET ROLE bayu_report_patch_reader;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.accounting_trial_balance_v WHERE company_id<>2)
 OR EXISTS(SELECT 1 FROM public.accounting_balance_sheet_v WHERE company_id<>2)
 OR EXISTS(SELECT 1 FROM public.accounting_profit_loss_v WHERE company_id<>2)
 OR (SELECT balance FROM public.accounting_trial_balance_v WHERE company_id=2 AND account_id=75590) IS DISTINCT FROM 1000::numeric
 THEN RAISE EXCEPTION 'invoker/RLS isolation did not hold'; END IF;
END $$;
RESET ROLE;
SET ROLE bayu_report_patch_reader_c1;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.accounting_trial_balance_v WHERE company_id<>1)
 OR EXISTS(SELECT 1 FROM public.accounting_balance_sheet_v WHERE company_id<>1)
 OR EXISTS(SELECT 1 FROM public.accounting_profit_loss_v WHERE company_id<>1)
 OR (SELECT balance FROM public.accounting_trial_balance_v WHERE company_id=1 AND account_id=75590) IS DISTINCT FROM 299500::numeric
 OR (SELECT net_amount FROM public.accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-09') IS DISTINCT FROM 269770::numeric
 THEN RAISE EXCEPTION 'authorized company1 invoker balance or isolation failed'; END IF;
END $$;
RESET ROLE;
-- Exact later-period reversal retains original month and posts separate offset.
UPDATE public.accounting_entries SET date='2026-12-15' WHERE id=99004;
DO $$ BEGIN
 IF (SELECT net_amount FROM public.accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-09') IS DISTINCT FROM 540040::numeric
 OR (SELECT net_amount FROM public.accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-12') IS DISTINCT FROM -270270::numeric
 THEN RAISE EXCEPTION 'later-period reporting mismatch'; END IF;
END $$;
-- Reject pair treatment if the real link/source evidence or exact offset changes.
UPDATE public.accounting_entries SET previous_entry_id=NULL WHERE id=99004;
DO $$ BEGIN IF (SELECT balance FROM public.accounting_trial_balance_v WHERE company_id=1 AND account_id=75590) IS DISTINCT FROM -500::numeric THEN RAISE EXCEPTION 'missing official link accepted'; END IF; END $$;
UPDATE public.accounting_entries SET previous_entry_id=33462 WHERE id=99004;
INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit) VALUES(99004,49109,0,0);
DO $$ BEGIN IF (SELECT balance FROM public.accounting_trial_balance_v WHERE company_id=1 AND account_id=75590) IS DISTINCT FROM -500::numeric THEN RAISE EXCEPTION 'extra offset line accepted'; END IF; END $$;
DELETE FROM public.accounting_entry_lines WHERE entry_id=99004 AND debit=0 AND credit=0;
UPDATE public.accounting_entries SET source_module='wrong' WHERE id=99004;
DO $$ BEGIN IF (SELECT balance FROM public.accounting_trial_balance_v WHERE company_id=1 AND account_id=75590) IS DISTINCT FROM -500::numeric THEN RAISE EXCEPTION 'different report dimensions accepted'; END IF; END $$;
UPDATE public.accounting_entries SET source_module=NULL WHERE id=99004;
-- Restore synthetic source after negative controls and verify no data modifications by DDL.
DO $$ BEGIN
 IF (SELECT balance FROM public.accounting_trial_balance_v WHERE company_id=1 AND account_id=75590) IS DISTINCT FROM 299500::numeric
 OR (SELECT count(*) FROM public.accounting_entries)<>6
 OR (SELECT count(*) FROM public.accounting_entry_lines WHERE entry_id IN(33443,33462))<>6
 THEN RAISE EXCEPTION 'source or recovered report mismatch'; END IF;
END $$;
-- Reset ONLY this synthetic event in the disposable fixture, not a real journal.
UPDATE public.accounting_entries SET is_reversed=false,voided_at=NULL,void_entry_id=NULL WHERE id=33462;
DELETE FROM public.accounting_entry_lines WHERE entry_id=99004;
DELETE FROM public.accounting_entries WHERE id=99004;
DO $$ BEGIN
 IF EXISTS ((SELECT * FROM qa_before_event EXCEPT ALL SELECT * FROM public.accounting_trial_balance_v)
 UNION ALL (SELECT * FROM public.accounting_trial_balance_v EXCEPT ALL SELECT * FROM qa_before_event))
 OR EXISTS ((SELECT * FROM qa_before_event_pl EXCEPT ALL SELECT * FROM public.accounting_profit_loss_v)
 UNION ALL (SELECT * FROM public.accounting_profit_loss_v EXCEPT ALL SELECT * FROM qa_before_event_pl))
 OR EXISTS ((SELECT * FROM qa_before_event_bs EXCEPT ALL SELECT * FROM public.accounting_balance_sheet_v)
 UNION ALL (SELECT * FROM public.accounting_balance_sheet_v EXCEPT ALL SELECT * FROM qa_before_event_bs))
 THEN RAISE EXCEPTION 'no-pair reports changed'; END IF;
END $$;
SELECT 'BAYU_SCOPED_REPORT_PATCH_QA=PASS';
SELECT viewname,md5(definition) AS candidate_hash FROM pg_views
 WHERE schemaname='public' AND viewname IN ('accounting_trial_balance_v','accounting_balance_sheet_v','accounting_profit_loss_v') ORDER BY viewname;
