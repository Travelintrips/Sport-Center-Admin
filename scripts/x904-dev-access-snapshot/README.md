# DEV X904 access-status evidence

This is a one-shot DEV adaptation of the existing installed VMSC read-only
collector and publisher. It does not activate/suspend a user, open a door, read
biometric templates, claim commands, or change PROD scripts/tasks/pending files.

The collector retains the existing SDK calls: SetCommPassword, Connect_Net,
GetSerialNumber, GetDeviceStatus, ReadAllUserID, SSR_GetAllUserInfo, GetUserGroup and Disconnect.
SetCommPassword authenticates the SDK connection; it does not set a device key.
It shares Global\X904_VMSC_PRIMARY_SYNC with the protected PROD reader and aborts
on serial mismatch, failed group reads, duplicate PINs or invalid rows. Independent
GetDeviceStatus user counts before and after enumeration must match every collected
row. The ZK communication SDK manual documents status 2 as the enrolled-user count
(section 9.7, page 118):
https://ptc2003.hostilla.pl/biofinger.pl/download/ZKTeco/Manuals/zkemsdk_manual_V6.12.pdf

## Intended deployment

Install only under C:\SportCenter-X904-Gateway\dev\access-snapshot. Create logs
and secrets subdirectories with access restricted to the publishing Windows
account, SYSTEM and administrators. No scheduled task is installed by this code.

The DEV pooler aws-1-ap-southeast-2.pooler.supabase.com:5432 was verified with an
existing DEV runtime session on 2026-12-09. The publisher is fixed to tenant
xssrfshdrtdfupgqwfdw and role x904_vmsc_evidence_login. TLS verification remains
enabled. Install the official Supabase CA as supabase-prod-ca-2021.crt; its PEM
SHA256 must be 700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7.

Apply publisher-role.sql only to CST-DEV after review. It creates a NOLOGIN
machine identity and one wrapper schema/function. The wrapper preserves the
existing function's session_user guard, while the login receives no USAGE on
sport_center. This matters because that business schema has PUBLIC-executable
functions; granting schema USAGE would expose more than the publisher needs.
No existing business ACL or function is modified. The wrapper validates exactly five metadata
fields and records the actual SDK observation timestamp on the newly inserted
snapshot only. It rejects timestamps more than 120 seconds old or 10 seconds
in the future.

Provision a new random DEV-only password inside the publishing Windows account,
save Base64 DPAPI ProtectedData bytes (CurrentUser, null entropy) at
secrets\evidence-password.dpapi, and enable the DEV login with the protected
SCRAM verifier through the administrator channel. Never reuse a PROD credential,
store plaintext passwords in git, or grant memberships/business-schema access.

Each script defaults to PLAN_ONLY. Run cycle.ps1 -Run only after deployment and
credential readiness. It performs one real read and one DEV publication.
The shared device mutex is held only during the SDK read. A separate DEV cycle
mutex prevents overlapping cycles. The child read has a 90-second timeout and
publication has a 45-second timeout. Timeout handling terminates the owned
process tree and verifies that the captured descendants have exited. Publication rejects evidence more than
120 seconds old and checks the real database session identity and schema
boundary before calling x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamptz).

## Verification and limits

Run tests/test_permissions.py --evidence-dir <local evidence directory> on DELL.
It creates a disposable PostgreSQL 17 cluster on loopback port 55448, checks
actual login/session_user behavior, blocked queue/business access, the valid
publisher call, PowerShell parsing and default/wrong-install execution guards.
It never contacts the real X904 or a remote project.

The existing native publish-function fixture was retrieved read-only from DEV
on 2026-12-09; the malformed historical migration is not executed or rewritten.

A live snapshot proves the device's observed group/enabled fields at the read
time. It does not prove door opening, current membership entitlement, UID
attestation, activation success, a new scan, or financial posting. Membership
classification still uses the DEV database. A stale snapshot must not be
presented as a current physical state.
