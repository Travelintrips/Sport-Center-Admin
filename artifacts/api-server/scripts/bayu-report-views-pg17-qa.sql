-- Disposable PostgreSQL 17 only. No live migration or authorization.
-- Exact captured PROD view SQL (15 Dec 2026) with minimal synthetic tables.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'bayu_reporting_ci' THEN RAISE EXCEPTION 'QA database required'; END IF;
END $$;
CREATE TYPE accounting_entry_status AS ENUM ('posted','draft');
CREATE TYPE account_type AS ENUM ('asset','liability','equity','revenue','expense');
CREATE TABLE accounting_entries (
 id integer PRIMARY KEY, company_id integer NOT NULL, branch_id integer, division_id integer,
 source_module text, date date NOT NULL, status accounting_entry_status NOT NULL,
 is_reversed boolean NOT NULL DEFAULT false, voided_at timestamp, void_entry_id integer
);
CREATE TABLE chart_of_accounts(id integer PRIMARY KEY, code text, name text,type account_type);
CREATE TABLE accounting_entry_lines(id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,entry_id integer REFERENCES accounting_entries(id),account_id integer REFERENCES chart_of_accounts(id),debit numeric NOT NULL,credit numeric NOT NULL);
INSERT INTO chart_of_accounts VALUES
 (49109,'VAT','VAT','liability'),(72354,'REV','Revenue','revenue'),(75590,'CLR','Clearing','asset');
INSERT INTO accounting_entries(id,company_id,date,status) VALUES
 (33443,1,'2026-09-08','posted'),(33462,1,'2026-09-08','posted'),
 (99001,1,'2026-09-08','posted'),(99002,1,'2026-09-08','posted'),
 (99003,2,'2026-09-08','posted');
INSERT INTO accounting_entry_lines(entry_id,account_id,debit,credit)
 SELECT i.id,l.a,l.d,l.c FROM (VALUES(33443),(33462)) i(id) CROSS JOIN
 (VALUES(49109,0,29730),(72354,0,270270),(75590,300000,0)) l(a,d,c);
-- Unrelated company-1 existing reversed pair; must not be re-included by the candidate.
INSERT INTO accounting_entry_lines(entry_id,account_id,debit,credit) VALUES
 (99001,75590,500,0),(99001,72354,0,500),(99002,75590,0,500),(99002,72354,500,0),
 (99003,75590,1000,0),(99003,72354,0,1000);
UPDATE accounting_entries SET is_reversed=true,voided_at='2026-09-08',void_entry_id=99002 WHERE id=99001;
CREATE VIEW accounting_balance_sheet_v AS  SELECT e.company_id,
    e.branch_id,
    e.division_id,
    coa.type AS account_type,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
        CASE
            WHEN (coa.type = 'asset'::account_type) THEN (sum(el.debit) - sum(el.credit))
            WHEN (coa.type = ANY (ARRAY['liability'::account_type, 'equity'::account_type])) THEN (sum(el.credit) - sum(el.debit))
            ELSE (0)::numeric
        END AS balance
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL) AND (coa.type = ANY (ARRAY['asset'::account_type, 'liability'::account_type, 'equity'::account_type])))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.type, coa.id, coa.code, coa.name;

CREATE VIEW accounting_profit_loss_v AS  SELECT e.company_id,
    e.branch_id,
    e.division_id,
    e.source_module,
    to_char((e.date)::timestamp with time zone, 'YYYY-MM'::text) AS period,
    coa.type AS account_type,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
        CASE
            WHEN (coa.type = 'revenue'::account_type) THEN (sum(el.credit) - sum(el.debit))
            WHEN (coa.type = 'expense'::account_type) THEN (sum(el.debit) - sum(el.credit))
            ELSE (0)::numeric
        END AS net_amount
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL) AND (coa.type = ANY (ARRAY['revenue'::account_type, 'expense'::account_type])))
  GROUP BY e.company_id, e.branch_id, e.division_id, e.source_module, (to_char((e.date)::timestamp with time zone, 'YYYY-MM'::text)), coa.type, coa.id, coa.code, coa.name;

CREATE VIEW accounting_trial_balance_v AS  SELECT e.company_id,
    e.branch_id,
    e.division_id,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    coa.type AS account_type,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
    (sum(el.debit) - sum(el.credit)) AS balance
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.id, coa.code, coa.name, coa.type;
-- Require the exact definitions, not a paraphrase of the live predicate.
DO $$ DECLARE mismatches integer; BEGIN
 SELECT count(*) INTO mismatches FROM (VALUES
 ('accounting_balance_sheet_v','53e541e065647ed575ddcc9402f49c3a'),
 ('accounting_profit_loss_v','7cf80a6bf4b1480352112b287eb7de0b'),
 ('accounting_trial_balance_v','8959fe60c3ece70b90ab99b886ae7a83')
 ) v(name,expected) LEFT JOIN pg_views p ON p.schemaname='public' AND p.viewname=v.name
 WHERE p.definition IS NULL OR md5(p.definition)<>v.expected;
 IF mismatches<>0 THEN RAISE EXCEPTION 'captured PROD definition fingerprint mismatch'; END IF;
END $$;
-- In a real reviewed lifecycle the authorization manifest MUST come from the
-- legitimate accounting approval mechanism; this QA-only table is NOT that mechanism.
-- Exact original and offset link, same dimensions, posted offset, symmetric line multiset.
CREATE TABLE qa_reviewed_report_pair(original_id integer PRIMARY KEY, offset_id integer UNIQUE NOT NULL);
CREATE VIEW qa_certified_report_pair AS
 SELECT a.id original_id,b.id offset_id
 FROM qa_reviewed_report_pair q
 JOIN accounting_entries a ON a.id=q.original_id
 JOIN accounting_entries b ON b.id=q.offset_id
 WHERE a.id<>b.id AND a.status='posted' AND a.is_reversed AND a.voided_at IS NOT NULL
 AND a.void_entry_id=b.id AND b.status='posted' AND NOT b.is_reversed AND b.voided_at IS NULL
 AND b.void_entry_id IS NULL AND a.company_id=b.company_id
 AND b.date>=a.date
 AND (SELECT count(*) FROM accounting_entries referenced WHERE referenced.void_entry_id=b.id)=1
 AND a.branch_id IS NOT DISTINCT FROM b.branch_id AND a.division_id IS NOT DISTINCT FROM b.division_id
 AND a.source_module IS NOT DISTINCT FROM b.source_module
 AND EXISTS (SELECT 1 FROM accounting_entry_lines WHERE entry_id=a.id)
 AND NOT EXISTS (
   (SELECT account_id,debit,credit FROM accounting_entry_lines WHERE entry_id=a.id
    EXCEPT ALL SELECT account_id,credit,debit FROM accounting_entry_lines WHERE entry_id=b.id)
   UNION ALL
   (SELECT account_id,credit,debit FROM accounting_entry_lines WHERE entry_id=b.id
    EXCEPT ALL SELECT account_id,debit,credit FROM accounting_entry_lines WHERE entry_id=a.id)
 );
CREATE VIEW qa_candidate_accounting_balance_sheet_v AS  SELECT e.company_id,
    e.branch_id,
    e.division_id,
    coa.type AS account_type,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
        CASE
            WHEN (coa.type = 'asset'::account_type) THEN (sum(el.debit) - sum(el.credit))
            WHEN (coa.type = ANY (ARRAY['liability'::account_type, 'equity'::account_type])) THEN (sum(el.credit) - sum(el.debit))
            ELSE (0)::numeric
        END AS balance
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (((COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL)) OR EXISTS (SELECT 1 FROM qa_certified_report_pair p WHERE p.original_id=e.id)) AND (coa.type = ANY (ARRAY['asset'::account_type, 'liability'::account_type, 'equity'::account_type])))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.type, coa.id, coa.code, coa.name;

CREATE VIEW qa_candidate_accounting_profit_loss_v AS  SELECT e.company_id,
    e.branch_id,
    e.division_id,
    e.source_module,
    to_char((e.date)::timestamp with time zone, 'YYYY-MM'::text) AS period,
    coa.type AS account_type,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
        CASE
            WHEN (coa.type = 'revenue'::account_type) THEN (sum(el.credit) - sum(el.debit))
            WHEN (coa.type = 'expense'::account_type) THEN (sum(el.debit) - sum(el.credit))
            ELSE (0)::numeric
        END AS net_amount
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (((COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL)) OR EXISTS (SELECT 1 FROM qa_certified_report_pair p WHERE p.original_id=e.id)) AND (coa.type = ANY (ARRAY['revenue'::account_type, 'expense'::account_type])))
  GROUP BY e.company_id, e.branch_id, e.division_id, e.source_module, (to_char((e.date)::timestamp with time zone, 'YYYY-MM'::text)), coa.type, coa.id, coa.code, coa.name;

CREATE VIEW qa_candidate_accounting_trial_balance_v AS  SELECT e.company_id,
    e.branch_id,
    e.division_id,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    coa.type AS account_type,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
    (sum(el.debit) - sum(el.credit)) AS balance
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (((COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL)) OR EXISTS (SELECT 1 FROM qa_certified_report_pair p WHERE p.original_id=e.id)))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.id, coa.code, coa.name, coa.type;
-- Snapshot all original output including unrelated reversal before hypothetical event.
CREATE TEMP TABLE baseline_tb AS SELECT * FROM accounting_trial_balance_v;
CREATE TEMP TABLE baseline_pl AS SELECT * FROM accounting_profit_loss_v;
CREATE TEMP TABLE baseline_bs AS SELECT * FROM accounting_balance_sheet_v;
DO $$ BEGIN
 IF EXISTS ((SELECT * FROM baseline_tb EXCEPT ALL SELECT * FROM qa_candidate_accounting_trial_balance_v)
 UNION ALL (SELECT * FROM qa_candidate_accounting_trial_balance_v EXCEPT ALL SELECT * FROM baseline_tb))
 THEN RAISE EXCEPTION 'unapproved existing reversal changed'; END IF;
END $$;
INSERT INTO accounting_entries(id,company_id,date,status) VALUES (99004,1,'2026-09-08','posted');
INSERT INTO accounting_entry_lines(entry_id,account_id,debit,credit)
 SELECT 99004,account_id,credit,debit FROM accounting_entry_lines WHERE entry_id=33462;
UPDATE accounting_entries SET is_reversed=true,voided_at='2026-12-15',void_entry_id=99004 WHERE id=33462;
DO $$ BEGIN
 IF (SELECT balance FROM accounting_trial_balance_v WHERE company_id=1 AND account_id=75590)<>-500
 THEN RAISE EXCEPTION 'expected current predicate double subtraction not reproduced'; END IF;
 IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'unapproved pair accepted'; END IF;
END $$;
INSERT INTO qa_reviewed_report_pair VALUES(33462,99004);
DO $$ BEGIN
 IF (SELECT count(*) FROM qa_certified_report_pair)<>1 THEN RAISE EXCEPTION 'exact pair not certified'; END IF;
 IF EXISTS (
   SELECT 1 FROM (VALUES (49109,-29730),(72354,-269770),(75590,299500)) t(account_id,expected)
   LEFT JOIN qa_candidate_accounting_trial_balance_v v ON v.company_id=1 AND v.account_id=t.account_id
   WHERE v.balance IS DISTINCT FROM t.expected::numeric
 ) THEN RAISE EXCEPTION 'trial balance net mismatch'; END IF;
 IF (SELECT net_amount FROM qa_candidate_accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-09') IS DISTINCT FROM 269770::numeric
 THEN RAISE EXCEPTION 'same-period income mismatch'; END IF;
 IF (SELECT balance FROM qa_candidate_accounting_balance_sheet_v WHERE company_id=1 AND account_id=49109) IS DISTINCT FROM 29730::numeric
 THEN RAISE EXCEPTION 'VAT liability mismatch'; END IF;
 IF EXISTS ((SELECT * FROM baseline_tb WHERE company_id=2 EXCEPT ALL SELECT * FROM qa_candidate_accounting_trial_balance_v WHERE company_id=2)
 UNION ALL (SELECT * FROM qa_candidate_accounting_trial_balance_v WHERE company_id=2 EXCEPT ALL SELECT * FROM baseline_tb WHERE company_id=2))
 THEN RAISE EXCEPTION 'unrelated company changed'; END IF;
END $$;
-- If Finance chooses a later-period posting, never silently rewrite September.
UPDATE accounting_entries SET date='2026-12-15' WHERE id=99004;
DO $$ BEGIN
 IF (SELECT net_amount FROM qa_candidate_accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-09') IS DISTINCT FROM 540040::numeric
 OR (SELECT net_amount FROM qa_candidate_accounting_profit_loss_v WHERE company_id=1 AND account_id=72354 AND period='2026-12') IS DISTINCT FROM -270270::numeric
 THEN RAISE EXCEPTION 'cross-period correction semantics mismatch'; END IF;
END $$;
-- Failure cases: wrong group, changed totals, duplicate line, missing link.
UPDATE accounting_entries SET source_module='wrong' WHERE id=99004;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'wrong source group accepted'; END IF; END $$;
UPDATE accounting_entries SET source_module=NULL WHERE id=99004;
UPDATE accounting_entry_lines SET debit=debit+1 WHERE entry_id=99004 AND account_id=49109;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'wrong amount accepted'; END IF; END $$;
UPDATE accounting_entry_lines SET debit=debit-1 WHERE entry_id=99004 AND account_id=49109;
INSERT INTO accounting_entry_lines(entry_id,account_id,debit,credit) VALUES(99004,49109,0,0);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'extra line accepted'; END IF; END $$;
DELETE FROM accounting_entry_lines WHERE entry_id=99004 AND debit=0 AND credit=0;
UPDATE accounting_entries SET void_entry_id=99004 WHERE id=99003;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'offset shared by a second original accepted'; END IF; END $$;
UPDATE accounting_entries SET void_entry_id=NULL WHERE id=99003;
UPDATE accounting_entries SET date='2026-08-31' WHERE id=99004;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'offset before original accepted'; END IF; END $$;
UPDATE accounting_entries SET date='2026-12-15' WHERE id=99004;
UPDATE accounting_entries SET void_entry_id=NULL WHERE id=33462;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM qa_certified_report_pair) THEN RAISE EXCEPTION 'missing official link accepted'; END IF; END $$;
SELECT 'BAYU_CAPTURED_REPORT_VIEWS_QA=PASS' AS result;
