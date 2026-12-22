# X904 relay transport integration — isolated source-only / HOLD

Owner-approved parent PR #980 exact head
aa33c22684e4a50097d783f97e1ae72c72b95092, authenticated GitHub review
6460796367 by bizportal (343134351), 2026-12-22 20:29:57 WIB.
Connector and REST agree. Approval is for source review, not deployment.

## What is integrated

Three fixture processes on VPS (test client, simulated ALMANO relay,
simulated VMSC authority). Separate local and mediated authority endpoints
share the exact parent SQLite admission protocol and durable fence. Each
endpoint binds exclusively to ephemeral 127.0.0.1 inside a new network
namespace with loopback as its sole interface. The test and fixture child
guard reject other interface inventories. No actual ALMANO process, SSH
reverse forwarding, LAN address, SDK, X904 command, active DB or worker is
used. No actual device polling, customer access change, merge or deployment.

The local six source roles and VPS remote-mediated route have independent
generated Ed25519 keys. The relay forwards only an exact bounded canonical
JSON intent to one fixed fixture authority endpoint. Remote admission needs
a generated per-fixture hop token AND the original VPS signature. No
arbitrary destination, raw TCP tunnel, forwarded local role, extra fields,
physical command, or non-fixture mode accepted. Only synthetic completion
exists. A relay disconnect before completion marks ambiguous and latches HOLD;
authority restart retains the reservation/quarantine. No automatic retry.
The fixture token is passed privately in IPC and is not an actual transport
credential or proposed production authentication design; signed intent alone
does not authenticate a deployed relay. Actual transport requires separate
key custody, authenticated channel, operational source coordination, and
enforceable network containment.

## Evidence

New integration tests: 35/35 PASS at 20:32 WIB on VPS, Node 22.23.3,
loopback-only network namespace. Exact approved parent protocol downloaded
by SHA; temporary two new source files copied to disposable directory,
ephemeral SQLite only, fixture processes killed/closed and temp contents
removed. Test:
- All six local source roles and one remote-mediated route, serialized.
- Reject direct remote access, missing/wrong hop token, local route
  through relay, wrong signing key, stale request, command, dispatch flag,
  malformed/oversized/extra-field payload, path/method mismatch, token
  injection, and replay.
- Contention in both directions while reservation held.
- Simulated relay client disconnect, durable HOLD across authority restart,
  relay upstream unavailable, no physical dispatch.
First run found an integration-test correlation defect: delayed IPC
notification from a prior request could be consumed as the new reservation.
Fixed the harness to correlate reservation/finish events by unique request
ID and catch rejected outstanding promises. Full new integration suite then
passed. Prior 48/48 source protocol tests not repeated.
The installed Node release emits an experimental SQLite warning; fixture
use only, no production dependency change.

## Blocker and next steps

This is actual network exchange between isolated simulation processes, not
a deployed ALMANO relay retrofit or physical exclusivity. The running
reverse SSH route observed in #979/#980 remains untouched and may bypass
the proposed boundary. Actual relay consumer/dependency inventory and
two previously offline hosts not proved. No claim of actual customer scan,
hardware response or current runtime exclusive access. Actual exclusivity
remains HOLD until all routes are enforceably contained, reviewed source
integrated with the existing physical lifetime mutex, authenticated
transport provisioned, and impact-free migration independently validated.
A real rollout or physical test needs separate explicit authorization.
If this cannot be achieved without PROD changes or customer disruption,
hold actual acceptance. PR #956 remains DRAFT/HOLD.
