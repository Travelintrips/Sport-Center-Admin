import {sql} from "drizzle-orm";
import type {IssueTx} from "./corporateGymInvoiceIssuance";
import {CorporateGymInputError} from "./corporateGymDraftPolicy";
const ROLE="sc_cg_finance_dev_v1";
const notReady=()=>new CorporateGymInputError("Finance Corporate GYM belum siap: CG_FINANCE_ACCESS_NOT_READY. Transaksi belum diposting");

export async function assertCorporateFinanceReady(tx:IssueTx,phase:"issue"|"settlement"){
 const membership=await tx.execute(sql`SELECT current_user=session_user AND sport_center.cg_finance_runtime_allowed()
 AND COALESCE(pg_has_role(session_user,to_regrole(${ROLE}),'SET'),false)
 AND NOT COALESCE(pg_has_role(session_user,to_regrole(${ROLE}),'USAGE'),false) AS ready`);
 if(membership.rows[0]?.ready!==true)throw notReady();
 const common=["financial_periods","accounting_period_locks","financial_closings","accounting_journals","chart_of_accounts",
 "accounting_entries","accounting_entry_lines","fleet_ledger_entries","gl_tax_lines"];
 const required=phase==="issue"?common:[...common,"bank_reconciliation_matches","bank_mutation_imports","bank_reconciliation_audit"];
 const r=await tx.execute(sql`SELECT COALESCE(bool_and(ok),false) AS ready FROM (
  SELECT COALESCE(has_table_privilege(to_regrole(${ROLE}),to_regclass('public.'||x),'SELECT'),false)
    AND NOT COALESCE(has_table_privilege(current_user,to_regclass('public.'||x),'SELECT,INSERT,UPDATE,DELETE'),false)
    AND EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||x) AND relrowsecurity) AS ok
  FROM jsonb_array_elements_text(${JSON.stringify(required)}::jsonb) x
  UNION ALL SELECT COALESCE(has_column_privilege(to_regrole(${ROLE}),to_regclass('public.bank_mutations'),'canonical_key','SELECT'),false)
  UNION ALL SELECT COALESCE(has_column_privilege(to_regrole(${ROLE}),to_regclass('public.ar_subledger'),'sc_corporate_invoice_id','INSERT'),false)
 ) checks`);
 if(r.rows[0]?.ready!==true)throw notReady();
}

// Explicit fixed role switch only around audited shared-finance SQL. Transaction
// rollback resets role automatically if a SQL statement aborts; no pool-wide SET.
export async function financeExec(tx:IssueTx,q:Parameters<IssueTx["execute"]>[0]){
 await tx.execute(sql`SET LOCAL ROLE sc_cg_finance_dev_v1`);
 const result=await tx.execute(q);
 await tx.execute(sql`RESET ROLE`);
 return result;
}
export async function financeOne(tx:IssueTx,q:Parameters<IssueTx["execute"]>[0],message:string){
 const r=await financeExec(tx,q);
 if(r.rows.length!==1)throw new CorporateGymInputError(message);
 return r.rows[0]!;
}
