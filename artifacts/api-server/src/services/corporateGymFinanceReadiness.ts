import {sql} from "drizzle-orm";
import type {IssueTx} from "./corporateGymInvoiceIssuance";
import {CorporateGymInputError} from "./corporateGymDraftPolicy";

// Privilege metadata only: never infer an available/approved reconciliation
// from connectivity. Do not grant the missing shared-finance privileges here.
export async function assertCorporateFinanceReady(tx:IssueTx,phase:"issue"|"settlement"){
 const common=[
  ["public.financial_periods","SELECT"],["public.financial_periods","UPDATE"],
  ["public.accounting_period_locks","SELECT"],["public.accounting_period_locks","UPDATE"],
  ["public.financial_closings","SELECT"],["public.financial_closings","UPDATE"],
  ["public.accounting_journals","SELECT"],["public.chart_of_accounts","SELECT"],
  ["public.accounting_entries","SELECT"],["public.accounting_entries","INSERT"],["public.accounting_entries","UPDATE"],
  ["public.accounting_entry_lines","SELECT"],["public.accounting_entry_lines","INSERT"],
  ["public.fleet_ledger_entries","SELECT"],["public.ar_subledger","SELECT"]
 ];
 const requirements=phase==="issue"?[...common,["public.gl_tax_lines","INSERT"]]:[...common,
  ["public.bank_mutations","SELECT"],["public.bank_mutations","UPDATE"],
  ["public.bank_mutation_imports","SELECT"],["public.bank_mutation_imports","UPDATE"],
  ["public.bank_reconciliation_matches","SELECT"],["public.bank_reconciliation_matches","INSERT"],
  ["public.company_bank_accounts","SELECT"],["public.accounting_settings","SELECT"]];
 const r=await tx.execute(sql`SELECT COALESCE(bool_and(ok),false) AS ready FROM (
  SELECT COALESCE(has_table_privilege(current_user,to_regclass(x->>0),x->>1),false) AS ok
   FROM jsonb_array_elements(${JSON.stringify(requirements)}::jsonb) AS x
  UNION ALL SELECT COALESCE(has_column_privilege(current_user,to_regclass('public.ar_subledger'), 'sc_corporate_invoice_id','INSERT'),false)
  UNION ALL SELECT COALESCE(has_column_privilege(current_user,to_regclass('public.ar_subledger'),'paid_amount','UPDATE'),false)
  UNION ALL SELECT COALESCE(has_sequence_privilege(current_user,to_regclass('public.ar_subledger_id_seq'),'USAGE'),false)
 ) checks`);
 if(r.rows[0]?.ready!==true)throw new CorporateGymInputError("Finance Corporate GYM belum siap: CG_FINANCE_ACCESS_NOT_READY. Hubungi Finance Owner; transaksi belum diposting");
}
