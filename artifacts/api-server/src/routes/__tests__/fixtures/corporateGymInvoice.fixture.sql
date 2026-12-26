-- Disposable QA schema, matching the invoice/GL columns, keys, and projection contract used by current Sport Center sources.
ALTER TABLE sport_center.users ADD COLUMN ppn_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN withholding_tax_enabled boolean NOT NULL DEFAULT false, ADD COLUMN withholding_tax_rate numeric NOT NULL DEFAULT 10;
CREATE TABLE sport_center.company_invoices(
 id serial PRIMARY KEY,invoice_number text UNIQUE NOT NULL,company_customer_id int NOT NULL,period_month text NOT NULL,
 total_amount numeric DEFAULT 0,dpp_nilai_lain numeric DEFAULT 0,ppn_amount numeric DEFAULT 0,grand_total numeric DEFAULT 0,
 ppn_rate numeric DEFAULT 0,ppn_treatment text DEFAULT 'normal',ppn_collected_by_customer boolean DEFAULT false,
 pph_rate numeric DEFAULT 0,pph_amount numeric DEFAULT 0,net_amount numeric DEFAULT 0,paid_amount numeric DEFAULT 0,remaining_amount numeric DEFAULT 0,
 invoice_status text DEFAULT 'unpaid',status text,notes text);
CREATE TABLE sport_center.company_invoice_items(
 id serial PRIMARY KEY,invoice_id int NOT NULL REFERENCES sport_center.company_invoices(id) ON DELETE CASCADE,booking_id int,company_id int,
 facility_name text,customer_name text,subtotal numeric,tax_amount numeric,ppn_rate numeric,ppn_treatment text,ppn_collected_by_customer boolean,
 pph_amount numeric,total_amount numeric,order_number text);
CREATE TABLE sport_center.sport_bookings(id serial PRIMARY KEY,company_invoice_id int REFERENCES sport_center.company_invoices(id));
CREATE TABLE sport_center.corporate_invoice_number_registry(serial_no bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 document_type text NOT NULL,document_key text NOT NULL,issued_on date NOT NULL, UNIQUE(document_type,document_key));
CREATE TABLE sport_center.accounting_journals(
 id serial PRIMARY KEY,company_id int,order_number text,journal_type text,status text,debit_account text,debit_amount numeric,
 credit_revenue_account text,credit_revenue_amount numeric,credit_ppn_account text,credit_ppn_amount numeric,gross_amount numeric,dpp_amount numeric,
 tax_amount numeric,pph_rate numeric,pph_amount numeric,net_amount numeric,journal_date text,notes text);
CREATE TABLE sport_center.accounting_journal_lines(id serial PRIMARY KEY,journal_id int REFERENCES sport_center.accounting_journals(id),
 line_type text,account_code text,account_name text,amount numeric,description text);
CREATE TABLE sport_center.tax_settings(id serial PRIMARY KEY,tax_code text,tax_rate numeric,tax_type text,applies_to text,is_active boolean,effective_date text);
INSERT INTO sport_center.tax_settings(tax_code,tax_rate,tax_type,applies_to,is_active) VALUES('PPN_OUT_11',11,'output_vat','sport_booking',true);
CREATE TABLE sport_center.tax_transactions(id serial PRIMARY KEY,reference_type text,reference_id int,reference_number text,tax_code text,tax_rate numeric,
 dpp numeric,dpp_nilai_lain numeric,grand_total numeric,tax_amount numeric,transaction_date text,status text,transaction_type text);
CREATE TABLE sport_center.accounting_period_locks(id serial PRIMARY KEY,is_locked boolean,period_start date,period_end date);
CREATE TABLE public.financial_periods(id serial PRIMARY KEY,company_id int,year int,month int,is_closed boolean);
CREATE TABLE public.accounting_period_locks(id serial PRIMARY KEY,company_id int,year int,month int,status text);
CREATE TABLE public.financial_closings(id serial PRIMARY KEY,company_id int,period text,status text);
CREATE TABLE public.accounting_journals(id serial PRIMARY KEY,company_id int,code text,type text,is_active boolean);
CREATE TABLE public.chart_of_accounts(id serial PRIMARY KEY,company_id int,code text,name text,type text,is_active boolean,is_postable boolean);
INSERT INTO public.accounting_journals(company_id,code,type,is_active) VALUES(1,'SAL-CST','sales',true);
INSERT INTO public.chart_of_accounts(company_id,code,name,type,is_active,is_postable) VALUES
 (1,'1-1030-CST','Piutang Usaha','asset',true,true),(1,'4-1017-CST','Pendapatan Booking Sport Center','revenue',true,true),(1,'2-1020-CST','PPN Keluaran','liability',true,true);
CREATE TABLE public.accounting_entries(
 id serial PRIMARY KEY,entry_number text UNIQUE,journal_id int REFERENCES public.accounting_journals(id),date date,ref text,description text,status text,
 entry_status text,source text,source_id int,total_debit numeric,total_credit numeric,company_id int,correlation_id text UNIQUE,created_by_id text,
 governance_flags jsonb,source_schema text,source_module text,source_table text,ledger_source_type text,ledger_source_id text,posted_at timestamptz,
 is_voided boolean NOT NULL DEFAULT false,is_reversed boolean NOT NULL DEFAULT false,void_entry_id int,
 UNIQUE(company_id,source,source_id));
CREATE TABLE public.accounting_entry_lines(
 id serial PRIMARY KEY,entry_id int REFERENCES public.accounting_entries(id),account_id int REFERENCES public.chart_of_accounts(id),description text,
 debit numeric,credit numeric,company_id int,source_module text,source_table text,source_id int);
CREATE TABLE public.fleet_ledger_entries(id bigserial PRIMARY KEY,company_id int,ledger_date date,period text,source_type text,source_id int,
 source_ref text,account_id int,account_code text,account_name text,account_type text,debit numeric,credit numeric,description text,created_by text);
CREATE TABLE public.gl_tax_lines(id serial PRIMARY KEY,company_id int,accounting_entry_id int,tax_type text,rate numeric,base_amount numeric,
 tax_amount numeric,direction text,period text,entity_type text,entity_id text,is_reported boolean);
CREATE TABLE public.company_bank_accounts(id serial PRIMARY KEY,company_id int,coa_id int,is_active boolean NOT NULL DEFAULT true);
CREATE TABLE public.accounting_settings(company_id int,bank_journal_id int);
INSERT INTO public.chart_of_accounts(company_id,code,name,type,is_active,is_postable) VALUES(1,'1-1020-CST','Bank Mandiri CST','asset',true,true);
INSERT INTO public.accounting_journals(company_id,code,type,is_active) VALUES(1,'BNK-CST','bank',true),(1,'GEN-CST','general',true);
INSERT INTO public.chart_of_accounts(company_id,code,name,type,is_active,is_postable) VALUES(1,'1-1074-CST','Kredit Pajak PPh 22 CST','asset',true,true),(1,'1-1075-CST','Kredit Pajak PPh 23 CST','asset',true,true);
INSERT INTO public.company_bank_accounts(company_id,coa_id) SELECT 1,id FROM public.chart_of_accounts WHERE code='1-1020-CST';
INSERT INTO public.accounting_settings SELECT 1,id FROM public.accounting_journals WHERE code='BNK-CST';
CREATE TABLE public.bank_mutations(id serial PRIMARY KEY,company_id int,bank_account_id text,transaction_date text,description text,mutation_key text,
 amount numeric,credit_amount numeric,debit_amount numeric,direction text,status text,source text,import_batch_id int,import_row_id int,
 journal_entry_id int,accounting_posted bool DEFAULT false,linked_transaction_type text,linked_transaction_id int,suspected_duplicate bool DEFAULT false,
 canonical_key text UNIQUE,matched_payment_id int,matched_order_id int,reconciliation_status text,approved_by text,approved_at timestamptz,
 posted_by text,posted_at timestamptz,updated_at timestamptz,sheet_config_id int,source_classification text NOT NULL DEFAULT 'unknown');
CREATE TABLE public.bank_mutation_imports(id serial PRIMARY KEY,import_batch_id int,unique_key text,transaction_date date,credit numeric,debit numeric,
 journal_entry_id int,status text,reconciliation_status text,linked_transaction_type text,linked_transaction_id int,company_id int DEFAULT 1,bank_account_id int);
CREATE TABLE public.bank_reconciliation_matches(id serial PRIMARY KEY,mutation_id int,candidate_type text,candidate_id text,candidate_source text,
 match_score int,match_reason text,amount_match bool,date_match bool,status text);
CREATE TABLE sport_center.bank_mutations(id serial PRIMARY KEY,mutation_key text,status text);
ALTER TABLE sport_center.gym_x904_member_mapping ADD COLUMN user_pin text;
ALTER TABLE sport_center.sport_membership_payments ADD COLUMN membership_id int,ADD COLUMN status text,ADD COLUMN period_end text;
ALTER TABLE sport_center.x904_user_commands ADD COLUMN command_id uuid DEFAULT gen_random_uuid() UNIQUE,
 ADD COLUMN device_serial text,ADD COLUMN command_type text,ADD COLUMN user_pin text,ADD COLUMN payload jsonb,
 ADD COLUMN requested_by int,ADD COLUMN idempotency_key text UNIQUE,ADD COLUMN state text DEFAULT 'queued',ADD COLUMN completed_at timestamptz,
 ADD COLUMN result jsonb, ADD COLUMN attempts int NOT NULL DEFAULT 0, ADD COLUMN lease_token uuid, ADD COLUMN leased_until timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
ALTER TABLE sport_center.x904_user_commands DROP COLUMN id;
CREATE TABLE sport_center.gym_x904_lan_users(device_serial text,user_pin text,device_uid int,display_name text,device_role int,last_seen_snapshot text);
CREATE TABLE sport_center.gym_x904_lan_state(device_serial text,last_snapshot_id text,user_count int,last_complete_at timestamptz);
CREATE TABLE sport_center.x904_verified_nonmember_identities(device_serial text,user_pin text,verification_state text,revoked_at timestamptz);
GRANT SELECT ON sport_center.gym_x904_lan_state,sport_center.x904_verified_nonmember_identities TO sport_center_app;
CREATE TABLE sport_center.gym_x904_access_snapshots(snapshot_id serial PRIMARY KEY,device_serial text,observed_at timestamptz,user_count int,users jsonb);
GRANT SELECT,INSERT,UPDATE ON public.bank_mutations,public.bank_mutation_imports,public.bank_reconciliation_matches,sport_center.bank_mutations TO sport_center_app;
GRANT SELECT ON public.company_bank_accounts,public.accounting_settings,sport_center.sport_membership_payments,sport_center.gym_x904_lan_users,sport_center.gym_x904_access_snapshots TO sport_center_app;
GRANT SELECT,INSERT ON sport_center.x904_user_commands TO sport_center_app;
CREATE TABLE public.cg_qa_projection_switch(enabled boolean);INSERT INTO public.cg_qa_projection_switch VALUES(true);
-- Same essential AFTER INSERT projection contract; deliberate suppression
-- allows testing rollback when a ledger projection is missing.
CREATE FUNCTION public.cg_qa_project() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
 IF (SELECT enabled FROM public.cg_qa_projection_switch) THEN
  INSERT INTO public.fleet_ledger_entries(company_id,ledger_date,period,source_type,source_id,source_ref,account_id,account_code,
    account_name,account_type,debit,credit,description,created_by)
    SELECT e.company_id,e.date,to_char(e.date,'YYYY-MM'),e.source,e.source_id,e.entry_number,c.id,c.code,c.name,c.type,
    NEW.debit,NEW.credit,NEW.description,e.created_by_id FROM public.accounting_entries e,public.chart_of_accounts c
    WHERE e.id=NEW.entry_id AND c.id=NEW.account_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cg_qa_project AFTER INSERT ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION public.cg_qa_project();
ALTER TABLE public.financial_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_period_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_ledger_entries ENABLE ROW LEVEL SECURITY;
-- Fixture grants only; real schema permission parity is an explicit separate gate.
GRANT SELECT,INSERT,UPDATE ON sport_center.company_invoices,sport_center.company_invoice_items,sport_center.sport_bookings,
 sport_center.corporate_invoice_number_registry,sport_center.accounting_journals,sport_center.accounting_journal_lines,
 sport_center.tax_transactions,sport_center.accounting_period_locks TO sport_center_app;
GRANT SELECT,UPDATE ON public.financial_periods,public.accounting_period_locks,public.financial_closings TO sport_center_app;
GRANT SELECT ON public.accounting_journals,public.chart_of_accounts,public.cg_qa_projection_switch,sport_center.tax_settings TO sport_center_app;
GRANT SELECT,INSERT,UPDATE ON public.accounting_entries,public.accounting_entry_lines,public.gl_tax_lines,public.fleet_ledger_entries TO sport_center_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public,sport_center TO sport_center_app;

-- Actual central AR shape including legacy partial unique invoice identity.
CREATE TABLE public.ar_subledger(id serial PRIMARY KEY,company_id int NOT NULL,invoice_id int,customer_id int,
 invoice_number text,invoice_date date,due_date date,currency text NOT NULL DEFAULT 'IDR',gross_amount numeric NOT NULL,
 outstanding_amount numeric NOT NULL,paid_amount numeric NOT NULL,status text NOT NULL,gl_entry_id int,period text,notes text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX idx_ar_sub_invoice ON public.ar_subledger(company_id,invoice_id) WHERE invoice_id IS NOT NULL;
ALTER TABLE public.ar_subledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY qa_legacy_ar_app ON public.ar_subledger FOR ALL TO sport_center_app USING(company_id=1) WITH CHECK(company_id=1);
INSERT INTO public.ar_subledger(company_id,invoice_id,customer_id,invoice_number,invoice_date,due_date,gross_amount,outstanding_amount,paid_amount,status,notes)
 VALUES(1,1,1,'QA-BIZPORTAL-LEGACY','2026-01-01','2026-02-01',999,999,0,'OPEN','bizportal:customer-ar-source:v1');

-- Match actual DEV source identity constraints and avoid fictitious broad
-- application permissions in Phase 8 tests.
CREATE UNIQUE INDEX qa_entry_company_source_ref ON public.accounting_entries(company_id,source,ref) WHERE status IN('posted','pending_approval','approved');
CREATE UNIQUE INDEX qa_one_approved_match ON public.bank_reconciliation_matches(mutation_id) WHERE status='approved';
CREATE TABLE public.bank_sheet_configs(id serial PRIMARY KEY,company_id int,bank_account_id int,tab_name text,is_active boolean,last_synced_at timestamptz,last_sync_status text,secret_sheet_id text);
CREATE TABLE public.bank_reconciliation_audit(id serial PRIMARY KEY,mutation_id int,action text,actor text,meta jsonb,created_at timestamptz DEFAULT now());
ALTER TABLE public.bank_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_mutation_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_reconciliation_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entry_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chart_of_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gl_tax_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_sheet_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_reconciliation_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_mutations,public.bank_mutation_imports,public.bank_reconciliation_matches,public.accounting_entries,
 public.accounting_entry_lines,public.accounting_journals,public.chart_of_accounts,public.gl_tax_lines,public.company_bank_accounts,
 public.accounting_settings,public.financial_periods,public.accounting_period_locks,public.financial_closings,public.fleet_ledger_entries FROM sport_center_app;
-- Dormant app role policy simulates actual DEV refund grants: no table access
-- can be reopened inadvertently via inherited role membership.
CREATE POLICY qa_dormant_refund_policy ON public.accounting_entries FOR SELECT TO sport_center_app USING(true);

-- Existing BizPortal CST/DIVA RLS consumers: no cross-company bypass.
GRANT SELECT ON public.ar_subledger,public.accounting_entries,public.accounting_entry_lines,public.chart_of_accounts TO bizportal_finance_cst_login_dev,bizportal_finance_diva_login_dev;
CREATE POLICY qa_bizportal_ar_read ON public.ar_subledger FOR SELECT TO bizportal_finance_cst_login_dev,bizportal_finance_diva_login_dev USING(current_user=session_user AND company_id=CASE session_user WHEN 'bizportal_finance_cst_login_dev' THEN 1 WHEN 'bizportal_finance_diva_login_dev' THEN 3 END);
CREATE POLICY qa_bizportal_gl_read ON public.accounting_entries FOR SELECT TO bizportal_finance_cst_login_dev,bizportal_finance_diva_login_dev USING(current_user=session_user AND company_id=CASE session_user WHEN 'bizportal_finance_cst_login_dev' THEN 1 WHEN 'bizportal_finance_diva_login_dev' THEN 3 END);
CREATE POLICY qa_bizportal_lines_read ON public.accounting_entry_lines FOR SELECT TO bizportal_finance_cst_login_dev,bizportal_finance_diva_login_dev USING(current_user=session_user AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=accounting_entry_lines.entry_id));
CREATE POLICY qa_bizportal_coa_read ON public.chart_of_accounts FOR SELECT TO bizportal_finance_cst_login_dev,bizportal_finance_diva_login_dev USING(current_user=session_user AND company_id=CASE session_user WHEN 'bizportal_finance_cst_login_dev' THEN 1 WHEN 'bizportal_finance_diva_login_dev' THEN 3 END);
