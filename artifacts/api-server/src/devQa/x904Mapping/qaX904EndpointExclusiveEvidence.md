# X904 endpoint attestation and exclusive VMSC native boundary (source-only)
Owner reviewed PR #990 exact 755aa23e0323413bb9b95cca79dc802814e587c1,
review 6462336064, bizportal 343134351, APPROVED 2026-12-22T14:51:16Z.
Verified connector and GitHub REST on existing VPS. No deployment consent.

## Passive current source evidence
VMSC PID 2804, exit 0, 22 Dec 2026. Exact SHA256:
- gateway.js 3d475cf8f0e2e44b8b6e12ed80325724f5361214bfad6124b6497b285e2b5665
- collect-observation.ps1 567bae6d06cf39b841b15f176fe9d62063d23d70da8a0c260dd30a2cc577c7ef
- sender.cjs b4b3db5001050413698c9fcea4d77fb8d6028a27ac4558b2663fe892f45d6018
Static pattern audit: gateway configured endpoint indicator true; all three lack
remoteAddress/RemoteEndPoint/RemoteAddress and explicit endpoint-log indicators.
Collector and sender source-log digest and serial indicators present, sender
signature indicator present. Static indicators are not exhaustive semantic proof.
Observer last-run HOLD_STALE at 2026-12-22T14:49:54.1826766Z, zero new device
reads/commands/booking writes, no polling. Endpoint attestation cannot be derived
from serial + configured IP + attendance receipt; no such physical claim.

## New isolated tests on actual Windows VMSC
- PID 11052: endpoint schema, independent config/observer/receiver Ed25519 keys,
  expected synthetic endpoint/serial digest, challenge and durable session/log
  replay ledger, strict freshness and signed response correlation: 36/36 PASS.
  Provenance explicitly requires simulated authenticated existing socket; config
  alone and attendance alone denied. Fixture statements are not live observation.
- Same PID: native CreateNamedPipe with PIPE_REJECT_REMOTE_CLIENTS,
  FILE_FLAG_FIRST_PIPE_INSTANCE, explicit local DACL and actual kernel readback,
  exact peer SID before body, wrong synthetic service SID denied: 23/23 PASS.
  No actual remote connection attempt, no installed service identity.
- Integrated PID 9372 initially FAIL (first request HOLD_DENIED). Fixture sampled
  issue time before receiver challenge; reversed ordering and added sanitized
  denial diagnostics. Initial denial category was not logged, so cause cannot be
  conclusively established. Targeted integration rerun PID 13560 exit 0 8.46s:
  18/18 PASS. Native pipe exact local peer check -> signed outer envelope ->
  endpoint evidence verification and durable challenge consume -> previously
  reviewed exclusive VMSC method adapter, using random Local fixture mutex.
  One named and one unknown/quarantined SDK route synthetic only; replay,
  executeCmd, config-only observation, wrong peer and wrong signer denied.
  No actual SDK, command, socket to device, booking DB, or physical ACK.
- Total NEW 77/77 final assertions on VMSC. No repeat of prior PASS CI/backup.

## Operational HOLD
Actual collector/receiver not changed. Production-quality attestation needs
trusted actual peer endpoint provenance from existing authenticated session;
independent configured endpoint authority, receiver signature/nonce custody,
fresh machine observation; explicit design and review before rollout.
Native pipe fixture not a production service. Actual dedicated service SID,
protected operational ACL, real remote SMB rejection test, service key custody,
consumer inventory and supported cutover/rollback remain HOLD. Prior #990
gateway-root/config unexpected write ACE counts 2/1 retained. Prior retained
VMSC and ALMANO source-only backup evidence retained, scope not full OS/DB.
Travelintrips and pchp offline remain HOLD. No deployment, device commands,
worker activation, PROD change, merge or physical consent. PR #956 remains HOLD.
