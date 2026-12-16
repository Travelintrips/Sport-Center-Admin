/** Bind non-authorizing review record responses to one exact preview and request. */
export function bayuProjectionReviewResponseBinding(candidate: { candidateDigest?: unknown; parentSnapshotDigest?: unknown }, requestId: unknown) {
 const digest=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
 if(!digest(candidate.candidateDigest)||!digest(candidate.parentSnapshotDigest)||candidate.candidateDigest===candidate.parentSnapshotDigest||typeof requestId!=="string"||!/^[1-9][0-9]{0,18}$/.test(requestId))throw Error("BAYU_PROJECTION_RESPONSE_BINDING_INVALID");
 return {caseId:"SC-BAYU-80-20261214",version:"v10-candidate",requestId,candidateDigest:candidate.candidateDigest,parentSnapshotDigest:candidate.parentSnapshotDigest} as const;
}
