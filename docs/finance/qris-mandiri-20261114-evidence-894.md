# Issue #894 — Mandiri settlement evidence custody (source-bound)

Evidence supplied directly in conversation on 3 December 2026: a user-provided WebP **screenshot** showing a Mandiri merchant sales-volume report. This file is **not** a downloaded original bank attachment and the screenshot alone does not identify individual payment IDs or per-payment MDR.

## Immutable fingerprint of the user-provided screenshot

- Screenshot bytes: 35,488 bytes, WebP (1120 × 712)
- SHA-256 (screenshot bytes only): `87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb`
- Report date shown: `14112026` (14 November 2026)
- Merchant/group: PT Cahaya Sejati Teknologi
- Bank: Mandiri, beneficiary account ending `7220`
- Report summary: gross `510000`, discount `3150`, net `506850`
- Two report groupings: gross `480000`, deduction `3150`, net `476850`; and gross `30000`, deduction `0`, net `30000`
- Independently confirmed bank mutation in CST PROD (read-only): `434494`, IN `506850`, 2026-11-14, status unmatched

## Limits and decision boundary

The screenshot confirms *batch-level arithmetic* but not the banking source authenticity of the original email attachment. It also does **not** specify whether payment #895 bears exactly Rp700 or which Rp30,000 item belongs to the zero-fee group. That attribution is currently an inference from the 0.7% provider rule and the source payment cohort.

Do **not** use the screenshot digest as if it were the original bank PDF digest or silently set `QRIS894_REPORT_SHA256_DEV` to this value. Obtain an actual original bank attachment or explicit authenticated Owner evidence-custody attestation with clearly stated file type and bank-policy attribution. The correction API must remain disabled until provenance, payment assignment, DEV source fixture, and Owner OTP are validated.

Source user data is not embedded in this repository: the above fingerprint and summary are for audit traceability only. No financial writes, approval or posting are performed by this manifest.
