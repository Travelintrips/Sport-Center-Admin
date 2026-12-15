export type BayuReviewPayment = {id:number;status:string;start:string;end:string;settlement:string;canonicalPaymentId:number;canonicalBookingId:number;sourceBookingId:number;proofRef:string};
export type BayuReviewSnapshot = {
  membershipId:number;
  currentMembership:Record<string,unknown>|null;
  historyRows:Array<Record<string,unknown>>;
  accountingDraftEvidence:import('./bayu-accounting-draft.mjs').BayuAccountingDraftEvidence;
  periodEvidence:import('./bayu-period-evidence.mjs').BayuPeriodEvidence;
  reportEvidence:{lines:Array<Record<string,unknown>>;definitions:Array<Record<string,unknown>>};
  payment46:BayuReviewPayment;payment51:BayuReviewPayment;payment75:BayuReviewPayment;
  originalJournal:{id:number;status:string;gross:string;revenue:string;tax:string;bookingId:number;paymentId:number;isReversal:boolean};
  originalJournalCount:number;
  reversalCount:number;octoberClaimCount:number;octoberBankClaim:{id:number;amount:string;matchedOrderId:number};merchantSource:string;
  novemberCandidate:{id:number;status:string;providerRef:string;amount:string;issuerRrn:string;acquirer:string};
  pendingCount:number;
  publicPosting:{
    publicPaymentCount:number;accountingPaymentCount:number;duplicateEntryCount:number;
    validEntryCount:number;duplicateLineCount:number;
    debit:string;credit:string;revenue:string;tax:string;clearing:string;
    publicPaymentActual:Record<string,unknown>|null;
    accountingPaymentActual:Record<string,unknown>|null;
    duplicateEntryActual:Record<string,unknown>|null;
    validEntryActual:Record<string,unknown>|null;
  };
};
export declare function bayuEvidenceFingerprint(rows:BayuReviewSnapshot):string;
