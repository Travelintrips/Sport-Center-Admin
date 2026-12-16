// Reuse the repository's catalog-derived refund DDL and guards rather than
// inventing another model. Only selected ledger objects are recreated in QA.
// The two parent tables below are minimal stand-ins, not actual full schemas.
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../src/routes/__tests__/fixtures/refundAccounting.fixture.sql',import.meta.url),'utf8');
const take=(start,end)=> {
 const i=source.indexOf(start), j=source.indexOf(end,i);
 if(i<0||j<0)throw Error('QA_CATALOG_FIXTURE_CHANGED:'+start);
 return source.slice(i,j+end.length);
};
const parts=[
 "DO $$ BEGIN IF current_database() NOT IN ('bayu_schema_ci','bayu_schema_mirror_ci') THEN RAISE EXCEPTION 'QA_DATABASE_ONLY'; END IF; END $$;",
 'CREATE SCHEMA sport_center;',
 // Column subset follows the checked-in Drizzle membership, booking and
 // payment schemas. No production booking/settlement triggers are installed.
 'CREATE TABLE sport_center.sport_memberships(id integer PRIMARY KEY,start_date text NOT NULL,end_date text NOT NULL,status text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());',
 'CREATE TABLE sport_center.sport_membership_payments(id integer PRIMARY KEY,membership_id integer NOT NULL REFERENCES sport_center.sport_memberships(id),period_start text NOT NULL,period_end text NOT NULL,amount numeric(14,2) NOT NULL,status text NOT NULL,payment_method text,payment_date text,payment_proof_url text,confirmed_at timestamptz,mutation_key text UNIQUE,accounting_ref text UNIQUE,updated_at timestamptz NOT NULL DEFAULT now());',
 'CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY,membership_id integer NOT NULL REFERENCES sport_center.sport_memberships(id),membership_payment_id integer NOT NULL UNIQUE REFERENCES sport_center.sport_membership_payments(id),booking_date text NOT NULL,status text NOT NULL,paid_at timestamptz,notes text,updated_at timestamptz NOT NULL DEFAULT now());',
 'CREATE TABLE sport_center.sport_payments(id integer PRIMARY KEY,booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),source_membership_payment_id integer NOT NULL UNIQUE REFERENCES sport_center.sport_membership_payments(id),amount numeric(14,2) NOT NULL,status text NOT NULL,settlement_status text NOT NULL,paid_at timestamptz,confirmed_at timestamptz);',
 'CREATE TABLE sport_center.bayu_schema_qa_marker(id integer PRIMARY KEY CHECK(id=1)); INSERT INTO sport_center.bayu_schema_qa_marker VALUES(1);'
];
for(const name of ['accounting_entry_source','accounting_entry_status','account_type','journal_type']) {
 const line=source.split('\n').find(x=>x.startsWith('DO $$ BEGIN CREATE TYPE public.'+name+' AS ENUM '));
 if(!line)throw Error('QA_ENUM_MISSING:'+name);
 parts.push(line);
}
for(const table of ['public.chart_of_accounts','public.accounting_journals','public.accounting_entries',
 'public.accounting_entry_lines','public.financial_periods','public.fleet_ledger_entries','public.gl_tax_lines','public.sport_bookings','public.sport_payments',
 'sport_center.accounting_journals','sport_center.accounting_journal_lines','sport_center.tax_transactions']) {
 parts.push(take('CREATE TABLE IF NOT EXISTS '+table+' (','\n);'));
}
for(const fn of ['ae_immutability_fn','ae_insert_guard_fn','ae_period_lock_insert_guard_fn',
 'check_period_locked','fn_block_posted_entry_update','fn_block_posted_lines_mutation',
 'fn_block_unreviewed_correction_post','fn_ledger_period_lock','fn_sync_entry_line_to_ledger','fn_validate_entry_company_id']) {
 const start='CREATE OR REPLACE FUNCTION public.'+fn+'()';
 const i=source.indexOf(start), open=source.indexOf('$function$',i), close=source.indexOf('$function$',open+10);
 if(i<0||open<0||close<0)throw Error('QA_FUNCTION_MISSING:'+fn);
 parts.push(source.slice(i,close+10)+';');
}
for(const line of source.split('\n')) {
 if(/^CREATE TRIGGER test_(ae_|fleet_period_lock)/.test(line) ||
    /^CREATE UNIQUE INDEX (accounting_entries_entry_number_unique|accounting_entries_company_source_source_id_uniq|uq_public_accounting_entries_source_payment_id) /.test(line))
  parts.push(line);
}
for(const name of ['patch_posted_accounting_journal_lines_backfill.sql','patch_posted_accounting_metadata_correction.sql']) {
 parts.push(readFileSync(new URL('../../../scripts/'+name,import.meta.url),'utf8'));
}
parts.push(
 'ALTER TABLE public.fleet_ledger_entries ADD COLUMN is_voided boolean NOT NULL DEFAULT false;',
 // Minimal subset of actual accounting_payments catalog. This does not
 // reproduce all live RLS, mirror or payment-worker behavior.
 'CREATE TABLE public.accounting_payments(id integer PRIMARY KEY,company_id integer NOT NULL,status text NOT NULL,amount numeric(14,2) NOT NULL,journal_id integer NOT NULL,entry_id integer NOT NULL REFERENCES public.accounting_entries(id),void_entry_id integer REFERENCES public.accounting_entries(id),source_type text,source_doc_id integer,void_reason text,voided_at timestamp,updated_at timestamptz);',
 'CREATE UNIQUE INDEX qa_sc_tax_one_reversal ON sport_center.tax_transactions(reversal_of_id) WHERE reversal_of_id IS NOT NULL;',
 'CREATE TRIGGER qa_sc_guard_lines BEFORE INSERT OR UPDATE OR DELETE ON sport_center.accounting_journal_lines FOR EACH ROW EXECUTE FUNCTION sport_center.guard_posted_accounting_journal_lines();',
 'CREATE TRIGGER qa_sc_guard_journal BEFORE UPDATE OR DELETE ON sport_center.accounting_journals FOR EACH ROW EXECUTE FUNCTION sport_center.guard_posted_accounting_journal();',
 'CREATE UNIQUE INDEX qa_sc_one_reversal ON sport_center.accounting_journals(reversal_of_id) WHERE is_reversal;',
 'ALTER TABLE public.accounting_entry_lines ADD FOREIGN KEY(entry_id) REFERENCES public.accounting_entries(id);',
 'ALTER TABLE public.accounting_entry_lines ADD FOREIGN KEY(account_id) REFERENCES public.chart_of_accounts(id);'
);
console.log(parts.join('\n\n'));
