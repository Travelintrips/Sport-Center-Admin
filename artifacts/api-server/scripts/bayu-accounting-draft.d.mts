export type BayuAccountingDraftEvidence={
 internalLines:Array<Record<string,unknown>>;publicLines:Array<Record<string,unknown>>;
 internalTax:Array<Record<string,unknown>>;publicTax:Array<Record<string,unknown>>;
 existingPublicOffsets:unknown;existingPublicTaxOffsets:unknown;
};
export declare function canonicalBayuAccountingDraftEvidence(e:BayuAccountingDraftEvidence):unknown;
export declare function buildBayuAccountingDraft(e:BayuAccountingDraftEvidence):{
 status:string;readOnly:true;executable:false;postingDate:null;financeTaxReviewRequired:true;sourceExact:boolean;draft:Record<string,unknown>|null;
};
