# PR #989 continuation — actual custody evidence and fail-closed gate
Owner review 6462116666, exact 4f0eda840b8af392a8a6c84648a205b61c328d4a,
verified GitHub connector and REST, bizportal 343134351. No deployment consent.

## Actual metadata 22 Dec 2026
VMSC PID 12856 exit 0: all three config fields present, valid configured endpoint
and expected serial; endpoint not disclosed. VPS PID 2428002: prior receipt
serial matches, accepted after 283.4 s, but age at evaluation 5159.9 s and receipt
has no endpoint field. Signed-body digest present in receiver artifact; this is
readback of receiver acceptance, not independent reproduction of signature
verification. Relay latest HOLD_STALE, zero device reads, commands or booking
writes. Existing historical receipt PASS retained; joint fresh binding HOLD.
Both configured/observed serial match, but endpoint has no independent signed
machine observation. No new physical poll. Do not infer current connection.
VMSC actual five scheduled-task identities: four SYSTEM, observer VMSC_ADMIN.
Existing worker observed Running, neither activated nor stopped. Gateway/root
ACL outside allowed-list WRITE ACE counts 2 and 1; not an effective-access test.
Observer key metadata and backup custody have no outside allowed-list read/write
ACEs; inherited file ACL acceptable beneath protected directory. No ACL changes.
No operational exclusive pipe service or dedicated service SID verified.

## New tests
- VMSC PID 10636: 9/9 local Windows named-pipe DACL fixture, actual ACL readback,
  local peer SID, network deny ACE and mutation rejection. No remote SMB attempt;
  not proof that existing Node transport enforces this DACL. Actual service HOLD.
- VMSC retained backup #976: read back exact ciphertext SHA256 and DPAPI plaintext,
  11/11 current source hashes, 11/11 source ACL metadata, 5/5 task XML hashes.
  Previous 42 assertion rollback retained, not repeated. Scope source/task only.
- ALMANO PID 11096 exit 0: newly retained encrypted source/task-only backup 38/38.
  Directory protected current user + SYSTEM, DPAPI CurrentUser, encrypted readback,
  4 source + 2 task inert .bin restores, XML/ACL metadata, original hashes unchanged,
  tamper rejection, rehearsal deleted. No operational rollback executed. Retained
  archive is not credential/config/DB/OS backup; DPAPI account recovery not proven.
- Local evidence gate 27/27 PASS, negative claims rejected; returns HOLD on actual
  binding, operational ACL, service identity, deployment and global exclusivity.
  Total NEW 74/74. No CI rerun.

## Required next gate
Prepare signed collector/receiver schema for endpoint attestation (source-only);
review ACL remediation and dedicated service identity, local-only remote rejection,
and integration with Node adapter before any cutover. Never deploy or change ACL
without separate authorization. Two offline devices Travelintrips/pchp remain
HOLD. Do not activate worker or send physical command, touch PROD or merge.
PR #956 remains draft/HOLD. No physical ACK claim.
