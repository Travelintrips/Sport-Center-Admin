-- DEV only: Issue #894 evidence ledger, additive and append-only.
-- No data backfill, no change to posted journals, payments or bank mutations.
create table if not exists sport_center.qris_mdr_source_correction_audit (
  id bigint generated always as identity primary key,
  correction_key text not null unique,
  bank_mutation_id integer not null references public.bank_mutations(id) on delete restrict,
  company_id integer not null,
  settlement_date date not null,
  report_gross numeric(18,2) not null,
  report_discount numeric(18,2) not null,
  report_net numeric(18,2) not null,
  before_values jsonb not null,
  after_values jsonb not null,
  owner_approval_id integer not null references public.approval_requests(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint qris_mdr_source_correction_report_balanced check (report_gross = report_discount + report_net),
  constraint qris_mdr_source_correction_company check (company_id = 1)
);
create or replace function sport_center.guard_qris_mdr_source_correction_immutable()
returns trigger language plpgsql set search_path to 'pg_catalog','sport_center' as $$
begin
  raise exception 'QRIS_MDR_CORRECTION_AUDIT_IMMUTABLE';
end; $$;
drop trigger if exists trg_qris_mdr_source_correction_immutable on sport_center.qris_mdr_source_correction_audit;
create trigger trg_qris_mdr_source_correction_immutable
before update or delete on sport_center.qris_mdr_source_correction_audit
for each row execute function sport_center.guard_qris_mdr_source_correction_immutable();
alter table sport_center.qris_mdr_source_correction_audit enable row level security;
revoke all on table sport_center.qris_mdr_source_correction_audit from public;
revoke all on sequence sport_center.qris_mdr_source_correction_audit_id_seq from public;
revoke all on function sport_center.guard_qris_mdr_source_correction_immutable() from public;
