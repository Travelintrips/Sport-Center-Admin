# X904 source-only VMSC method gate and ALMANO reconciliation

Parent #987: a90e014b1dc26f9f482529aadc1311426e25387f.
Owner APPROVED review 6461809357 (bizportal, 2026-12-22T14:23:10Z).
No approval of real SDK dispatch or deployment follows from this review.

## New isolated results — 22 Dec 2026
- ALMANO actual host, read-only source compiler: 34 assertions PASS (PID 13304).
- Original three source hashes before/after identical:
  - runner a5c4b20ca327b4cc632de393406f98a598d29226c06ec33e2e75ea575bd89d46
  - sync 65a7171d48b3c5a3e28cc46aa8cb025a788d68a866f77840bd05c5c3dfe0a152
  - autosync 151c8a1fbc8d701e4e1c492072b05a2ca17939a28daff4f5770fa17639d2196b
- In-memory inert runner candidate digest 7019d19dd531a1af729817abb4316fc8f6e8c84916d2ae6b71c71a3cdea3f0a5; autosync 0ace221ae99d223fbc8c2e4263e6a05ed2ccc0cec9a47d1050ad912d2e04ec39; local diagnostic descriptor 0f286e5aa6974d6837a2c75c4739ed237faba5517f7bcbd811e863fedef7cce9.
- Runner proposal requires independent reviewed endpoint and serial (unbound deliberately); autosync proposal reduces window from 24h to 1h with zero inclusive and upper exclusive. Sync diagnostic label preserved because consumers are not proven. No real candidate written or executed.
- VMSC actual Windows host: isolated Node / disposable SQLite / fresh random Local fixture mutex, PID 3952, exit 0, 61 assertions PASS in 4.16s. Five SDK source-bound synthetic routes; three require short-lived signed quarantine registration. Only GET_SYNTHETIC_METADATA with empty args allowed. Independent Ed25519 source, method, registry and route keys; raw/unknown/extra commands denied; correlation/signature/replay checked; separate process holding mutex yields persistent HOLD after reopening ledger. No arbitrary invocation callback or SDK transport.
- Combined new 95 assertions. No CI rerun, no actual commands, no worker activation, no deployment or PROD changes.

## HOLD
Travelintrips and pchp offline remain uninventoried. Actual global exclusivity remains false: no change to existing ALMANO or VMSC operational paths. Real transport, host/auth identity boundary, independent expected endpoint/serial provisioning, complete diagnostic-consumer inventory, cutover/recovery review and physical consent remain separate gates. This is not a real or signed device ACK and proves no physical booking lifecycle. Existing PR #956 draft/HOLD is unchanged. Never run the actual source compiler on unrelated hosts or execute its in-memory candidates.
