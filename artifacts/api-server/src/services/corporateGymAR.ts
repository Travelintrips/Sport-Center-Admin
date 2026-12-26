import {sql} from "drizzle-orm";
import type {IssueTx} from "./corporateGymInvoiceIssuance";
import {CorporateGymInputError} from "./corporateGymDraftPolicy";
import {financeExec} from "./corporateGymFinanceReadiness";
// Derive the balance from the immutable cash + certificate allocations.
// Never put Sport Center user/invoice IDs in BizPortal identity columns.
export async function syncCorporateGymAR(tx:IssueTx,invoiceId:number){
 const r=await financeExec(tx,sql`INSERT INTO public.ar_subledger(company_id,invoice_id,customer_id,invoice_number,invoice_date,due_date,
  currency,gross_amount,outstanding_amount,paid_amount,status,gl_entry_id,period,notes,sc_corporate_invoice_id,sc_corporate_customer_id)
 SELECT 1,NULL,NULL,i.invoice_number,b.issued_on,b.due_on,'IDR',i.grand_total,i.grand_total-cash.total-wh.total,cash.total+wh.total,
  CASE WHEN cash.total+wh.total=i.grand_total THEN 'PAID' WHEN cash.total+wh.total>0 THEN 'PARTIAL' ELSE 'OPEN' END,p.public_entry_id,
  to_char(b.issued_on,'YYYY-MM'),'sport_center:corporate-gym:v1',i.id,i.company_customer_id
 FROM sport_center.corporate_gym_invoice_bindings b JOIN sport_center.cg_finance_bound_invoices i ON i.id=b.invoice_id
 JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=b.finance_request_id
 JOIN LATERAL(SELECT COALESCE(sum(s.settled_amount),0) AS total FROM sport_center.corporate_gym_settlements s WHERE s.finance_request_id=b.finance_request_id) cash ON true
 JOIN LATERAL(SELECT COALESCE(sum(w.amount),0) AS total FROM sport_center.corporate_gym_withholding_allocations w WHERE w.finance_request_id=b.finance_request_id) wh ON true
 WHERE i.id=${invoiceId}
 ON CONFLICT(sc_corporate_invoice_id) WHERE sc_corporate_invoice_id IS NOT NULL
 DO UPDATE SET outstanding_amount=EXCLUDED.outstanding_amount,paid_amount=EXCLUDED.paid_amount,status=EXCLUDED.status,updated_at=now()
 RETURNING id,status,paid_amount::text,outstanding_amount::text`);
 if(r.rows.length!==1)throw new CorporateGymInputError("Proyeksi AR corporate tidak lengkap; transaksi dibatalkan");
 return r.rows[0]!;
}
