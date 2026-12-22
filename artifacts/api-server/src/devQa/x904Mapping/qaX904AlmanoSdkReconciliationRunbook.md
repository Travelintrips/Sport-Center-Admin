# ALMANO seven-source reconciliation and five SDK routes — source-only HOLD

Owner-approved parent #984 exact HEAD a4afdee404c950229c2f58608e9ce6ba396704b7,
review 6461183257, 2026-12-22 20:49:58 WIB; already independently verified.
Owner specifically retains HOLD for two offline hosts and prohibits
deployment, physical instructions, worker activation, customer impact
and PROD changes.

## Source comparison

Actual ALMANO files read only in scoped probe/tunnel directory; exact
parent repository scripts read by SHA through GitHub. Audit runs locally
on each host (no raw source, credential, endpoint or salted line tokens
stored in witness). Uses UTF-8, removes BOM, normalizes line endings,
trailing horizontal whitespace and trailing blank lines, then compares
salted HMAC line tokens via LCS. Categories are heuristic line indicators,
not a semantic equivalence proof or a proof of physical SDK behavior.

All seven exact byte hashes differ. Four are identical after the stated
normalization:
- x904-almano-prod-snapshot.mjs
- x904-almano-runner.ps1 (DEV)
- x904-almano-snapshot.mjs (DEV)
- x904-almano-sync.mjs (DEV)

Three have non-format textual differences under that normalization:
- PROD runner: 36 common lines, 12 local-only and 16 repo-only lines.
  Changed indicators include authentication/configuration, endpoint,
  ingest and control. Preserve installed and repository variants.
- PROD sync: 91/92 common; one line per side with ingest indicator.
  Preserve both versions pending exact semantic review.
- PROD autosync: 101/102 common; one line per side, other indicator.
  Preserve both versions; no assumption of behavioral equivalence.

The comparison reconciles identities and classifies differences; it does
not change files or decide which non-identical logic is authoritative.
Do not overwrite any deployed PROD-related source under this authorization.

## Five SDK-indicator paths

Exact SHA pins recovered on ALMANO: two named DEV/PROD sync sources and
three unregistered SDK-indicator sources. All five have no static mutex
indicator. None executed. Each is assigned a synthetic source slot; no
actual authorization, including for the named sources. The three unknown
sources remain unregistered for real execution.

New fixture binds source slot + exact digest + original remote-mediated
intent UUID + approved parent and scope with independent generated
Ed25519 keys. The exact parent durable relay ledger serializes all five
synthetic requests. Windows bridge uses only a random Local fixture mutex
and a no-I/O marker, never loads SDK source, never contacts the device.
It verifies mock correlation and shared lock; source proof and ledger
admission are checked by the harness (not an actual authenticated IPC
implementation). This is not a deployed ALMANO-to-VMSC transport or
operational global mutex. Actual admission always HOLD.

62/62 new integration assertions PASS on real ALMANO Windows Node 24.21.0,
20:08 WIB, exit zero. Verified seven actual source byte hashes and five
SDK digests before and after, all unchanged. Five synthetic slots tested,
wrong source digest, unregistered slot, actual mode or command, dispatch,
intent mismatch, wrong source signing key, replay, competing requests,
forged completion capability; independent process holding same random
Local mutex blocks a source before mock body; persistent HOLD survives
ledger reopen. Test data and temporary source directory removed.
Prior 262/262 retained, no rerun. No physical commands, web/DB/SDK calls
from fixture, worker or configuration modifications.

## No actual release

Actual route reconciliation and mediation are still HOLD until three
textually differing sources have exact semantic review and owner-approved
disposition, all actual SDK routes and raw SSH relay are enforceably
contained by one authorized device authority, all actual consumers and
two offline devices are independently inventoried/retired, and customer
continuity is proved. Two offline devices remain HOLD by explicit Owner
decision. No deployment, actual mutex acquired, physical command, worker
activation, PROD or customer change. #956 DRAFT/HOLD, physical booking
acceptance/ACK not proven. Do not present synthetic PASS as actual exclusivity.
