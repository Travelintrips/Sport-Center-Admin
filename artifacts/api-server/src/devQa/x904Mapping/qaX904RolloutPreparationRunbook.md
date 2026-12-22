# X904 rollout preparation, backup, rollback & safety — NO DEPLOYMENT

Owner #976 exact HEAD 618ab4d4c9957803193d8743780349f0f8cfd868,
review 6460221777, authenticated human bizportal ID 343134351,
12:53:13 UTC 22 Dec 2026. Source-only preparation; not execution,
deployment or operational rollback permission.

## Actual VMSC source backup
qaX904BackupRollbackRehearsal.ps1 completed 42/42 PASS. Existing
six pinned PowerShell sources plus five pinned Node children (11 source
files) and five scheduled task definitions exported READ ONLY. Source
ACL SDDL retained encrypted. No credentials, .env, SDK secrets, device
state, DB dump, customers, raw enrollment or attendance data collected.
The exact pinned compiler creates six inert candidate byte streams in
memory; no generated candidate executed or written to executable path.

Protected new backup:
C:\ProgramData\SC-X904-PHYSICAL-QA\backup-source-976-20261222-125605-40b3a28a\source-task-definitions.dpapi
DPAPI CurrentUser, entropy bound to reviewed HEAD and review ID.
75,558 encrypted bytes; SHA256
6b412cafe3b4de7c2bf7aff259a67ab21ded378352c9ea3e4cdfdc1d5fc0bd85.
Protected parent/backup directory; unexpected ACEs 0 after readback
on archive and directory. Unique CreateNew archive write + flush.
Decrypt/readback hash matches original serialized archive; corrupted
ciphertext rejected. Archive content and credentials never printed or
committed. Only non-secret metadata in witness. Backup retained on VMSC.
This is host/user-bound source and task-definition backup, NOT full
machine, database or offsite disaster recovery; cannot promise restore
from a different machine/account. No attempt to change existing keys.

## Disposable rollback rehearsal
Reconstruct eleven exact source bytes as .bin (not executable) in a
new restricted disposable folder; parse all five task XML definitions
offline (no registration/import), parse each saved source SDDL in memory
(no live ACL changes). Stage exact inert candidate to disposable copies
using same-volume atomic File.Replace, then restore original bytes in
reverse order. Five boundaries: 0, 1, 3, 5, 6 source replacements. Hash
matches all eleven after each; unknown drift deliberately rejected without
overwrite. Original source byte hashes and ACL SDDL 11/11 unchanged;
actual live task definition XML digests 5/5 unchanged. Test 42/42.
All rehearsal files removed; original operational tasks never altered.
This is not an actual OS task rollback and no device command/ACK is tested.

Independent read-only observation 12:56:36 UTC: archive digest and byte
count match metadata, unexpected directory and file ACE 0, backup directory
protected, rehearsal remaining 0, temporary compiler fixture removed.
Five task states Ready at observation; during backup existing worker
observed Running, not activated or stopped by us. All source candidate
changes remain unapplied. DEV main and observer active on VPS.

## Future regulated rollout checklist (planning ONLY)
1. Independently verify current exact approved deployment candidate and
   compare complete source + children + task definition/ACL hashes against
   a fresh protected backup. Prior evidence is historical. Any mismatches
   HOLD: no overwrite, auto-fix or auto retry.
2. Prove caller inventory and enforce ownership across every real route,
   host and direct SDK client. Source policy #976 holds 56 unregistered
   candidate paths, not OS enforcement. Confirm intended marker directory
   ACL and ACL on existing global mutex without acquiring it during prep;
   no live marker, ACL, firewall or task change under current permission.
3. Validate busy/defer policy against actual scheduling and customer access
   constraints in isolated environment; safe simultaneous cutover of all
   callers, no mixed old/new coordination, no devices/worker activation.
   Current actual customer-impact proof and cross-host exclusivity missing.
4. Require a separate explicit rollout decision with exact HEAD, window,
   named owner/operator, rollback criteria, verified backup/custodian,
   operational impact acceptance and monitoring plan. No auto-deployment,
   no creation of actual authorization, no physical test authorization.
   If continuity cannot be guaranteed on the existing X904, HOLD; use
   separately authorized safe window or isolated device.
5. If ever separately authorized, validate preconditions again immediately
   before any cutover; abort on busy/ambiguous, changed hashes, task
   metadata, lost archive, or unsafe caller. No unattended mutation or
   stopping/restarting tasks based solely on this runbook. Future rollback
   requires explicit consent, known original/candidate hashes and actual
   task definitions/ACL verified; unknown drift holds for manual review.
   Independent actual read-only health and device/worker state before/after;
   physical consent still separate. This PR contains no actual deploy or
   OS restore entrypoint.

## Security evidence gate
New qaX904RolloutPreparationGate validates exact #976 review, backup
counts, proof/readback correlation, encryption, ACL, cleanup, task
metadata scope and denies all unsupported live flags. Local 36/36,
VPS existing network namespace loopback-only 36/36 PASS; temp cleanup 0.
It validates captured preparation metadata under trusted orchestration,
not a fresh proof of current deployment readiness. It cannot authorize
deployment, rollback of real tasks, worker or physical operation.
Prior tests retained. Result: SOURCE_ROLLOUT_PREPARATION_PASS.
Actual rollout HOLD: global caller enforcement unproven, marker custody
not provisioned, customer impact unproven, actual cutover & rollback not
authorized, actual physical consent absent. #956 remains DRAFT/HOLD.
No PROD change, active DB read/write this turn, worker activation,
actual device lock, customer access change, merge or deployment.
