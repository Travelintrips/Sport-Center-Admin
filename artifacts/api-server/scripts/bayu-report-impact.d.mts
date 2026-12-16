export type BayuReportEvidence = {
  lines:Array<Record<string,unknown>>;
  definitions:Array<Record<string,unknown>>;
};
export declare function buildBayuReportImpact(evidence:BayuReportEvidence):{
  readOnly:true;scope:string;actualRuntimeCertified:false;status:string;
  sourceExact:boolean;knownProductionViewDefinitions:boolean;
  accounts:Array<{accountId:number;label:string;baselineNet:number;intendedNet:number;currentFilterAfterReversalNet:number|null;difference:number|null}>;
  executable:false;reportParityRequired:true;
};
