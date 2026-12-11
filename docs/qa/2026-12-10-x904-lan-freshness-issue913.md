# Issue #913 — X904 authenticated LAN freshness (SOURCE-ONLY)

## Incident and invariant
At 17:06 WIB, 10 December 2026, VMSC had fresh authenticated heartbeats and access inventory (110 users, 15,768 logs), while `sport_center.gym_x904_lan_state.last_complete_at` had last changed at 15:54:59 WIB. The deployed VMSC auto-sync skips the durable LAN upload for **24 hours** while user and log counts remain unchanged. `gymX904Attested.ts` instead requires the exact durably ACKed LAN log snapshot and `last_complete_at > now() - interval '90 minutes'`. Inventory snapshots and heartbeats must NOT be substituted for attested scan evidence.

## Fix
- Versioned copy of the VMSC active uploader is now `scripts/x904-vmsc-prod-sync.mjs`; helper `scripts/x904-vmsc-lan-freshness.mjs` chooses full authenticated refresh when counts change, the last durable ACK is missing/invalid/future, or the ACK is **>= 60 minutes** old.
- Existing `scripts/x904-almano-prod-autosync.ps1` fallback also refreshes after 60 minutes rather than 24 hours.
- Versioned `scripts/run-vmsc-auto-prod.ps1` mirrors the VMSC wrapper and retains the mutex, authenticated device read, 3 bounded retries, count comparison, durable ACK proof and X904_SEND_ENABLED=false requirement.
- No record, unlock command, PIN, VIS, booking, refund, check-in or machine Group is fabricated. A new `last_ack_utc` is saved **only** after `sendSnapshot` returns a verified complete database ACK matching the device counts. The device read occurs before considering a skip.
- The 60-minute window gives a nominal 30-minute margin to the existing 90-minute consumer limit. This is **not** a guarantee against collector outages: outdated evidence still fails closed. Re-uploading the existing complete 15,768-log snapshot happens at most once/hour while counts remain unchanged, never once/minute. Monitor payload, CPU and disk use before PROD approval; a lightweight authenticated delta protocol may be appropriate later.

## Tests and acceptance
`node --test scripts/test-x904-vmsc-lan-freshness.mjs scripts/test-x904-almano-prod-autosync.mjs scripts/test-x904-almano-prod-snapshot.mjs`.

Expected: unchanged logs at 59m skip, at 60m full authenticated durable refresh, changed users/logs immediate refresh, stale/bad/future ACK forces refresh, invalid counts rejected, ingest failure cannot commit ACK, fake target rejected, device write commands absent.

### Read-only automated VMSC preflight (no release authority)
On an authorized Windows console, run `powershell.exe -NoProfile -File scripts/check-x904-vmsc-release-preflight.ps1` against the *unchanged* VMSC root. The script verifies the scheduled task action, baseline SHA-256 hashes for both active files, helper absence, legacy shortcut presence and `X904_SEND_ENABLED=false`. It emits only boolean checks plus UTC timestamp, never reads or prints key values, and exits **0** only for `PASS_BASELINE_ONLY` and **2** on any mismatch or missing input. `-FixtureMode` is exclusively for isolated test directories and visibly marks the output; fixture results are not live VMSC evidence. This preflight does not check OTP, issue deployment permission, run the task, or repair PROD. Any legitimate post-approval release must rerun it directly on VMSC and separately verify the database/physical scan.
## Deployment gate: NOT INCLUDED IN PR MERGE
This patch **does not** automatically deploy to VMSC, alter its scheduled task, or activate any DEV X904 writer. Production rollout requires **OpenClaw independent review, Owner email OTP**, and a supervised device maintenance window. Only after approval:
1. Verify VMSC active source hashes, current X904 safety flag `X904_SEND_ENABLED=false`, backup these **two** active source files and the current auto marker (root/Administrator-only, do not reveal contents): `C:\SportCenter-X904-Gateway\migration\x904-almano-prod-sync.mjs`, `C:\SportCenter-X904-Gateway\migration\run-vmsc-auto-prod.ps1`; do not alter credentials or the current machine.
2. Stage the candidate as **three files with these exact destination names**, retaining the already deployed `migration/x904-almano-prod-snapshot.mjs`:
   - `scripts/x904-vmsc-prod-sync.mjs` → `C:\SportCenter-X904-Gateway\migration\x904-almano-prod-sync.mjs` (replace the live uploader).
   - `scripts/x904-vmsc-lan-freshness.mjs` → `C:\SportCenter-X904-Gateway\migration\x904-vmsc-lan-freshness.mjs` (**new sibling** imported by the uploader).
   - `scripts/run-vmsc-auto-prod.ps1` → `C:\SportCenter-X904-Gateway\migration\run-vmsc-auto-prod.ps1` (replace the live scheduled wrapper).
   Record each staged and destination SHA-256 digest; check JavaScript and PowerShell syntax and the unchanged task action path before enabling the task. Stage/verify all files while the task is quiesced; never copy only one new file. Do not overwrite the VMSC ingest key, node modules or any environment file.
3. Quiesce only the scheduled `SportCenter-X904-Prod-Sync-VMSC` task for a bounded cutover, replace all three files atomically as a group in the window, then enable the unchanged task action. No change to the separate user-command worker or check-in API.
4. Observe one authenticated full sync: marker `last_ack_utc` advances **only** after `DURABLE_ACK_PASS`; PROD database `lan_state.last_complete_at` advances and `last_snapshot_id` matches logs. Confirm user count and log count, no added booking/payment or identity command, no invalid/partial ACK, and no new duplicate attendance.
5. Observe an unchanged-count cycle for at least one refresh interval (~60 minutes): `UP_TO_DATE` until the threshold, then exactly one complete authenticated durable refresh. Do not treat task result code 0, heartbeat or inventory alone as a successful attested scan.
6. If a preflight, database ACK, safety invariant or bounded timing check fails, disable that one sync task, restore **both** original active source files and the original marker from backups, **remove the newly introduced `migration/x904-vmsc-lan-freshness.mjs` helper** (only if it was absent from the preflight inventory), restore the task's original enabled/disabled state and unchanged action, then verify machine/source no-write and the database. Verify post-rollback hashes equal preflight hashes. Never roll back by altering customer transactions.

## Evidence boundary
Local source/unit tests and isolated PostgreSQL CI do not prove live VMSC uploads nor a physically unlocked door. Six booking paths remain **NO-GO for unattended full physical acceptance** until the authenticated LAN refresh and witnessed scan/ACK/Group1/Group2 cycles are observed.
