# X904 source-only coordination compiler and inventory gate — DRAFT/HOLD

Owner #975 HEAD 4675ba9556d3c9eb9185ef593099a41d2640243d,
review 6460074265, bizportal human ID 343134351, 12:43:26 UTC
22 Dec 2026, both connector and authenticated REST verified.
No authorization to execute physical commands or change operational tasks.

## Exact-source candidate
qaX904SourceCoordinationPatch.ps1 runs only a source compiler on VMSC.
It reads six exact pinned existing PowerShell sources and five direct
Node child sources; all hashes verified. It builds six inert proposals
in memory (never writes or executes generated scripts). First executable
statement always throws SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED. No device
SDK, actual mutex acquisition, worker, DB operation or network call.
Compiler outputs only AST status and candidate SHA256, not source content.
The real source bodies stay on VMSC, no secrets or raw IDs in repo.

- Gateway attendance and heartbeat: common primary owner before child,
  nonblocking BUSY_NO_IO (candidate exit 75, not false success).
- PROD sync and snapshot: replace duplicated ownership with common
  owner; preserve body, retry and disconnect; no rollout. Busy policy
  of snapshot/PROD is changed in candidate and needs impact review.
- Worker: same primary owner starts before SelfTest, original worker
  mutex and claim. Distinct primary and worker mutex names/variables,
  preserve original DB claim/ACK projection, child synchronous.
- Group: in-process body under worker primary ownership and same-thread
  check, no nested powershell child/Console input/exit or second mutex;
  direct standalone candidate denies. Actual source hash/AST checked.
  Legacy SQL ACK semantics retained, not physical proof; prior QA
  strict transition and independent readback gates remain required.
- Receipt relay is outside device IO (prior verified zero new reads,
  commands and DB writes); no gateway/relay schedule changed.

Candidate common ownership reuses the existing pinned PROD ACL constructor.
A dedicated protected, non-reparse marker directory is required before
lock acquisition; owner/ACE allowlist checks are present in candidate.
It is NOT created or verified on active host. FileMode.CreateNew marker
flushed before any child or claim. On busy no IO; on abandoned create
quarantine; on ambiguous/exception/nonzero exit retain inflight marker.
Even if the mutex object no longer exists after a crash, durable marker
blocks next admission. Removal only after synchronous wrapper returns
explicit success, not before its cleanup. Requires independent review of
ACL/ownership, real filesystem crash durability, process/child lifetimes,
failure classification (legacy ACK success does not prove mutation),
and compatibility/recovery of scheduled tasks before any rollout.
No actual marker initialized, no actual global mutex opened. Source-only
candidate deliberately inert; do not remove guard or deploy under this PR.

Compiler candidate AST parse 6/6, 0 errors, first statement inert.
Five direct child source hashes and static indicators: 5/5,
no child_process/detached/unref indicators; disconnect markers present.
Static marker checks do not prove runtime child lifetime or library behavior.
New VMSC tests 37/37 PASS: ordering, ACL gate placement, worker selftest
and claim, nested group prevention, distinct cleanup, preserved legacy
ACK projection, readonly snapshot, retry anchor, durable fixture marker
survives ambiguous result, reopen/new Local mutex and error. No real
candidate executed. Temporary fixture removed, source hashes unchanged,
task states worker Running, gateway/observer Ready (untouched).

Candidate text SHA256 (UTF8, in memory):
gateway-attendance 2dad8e7958dcbbf18ec3feb3c1912f7d320ff3d4da872ed3a6ee64a47d1ea1a1
heartbeat 73811b5c662539d3f0c3ced2f1f0c73bd2ffd0dd069855f5afa63d21058aa806
prod-sync-chain b3507178f6cc4c8eb0d4cec802170dac10c8a0a28ba8db228d8b5b8b316ccb05
snapshot-readonly 1d643a1bb4d7e00015324c2295c50219aec4bc2c178e3833ae72ed05d4107d78
user-command-executor 0875d1aa68933630ad1cc638b2fc60d27a480bfdab503b770a100c56815c90bb
group-executor 845ab16cf9711bdc48f658a99569d6b9ebb6d9863f677c1ffb1be7844e66887b

## Expanded passive source inventory
65 potential source paths in five explicit directories, no recursion
into state, secrets or backup trees; path hashes only. Four of six
pinned wrappers contained scan indicators (gateway/heartbeat wrappers
are pinned separately), five known child sources, 56 unregistered
potential paths. Unknown/ad-hoc, historical or alternate source paths
default HOLD in source policy. No assertion that all 56 execute device
IO or are active. Initial broader scan hit access-denied on protected
non-source entries; no protected contents obtained, then corrected to
an explicit nonrecursive extension allowlist and no private data output.
New policy tests 71/71 PASS including all 56 unknown paths, registered
source drift, child direct/no-parent denial, duplicate inventory,
unknown path and known disabled standalone group path. Policy is a
source-only classification, not OS enforcement; parentRoute input is
not an actual authenticated process ownership proof. Cross-host, ad-hoc,
external SDK clients and network reachability are not exhaustively proven.
Do not disable or modify existing scripts or users.

## Decision
Source-only candidate and source policy PASS. Actual exclusivity still
HOLD until all actual callers use one enforced lifetime boundary and
operational impact can be proven absent; source-only tests cannot justify
physical ACK or permission. Need rollout/rollback plan separately
authorized and reviewed, or isolated device/safe supervised window.
#956 unchanged draft/HOLD. No merge/deploy, worker activation, PROD change,
physical command, customer access change or active DB change.
