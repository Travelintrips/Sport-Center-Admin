# X904 executor library + lease + signer preparation — source-only HOLD

22 December 2026; Owner #973 HEAD 570a3c33104ab0aa599e4d18f9525cc64aa8d239
approved by bizportal (human ID 343134351), review 6459483568, 12:06:18 UTC.
No approval for a physical command.

Actual signer readiness: the existing VMSC DPAPI CurrentUser-sealed Ed25519
root was opened only in process memory for a challenge in
SC-X904-QA-INTEGRATION-READINESS-V3 (not the actual ACK domain).
Public proof in qaIntegrationSignerWitness.json, observed 12:07:13 UTC.
Pinned fingerprint matches #966, protected ACL and exact group source hash
verified. Independent signature and freshness check at 12:10:28 UTC passed.
No actual ACK was signed. The historical proof can validate fixture
reproducibility, not future freshness. The actual private key is not included,
exported, logged, or used in fixture execution.

New fixture bridge uses exact audited source extraction from #973, typed mock
SDK and a random Local fixture mutex, not operational mutex, COM, gateway,
worker or DB. The Node adapter validates a signed fixture lease against the
durable #967 SQLite ledger and binds its case digest to exact #973 review
and witness digest. Before mock call checks time and after mock call
rechecks expiry and response: exact ID/lease/source/transition/UID/count/
enable/group, legacy projection and mock completed status. Only then signs
with an ephemeral fixture ACK key. A distinct ephemeral observation key
signs mock state (not independent physical readback). Ledger validates
both envelopes and reads back completion before returning success.
Malformed results, expiry or uncertain execution retain the active reservation
and block new reservations after reopening. No retry. Direct physical
execution does not exist in the bridge. Node mock and Windows typed mock
are distinct tests; group state is synthetic and seeded from requested
before group, not a live state lookup. Fixture legacy completion is simulated,
not an actual DB ACK. Exact SQL contract remains the prior #973 evidence.
No actual lease with dispatch authority or physical transport is created.

Local and VMSC exact-source integration tests: 20/20 PASS each; six flow labels, 12 mock transitions each. VMSC exit 0, fixture removed, exact group and worker source hashes unchanged, scheduled worker observed Running (not touched).
The new code does not replace or modify an existing executable.
Remaining before deployment: actual local identity resolver, verified
global caller coordination (unapplied), authenticated physical action scope
and consent, signed actual exclusive lease, real SDK response provenance,
independent group/attendance/custody readback, strict persisted ACK result.
Actual signer must only sign genuine device evidence under that reviewed
boundary. No physical action until separately authorized and safe;
if coexistence cannot be guaranteed use isolated hardware. PR #956 HOLD.
