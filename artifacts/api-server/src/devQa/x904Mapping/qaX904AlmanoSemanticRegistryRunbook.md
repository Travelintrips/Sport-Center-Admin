# ALMANO semantic difference review and three unknown SDK quarantine fixtures

Parent PR #985 exact HEAD da5085476cf3ecaa1d2ef416081e6ba79cd122e3,
Owner bizportal human review 6461588731 APPROVED 2026-12-22 21:11:40 WIB;
connector and authenticated REST confirm. Scope source-only. Both offline
hosts remain HOLD by Owner instruction.

## Static source semantics

Three divergent local and repository source SHA pins were verified again
without running source. Changed line indices come from the prior exact
LCS comparison. Static projection masks strings, endpoints, credential
values, identities and raw source. It captures only safe variable names,
operator/guard categories, numerical freshness thresholds, and diagnostic
label categories. This is a source review projection, not execution of
any source expression or proof of external consumer compatibility.

- PROD runner: installed source checks target PROD; exact parent repo
  additionally compares endpoint and serial with pinned expected values.
  Variable naming differs in sender/key file roles. The stricter candidate
  is safer; do not replace installed runner or print either configuration.
  Synthetic test demonstrates target/endpoint/serial mismatch behavior.
  Owner review of actual guard values and continuity still necessary.
- PROD sync: changed line 77 assigns stage, both literals are simple
  INGEST category markers. Seven assignments, one diagnostic error
  reference, no direct stage control predicate identified by scoped
  static lexical scan. This is a diagnostic label difference; not
  proof that downstream log consumers treat labels equivalently. Preserve.
- PROD autosync: exact common age assignment references TotalHours,
  predicate installed 0 <= age < 24, repository 0 <= age < 1. Actual
  semantic policy difference. Candidate stricter age window exercised
  with synthetic boundary values (negative, zero, fractional, one,
  24, invalid), never change actual task, schedule or freshness setting.
  No actual configuration value is printed other than nonsecret time
  thresholds; no actual ingest or backfill performed.

## Unknown SDKs

Read-only scan on ALMANO verified three SHA256 pins. All .mjs sources
passed Node --check (parse only). All three have createSocket, disconnect,
executeCmd indicators, try/finally and data-output indicators. One also
has getUsers/getAttendances indicators. No explicit common mutator
indicator was found; this does NOT prove read-only because low-level
executeCmd command semantics and dynamic calls are not established.
No raw method arguments, numeric command IDs, roster data, names or
source text printed. Actual classification LOW_LEVEL_COMMAND_UNVERIFIED.
Actual registration, execution and physical dispatch remain denied.

The new registry fixture independently signs a source-id/hash/review,
classification, synthetic metadata-only intent and bounded validity.
It refuses unknown, modified, expired and falsely asserted read-only
registrations and duplicate admission. The existing digest-bound source
gate and durable relay reservation share a Windows random Local fixture
mutex; three simulated unknown sources register in memory only,
execute synthetic no-I/O markers, and raw SDK operations are rejected
before admission. No operational registry connection, SDK import,
network transport or actual IPC. Test includes replay, cross-source
correlation, busy reservation, ambiguous completion HOLD. Semantic
predicate models use synthetic values exclusively, not extracted runnable
source code. Stage test models diagnostic variation, not external log
consumer acceptance.

Actual ALMANO Node 24.21.0, 21:18 WIB, new 101/101 PASS, exit zero.
Before and after seven source and five SDK hashes match previous pinned
witness. Temporary directory and disposable fixture SQLite removed.
Three fixture registrations, actual registry writes zero, actual physical
commands zero; prior 324/324 retained not rerun.

## Actual gates remain HOLD

Three semantic differences classified but deployed bytes unchanged.
Before any actual reconciliation, review real target/endpoint/serial,
freshness policy, diagnostic consumer compatibility, and obtain explicit
operational approval. Actual unknown-SDK registration must remain
deny-by-default until safe method/argument boundaries and direct
access containment are independently enforced with central VMSC
authority, not merely tested as a fixture. Existing raw relay, direct
source paths, incomplete consumer inventory and two offline hosts
remain unresolved. No operational deployment, worker activation,
physical command, actual group/ACK or PROD/customer change.
PR #956 remains DRAFT/HOLD.
