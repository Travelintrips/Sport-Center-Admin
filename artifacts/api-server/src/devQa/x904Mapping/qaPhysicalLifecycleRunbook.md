# X904 six-case physical lifecycle — preparation only / HOLD

Baseline: PR #956 exact candidate 32d9f0174e288dcf7d01d454f1b5b31e846baf7e;
PR #965 exact HEAD 02014b9e95cb3ac5fe102a602c1a60740b6cccdb hosted QA
synthetic checkout 6/6 PASS, private volume retained, container stopped.
Only two previously enrolled QA identities, QA-X904-PIN and QA-X904-VIS.
No actual identifiers, credentials or raw roster in this repository.

## Source audit and limits

VMSC existing group executor x904-vmsc-group-executor-stage.ps1 SHA256
5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0,
PowerShell AST errors 0. It checks serial, local guards, UID/name/role,
device mutex Global\X904_VMSC_PRIMARY_SYNC, GetUserGroup, SetUserGroup and
readback, and validates Group 2 does not appear in unlock combinations.
It accepts ACTIVATE_USER/SUSPEND_USER and may return successful same-group
readback, which is NOT a transition. Dry-run explicitly returns
readBackConfirmed=false. Its output is not itself a signed command-correlated
ACK; the existing operational worker constructs DB ACK separately.
DO NOT execute the script, worker, SDK, or gateway from this preparation.
VMSC existing operational user-command task was Running at audit; DEV worker
inactive at prior acceptance. Do not stop, start, reconfigure or repurpose
either. No worker queue/lease or application DB writes.

## Required gates before any physical action (separate approval required)

1. Owner explicit scope, exact reviewed source and short-lived run consent:
   two designated QA identities, twelve maximum normal mutations in six
   sequential cases, plus separately approved safety-return action only as
   necessary, no other identities or operations. Owner-approved onsite
   custodian and defined time window; stop if customers may be affected.
   A review of this prep-only PR is NOT action authorization.
2. Re-obtain independently signed observer and registry proof, exact approved
   pair digest and permanent enrollment from CST-DEV read-only, zero conflicts,
   both QA identities role 0 enabled Group 2, no pending commands. Use only
   approved two-identity aggregate registry scope; no raw data output.
   Roster observations <=5 min at every decision. Receipt alone is insufficient.
3. From retained QA-only volume, after separately authorized local isolated
   readback, extract six distinct synthetic booking/payment/grant digests.
   No existing active database or operational VIS pool writes. Keep aliases
   opaque; only local trusted resolver can bind to exact QA machine identity.
   Reverify ledger/candidate/flow pair and payment status; no real money.
4. Build and independently review a QA-only execution boundary and signed,
   append-only receipt storage. No active DB queue, no worker, no public API.
   Boundary must verify scoped Owner approval, one-time lease/command IDs and
   case digest; authenticate actual source/serial and identity before dispatch.
   It must use existing mutually exclusive device access without blocking
   operational work; prove no concurrent command affecting QA targets and no
   customer impact. Existing group executor cannot presently be assumed safe
   for standalone use: actual config, queue guard, independent ACK signer,
   atomic QA lease and shared mutex coordination need review. Never modify
   operational task or bypass its safety checks; if exclusivity cannot be
   proven, HOLD and use isolated physical QA hardware instead.
5. Actual signed evidence roles: isolated ledger/authorization, executor
   (SDK call + result), independently observed complete device group readback,
   attendance/check-in event source, onsite QA VIS custody. Enroll and validate
   real independent roots, root provenance, replay resistance, current time and
   correlation before use. Fixture keys are NOT actual trust roots. No signer
   may attest a hypothetical mutation or fabricated scan. Actual observer and
   registry signatures already established for QA pair, not for mutation ACK.
6. Preflight working rollback under separate consent: start each case with
   exact Group 2 readback; no global device disable/enable, reset, restart,
   SDK-wide changes, polling loops, or changes to other groups/identities.
   Abort if Group 2 could unlock, unexpected UID/role/group, changed non-target
   roster, expired permission, busy device, ambiguous result, or any evidence
   incomplete. Never retry mutation blindly. If activation may have happened,
   HOLD all new cases and have authorized onsite operator verify and restore
   only the exact QA identity to Group 2 under agreed safety procedure;
   independently confirm restoration. No unattended automatic rollback.

## Per-case acceptance matrix

Order: ADMIN_PIN, LAPANGAN_PIN, MANDIRI_PIN, ADMIN_VIS, LAPANGAN_VIS,
MANDIRI_VIS. All cases have same underlying two QA identities, but unique
booking, synthetic payment, grant, lease, command and attendance correlations.
No reuse of a previous ACK or generic group census for another case.

For each: verify QA checkout ledger + exact identity and Group 2; perform one
authorized 2→1 activation; require actual SDK transition and signed exact
activation ACK; independently obtain complete Group 1 snapshot; onsite QA
scan/check-in with authentic device attendance event tied to that case;
verify cancellation/expiry against QA case; perform one authorized 1→2
suspend; actual SDK transition and signed exact suspend ACK; independently
obtain complete Group 2 snapshot; confirm non-target roster unchanged.
VIS additionally requires QA custodian handover and return, no operating cards.
Never proceed to next case until prior Group 2 readback and VIS return PASS.
If operational schedule/worker collision or customer impact is possible, stop.

## Evidence fixture versus execution

The fixture evaluator has no I/O, device command adapter, execution mode or
actual trust roots. It validates a proposed evidence shape and rejects
unbound/dry-run/HTTP ACKs, stale or incomplete readback, wrong identity/serial,
non-target changes, reused identifiers, missing check-in/custody and expired
fixture manifest. It ALWAYS emits physicalAcceptance=false,
executionAuthorized=false. A signed fixture is still a fixture.
The current prep package is not a device executor, actual ACK signer, or
physical acceptance. All twelve physical transitions remain pending; no
permission to send a physical command is inferred from the request to prepare.
