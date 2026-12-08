# Reused X904 PIN registry: production release HOLD

As of 2026-12-08 the deployed `sport_center_app` policy on
`sport_center.x904_verified_nonmember_identities` is UPDATE
`WITH CHECK (false)`. This deliberately denies generic mutation.

**Do not create a permissive UPDATE policy for `sport_center_app`.**
An additional permissive RLS policy could let an app-role caller alter a
registry identity without going through the authenticated Owner action.

The Owner POST `/admin/gym-x904/nonmember-registry-review/reassign`
remains **default OFF** via `GYM_X904_REUSED_PIN_REASSIGN_ENABLED`.
Do not enable this switch until a dedicated, independently reviewed
database-controlled transition is installed and integration-tested.

Proposed DBA-reviewed transition source:
`x904_owner_reenrollment_narrow_function.sql`. It creates one guarded,
private `SECURITY DEFINER` function callable only by the backend app role.
It DOES NOT modify any RLS UPDATE policy. Production migration and live
configuration must remain OFF until independent PostgreSQL validation.

Required transition properties:

- Owner attestation checked by the server; old/new UID distinct
- Current X904 inventory and fresh complete Group-2 device snapshot
- Role-0 ordinary identity, reserved PIN exclusions
- No membership, named-member ambiguity, duplicate identities
- No pending/active/review-required access grants and no queued commands
- Atomic audit of old and new identity INSIDE the private database function;
  a failed audit must roll back the registry update
- A caller-provided `p_owner_id` alone is NOT proof of Owner authorization;
  the DB function must be bound to a verified, unforgeable Owner approval
  receipt before granting EXECUTE or enabling the default-OFF endpoint
- No booking/payment inheritance
- No direct broad UPDATE privilege on the registry
- PostgreSQL 17 isolated integration PASS and independent review
- Roll out to DEV and verify before PROD, then physical booking canary

No SQL migrations or production mutations are executed by this note.
