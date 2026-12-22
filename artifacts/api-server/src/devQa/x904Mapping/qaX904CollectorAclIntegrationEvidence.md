# X904 collector/receiver and VMSC ACL identity — source-only closure
Owner #991 exact afb89bf261c99b7eefbbda403e2f5b79951f24be, review
6462568760, bizportal owner ID 343134351, APPROVED 2026-12-22T15:04:09Z.
Verified GitHub connector and REST. No merge/deployment/physical consent.

## Current source evidence, actual VMSC
22 Dec 2026, read-only PID 13212 and 7540/11172.
Installed node-zklib 1.3.0 wrapper SHA256
e73a467fb27c2b2c0b58ef9f4991e3a2df82c0266ce8bea6ee0bcb7f2d5dd854;
TCP module 09b4a7a275a9f69ef0f1c4fc766ac04a3810ef921cd2d8be7c3a9c9eeea700ce.
TCP wrapper holds zklibTcp.socket (native net.Socket); distinct UDP fallback.
Gateway existing createSocket line 41, authenticated boolean line 45, same
wrapper disconnect line 57. Current serial comes from X904_DEVICE_SERIAL
(line 19), no getSerialNumber/getDeviceSerial method invocation in gateway.
A successful protocol connect and a configured serial are NOT independent
machine serial evidence. No device poll, SDK import, or physical command.

## New isolated verification
- Collector/receiver local DEV loopback fixture 22/22. On actual Windows VMSC,
  first PID 1932 failed because client connect event preceded server accept;
  fixed by explicitly awaiting both events. Targeted rerun PID 1732,
  COLLECTOR_EXIT=0, 22/22 PASS. Socket native remote/local endpoint, separate
  simulator-machine signer, signed exact session/challenge/serial proof,
  collector signature and prior durable receiver ledger. Rejects mock socket,
  UDP, wrong socket/serial, stale/forged proof, config/observer-only proof,
  closed socket and replay. No collector-initiated connection, real device,
  real machine serial, or physical ACK. Fixture harness opens local loopback
  only; no actual network device endpoint.
- ACL migration first attempt same PID 1732: Set-Acl attempted a privilege
  operation and failed SeSecurityPrivilege. No elevation requested. Replaced
  with explicit .NET DACL-only updates to protected synthetic scratch files.
  Targeted rerun PID 1792, 37/37 PASS: three roles (source read+execute, signer
  read, state modify), deterministic fixture virtual service SID, four
  interrupted boundaries incl zero, exact original DACL readback, unknown ACL
  and content drift fail closed, temporary cleanup. Owner/SACL not changed by
  file DACL migration. No installed actual service, no actual service token
  access test, no operational ACL write.
- Actual pinned source compiler PID 5492 exit 0: 31/31 PASS; hashes of gateway,
  wrapper, TCP, collector and sender unchanged. Candidate compiled in memory
  only, digest 43ce7d5d15c104325f965b4711bd5348326ce18c192d1e952ec45ccf490eb3c9.
  Inert throw first, existing socket metadata hook after auth indicator, no
  new SDK calls, no publish; status HOLD_MACHINE_SERIAL_UNOBSERVED or
  HOLD_PEER_UNAVAILABLE. Actual source untouched.
- Total NEW 90/90 final assertions on VMSC. Prior source backup, ACL native
  pipe, method adapter and CI PASS retained, not repeated.

## Operational decision / no-go
The source-only collector/receiver and role DACL migration candidates are
ready for review; actual endpoint/serial binding, dedicated Windows service
token and operational ACL cutover cannot PASS under current no deployment /
no physical command / no operational configuration change consent.
Actual collector must receive independently verified machine serial provenance
from same existing authenticated session — no substituting env or fixture
signature. If existing protocol cannot provide such evidence, require separate
approval for a safe verified nonmutating identity probe or isolated device;
do not execute here. Actual service install/token, ACL effective rights,
downtime assessment, complete consumer inventory, remote enforcement and
protected rollback review require explicit authorization before any changes.
Travelintrips and pchp offline HOLD; no production, database, worker,
deployment, merge, device command, or physical ACK claims. #956 draft/HOLD.
