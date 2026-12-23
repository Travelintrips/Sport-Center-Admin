import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { validDay, addDays } from "./corporateGymDraftPolicy";

// Read-only document projection from the authoritative accounting binding.
// An older schema or an ordinary booking invoice has no corporate document.
export async function readCorporateGymInvoiceDocument(invoiceId:number, executor:Pick<typeof db,"execute">=db) {
  const registry=await executor.execute(sql`SELECT to_regclass('sport_center.corporate_gym_invoice_bindings') IS NOT NULL AS present`);
  if(registry.rows[0]?.present!==true)return null;
  const match=await executor.execute(sql`SELECT finance_request_id FROM sport_center.corporate_gym_invoice_bindings WHERE invoice_id=${invoiceId}`);
  if(match.rows.length===0)return null;
  // Only aggregates from the immutable roster; never return employee identifiers or proof files.
  const q=await executor.execute(sql`SELECT b.issued_on::text,b.due_on::text,f.period_start::text,f.period_end::text,
      c.contract_number,c.billing_cycle,c.rate_per_seat::text,c.seat_count,
      jsonb_array_length(f.roster_snapshot) AS roster_count,a.proration,a.approved_top_days,
      f.subtotal_before_tax::text,b.gross_amount::text, i.grand_total::text,i.dpp_nilai_lain::text,
      COALESCE(i.ppn_amount,0)::text AS ppn,COALESCE(i.pph_amount,0)::text AS pph,
      COALESCE(i.pph_rate,0)::text AS pph_rate,i.net_amount::text,i.paid_amount::text,
      i.remaining_amount::text,i.invoice_status::text,i.status::text,
      COALESCE(cash.amount,0)::text AS bank_cash,COALESCE(wh.amount,0)::text AS withholding
    FROM sport_center.corporate_gym_invoice_bindings b
    JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
    JOIN sport_center.corporate_gym_finance_requests f ON f.id=b.finance_request_id
    JOIN sport_center.corporate_gym_contract_drafts c ON c.id=f.contract_id AND c.company_id=f.company_id
    JOIN sport_center.corporate_gym_credit_approvals a ON a.contract_id=f.contract_id
    JOIN sport_center.company_invoices i ON i.id=b.invoice_id AND i.company_customer_id=f.company_id
    LEFT JOIN LATERAL(SELECT sum(settled_amount) AS amount FROM sport_center.corporate_gym_settlements WHERE finance_request_id=f.id) cash ON true
    LEFT JOIN LATERAL(SELECT sum(amount) AS amount FROM sport_center.corporate_gym_withholding_allocations WHERE finance_request_id=f.id) wh ON true
    WHERE b.invoice_id=${invoiceId}`);
  const r=q.rows[0];
  const invalid=()=>{throw Error("CG_DOCUMENT_SNAPSHOT_NOT_READY");};
  if(q.rows.length!==1||!r) return invalid();
  const number=(v:unknown)=>{if(v==null||v==="")return invalid();const n=Number(v);if(!Number.isSafeInteger(n)||n<0)return invalid();return n;};
  const day=(v:unknown)=>{if(typeof v!=="string"||!validDay(v))return invalid();return v;};
  const issuedOn=day(r.issued_on),dueOn=day(r.due_on),periodStart=day(r.period_start),periodEnd=day(r.period_end);
  const seatCount=number(r.seat_count),rosterCount=number(r.roster_count),ratePerSeat=number(r.rate_per_seat),topDays=number(r.approved_top_days);
  const subtotal=number(r.subtotal_before_tax),gross=number(r.gross_amount),ppn=number(r.ppn),pph=number(r.pph);
  const dppNilaiLain=number(r.dpp_nilai_lain??0),net=number(r.net_amount),cash=number(r.bank_cash),withheld=number(r.withholding);
  const cashRemaining=number(r.remaining_amount),grossRemaining=gross-cash-withheld;
  const status=cashRemaining===0&&grossRemaining===0?"paid":cash>0?"partial_paid":"unpaid";
  if(!seatCount||rosterCount!==seatCount||!ratePerSeat||!subtotal||!gross||issuedOn>dueOn||periodStart>periodEnd||
     addDays(issuedOn,topDays)!==dueOn||!Number.isFinite(Number(r.pph_rate))||Number(r.pph_rate)<0||Number(r.pph_rate)>100||
     gross!==number(r.grand_total)||gross!==subtotal+ppn||net!==gross-pph||cash!==number(r.paid_amount)||
     cashRemaining!==net-cash||grossRemaining<0||withheld>pph||r.invoice_status!==status||r.status!==status||
     (status==="paid"&&withheld!==pph)||(status!=="paid"&&withheld!==0)||
     !["monthly","contract"].includes(String(r.billing_cycle))||!["full_period","daily"].includes(String(r.proration)))return invalid();
  return {kind:"corporate_gym" as const,contractNumber:String(r.contract_number),issuedOn,dueOn,periodStart,periodEnd,
    seatCount,ratePerSeat,topDays,billingCycle:String(r.billing_cycle),proration:String(r.proration),
    subtotal,dppNilaiLain,ppn,pph,pphRate:Number(r.pph_rate),gross,net,cash,withheld,cashRemaining,grossRemaining,status};
}
