# Device exclusivity audit — preparation only, NO_GO

Owner prep review #969 exact HEAD fbb62f60ac36055a36e52ebfc2d0ef7c729574e7
review 6458439779 verified. Existing DEV worker inactive; existing VMSC
operational worker Running, neither changed.

Source-only VMSC AST and wrapper chain audit:
- Group executor hash unchanged; AST errors 0; actual SDK member names
  include GetUserGroup, SetUserGroup, SSR_GetAllUserInfo, SSR_GetUnLockGroup,
  SSR_GetUserInfo, Connect_Net, Disconnect, SetCommPassword. No SDK-wide
  disable/enable in audited method list. The executor has a primary mutex,
  a bounded 45-second blocking wait, and pre/post identity/group checks.
- Snapshot reader names the same mutex.
- Gateway attendance scheduled task invokes run-readonly.ps1 -> gateway.js;
  both lack primary mutex reference. Existing user-command worker wrapper
  has a separate worker mutex; non-group executor lacks primary reference.
- Production sync wrapper names primary mutex but complete child lifetime
  proof missing. Heartbeat route contains connection indicators and no
  primary mutex reference; exact device IO not fully established.
- Therefore complete caller inventory and shared lock discipline are NOT
  proved. Even a successful local prep lease and fixture cross-process lock
  cannot guarantee physical exclusivity, and a scheduled task can start
  after a passive snapshot. No lock on operational mutex was acquired.

## Proposed integration requirements (not applied to live paths)

1. Establish exhaustive caller inventory for all machine connections,
   including wrappers, other hosts/processes, task schedules, operator
   actions and SDK connections. Prove full lifecycle under a single shared
   lock, not a string match or instantaneous absence of processes.
2. Source-only coordination change for all callers: nonblocking QA admission,
   fail on abandoned or unknown mutex, lock before connection, hold through
   readback/disconnect, release in finally, no external wrapper holding
   the same mutex while launching an executor which acquires it internally.
   Operational paths retain their existing scheduling and availability
   semantics; demonstrate compatibility with fixtures before any live change.
3. Existing executor success object is not a signed action ACK. Local QA
   boundary must authenticate exact device/identity/lease/command and
   source digest, enforce transition 2→1/1→2 (not no-op), match SDK UID
   privately, verify qualified readback and target-only changes, sign only
   actual trusted result. No SDK-wide toggles, no live queue/database write.
4. Dedicated actual consent/lease and signature root proof are required
   before a real action. No fixture or readiness key challenge can equal
   physical ACK. Independent complete readback, physical check-in and VIS
   custody remain required for each case.
5. If user maintains no operational changes/no customer impact, do not
   introduce lock coordination into live production paths. A separate
   physical QA device is safest. If existing machine is mandatory, obtain a
   separately authorized supervised safe test window AND independently
   demonstrate all connection paths safely coordinated without changing
   operational availability. Schedule timing alone is not sufficient.
6. Stop immediately for busy/unknown/abandoned lock, host/source drift,
   changed QA/non-target identity, unsafe group unlock configuration,
   duplicate lease, ambiguous SDK result, or missing signed evidence.
   No blind retry or automatic mutation. Physical execution remains HOLD.

## Validation
Actual source audit and root readiness PASS; actual device exclusivity HOLD.
Fixture coverage and existing executor return-shape normalization 43/43 PASS,
12 simulated transitions. No actual dispatch function, no access to SDK,
no actual ACK signer invocation. Physical acceptance remains false.
No PROD, customer, worker, task schedule or device settings changed.
