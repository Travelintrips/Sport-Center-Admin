# Sport Center DEV working guidance

Read the [CST Global Development SOP](https://github.com/Travelintrips/Core-AI-Foundation/blob/develop/CST-GLOBAL-DEVELOPMENT-SOP.md) before classifying a job. Record its version and source commit in the job checkpoint alongside the application commit and evidence.

Reuse existing Sport Center booking, payments, reconciliation, and X904 flows. Check the prior evidence before selecting regression tests. Test changes on the actual DEV runtime with QA data. Keep live WhatsApp delivery, real payment effects, and physical X904 commands outside DEV tests unless separately authorized. A mocked device acknowledgment or scan is evidence for the simulated path.

Use the repository's existing CI and DEV release workflow for changes that require them. Record the deployed SHA and runtime results separately from CI. Production changes require explicit owner approval.

## CST LOCAL FIRST — SOP v1.2.0

For each new or resumed DEV job, read the active [canonical CST Global Development SOP](https://github.com/Travelintrips/Core-AI-Foundation/blob/develop/CST-GLOBAL-DEVELOPMENT-SOP.md) at its approved exact commit and this repository's guidance and relevant runbooks before coding or dispatch. Record `SOP_READ` in the job checkpoint: agent identity, time, job ID, repository, SOP version/commit, project guidance path/blob or commit, base SHA, environment, authorized scope and checkpoint reference. Team Leader checks the receipt on handoff. If references or scope cannot be verified, continue only safe read-only audit; never treat the receipt as authority.

Use LOCAL FIRST: verify the local worktree/base SHA and lockfile, audit the entire affected path, fix related root causes together, and run relevant synthetic/isolated DEV tests before requesting ready-for-review PR. Record commands/results and valid prior PASS evidence; repeat only affected or mandatory checks. Do not debug on PROD or an active operational database. CI and required exact-SHA approvals, security, RLS, OTP, lease/fencing and release gates remain mandatory. No global worker/dispatcher activation or PROD change is granted by this guide. Documentation alone is not runtime enforcement.
