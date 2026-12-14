export type BayuReviewPayment = {id:number;status:string;start:string;end:string;settlement:string};
export type BayuReviewSnapshot = {
  membershipId:number;
  payment46:BayuReviewPayment;payment51:BayuReviewPayment;payment75:BayuReviewPayment;
  originalJournal:{id:number;status:string;gross:string;revenue:string;tax:string};
  reversalCount:number;octoberClaimCount:number;
  novemberCandidate:{id:number;status:string;providerRef:string;amount:string};
  pendingCount:number;
};
export declare function bayuEvidenceFingerprint(rows:BayuReviewSnapshot):string;
