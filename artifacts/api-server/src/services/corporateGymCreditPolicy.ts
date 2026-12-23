import { CorporateGymInputError, integer, validDay, addDays, previewAgreement, type Agreement } from "./corporateGymDraftPolicy";

export function parseCreditTerms(input: Record<string,unknown>) {
  const graceDays=integer(input.graceDays,0,30,"Masa tenggang keterlambatan");
  const proration=input.proration;
  if (proration!=="full_period" && proration!=="daily")
    throw new CorporateGymInputError("Pilih kebijakan prorata secara eksplisit");
  return {graceDays,proration} as const;
}
export type CreditTerms=ReturnType<typeof parseCreditTerms>;

export function creditBillingPreview(agreement:Agreement, terms:CreditTerms, issueDate:string, periodMonth:string, rosterCount:number) {
  const draft=previewAgreement(agreement,issueDate,periodMonth,rosterCount);
  let amount=draft.subtotalBeforeTax;
  if(agreement.billingCycle==="monthly" && terms.proration==="daily") {
    const first=periodMonth+"-01";
    const next=new Date(first+"T00:00:00Z"); next.setUTCMonth(next.getUTCMonth()+1);
    const days=(next.getTime()-Date.parse(first+"T00:00:00Z"))/86400000;
    const activeDays=(Date.parse(draft.periodEnd+"T00:00:00Z")-Date.parse(draft.periodStart+"T00:00:00Z"))/86400000+1;
    // Round once on total, not per employee; all amounts are whole rupiah.
    // BigInt preserves exact multiplication even at maximum validated quota.
    const numerator=BigInt(amount)*BigInt(activeDays);
    amount=Number((numerator+BigInt(Math.floor(days/2)))/BigInt(days));
  }
  return {...draft,subtotalBeforeTax:amount,periodKey:agreement.billingCycle==="contract"?"contract":periodMonth,
    proposedDueDate:draft.dueDate,proposedSuspendAfter:addDays(draft.dueDate,terms.graceDays),
    kind:"finance_request_preview" as const};
}

/**
 * Credit is a separate business authorization, never a membership payment.
 * No caller may use this function alone to create or authorize X904 commands.
 * Confirmed issuance, AR posting, exact roster and verified device mapping
 * must come from trusted persisted evidence; pending intent is never sufficient.
 */
export function resolveCorporateCreditEligibility(input:{
  today:string; contractStart:string; contractEnd:string; periodStart:string; periodEnd:string;
  dueDate:string; graceDays:number; approved:boolean; rosterCurrent:boolean; identityVerified:boolean;
  invoiceIssued:boolean; arPosted:boolean; invoiceVoided:boolean;
  remainingAmount:number; settlementVerified:boolean;
}):"eligible_paid"|"eligible_top"|"suspend"|"review_required" {
  const x=input;
  if (![x.today,x.contractStart,x.contractEnd,x.periodStart,x.periodEnd,x.dueDate].every(validDay) ||
      !Number.isSafeInteger(x.graceDays) || x.graceDays<0 || x.graceDays>30 ||
      !Number.isSafeInteger(x.remainingAmount) || x.remainingAmount<0 ||
      x.contractStart>x.contractEnd || x.periodStart>x.periodEnd ||
      x.periodStart<x.contractStart || x.periodEnd>x.contractEnd) return "review_required";
  if (!x.approved || !x.rosterCurrent || x.invoiceVoided || x.today<x.contractStart || x.today>x.contractEnd) return "suspend";
  if (!x.identityVerified || !x.invoiceIssued || !x.arPosted) return "review_required";
  if (x.today<x.periodStart || x.today>x.periodEnd) return "suspend";
  if (x.remainingAmount===0) return x.settlementVerified?"eligible_paid":"review_required";
  return x.today<=addDays(x.dueDate,x.graceDays)?"eligible_top":"suspend";
}

/** Bound the proposed gross exposure, without claiming tax or invoice finality. */
export function validateCreditExposure(input:{companyLimit:number;openInvoiceExposure:number;pendingRequests:number;newReservation:number;subtotal:number}) {
  const {companyLimit,openInvoiceExposure,pendingRequests,newReservation,subtotal}=input;
  for(const n of [companyLimit,openInvoiceExposure,pendingRequests,newReservation,subtotal])
    if(!Number.isSafeInteger(n)||n<0) throw new CorporateGymInputError("Eksposur kredit tidak dapat diverifikasi");
  if(companyLimit===0 || newReservation<subtotal || subtotal<=0 ||
    BigInt(openInvoiceExposure)+BigInt(pendingRequests)+BigInt(newReservation)>BigInt(companyLimit))
    throw new CorporateGymInputError("Limit kredit corporate tidak mencukupi atau reservasi kurang dari subtotal");
}

/**
 * Balanced AR/GL posting proposal for the future canonical adapter.
 * These are abstract account purposes, not unverified chart-of-account IDs.
 * Require an independently reviewed tax snapshot and exact reconciled receipt.
 * Do not post these lines directly or infer settlement from this calculation.
 */
export function buildCorporateGymLedgerProposal(input:{
  dpp:number; ppn:number; gross:number; customerWithheldPph:number; reconciledBankAmount:number|null
}){
  const {dpp,ppn,gross,customerWithheldPph,reconciledBankAmount}=input;
  for(const n of [dpp,ppn,gross,customerWithheldPph])
    if(!Number.isSafeInteger(n)||n<0) throw new CorporateGymInputError("Snapshot nominal GL tidak valid");
  if(dpp<=0||gross!==dpp+ppn||customerWithheldPph>dpp) throw new CorporateGymInputError("Snapshot invoice tidak seimbang");
  const issue=[
    {purpose:"corporate_receivable",debit:gross,credit:0},
    {purpose:"gym_revenue",debit:0,credit:dpp},
    ...(ppn?[{purpose:"output_tax",debit:0,credit:ppn}]:[]),
  ];
  let settlement:null|typeof issue=null;
  if(reconciledBankAmount!==null){
    if(!Number.isSafeInteger(reconciledBankAmount)||reconciledBankAmount<=0||reconciledBankAmount+customerWithheldPph!==gross)
      throw new CorporateGymInputError("Mutasi bank dan bukti potong belum cocok dengan invoice");
    settlement=[
      {purpose:"bank_account_from_reconciliation",debit:reconciledBankAmount,credit:0},
      ...(customerWithheldPph?[{purpose:"withholding_tax_receivable",debit:customerWithheldPph,credit:0}]:[]),
      {purpose:"corporate_receivable",debit:0,credit:gross},
    ];
  }
  return {kind:"unposted_proposal",issue,settlement} as const;
}
