# X904 ALMANO/VMSC exclusive authority — source-only HOLD

Reviewed parent PR #979 exact head 5807242a9c369e6a4e42426835a34057fc9a826e;
GitHub REST review 6460720484, Owner bizportal 343134351, APPROVED
2026-12-22 20:25:37 WIB; connector also confirms approval. No rollout
or physical execution approval is implied.

## Passive relay continuity

Desktop Commander read-only ALMANO task metadata observed 20:25:14 WIB:
relay Running, autosync Disabled, one SSH reverse process. Existing task
definitions hashed in memory; relay b2fd6353656dc207ec4eb8ed33efb9f10cd6964dc5d5df715aa76a4ee4c4d0f6;
autosync c18772190cb920849e561c79393d664e340f05b52fbaa1a3f4204aded76fa54c.
Each has one action and IgnoreNew scheduling; no raw task XML/args or
credential content exported. State was existing; no task started/stopped.
No new device reading, physical command or network probe. Prior #979
confirmed raw reverse forwarding to the same endpoint as VMSC; its
consumer inventory and business dependencies remain unproven, two
offline hosts remain unknown. An idle connection is not exclusivity.

## Candidate protocol

An eventual remote route must convey typed, authenticated intents only,
not raw device TCP or arbitrary SDK commands. ALMANO is a potential
transport, not a device-I/O authority or signing principal. The receiving
authority must verify origin with independent pinned keys; route, reviewed
head, unique intent, deadline, exact operation and dispatch scope bound
into the signature. All known local VMSC source routes and a remote
mediated route share one admission ledger at VMSC before the physical
lifetime boundary. Direct standalone group execution remains forbidden.
The prior source compiler (#976) is inert and not integrated at runtime.
No claim that these sources are deployed or that a SQLite ledger alone
prevents a raw network bypass.

The new executable fixture intentionally permits ONLY SYNTHETIC_NO_IO,
one-time signed intent, no external callback, no credential/SDK/network
transport, separate generated test keys per route. SQLite is disposable
and local to the fixture, with BEGIN IMMEDIATE, durable fence/reservation,
keyset pinning and replay uniqueness. A competing independent Node
process is rejected while one reservation is held. Reopen preserves the
active hold; a stale fence or signature cannot authorize completion; an
expired/ambiguous completion latches HOLD without a reset API. No
operational database used. The synthetic completion is not an ACK.
Actual admission is hard-denied. New tests 48/48 PASS.

## Actual boundary required before rollout

- Inventory ownership/dependencies of the existing raw reverse forwarding,
  direct LAN routes, every remaining host and SDK caller. No probing,
  disabling, rerouting, firewall, SSH, task or customer change in this PR.
- Design replacement of raw direct forwarding by a separately reviewed
  mediated intent transport (or demonstrate enforceable upstream access
  policy that makes bypass impossible). Pin transport identity and keys,
  prove endpoint isolation, bind request admission to the VMSC common
  physical mutex and durable quarantine for full child/SDK lifetime.
  The proposed protocol does not provision keys, implement SSH transport,
  or modify the existing PowerShell wrapper.
- Validate customer service continuity and recovery in isolated hardware
  or isolated environment; inventory scheduled and ad-hoc routes; preserve
  existing booking, payment, VIS custody and attendance contracts. A safe
  coordinated migration needs separate explicit operational permission.
  No production changes authorized; if replacing/containing the existing
  raw relay would change PROD or disturb customers, do not proceed.
- Prove current actual exclusivity, fresh receipt/group/registry and
  independent evidence after any separately authorized migration. Obtain
  separate physical consent for activation/suspend only after these gates.
  Exact booking/grant/action/serial/ACK/group readback required per flow.

Result: SOURCE_ONLY_PROTOCOL_PASS; actual global exclusivity remains
HOLD_RAW_RELAY_AND_UNVERIFIED_ROUTES. Customer access not physically
verified. No merge/deployment, physical instructions, worker activation,
device polling, active database connection, customer change or PROD change.
PR #956 remains draft/HOLD. Do not claim six-path physical acceptance.
