# QA physical ACK signer and exclusive adapter preparation

Owner approved PR #966 exact HEAD 541b7daf9d7f977691bbeb49b93857e7e7c76622,
review 6458191149. This approval is preparation only, not physical consent.

Actual ACK-purpose Ed25519 key root provisioned on VMSC in new dedicated
C:\ProgramData\SC-X904-PHYSICAL-QA namespace. DPAPI CurrentUser sealed key;
protected ACL, unexpected ACL rules 0. The public proof demonstrates possession
over a readiness-specific domain, independent of fixture keys and prior
observer/registry roots. No actual ACK was signed or asserted. No raw key,
credential, PIN, UID or customer information in the repo or tool output.
The first initialization shell quoting error left only an empty protected
directory; retry validated that directory was empty and completed key creation.

The source-only adapter implements fixture-domain signed requests, scope/serial/
candidate/pair/source checks, transition guard, single exclusive file lock,
durable one-use command and lease reservation, signed fixture receipts and
fail-closed ambiguous-result hold. A duplicate lease/command, busy lock,
wrong group, stale lease, wrong identity, non-target change, dry run or
transport failure is rejected. Fixture ACKs are signed only with separate
ephemeral fixture keys, never the actual root. Twelve simulated transitions
across six flows are tested; actual dispatch always throws
ACTUAL_EXECUTION_HOLD_NO_TRANSPORT. This is not a deployable physical executor.

Actual executor SHA256 unchanged from #966. VMSC operational user-command
worker observed Running, untouched. DEV worker inactive and hosted QA
container stopped from prior physical preflight. Do not acquire the shared
device mutex or interfere with operational work merely to validate readiness.

Remaining actual adapter gates: independently reviewed local executor
integration that cannot borrow or bypass operational worker authorization;
authenticated per-case physical consent and one-time atomic lease; verified
current QA identity before dispatch, exclusive safe window, shared device
mutex within existing executor (not held by a second wrapper process);
independent signed complete readback and attendance/custody provenance.
Live ACK signer must only sign actual authenticated device response after
a real authorized transition, never user-input or simulated results. The
readiness root will be pinned in the future reviewed runtime; private key
stays sealed. Establish trustworthy transport/provenance and these gates
before a live execution request; if they cannot be proven, HOLD.
No physical action authorized or performed; no worker activation,
operational DB write, PROD configuration change, or service deployment.
