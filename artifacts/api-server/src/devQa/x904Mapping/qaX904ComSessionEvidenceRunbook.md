# COM existing-session evidence candidate — source-only, HOLD
Job SC-X904-956-COM-EVIDENCE; 23 Dec 2026 WIB.
SOP_READ: ChatGPT; canonical CST Global Development SOP v1.2.0 @
19eba0f8fcfa042a14c1106becb1fcc557b1151a; Core AGENTS read; project
AGENTS.md absent at exact stacked base (404); project scope/runbook read:
artifacts/api-server/src/devQa/x904Mapping/qaX904DevIdentityObserverRunbook.md
blob 41a585255689c6b250b447b9c3cd54c7e2f38af0.
Base #993 exact 3337119b0f7e4df1a56755d2c9fd90dcd0c00d69, source-only,
not deployment, no changes to operational snapshot, gateway, tasks, services,
ACL, worker, customer/device, PROD or database. Preserve #993 approval.

## Evidence and design
PR #993 comment 7991145205: actual existing snapshot exact SHA256 pinned
in fixture; single COM variable Connect_Net, GetSerialNumber by ref,
Disconnect; 64-bit in-process COM registration present, no native peer
capture or signing. Existing gateway receipt only configured serial.
Source-only candidate validates signed synthetic SDK readback metadata and a
separate synthetic native OS socket witness. It requires the same source,
challenge, invocation ID, PID+process-start, bounded time, a unique new
established process-owned TCP socket, serial-read method/result, expected
serial digest, expected peer digest, native creation time and no reused
socket ID. Captures before connect and after serial, before disconnect.
Neither signer represents the machine itself; fixture uses ephemeral keys.
The intentional live admission function always fails closed. Fixture
ledger consumes one challenge in memory only; durable replay protection
and actual signer custody are not installed by this candidate. The
correlation criteria are conservative: a valid but ambiguous session
must HOLD. OS socket tuple alone is not proof of the COM object, and the
actual binding requires independent provenance that the existing SDK
method's session owns that socket; no caller assertions may substitute.

## Verification
Isolated local Node v24.24.0: node --test qaX904ComSessionEvidence.test.cjs
33/33 NEW PASS (no prior suites repeated). Source SHA256
481fba89a9d3674b74579f3c29f61e3bd88e08d88c310ca68a9f6b41edc13d04;
test SHA256 54ec839d3bb123a3985f6d7b74a43cebce88d986f07e7b31f144642655de6fb3.
No SDK or network calls, no actual signing, no live receipt, no raw
customer/credential data, no production changes. No machine-native
signature claimed; actualBinding HOLD even on a valid fixture.

## Deployment HOLD and rollback
Do not run or replace the existing snapshot, which writes its operational
pending file. A real capture implementation would need a separately
approved isolated DEV boundary, independently authenticated session/OS
provenance and capture/receiver signers, persistent replay ledger, native
OS capability and process identity verification without additional device
connections/commands, protected backup and rollback, and verified no PROD
or customer path effect. Do not start installed observer merely to replay
old metadata. A hardware signature requirement cannot be replaced by an
observer signature without an explicit reviewed security contract; if
unavailable retain HOLD. No offline hosts changed; Travelintrips/pchp and
global exclusivity HOLD. No physical ACK or #956 release readiness claim.
