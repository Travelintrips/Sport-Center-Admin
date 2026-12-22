# Hosted QA isolated acceptance — HOLD until Owner approval

This is a one-time synthetic checkout boundary, not the customer application or a
release of #956. The prior #964 disposable fixture executed six real application
business routes; this boundary records synthetic checkout results only. No physical
activation, suspension, check-in, VIS handover or physical ACK is claimed.

Before provisioning, verify authenticated GitHub exact HEAD, manifest digest,
complete review history, latest human Owner review APPROVED at exact HEAD; require
unexpired manifest. Never merge or deploy the candidate to main DEV/PROD. Verify
existing DEV health/revision and worker status read-only. Use only VPS srv1792369.

1. Stage reviewed files from the exact HEAD; verify hashes against GitHub. Use a
   newly named QA-only PostgreSQL container and newly named dedicated QA volume.
   Fail if either name already exists; never reuse or overwrite existing data.
   Use already available postgres:17-alpine image, network none, no published
   ports, host mounts, privileged mode or restart policy. Read-only root, tmpfs
   runtime directories and QA-only volume for PGDATA. Initialize only local
   x904_qa_hosted database with port 55446. Trust authentication is restricted to
   this isolated container network. No production/DEV DSN or credentials loaded.
2. Apply reviewed SQL only to the new database. Independently inspect container
   isolation, empty ledger, role privileges and FORCE RLS. If a gate fails,
   stop the new container; do not touch existing services. No public ingress.
3. Obtain independently authenticated, fresh signed observer and registry witness
   through existing read-only paths; check exact enrolled pair and authoritative
   CST-DEV transaction read-only aggregate (no operational booking table writes).
   Retrieve current review readback, manifest digest and exact candidate. No raw
   personal data/credentials output; no device calls, gateway polling, or changes.
4. Execute reviewed runner inside the new container network namespace, clean
   environment, only loopback; send signed evidence/approval via stdin. Runner
   opens ephemeral authenticated HTTP listener. 6 distinct synthetic cases,
   atomic booking/payment/grant markers. Record only aggregate output. No real
   payment, operational VIS pool, physical access, or worker. Stop on any error
   including ambiguous COMMIT; independently read back before any retry.
5. Independently check six booking/payment/grant rows, distinct flows, all
   synthetic statuses and no device-command/real-money flags; verify no operational
   schemas, FORCE RLS and no customer writes. Close HTTP listener; stop only the
   QA container and retain dedicated synthetic QA volume with its identity for
   audited rollback. No automatic retry or deletion, no schedule, no public
   endpoint, no changes to live DEV, PROD, X904 gateway or worker.

Fixtures: hosted HTTP/PostgreSQL 19/19 and consent 13/13. Actual runtime proof and
hosted execution remain pending until reviewed HEAD and live gates pass. This is
not full app acceptance or physical acceptance; PR #956 remains DRAFT/HOLD.
