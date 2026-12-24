# SC958 candidate — run-bound live gate evidence

Scope: original PR 958 only, same repository, base main, exactly approved head
and base. Default off. The owner must review the new candidate and separately
approve its exact head/base via repository variables
`SC958_DELEGATED_CI_APPROVED_HEAD` and `SC958_DELEGATED_CI_APPROVED_BASE`.
This source-only change DOES NOT set those variables. Never enable by a wildcard.
A changed head or base invalidates the approval. Other PRs, main pushes and
manual dispatch continue to run their original live command with no alternative.

The existing live command runs first. The optional route requires the exact
Supabase tenant network-denial diagnostic and a failed exit code. The whole
approved gate must then run on the already-authorized DEV host against the exact
GitHub merge-test commit/tree, using the reviewed read-only harness and commands.
No generic failure, timeout, missing credential, offline unit test, old V4
receipt, synthetic test proof or enrollment receipt is accepted by itself.
A fresh successful full rerun on the authorized host is required.

The runner prints `SC958_OFFICIAL_GATE_CHALLENGE_V1 <base64url canonical JSON>`
from its process after network denial. The prepare step writes the same single
canonical challenge line to a private temporary file, then the workflow uploads
only that file as a run/attempt/job/gate-scoped artifact (one-day retention).
The following required verification step reloads the original local file,
revalidates the exact checkout and binding, and waits for the signed response.
Direct success skips both artifact and verifier. An upload or verifier failure
fails the job; neither can substitute for a valid receipt. The random nonce, 15-minute window,
repository, PR, head/base, actual merge-test commit/tree, run ID, attempt, workflow,
job, gate, command manifest and enrolled Ed25519 fingerprint are signed context.
The workflow checks the two exact merge parents directly from the hashed commit
object, including on a depth-one checkout, and expected workflow/job binding.
The public proof is a single unedited owner comment on PR 958:
`SC958_OFFICIAL_GATE_PROOF_V1 <nonce> <base64url payload> <base64url signature>`.
Payload fields: schema `sc958-official-gate-proof/v1`, challenge (the exact
decoded challenge object), result PASS, exitCode 0, readOnly true, integer
startedAt/finishedAt epoch seconds, and SHA-256 of retained gate log. The canonical
payload bytes are signed, never the comment text. No raw logs, customer data,
DSN, hostname, database identities, private key or full local archive belong in
the public comment. The runner reads comments with a read-only token, removed
from the test subprocess, and rejects duplicate matching proofs, edits,
non-owner comments, mismatched context, noncanonical data, stale time, wrong
signature or unsuccessful gate claims. The process exits once the one proof
is verified. No check status write, external runner registration, or merge.

Before activation: separately review the signer outside candidate code; its
private key must remain inaccessible to live gate code. A trusted operator must
verify the challenge from the actual GitHub job log or the uniquely named
artifact on that exact run/attempt (not a comment supplied by an untrusted party),
independently read back
the official run/attempt metadata, exact approved head/base, merge-test checkout
and tree; recompute the command manifest from the fixed gate mapping and tree;
execute the entire original command read-only, validate successful result and
retain the raw log privately. Sign only after success and publish the minimal
sanitized proof via the authenticated owner account. This candidate does not
install a signer, enroll credentials, modify the database, or turn on the
alternative. A signed statement is not hardware-backed execution evidence. The
owner enrollment proves owner key possession only. Review must additionally
approve this policy, key custody, actual gate commands, runtime protection, and
audit path. A runner challenge and per-attempt nonce prevent cross-run replay;
this is not an independently administered global atomic replay ledger or native
branch protection. An unreviewed PR-editable workflow must not be regarded as
an independent trust anchor. The public main ruleset is unchanged.

The synthetic suite uses ephemeral keys; no actual live CI success is asserted
by the tests. The original workflow still fails when the direct command fails and
no approved valid fresh proof exists. Both live checks in Build & Test remain
required separately (X904 and shared SQL), in addition to shared SQL in the
standalone workflow and admin read-only smoke. No PROD activation.
