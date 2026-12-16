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

/** Readback candidate only. Does not authorize a write or financial posting. */
export declare function verifyBayuProjectionDraftReadback(input?: unknown): {
  status: string;
  decision: "NO_GO";
  readOnly: true;
  executionAllowed: false;
  financeDecisionVerified: false;
  ownerOtpIssuanceEnabled: false;
  postingAuthorized: false;
  candidateDigest?: string;
  offsetHeaderId?: string;
  originalEvidenceUnchanged?: true;
};
