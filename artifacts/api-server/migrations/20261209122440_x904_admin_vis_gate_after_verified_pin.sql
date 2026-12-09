-- Restore the Admin VIS handover gate on the audited Nov16 payment trigger.
-- Preserve the newer verified-PIN behavior and every other function statement.
-- Refuse unfamiliar definitions; a retry of this exact patch is a no-op.
BEGIN;

DO $admin_vis_gate$
DECLARE
  original_sql text;
  old_guard text;
  new_guard text;
  new_sql text;
  current_hash text;
BEGIN
  original_sql := pg_get_functiondef('sport_center.link_x904_nonmember_daily_payment()'::regprocedure);
  current_hash := md5(original_sql);
  IF current_hash = '79c0224dca5927044d5be763203479d7' THEN
    RETURN;
  END IF;
  IF current_hash <> 'aeb8d6099b6da69d8f691ada9a035f04' THEN
    RAISE EXCEPTION 'ADMIN_VIS_PAYMENT_TRIGGER_DRIFT';
  END IF;

  old_guard := $old$verification_state = CASE WHEN is_guest AND a.verification_state<>'verified'
                                  THEN 'review_required' ELSE 'verified' END$old$;
  new_guard := $new$verification_state = CASE WHEN is_guest AND a.verification_state<>'verified'
                                  THEN 'review_required'
                                  WHEN a.identity_type='card' AND EXISTS (
                                    SELECT 1 FROM sport_center.sport_bookings b
                                    WHERE b.id=NEW.booking_id AND b.source='admin'
                                  ) THEN 'pending'
                                  ELSE 'verified' END$new$;

  IF (length(original_sql) - length(replace(original_sql,old_guard,''))) <> length(old_guard) THEN
    RAISE EXCEPTION 'ADMIN_VIS_PAYMENT_GUARD_NOT_UNIQUE';
  END IF;
  new_sql := replace(original_sql,old_guard,new_guard);
  IF md5(new_sql) <> '79c0224dca5927044d5be763203479d7' THEN
    RAISE EXCEPTION 'ADMIN_VIS_PAYMENT_PATCH_HASH_MISMATCH';
  END IF;
  EXECUTE new_sql;
END;
$admin_vis_gate$;

COMMIT;
