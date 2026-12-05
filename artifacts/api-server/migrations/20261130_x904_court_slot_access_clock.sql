-- Court grants expire at the booked slot end; Gym retains 12h / 23:00 WIB.
BEGIN;
ALTER TABLE sport_center.x904_nonmember_daily_access ADD COLUMN IF NOT EXISTS access_policy text NOT NULL DEFAULT 'gym_12h';
ALTER TABLE sport_center.x904_nonmember_daily_access DROP CONSTRAINT IF EXISTS x904_nonmember_access_policy_check;
ALTER TABLE sport_center.x904_nonmember_daily_access ADD CONSTRAINT x904_nonmember_access_policy_check CHECK (access_policy IN ('gym_12h','court_slot'));
ALTER TABLE sport_center.x904_nonmember_daily_access DROP CONSTRAINT IF EXISTS x904_nonmember_business_hours_clock_check;
ALTER TABLE sport_center.x904_nonmember_daily_access ADD CONSTRAINT x904_nonmember_business_hours_clock_check CHECK (
 (payment_id IS NULL AND confirmed_at IS NULL AND expires_at IS NULL AND activated_at IS NULL) OR
 (payment_id IS NOT NULL AND confirmed_at IS NOT NULL AND expires_at IS NOT NULL AND (
   activated_at IS NULL OR
   (access_policy='gym_12h' AND (expires_at=activated_at+interval '12 hours' OR expires_at=LEAST(activated_at+interval '12 hours',((activated_at AT TIME ZONE 'Asia/Jakarta')::date+time '23:00') AT TIME ZONE 'Asia/Jakarta') OR expires_at=(((activated_at AT TIME ZONE 'Asia/Jakarta')::date+time '23:00') AT TIME ZONE 'Asia/Jakarta'))) OR
   (access_policy='court_slot' AND expires_at>activated_at AND expires_at<=activated_at+interval '24 hours')
 ))
) NOT VALID;
ALTER TABLE sport_center.x904_nonmember_daily_access VALIDATE CONSTRAINT x904_nonmember_business_hours_clock_check;
COMMIT;
