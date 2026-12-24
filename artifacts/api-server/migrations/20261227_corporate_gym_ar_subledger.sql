-- Candidate only. Extend central AR without changing BizPortal identity.
BEGIN;
ALTER TABLE public.ar_subledger ADD COLUMN sc_corporate_invoice_id integer,
 ADD COLUMN sc_corporate_customer_id integer;
ALTER TABLE public.ar_subledger ADD CONSTRAINT cg_ar_source_shape CHECK(
 (sc_corporate_invoice_id IS NULL AND sc_corporate_customer_id IS NULL AND notes IS DISTINCT FROM 'sport_center:corporate-gym:v1')
 OR (sc_corporate_invoice_id IS NOT NULL AND sc_corporate_customer_id IS NOT NULL
 AND company_id=1 AND invoice_id IS NULL AND customer_id IS NULL
 AND notes='sport_center:corporate-gym:v1' AND currency='IDR' AND gl_entry_id IS NOT NULL)
) NOT VALID;
CREATE UNIQUE INDEX cg_ar_one_per_invoice ON public.ar_subledger(sc_corporate_invoice_id) WHERE sc_corporate_invoice_id IS NOT NULL;
CREATE UNIQUE INDEX cg_ar_one_per_gl ON public.ar_subledger(gl_entry_id) WHERE sc_corporate_invoice_id IS NOT NULL;
ALTER TABLE public.ar_subledger ENABLE ROW LEVEL SECURITY;
-- Restrictive scope remains effective even if another permissive policy is added.
CREATE POLICY cg_ar_scope ON public.ar_subledger AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1
 USING(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1')
 WITH CHECK(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1');
CREATE POLICY cg_ar_select ON public.ar_subledger FOR SELECT TO sc_cg_finance_dev_v1 USING(
 company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1');
CREATE POLICY cg_ar_insert ON public.ar_subledger FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(
 company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1'
 AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
 WHERE b.invoice_id=ar_subledger.sc_corporate_invoice_id AND p.public_entry_id=ar_subledger.gl_entry_id));
CREATE POLICY cg_ar_update ON public.ar_subledger FOR UPDATE TO sc_cg_finance_dev_v1
 USING(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1')
 WITH CHECK(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1');
GRANT SELECT ON public.ar_subledger TO sc_cg_finance_dev_v1;
GRANT INSERT(company_id,invoice_id,customer_id,invoice_number,invoice_date,due_date,currency,gross_amount,
 outstanding_amount,paid_amount,status,gl_entry_id,period,notes,sc_corporate_invoice_id,sc_corporate_customer_id)
 ON public.ar_subledger TO sc_cg_finance_dev_v1;
GRANT UPDATE(outstanding_amount,paid_amount,status,updated_at) ON public.ar_subledger TO sc_cg_finance_dev_v1;
GRANT USAGE ON SEQUENCE public.ar_subledger_id_seq TO sc_cg_finance_dev_v1;

-- Read-only evidence, callable only inside the integrity guards. No public RPC.
CREATE FUNCTION sport_center.cg_ar_expected(p_invoice integer)
RETURNS TABLE(customer_key integer,number text,issued date,due date,gross numeric,paid numeric,outstanding numeric,ar_status text,entry_id integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,sport_center AS $cg$
 SELECT i.company_customer_id,i.invoice_number,b.issued_on,b.due_on,i.grand_total,
   cash.total+wh.total,i.grand_total-cash.total-wh.total,
   CASE WHEN cash.total+wh.total=i.grand_total THEN 'PAID' WHEN cash.total+wh.total>0 THEN 'PARTIAL' ELSE 'OPEN' END,
   p.public_entry_id
 FROM sport_center.corporate_gym_invoice_bindings b
 JOIN sport_center.company_invoices i ON i.id=b.invoice_id
 JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
 JOIN public.accounting_entries e ON e.id=p.public_entry_id
 JOIN LATERAL(SELECT COALESCE(sum(s.settled_amount),0) AS total FROM sport_center.corporate_gym_settlements s WHERE s.finance_request_id=b.finance_request_id) cash ON true
 JOIN LATERAL(SELECT COALESCE(sum(w.amount),0) AS total FROM sport_center.corporate_gym_withholding_allocations w WHERE w.finance_request_id=b.finance_request_id) wh ON true
 WHERE b.invoice_id=p_invoice AND b.gross_amount=i.grand_total AND b.due_on>=b.issued_on
 AND i.grand_total>0 AND i.net_amount+i.pph_amount=i.grand_total AND i.paid_amount=cash.total
 AND i.remaining_amount=i.net_amount-cash.total AND i.remaining_amount>=0
 AND wh.total IN(0,i.pph_amount) AND cash.total+wh.total<=i.grand_total
 AND i.status=i.invoice_status::text
 AND ((cash.total=0 AND i.invoice_status::text='unpaid') OR
      (cash.total>0 AND i.remaining_amount>0 AND wh.total=0 AND i.invoice_status::text='partial_paid') OR
      (i.remaining_amount=0 AND cash.total+wh.total=i.grand_total AND i.invoice_status::text='paid'))
 AND e.company_id=1 AND e.source::text='sport_center_invoice' AND e.source_id=i.id
 AND e.source_schema='sport_center' AND e.source_module='corporate_gym' AND e.source_table='company_invoices'
 AND e.date=b.issued_on AND e.status::text='posted' AND e.is_voided IS FALSE AND e.is_reversed IS FALSE AND e.void_entry_id IS NULL
 AND e.total_debit=i.grand_total AND e.total_credit=i.grand_total
 AND EXISTS(SELECT 1 FROM public.accounting_entry_lines l JOIN public.chart_of_accounts c ON c.id=l.account_id
     WHERE l.entry_id=e.id AND c.company_id=1 AND c.code='1-1030-CST' AND l.company_id=1 AND l.debit=i.grand_total AND l.credit=0)
 AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements s
  LEFT JOIN public.accounting_entries se ON se.id=s.public_entry_id AND se.company_id=1 AND se.status::text='posted'
    AND se.source::text='bank_reconciliation' AND se.source_id=s.mutation_id AND se.total_debit=s.settled_amount
    AND se.total_credit=s.settled_amount AND se.is_voided IS FALSE AND se.is_reversed IS FALSE AND se.void_entry_id IS NULL
  LEFT JOIN public.bank_mutations bm ON bm.id=s.mutation_id AND bm.journal_entry_id=se.id AND bm.accounting_posted AND bm.status='posted'
    AND bm.linked_transaction_type='sport_center_invoice' AND bm.linked_transaction_id=i.id AND bm.amount=s.settled_amount
  WHERE s.finance_request_id=b.finance_request_id AND (se.id IS NULL OR bm.id IS NULL))
 AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_allocations w
  LEFT JOIN public.accounting_entries we ON we.id=w.public_entry_id AND we.company_id=1 AND we.source::text='sport_center_corporate_withholding'
   AND we.source_id=w.document_id AND we.status::text='posted' AND we.total_debit=w.amount AND we.total_credit=w.amount
   AND we.is_voided IS FALSE AND we.is_reversed IS FALSE AND we.void_entry_id IS NULL
  WHERE w.finance_request_id=b.finance_request_id AND we.id IS NULL);
$cg$;
REVOKE ALL ON FUNCTION sport_center.cg_ar_expected(integer) FROM PUBLIC,anon,authenticated,sport_center_app;
-- Definer trigger only reads evidence and rejects invalid mutations; actual
-- INSERT/UPDATE must use SECURITY INVOKER subject to column grants and RLS.
CREATE FUNCTION sport_center.cg_guard_ar_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
DECLARE expected record; old_corp boolean:=false; new_corp boolean:=false;
BEGIN
 IF TG_OP<>'INSERT' THEN old_corp:=OLD.sc_corporate_invoice_id IS NOT NULL OR OLD.notes='sport_center:corporate-gym:v1'; END IF;
 IF TG_OP<>'DELETE' THEN new_corp:=NEW.sc_corporate_invoice_id IS NOT NULL OR NEW.notes='sport_center:corporate-gym:v1'; END IF;
 IF NOT COALESCE(old_corp,false) AND NOT COALESCE(new_corp,false) THEN
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CG_AR_DELETE_REQUIRES_CONTROLLED_REVERSAL' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (NOT COALESCE(old_corp,false) OR NOT COALESCE(new_corp,false)
  OR (to_jsonb(NEW)-ARRAY['paid_amount','outstanding_amount','status','updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['paid_amount','outstanding_amount','status','updated_at'])
  OR NEW.paid_amount<OLD.paid_amount) THEN RAISE EXCEPTION 'CG_AR_SOURCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 SELECT * INTO expected FROM sport_center.cg_ar_expected(NEW.sc_corporate_invoice_id);
 IF NOT FOUND OR NEW.company_id IS DISTINCT FROM 1 OR NEW.invoice_id IS NOT NULL OR NEW.customer_id IS NOT NULL
 OR NEW.notes IS DISTINCT FROM 'sport_center:corporate-gym:v1' OR NEW.currency IS DISTINCT FROM 'IDR'
 OR ROW(NEW.sc_corporate_customer_id,NEW.invoice_number,NEW.invoice_date,NEW.due_date,NEW.gross_amount,NEW.paid_amount,NEW.outstanding_amount,NEW.status,NEW.gl_entry_id,NEW.period)
 IS DISTINCT FROM ROW(expected.customer_key,expected.number,expected.issued,expected.due,expected.gross,expected.paid,expected.outstanding,expected.ar_status,expected.entry_id,to_char(expected.issued,'YYYY-MM'))
 THEN RAISE EXCEPTION 'CG_AR_PROJECTION_MUST_MATCH_SOURCE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_guard_ar_row() FROM PUBLIC,anon,authenticated,sport_center_app;
CREATE TRIGGER cg_ar_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ar_subledger
 FOR EACH ROW EXECUTE FUNCTION sport_center.cg_guard_ar_row();

-- Required in the transaction committing each immutable receipt.
CREATE FUNCTION sport_center.cg_ar_receipt_requires_projection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b
 JOIN LATERAL sport_center.cg_ar_expected(b.invoice_id) x ON true
 JOIN public.ar_subledger a ON a.sc_corporate_invoice_id=b.invoice_id AND a.company_id=1
   AND a.sc_corporate_customer_id=x.customer_key AND a.gl_entry_id=x.entry_id AND a.invoice_id IS NULL AND a.customer_id IS NULL
   AND a.notes='sport_center:corporate-gym:v1' AND a.currency='IDR' AND a.invoice_number=x.number AND a.invoice_date=x.issued
   AND a.due_date=x.due AND a.gross_amount=x.gross AND a.paid_amount=x.paid AND a.outstanding_amount=x.outstanding
   AND a.status=x.ar_status AND a.period=to_char(x.issued,'YYYY-MM')
 WHERE b.finance_request_id=NEW.finance_request_id)
 THEN RAISE EXCEPTION 'CG_AR_PROJECTION_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_ar_receipt_requires_projection() FROM PUBLIC,anon,authenticated,sport_center_app;
CREATE CONSTRAINT TRIGGER cg_ar_issue_complete AFTER INSERT ON sport_center.corporate_gym_invoice_postings
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.cg_ar_receipt_requires_projection();
CREATE CONSTRAINT TRIGGER cg_ar_cash_complete AFTER INSERT ON sport_center.corporate_gym_settlements
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.cg_ar_receipt_requires_projection();
CREATE CONSTRAINT TRIGGER cg_ar_withholding_complete AFTER INSERT ON sport_center.corporate_gym_withholding_allocations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.cg_ar_receipt_requires_projection();
-- Prevent legacy edits of the original issuance journal until a controlled reversal exists.
CREATE FUNCTION sport_center.cg_guard_issued_ar_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
DECLARE old_entry integer; new_entry integer;
BEGIN
 IF TG_TABLE_NAME='accounting_entries' THEN
   IF TG_OP<>'INSERT' THEN old_entry:=OLD.id; END IF;
   IF TG_OP<>'DELETE' THEN new_entry:=NEW.id; END IF;
 ELSE
   IF TG_OP<>'INSERT' THEN old_entry:=OLD.entry_id; END IF;
   IF TG_OP<>'DELETE' THEN new_entry:=NEW.entry_id; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_postings WHERE public_entry_id IN(old_entry,new_entry))
 THEN RAISE EXCEPTION 'CG_ISSUED_AR_JOURNAL_LOCKED' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_guard_issued_ar_entry() FROM PUBLIC,anon,authenticated,sport_center_app;
CREATE TRIGGER cg_issued_ar_entry_guard BEFORE UPDATE OR DELETE ON public.accounting_entries
 FOR EACH ROW EXECUTE FUNCTION sport_center.cg_guard_issued_ar_entry();
CREATE TRIGGER cg_issued_ar_line_guard BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_entry_lines
 FOR EACH ROW EXECUTE FUNCTION sport_center.cg_guard_issued_ar_entry();
COMMIT;
