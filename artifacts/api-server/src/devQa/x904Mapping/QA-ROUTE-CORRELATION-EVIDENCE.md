# PR #956 — isolated booking HTTP correlation with QA slots
Parent original candidate 32d9f0174e288dcf7d01d454f1b5b31e846baf7e. Source-only QA branch. Actual enrollment/registry/Group2/registration-suspend ACK and observed mapping 6/6 evidence remains separately retained in OBSERVED-MAPPING-EVIDENCE.md. Do not replay expired actual evidence or grant physical permission.

New **6/6 PASS**, 298 other tests skipped. Exact existing gymPublicPinPipeline.realPg.test.ts blob be78f33258f8faa8d2de15ce02443a42f545843b, bookings.ts blob ca0f4fa0ebad56c3987cb90d0abc2f10a620bdec, x904GymVisitorCardReservations.ts blob 44b18806e2a9f26c254affc5c57d5dd2a02deba6 verified before disposable copy. Existing authenticated Admin and Admin Lapangan routes and public multipart checkout routes invoked, actual payment confirmation HTTP, real PostgreSQL fixture grant, separate fixture correlation table booking ID/caseRef/flow/QA slot/opaque reference, duplicate case rejected. One booking, one confirmed synthetic payment, one pending grant per case, zero command queue records. No worker tick, no device ACK, no actual scan or custody handoff executed.

This is NOT binding actual QA PIN/card to a real business booking: QA mapping evidence in these new transactional tests is explicitly synthetic (actual enrollment mapping independently proved earlier). Existing application route fixture aliases are used behind a separate ephemeral correlation adapter; the actual dedicated VIS identity cannot be substituted into normal fixed-card CHECK/RLS. Original production pool, routes and migrations unchanged. The booking correlation callback and ledger are fixture-only; they are not a durable atomic live authorization mechanism. No live deployment or active DB write. Real DEV booking adapter must use separate authenticated route and transactional ledger, preserve operational VIS pool, require fresh authoritative identity evidence. Physical activation/suspend, scan and VIS handover/return still need separate permission.

VPS srv1792369: cached postgres:17-alpine container NetworkMode=none, read-only root, no host binds/published ports. Host Node 22 in PG isolated network namespace with lo only, loopback socket guard, clean env, disposable source copy excluding env/key/app upload files. Early attempts failed before assertions (Jest dependency resolution/cache; copied dependency resource directory omitted); repaired only disposable harness, not application. Final output:
EXACT_SOURCE_PREFLIGHT=PASS
DISPOSABLE_SOURCE_COPY=PASS
DB_ISOLATION=PASS
HOST_NODE_NETWORK_LOOPBACK_ONLY=PASS
TS_JEST_RESOLVES=PASS
SC956_QA_CORRELATION_PASS ADMIN_PIN
SC956_QA_CORRELATION_PASS LAPANGAN_PIN
SC956_QA_CORRELATION_PASS MANDIRI_PIN
SC956_QA_CORRELATION_PASS ADMIN_VIS
SC956_QA_CORRELATION_PASS LAPANGAN_VIS
SC956_QA_CORRELATION_PASS MANDIRI_VIS
Test Suites: 1 passed, 1 total
Tests: 298 skipped, 6 passed, 304 total
Time: 8.818 s
QA_CORRELATION_JEST_EXIT=0
QA_CORRELATION_CLEANUP=0

No previous CI rerun, active DB, worker activation, device polling/commands, PROD change, merge or deploy. PR #956 remains draft/HOLD.
