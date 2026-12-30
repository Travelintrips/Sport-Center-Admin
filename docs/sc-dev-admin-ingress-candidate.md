# DEV admin ingress — source-only checkpoint for PR #1004

This is a **disabled-by-default, read-only Company Billing/dashboard candidate**.
It is not an authorization for DNS, firewall, deployment, or database access.
Do not enable this mode in the standard bootstrap: its normal startup performs
migrations, seeds and workers. A dedicated source entry point now exists; verification and provisioning
of a least-privilege DEV database principal are still required before activation; the standard bootstrap fails closed if the flag is set.

The candidate requires explicit DEV environment selection, the existing three
administrator IDs (no actual IDs in source), a distinct session signing secret,
a DEV Google audience, and a separate DEV database configuration. The new
API gate accepts only loopback proxy traffic for the approved hostname with
fixed HTTPS forwarding and a separate 256-bit proxy authentication marker overwritten by the trusted reverse proxy. Exact existing administrator ID, current role/status
and signed audience are checked on each protected request. Login permits no
account mutation. The existing hostname and runtime remain unchanged when the
flag is unset/false.

Scope is login and selected read-only dashboard/Company Billing routes. Do not
enable general document-template preview/PDF through the new origin: existing
preview writes audit records and PDF issuance can allocate document numbers.
The Company Billing browser-print data/settings requests use bearer authentication;
writes remain denied. A separate verified no-mutation document flow is needed
if generic previews are later required. Missing site/invoice settings fail
closed rather than create defaults in this mode.

Before activation:
- Isolated, read-only database principal/runtime and startup proof: no migration,
  seed, scheduler, background worker, storage write, or shared-secret loading.
- Official DEV-only Google client and exact authorized web origin; real
  password/Google login by the three existing admins without mutation.
- Reviewed separate HTTPS virtual host with existing UI Basic Auth, rate limit
  on both login endpoints, trusted proxy header overwrite, no token logging,
  no changes to the old host/Portal AI/firewall. Never publish before approval.
- Real browser Company Billing read-only/PDF acceptance and negative checks.
- Actual required GitHub CI and Shared DEV SQL Integrity, independent review,
  deployment gate; advisory Chat review cannot satisfy any of these.

## Dedicated runtime candidate

Build separately with `node artifacts/api-server/build.mjs --dev-admin-read-only`.
The entry point refuses inherited integration/production credentials and accepts
only a curated environment, explicit port, the direct CST-DEV PostgreSQL host,
TLS verification and a restricted login role. Startup checks current connection
read-only settings and rejects elevated roles, writable grants, schema ownership,
and accessible non-system SECURITY DEFINER functions. This is defense in depth:
operator must verify ongoing effective privileges and deployment isolation
before activation. Do not use existing admin/service-role database credentials.
Ordinary API builds keep their own output and never start this entry point.
Google login requires an existing immutable subject link, or an independently
verified operator-provisioned ID-to-subject binding (not email-only). The proxy
must hold its own protected marker and overwrite/remove any supplied client
marker. Revalidate the Nginx design with this new header before enabling.
No new role, grants, network rule, secret or live service was provisioned.
