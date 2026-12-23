# COM metadata hook — actual Windows compile, source-only candidate
Job SC-X904-956-COM-EVIDENCE; 23 Dec 2026. Owner explicitly authorized
preparation and application of a metadata-only hook on VMSC existing
snapshot **after** backup, tests and rollback pass, no customer function,
device command/connection addition, worker, app/DB PROD modification.
Sensitive exact-HEAD human review and actual isolated boundary gates remain.
SOP_READ v1.2.0 @ 19eba0f8fcfa042a14c1106becb1fcc557b1151a, project runbook
blob 41a585255689c6b250b447b9c3cd54c7e2f38af0; base candidate #998
cc338ebb966cda2fe6629b60820be508f2aa46d4. Keep #993 approval unchanged.

## New implementation
A small Windows x64 C# helper uses local IP Helper GetExtendedTcpTable
(IPv4, owner-module rows) to get only own established native TCP
metadata. No SDK import, connect, polling or physical command. Before
existing Connect_Net and after existing GetSerialNumber guard, capture
native creation time, process identity, and unique process-owned TCP
socket; reject preexisting/ambiguous/missing socket, wrong peer/serial,
time or process mismatch. Return digest-only evidence, no raw IP,
serial, UID or customer record. The proof is explicitly **unsigned
SDK readback with native OS witness**. It is NOT a hardware signature,
nor independent authenticated actual binding. Existing #998 fixture
gate stays HOLD for actual admission. No new signer or credential.
Candidate inserts fail-open metadata blocks, leaves all existing SDK
calls/arguments untouched, writes only to dedicated DEV input event
directory after original disconnect and mutex cleanup, bounded 64 events,
create-new and no overwrite. No network publish. Capture failure does
not change original business exit/result. Candidate compiler never
executes candidate/source, never writes original source, and reverses
generated patch exactly. DLL hash pinned; deployment must pin actual
approved artifact bytes independently.

## New actual preflight and test evidence
VMSC PID 7836: pinned snapshot source SHA256
44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b,
scheduled access snapshot runs as SYSTEM/Highest, current DC Admin.
PID 5824: C# compiled on actual Windows Framework64 compiler;
19/19 synthetic correlation checks PASS; native local TCP table read
PASS, current PID matched, zero own sockets at observation, no extra
device connections or commands. Helper source SHA256
96dde80f568d2def43c28bd01ae3bb5202b7f9fe94eb5804fbfe53d9388db573.
PID 2576: patch compiler AST PASS, exact original source pin, inert
candidate hash 6c549a8e13fe84132c9e7dff2e8153362e2a301775f101cd96c2a3fd7debb5b0
for test binary digest 14ccf1a7ad73594929939b316edaea9afcf9b20e470dbd201acb1ed65e62b94f;
all seven original SDK method/argument sequences identical, inverse patch
and scratch byte rollback exact, original operational file unchanged,
temporary cleanup complete. Test binary deleted, no deployment. Existing
33/33 fixture retained without rerun. Actual Windows native table smoke
has no live X904/session proof; no actual successful peer capture claimed.
A later build may yield a different binary hash: redo only affected
artifact pin and candidate review, never reuse a mismatched hash.

## Remaining deployment gates
Require exact HEAD human review (sensitive operational source), confirm
same-task ownership/no concurrent maintenance, source and helper hashes,
protected SYSTEM-owned output directory, parent/file ACL and no reparse
points on every path, no unexpected existing files, disk/CPU/time budget,
atomic swap in disposable same-volume copy and exact ACL/bytes rollback,
real protected backup and restore plan, no overlapping existing task,
nonblocking coordination with existing mutex and safe schedule window.
Preflight must fail closed; do not pause scheduled tasks, alter ACL of
operational source, change gateway config, or execute snapshot manually.
Any operational activation is restricted to reviewed metadata-only patch
and allowed DEV evidence path; no change to original SDK call sequence,
customer state, publishing, worker, booking, app/DB PROD. Follow existing
scheduled cycle only; independently verify observation and original
business task outcomes, rollback on regression according to authorized
procedure. Unsigned metadata does not satisfy signature requirement:
actual signature/independent provenance and durable replay-safe receiver
are separate gates; never substitute observer signer for hardware signer
without reviewed policy. Global exclusivity and both offline hosts HOLD,
six physical ACKs remain HOLD, PR #956 draft.

## Backup and atomic rollback preflight (actual VMSC, no operational swap)
PID 6040 created protected backup under existing isolated DEV audit root,
pinned original bytes. File.Replace disposable same-volume test failed
exact DACL gate, so that method is rejected. PID 5152 independent readback:
backup and operational source both SHA256 44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b;
File.Replace content and normalized effective ACEs match but DACL SDDL
changed. PID 2580 tested native MoveFileEx REPLACE_EXISTING|WRITE_THROUGH
on same-volume disposable files only, matching candidate and rollback
DACL before operation; result PASS, exact DACL preserved and exact
byte rollback. Both paths left operational source untouched. Actual
activation still requires matching destination candidate/rollback ACL,
ownership and no reparse point, safe mutex window, approved artifact pin
and reviewed activation procedure. No automatic activation from this PR.
