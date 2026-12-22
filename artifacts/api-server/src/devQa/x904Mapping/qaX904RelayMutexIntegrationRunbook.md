# X904 relay admission to Windows mutex and existing executor — source-only HOLD

Parent PR #981 exact HEAD f1390c84da796cbbd556f25932c2c9242432e181;
Owner human bizportal ID 343134351 review 6460897468 APPROVED
2026-12-22 20:35:22 WIB. Connector and authenticated REST agree.
Approval scope source-only, no physical execution or deployment.

## New integration

The exact reviewed prior Ed25519 intent protocol reserves a durable fixture
ledger ticket. The harness hands that ticket to a Windows subprocess
using a random Local SC_X904_QA_FIXTURE name, never the operational
Global mutex. All six local fixture paths and a simulated remote-mediated
path use the same fixture mutex name. Gateway, heartbeat, sync, snapshot
and QA routes run only no-I/O markers. Local executor and remote-mediated
route use a fixed synthetic group action selected by the harness, not an
action supplied through a relay. The extracted existing worker ACK
projection and group executor are read from the two pinned source files
on VMSC, with the existing AST/mock-only guards. No real SDK, DB, network,
physical command, customer identity, worker, or operation is invoked.
Claims, writes and ACK attempts are mock counters only.

The bridge verifies fixture ticket shape (not an independently authenticated
production IPC mechanism). Parent ledger validates signed intent and
correlates returned ticket ID, fence, digest and route. Fixture only,
not an implementation of actual authenticated executor IPC or an actual
end-to-end network connection from ALMANO. #981 provides separate
loopback transport fixture evidence; this test binds its underlying
admission protocol to Windows/legacy mock lifecycle. The real group source
and worker are not run or rewritten.

## Verification 22 Dec 2026

Exact four prior fixture file SHA256 values matched GitHub HEAD #981 and
VMSC temporary copies. Two new source/test files copied to unique temporary
directory; Node 24.20.0, powershell.exe subprocesses, disposable SQLite
ledger, random Local mutex, no real network reads. 81/81 new checks PASS,
exit 0. Tests assert lock acquired before claim, local and mediated routes
sharing name, group in-process, mock activation/suspend, completion only
after readback/disconnect, external independent process holding same Local
mutex (remote zero claim, write or ACK), durable conservative HOLD even
after ledger reopen, refusal of operational mutex name, actual admission
hard-denied. No prior passed suite rerun.

Initial new-suite failure found a mock integration gap: a post-write
readback failure projected legacy failure completion because the bridge
did not pass mutationPossible=true to the existing fixture worker. Fixed
the new bridge to treat group mutation as possible throughout the mock
invocation. Retest requires no ACK attempt and no completion for ambiguous
post-write failure. All 81 checks PASS; do not infer actual worker fix from
the mock bridge. No prior production logic altered.

Temp source directory deleted; test cleans its disposable SQLite dirs.
Verified afterwards actual group source hash remains
5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0
and worker source hash
eb07e26803d75c40cc70ccfd542a32ce27702930dc3899f61ff140cdb0495d35.
Actual commands, active DB writes and operational lock acquisitions = 0.

## Actual acceptance remains HOLD

Existing raw ALMANO reverse SSH forwarding, incomplete real caller
inventory and two previously offline hosts remain unresolved. No actual
transport, mutex, or worker integration deployed; no actual customer
passage tested. Before requesting separate rollout approval, establish
actual relay consumers and operational dependencies, prove that direct
access can be contained without customer disruption/PROD change,
authenticate real transport and executor IPC, validate all lifetime
boundaries and recovery under exact reviewed source. If these cannot
be safely guaranteed, HOLD. Physical group ACK and six booking flows
still require separate explicit physical-test authorization after all
actual gates are independently proved. PR #956 remains draft/HOLD.
