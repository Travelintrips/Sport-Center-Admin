export declare function buildBayuProjectionFinanceReviewCandidate(input?: {
  baseSnapshot?: unknown;
  evidence?: unknown;
  projectionCatalog?: unknown;
}): {
  purpose: string;
  version: string;
  status: string;
  decision: "NO_GO";
  readOnly: true;
  executionAllowed: false;
  decisionRecordingEnabled: false;
  ownerOtpIssuanceEnabled: false;
  financeDecisionVerified: false;
  postingDateApprovedForExecution: false;
  candidateDigest: string | null;
  draft: Record<string, unknown> | null;
  parentSnapshotDigest?: string;
  requiredDecisions?: string[];
  freshVersionedReviewRequired?: true;
};
