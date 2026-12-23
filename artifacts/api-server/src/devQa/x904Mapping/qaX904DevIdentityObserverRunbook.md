# DEV isolated Windows identity observer — installation evidence
Approved PR #992 exact 4aaddb34632d9adf686e024537b857fa60543371:
GitHub review 6475868874 by bizportal, owner ID 343134351,
APPROVED 2026-12-23T08:36:53Z. Owner subsequently explicitly authorized
DEV-only isolated service and read-only verification, no mutation/worker/PROD,
and explicitly confirmed willingness to approve VMSC Administrator UAC.

## Scope
New service only SC-X904-DEV-Identity-Observer, demand/manual start,
virtual service account NT SERVICE\SC-X904-DEV-Identity-Observer. One metadata
read at SCM start, no timer, no device/SDK/socket access, no worker, command,
database or production write. Dedicated new ProgramData root, protected role
directories, ADMIN/SYSTEM full, operator read, dedicated service SID read on
source/input and modify on state only. One status file, no overwrite.
Installer rejects existing same-name service/root and rolls back own newly
created service/root on failure. No changes to existing ACLs or services.
Service verifies live Windows token SID, denied write to input metadata,
output hash, actual SCM PID/identity and manual start. Actual service status
intentionally HOLD_ACTUAL_BINDING until independent machine proof exists.
C# compiler and installer PowerShell AST passed on actual VMSC PID 7916;
source and script hashes staged and verified. No executable run at preflight.
UAC launch PID 2136; approval not assumed. No repeat launch while pending.

## Read-only machine evidence
23 Dec 2026, VMSC PID 9712: existing snapshot approximately 177 seconds old,
112 rows, pinned hash of read-only snapshot script matches. PID 6732:
script existing Connect_Net at line 17 and GetSerialNumber/expected-serial
guard line 19 occur before file output line 39; no mutator indicator.
Snapshot itself has no machine serial or endpoint field, so this is
source-provenance corroboration, not signed same-session machine proof.
Receiver existing receipt digest
4c34cb3563c624a4da5811884b2c800e27be3663a29f88374fd2b3e8c34d27ee
matches serial, historical receipt acceptance age 282.3s; no endpoint field.
Do not conflate configuration serial, source guard or a copied file with
actual fresh machine endpoint binding. No new device poll or connection:
unmediated ALMANO route and two offline hosts remain HOLD; exclusive customer
continuity not proven. No device commands, worker or PROD change. Prior tests
retained without rerun. Actual physical ACK remains HOLD; PR #956 stays draft.
