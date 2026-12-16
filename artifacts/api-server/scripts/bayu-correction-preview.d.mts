export type BayuCorrectionPreviewSource = {
  membershipId:number;
  payments:Array<{id:number;status:string;start:string;end:string}>;
  journal:{id:number;status:string;gross:number;revenue:number;vat:number};
  reversalCount:number;
};
export declare function buildBayuCorrectionPreview(snapshot:BayuCorrectionPreviewSource):{
  type:'PROPOSAL_ONLY';executable:boolean;sourcePaymentIds:number[];originalJournalId:number;
  correctiveJournal:{originalUnchanged:boolean;lines:Array<{account:string;direction:string;amount:number}>};
  corrections:Array<Record<string,string|number|boolean>>;
  ownerManualBooking:{membershipId:number;kind:string;paymentDate:string;periodStart:string;periodEnd:string;amountRupiah:number;issuerQrReference:string;merchantCandidateId:number;receiptCreationAllowed:false;autoCreateAllowed:false;ready:false};
  x904ChangesAllowed:boolean;
  bizportalPostingAllowed:boolean;prodWritesAllowed:boolean;requiredGates:string[]
};
