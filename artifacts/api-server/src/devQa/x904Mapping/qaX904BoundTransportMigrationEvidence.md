# Source-only VMSC bound transport and migration rehearsal
Owner review #988: exact head 85508ce4c878dadc8cd2f6f87556c829e18ad73f,
review 6461920223, bizportal owner id 343134351, APPROVED 2026-12-22T14:29:38Z,
verified connector and VPS GitHub REST. No consent to deploy or dispatch.

## New results (22 Dec 2026)
- VMSC actual Windows host, local random named pipe, ephemeral Ed25519 keys,
  sqlite fixture, existing method adapter and random Local mutex. Transport
  regression 46/46 PASS, PID 10368, exit 0, 4.79s. Five source-bound SDK routes
  accepted only as synthetic metadata, five replay denials, raw method denied.
  Config and observer signatures checked independently against expected synthetic
  endpoint/serial digests, whole signed binding correlated to signed request,
  exact scope, time window and signed response correlation; no real TCP listener,
  SDK, actual device command, actual physical ACK or dispatch.
- Initial run PID 13568: transport asserted final ledger count 6, observed 5.
  Initial run FAIL; no claim of initial pass. Added explicit verification of
  sixth response and sanitized denial diagnostics. Targeted transport rerun
  passed final state and count; initial cause was not conclusively established.
- Same initial PID 13568: migration/rollback PASS 56/56, exit 0. Five **inert**
  component roles, six interruption boundaries, actual scratch file swaps,
  AES-GCM encrypted synthetic backup in memory, reopen at each boundary,
  exact restore readback; tampered backup and unknown drift rejected.
  No actual source, config, task, or backup changed. No rerun of this PASS gate.
- Total NEW 102/102 final assertions; prior evidence retained.

## Remaining required operational gates
Prior passive evidence from #982 and #977 shows one matching configured VMSC
endpoint and historical DEV receipt serial match. They are distinct observations,
not an authoritative joint fresh binding. This fixture uses synthetic digests,
never actual endpoint/serial or live credentials. Real independently provisioned
signed registry/config and machine-observer binding remains HOLD.
Named pipe uses random fixture name and cryptographic authorization, not
production OS ACL/peer SID proof or network firewall enforcement. Real pipe
ACL, remote SMB rejection, service identity, key custody, complete client
inventory and cutover/rollback with actual protected backup remain HOLD.
Actual ALMANO relay and existing VMSC communication routes not modified.
Travelintrips and pchp offline remain HOLD. No customer continuity guarantee or
physical ACK, no device command, worker activation, PROD change, deployment,
merge, or CI rerun. PR #956 remains DRAFT/HOLD.
