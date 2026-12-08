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

## User acceptance — 3 December 2026

The user explicitly confirmed in the same conversation: **"bukti sudah valid, silahkan lanjutkan"** (evidence is valid; continue). Record this as acceptance of the **supplied screenshot evidence** for this settlement review. This is not a verified signed bank PDF or a cryptographic proof of the sender, and it is **not** the separate purpose-bound Owner email OTP used to authorize any financial write.

The named cohort reconciles in aggregate with the approved source report: 350000 + 100000 + 30000 + 30000 = 510000. The Mandiri 0.7% provider rule yields Rp2450 on the Rp350000 payment and Rp700 on the Rp100000 payment; the two Rp30000 payments are recorded as 0 MDR. Total proposed MDR = Rp3150, exactly the report discount. The report's gross Rp480000 group consists of Rp350000 + Rp100000 + one Rp30000, but the report does not identify which of the two Rp30000 payments is included in that grouping. Both have zero fee and no monetary difference between them.

The file fingerprint above is **specifically the WebP screenshot SHA-256**. With the user's explicit evidence acceptance, it is permissible to use it for the **fixed-scope DEV-only evidence binding** `QRIS894_REPORT_SHA256_DEV`, provided the runtime checks equality to the exact hash and audit metadata clearly says `source_type=user_attested_screenshot`. Do **not** label it an original Mandiri PDF/email attachment and do not insert it into the user's Gmail.

The remaining independent controls still apply: authenticated Owner/Super Admin session, fresh purpose-bound OTP email, exact source cohort in DEV, append-only audit, financial journal protections, explicit DEV write flag and verification before any PROD correction. Do not infer that a chat attestation alone authorizes posting to PROD.

Source user data is not embedded in this repository: the above fingerprint and summary are for audit traceability only. No financial writes, approval or posting are performed by this manifest.
