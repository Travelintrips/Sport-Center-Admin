/** Review-only: cannot authorize access, decisions or writes. */
export declare function readBayuLegacyPublicLineReview(tx?: {
  query(statement: string): PromiseLike<{rows: Record<string,unknown>[]}>;
}): Promise<{
  purpose: string;
  version: string;
  status: string;
  decision: "NO_GO";
  readOnly: true;
  accessAuthorized: false;
  executionAllowed: false;
  postingAuthorized: false;
  financeDecisionVerified: false;
  ownerOtpIssuanceEnabled: false;
  draft: null;
  evidenceDigest: string | null;
  matchedHeaders?: number;
  matchedPublicLines?: number;
  matchedFleetLines?: number;
  rawNullCompanyCount?: number;
  rawCompanyValuesPreserved?: true;
}>;
