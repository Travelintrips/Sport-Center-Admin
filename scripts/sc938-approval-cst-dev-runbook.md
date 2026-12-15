# CST-DEV — Sport Center PR #938 Owner approval migration review

This is an operational review candidate, not an implementation authorization, a PROD release, or an automated deployment. Do not execute the fixture or rehearsal against any live database.

## Scope and evidence

- Booking target: PR #938, exact head `8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81`; it remains draft/unmerged.
- Source candidate: PR #943, reviewed head `b0a3fd30bd6250257ab3a5c3e1442bb9337bcd4d`, CI run 49602364356, 9/9 jobs PASS; authorized review by @bizportal.
- Aggregate read-only CST-DEV preflight: 5/5 prior policy fingerprints match, 2 prior #915 receipts and 1 prior #939 receipt, no #938 receipt, no pending unexpired OTP for #939 or #938 (repeat checks immediately before the operation, including #915).
- Migration contains the same five policy changes as the disposable rehearsal with exact before/after fingerprints, transaction-level failure guards, and an internal history-content fingerprint comparison. No new grant, role assignment, table, OTP, receipt or transaction posting is introduced. The application remains DEV-only.

## Required release procedure (CST-DEV only)

1. Review the exact operational migration commit and CI. Confirm project identity independently in the authorized database connection and keep PROD and unrelated applications out of scope. The database-name/role/fingerprint guard is defense in depth, not a substitute for independent project identity verification.
2. Record rollback readiness, including the verified previous DEV application artifact, previous approved policy definitions, and before-state history count/content fingerprint. Do not disclose OTP values, credentials, or private receipt records. Confirm there are no pending unexpired OTPs for any of the three versioned targets and no existing #938 receipt.
3. Place only the DEV release-approval service into maintenance using the existing authorized operational procedure. No other DEV workers/services should be touched.
4. An authorized DBA applies the reviewed migration as one atomic operation to verified CST-DEV. Stop on any fingerprint, role, lock, pending-OTP, target-receipt, or history mismatch. Never apply the rehearsal file to this target.
5. Confirm 5/5 after-state policy fingerprints, no privilege expansion or mechanism change, and unchanged historical counts and content. Verify the exact reviewed #943 application artifact is on the isolated DEV route and that the target/SHA are #938. On failure keep the route disabled; do not fabricate verification or approval receipts.
6. On rollback before any new target OTP/receipt exists, have the authorized DBA use the previously reviewed exact policy restoration procedure and verify previous artifact and historical integrity. If a new OTP or receipt exists, stop for explicit review; never delete, rewrite, replay, or fabricate evidence. A pre-approved rollback procedure and verified previous artifact are required before live application.
7. Owner initiates actual OTP approval via verified Owner email only when the DEV runtime is verified. No automatic or synthetic OTP/receipt on live CST-DEV. PROD remains held pending authentic, version-bound Owner approval and all applicable release controls.

## Limitations

Local DELL evidence: 22/22 real PostgreSQL integration tests PASS (including exact statement equivalence, wrong-database refusal, post-policy fingerprints and full synthetic history comparison). The exact operational script also passed a separate positive test using a freshly initialized, loopback-only PostgreSQL 17 cluster: 5/5 post-policy fingerprints, 3/3 synthetic receipt contents unchanged, and a second application rejected atomically with fingerprints and history unchanged. Both disposable clusters were stopped and cleaned up. Live CST-DEV application and runtime verification are not claimed. The optional runtime recovery/restoration procedure must still be positively verified and approved before a live change.
