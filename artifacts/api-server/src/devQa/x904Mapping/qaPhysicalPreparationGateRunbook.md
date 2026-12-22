# X904 actual resolver / physical-preparation consent gate — HOLD

Owner review #974 HEAD 52c8573821b9b85ae11dd0fc6a16a7e71a7b5272
exact APPROVED review 6459917405, human bizportal ID 343134351,
12:33:10 UTC 22 Dec 2026, verified by connector and authenticated REST.
Not physical action consent.

## Actual evidence at evaluation
VMSC existing snapshot observed 12:31:54.958 UTC, observer signed
12:34:34.140 UTC, 112 complete/unique, G1=26 G2=86 other=0;
two QA labels each one role0 enabled G2. No additional device read.
Registry aggregate READ ONLY repeatable read with row_security off
(fail-on-filter) on previously explicitly authorized registry scope;
observed 12:31:56.445823 UTC, whole roster canonical digest equal,
zero collision counts for both. Encrypted binding only, no raw IDs
retained in source. Existing registry witness signed 12:34:54.098
UTC with distinct root. Verified actual pair digest identical to
permanent approved registration #961. Registry witness is connector-
mediated, not direct DB-authenticated signing.
CST-DEV enrollment read-only 12:35:14.131374 UTC: exactly one
enrollment, binding exact, roles dormant 4, active memberships 0,
evidence and booking_case rows 0. Actual fresh runtime resolver
evaluation 12:35:27.333 UTC: six flow bindings PASS; no raw identity
refs output by resolver, no physical permission. DEV and PROD unchanged.
Proof stored as signed public metadata + opaque reference only;
the evidence has expired for actual action. New historical validator
uses recorded evaluation time only in explicitly historical mode;
fresh mode checks actual current time, not recorded time.

## Actual caller inventory 12:35:50 UTC
Six exact source hashes match #972 plan, 0 AST errors. Local scheduled
tasks 5: receipt relay, gateway, PROD sync, user-command worker and
heartbeat. No matching Windows service. Worker observed Running;
untouched. Three entrypoints lack primary mutex reference: gateway,
heartbeat and user-command worker. Three have references, which do
not prove ownership for the full device I/O lifetime. Receipt relay
was already established as no new device reads, commands or DB writes.
No operational mutex acquired, no device polling, no changes.
Cross-host and ad-hoc caller completeness not established. Do not mark
global exclusivity PASS, stop all real action until independently
verified safe. Source-only coordination tests #972 retained.

## New source-only gate
Historical/actual proof validation of distinct QA slots with stable
pair and binding to exact #974 review + witness, six planned cases;
no dispatcher. New fixture consent requires separate decision per
case/action, unique consent/command/lease, independent fixture owner,
executor and observer signatures, fresh signed baseline exact target
group and non-target digest, no operational pool, explicit fixture
scope, no dispatch authority. SQLite durable exclusive reservation
binds exact signed consent + baseline digests, rejects replay and
suspend before same-case activation. Independent fixture ACK and
readback validate precise transition, persisted completed state,
digest correlation, freshness, complete unique roster and unchanged
non-target evidence. Wrong result/ambiguous outcome retains HOLD.
Fixture-only and historical evidence cannot authorize device work.
No actual consent root, executable lease issuer, device SDK, customer
booking or actual signed physical ACK. Preparation fixture 25/25 local and 25/25 VPS PASS. VPS used pinned parent dependencies, dedicated temporary directory, isolated network namespace with Node-verified loopback only; cleanup exit 0. Initial namespace check using sysfs interface listing exited before tests; corrected to Node networkInterfaces, not a gate or operational change. DEV main and observer remained active.
Current physical gates HOLD: all real callers need full verified
lifetime coordination and complete inventory, plus independent
authorization, actual identity resolver within the trusted executor,
one-time physical lease, actual SDK evidence and readback (and
scan/custody). Shared-device operational changes NOT authorized.
If safety cannot be verified without disrupting customers, use
isolated QA device or a separately authorized safe supervised window.
All actual six lifecycle physical ACKs remain pending; #956 DRAFT/HOLD.
