export type BayuPeriodEvidence={months:Array<Record<string,unknown>>,sourceEntries:Array<Record<string,unknown>>,scSource:Record<string,unknown>|null};
export declare const periodFields:readonly string[];
export declare function canonicalBayuPeriodEvidence(evidence:BayuPeriodEvidence):BayuPeriodEvidence&{sourceFieldsComplete:boolean};
export declare function buildBayuPeriodImpact(evidence:BayuPeriodEvidence):{
 readOnly:true;status:string;sourceExact:boolean;complete:boolean;closedOrBankReviewPeriods:string[];
 months:Array<Record<string,unknown>>;sourceEntries:Array<Record<string,unknown>>;scSource:Record<string,unknown>;
 dateSelected:false;financeApprovalRequired:true;executable:false;
};
