# X904 cross-host exclusivity — passive evidence / HOLD

Scope: source-only, based on Owner-approved PR #977 exact head
103d3b6cb1e5213aaf1327f6545f151188a00924, review 6460472939
at 2026-12-22 20:09:57 WIB. No operational lock acquired, no device
polling or commands, no worker changes, no PROD access or deployment.

## Results

- Existing VMSC gateway, observer, sync, worker and heartbeat tasks were
  inventoried. Sync and worker were observed running; this is an observation,
  not an assertion that the worker is disabled or was activated by QA.
- ALMANO has a running SSH reverse relay and a disabled autosync task.
  Passive in-memory destination comparison confirmed that the reverse relay
  targets the configured VMSC device endpoint. The matching VPS listener
  was loopback-bound, owned by SSH, with zero established forwarded
  connections at the observed instant. No connection was opened to test it.
- This is an alternate communication path not proven to participate in the
  VMSC-local mutex. A loopback bind or transient absence of connections
  is not a global exclusivity witness. Two offline hosts remain unobserved.
- Existing group snapshot at 20:10:54 WIB, evaluated at 20:13:27 WIB
  (152.9 s): 112 complete unique identities, G1=26, G2=86, other=0;
  both exclusive QA slots observed in Group 2, with unchanged aggregate
  canonical roster digest versus prior witness. No new scan was performed.
  Local pending snapshot does not itself contain a signed serial/timestamp;
  this is point-in-time passive evidence, not proof of customer passage,
  continuous access state, physical acceptance or a fresh execution lease.
- Historical receipt metadata observed at 20:14:39 WIB was valid at
  acceptance (277.9 seconds), but stale at this evaluation (7162.2 seconds).
  Do not reuse it as fresh authorization or physical ACK.
- All observed host/relay/socket evidence is sanitized in the JSON witness;
  no endpoint, raw roster, credentials or device identity secrets included.
- 26/26 new source-only assertions passed. The model admits only mock
  mediated routes, refuses bypass/customer scope, rejects busy calls
  and latches ambiguous outcomes. It has no physical execution implementation.

## Gate

HOLD_REVERSE_RELAY_OUTSIDE_VMSC_MUTEX. Actual global exclusivity is false;
actual customer scan is not proven. The fixture is not an implemented or
deployed cross-host security boundary. Do not execute actual QA lifecycle,
publish a command, acquire an operating lock, or claim physical PASS.

## Proposed remediation (design only; separate approval required)

1. Inventory every authorized communication origin, including offline nodes
   and any alternative or direct LAN route. Establish ownership and business
   dependencies of the existing reverse relay before proposing changes.
2. Design a single device-I/O authority, with the same coordination boundary
   used by every gateway, attendance, snapshot, heartbeat, existing executor,
   and mediated remote request. Make QA admission deny-by-default; never
   permit an arbitrary remote device command or customer identity scope.
3. Demonstrate fail-closed bypass denial, stale lease rejection, ambiguous
   outcome hold, and safe coordination/rollback in an isolated fixture.
   Independently review backup and the exact proposed source/config digest.
4. An actual rollout would require separate operational approval, proven
   no customer interruption, and coordinated removal/containment of all
   independent direct routes or equivalent enforceable upstream mediation.
   Do not stop, reconfigure, or test the running relay under this authorization.
   If independent production routes cannot be safely contained without a
   production change, actual shared-device QA is blocked; use isolated test
   hardware or defer physical acceptance.
5. Only after actual exclusivity and independently fresh QA/registry
   predicates are proved, request separate explicit physical-test authorization.
   Physical activation/suspend ACK and group readback must correlate to each
   booking flow. A fixture, receipt, snapshot or HTTP ACK is not substitution.

PR #956 remains draft/HOLD. No CI rerun, merge, deployment, customer identity
mutation, device command, schedule change or worker activation authorized.
