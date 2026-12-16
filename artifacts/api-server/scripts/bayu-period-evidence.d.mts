export type BayuPeriodEvidence={months:Array<Record<string,unknown>>,sourceEntries:Array<Record<string,unknown>>,scSource:Record<string,unknown>|null};
export declare const periodFields:readonly string[];
export declare const BAYU_REQUESTED_POSTING_DATE:"2026-09-08";
export declare function canonicalBayuPeriodEvidence(evidence:BayuPeriodEvidence):BayuPeriodEvidence&{sourceFieldsComplete:boolean;requestedPostingDate:"2026-09-08";postingDatePolicy:string};
export declare function buildBayuPeriodImpact(evidence:BayuPeriodEvidence):{
 readOnly:true;status:string;sourceExact:boolean;complete:boolean;closedOrBankReviewPeriods:string[];
 months:Array<Record<string,unknown>>;sourceEntries:Array<Record<string,unknown>>;scSource:Record<string,unknown>;
 requestedPostingDate:"2026-09-08";selectedDraftPostingDate:"2026-09-08"|null;
 dateSelected:boolean;postingDateApprovedForExecution:false;financeApprovalRequired:true;executable:false;
};
