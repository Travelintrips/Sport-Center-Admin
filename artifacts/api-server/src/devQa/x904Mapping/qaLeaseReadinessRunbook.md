# X904 lease integration & executor evidence preparation

Owner prep review #967 exact HEAD 7095b55530c63656d6d619c61309a6b6becaf90a,
review 6458346213. This is not physical consent.

New SQLite fixture ledger exercises signed one-use lease, BEGIN IMMEDIATE,
unique lease/command/case bindings, persistent exclusive slot, durable
ambiguous HOLD, independent signed ACK and readback correlation, activation
before suspend, crash/expiry fail-closed and append-only audit triggers.
30/30 local fixture checks PASS, 12 simulated ACKs. No actual SDK is linked.
Actual validator pins actual ACK readiness root and independent observer public
root, checks distinct signatures and source/serial/lease/identity/action
correlation. A cryptographically valid envelope alone is not physical
acceptance; no actual signer can produce an ACK from this package.

Actual non-dispatch preparation lease run uses dedicated private local
SQLite storage, fresh authenticated review readback and VMSC source/ACL
metadata, isolated network namespace. It reserves only a preparation token,
rejects a competing connection, closes/reopens and confirms persistence,
releases token, and retains two immutable audit events. The actual DB
has no operational booking, device command or dispatch table. This is a
readiness lease, NOT authority to send a physical command.

The existing VMSC operational task is Running and uses shared device mutex
inside the legacy executor; local SQLite exclusivity does not prove physical
mutex availability. Do not acquire it for preparation. Actual device
transport is absent: standalone executor invocation would require separate
approval, authentic scoped physical command lease, actual local resolver and
trusted wrapper which verifies approval, command and serial before dispatch,
holds existing device exclusivity within the executor, and signs only real
SDK response. Actual independently signed group readback and attendance/custody
remain pending. If safe coexistence cannot be demonstrated, HOLD; use isolated
hardware or a supervised separately authorized window. Do not change existing
worker, operational DB, or PROD. No CI rerun, merge, or public deployment.
