# Exact-source executor refactoring and claim/ACK compatibility — source-only

Owner #972 exact HEAD 61fef898c38dba6161059a747ae990ab9ae40d4e,
review 6459237883 verified. No live changes or physical approval.

VMSC group source SHA256 5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0,
126 lines. Exact hash and line anchors guard extraction. Source-only
mock refactor creates a scriptblock IN MEMORY from source slices; never
invokes original script. Replaces actual console input/exit, mutex, local
credential/connection config, attestor child, COM object and SDK connect
with typed X904MockOnlySdk, supplied mock proof, fixture clock and
fixture ownership guard. Real IO anchors must be absent and AST command
allowlist enforced. Preserves target/role/UID proof, roster count, group
read retry, ten unlock combination checks, set/readback and disconnect
logic. The QA extra no-op and enabled-state guards fail closed; no change
to legacy operational behavior is deployed. 16/16 VMSC fixture checks.
Initial fixture time conversion double-applied the local time offset and
correctly yielded GYM_CLOSED; fixed fixture clock to explicit UTC, not
operational schedule or source.

VMSC worker source SHA256 eb07e26803d75c40cc70ccfd542a32ce27702930dc3899f61ff140cdb0495d35,
93 lines. Exact source extraction of legacy ACK projection (last JSON
parse, success predicate, field range, group/user completion argument
construction). The SQL-shaped value is a string only; never run psql or
connect to DB. Mock coordinator admits claim only under fixture lock,
validates lease/command binding, rejects duplicate/expiry/wrong serial.
QA strict shape and transition checks prevent malformed legacy success.
Known pre-mutation fixture failure can produce mock failure completion;
ambiguous mutation, unknown/malformed response or rejected completion
holds with no retry. 23/23 VMSC fixture checks.

Combined same-process isolated Windows coordinator, mock claim, exact-source
mock body, legacy ACK projection: six case labels each 2→1→2, 12 simulated
transitions, 6/6 case tests PASS. Every group body used typed mock,
no real SDK, no real worker, no active DB or real command. QA lifecycle
still needs actual signed ACK, independent readback, scan and custody.
This tests refactor compatibility with **observed source projection**, not
an actual signed physical ACK.

## Disposable SQL contract: PASS
22 Dec 2026: PostgreSQL 17-alpine, network none, no ports/bind mounts,
tmpfs, dedicated database x904_refactor_fixture, destroyed on exit.
Four exact source blobs pinned to #956 HEAD 32d9f0174e288dcf7d01d454f1b5b31e846baf7e:
- x904_user_commands_stage.sql cab50298a5a1348bc50bea342df445833475df0e
- x904_manual_group_commands_stage.sql 1812df385d66577d03d8fd002b15ffc2760ea46f
- x904_user_commands_worker_functions_stage.sql 0767afa8e90602690907a10f748ac38ebcfc69bb
- x904_group_ack_stage.sql 6b534b292e36bd7b7bc603d1c996103c30d3c106

All four Git blob hashes verified. 48/48 SQL tests PASS, 12 synthetic
group transitions, zero device commands/operational writes. Three
additional privilege checks PASS: unprivileged claim denied, evidence
claim allowed, evidence direct INSERT denied. Legacy group SQL accepts
same-group success; wrong endpoint or wrong evidence can return true
while marking state failed. QA must require strict exact transition and
independent persisted completed/readBackConfirmed state, not SQL boolean
alone. These are compatibility findings, not physical ACK.
Disposable cleanup completed exit 0.

## Remaining before any actual dispatch
- The production-ready in-process group library and all wrapper changes
  remain unapplied; fixture extraction intentionally cannot access real
  transport. Integration with exact authorized local resolver and scoped
  actual signer/actual one-time lease still needs independent review.
- Retain the disposable SQL compatibility evidence; integrate strict QA
  pre-ACK checks and independent completion-state validation with the
  future production-ready source-only adapter. No direct operational DB test.
- Exhaustive caller inventory, shared lock discipline, nonblocking QA and
  customer impact assessment still required for live use. No production
  task, mutex or configuration may be changed under this prep approval.
- Separate explicit physical action consent required. If safety cannot
  be proved on existing device, HOLD. No deployment/merge or worker activation.
