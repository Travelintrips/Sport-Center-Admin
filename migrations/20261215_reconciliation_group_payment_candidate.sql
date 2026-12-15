-- Add the candidate kind already produced and consumed by the reconciliation matcher.
-- This change is additive; it must be reviewed and applied in DEV before release.
ALTER TYPE sport_center.recon_candidate_type ADD VALUE IF NOT EXISTS 'group_payment';
