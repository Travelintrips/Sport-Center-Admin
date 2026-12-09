-- Apply after the three verified booking refund migrations.
-- Permit only exact queued activation cancellation inside the same transaction
-- that has posted the refund receipt and still holds its request pending.
BEGIN;
SET LOCAL lock_timeout='5s';

-- Preserve existing grants; constrain this transition even when a backend role
-- already has table-wide UPDATE. This guard reads only OLD and NEW.
CREATE OR REPLACE FUNCTION sport_center.guard_refund_command_cancellation()
RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,sport_center AS $$
BEGIN
  IF NEW.state='cancelled' AND NEW.result->>'errorCode'='BOOKING_REFUNDED' THEN
    IF OLD.state IS DISTINCT FROM 'queued'
      OR OLD.command_type IS DISTINCT FROM 'ACTIVATE_USER'
      OR OLD.payload->>'source' IS DISTINCT FROM 'AUTO_NONMEMBER_GYM_12H'
      OR (to_jsonb(NEW)-'state'-'completed_at'-'result') IS DISTINCT FROM
         (to_jsonb(OLD)-'state'-'completed_at'-'result') THEN
      RAISE EXCEPTION 'REFUND_COMMAND_CANCELLATION_FIELDS_INVALID' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_refund_command_cancellation() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_refund_command_cancellation ON sport_center.x904_user_commands;
CREATE TRIGGER guard_refund_command_cancellation BEFORE UPDATE ON sport_center.x904_user_commands
FOR EACH ROW EXECUTE FUNCTION sport_center.guard_refund_command_cancellation();

GRANT UPDATE(state,completed_at,result) ON sport_center.x904_user_commands TO sport_center_app;
DROP POLICY IF EXISTS booking_refund_cancel_queued_activation ON sport_center.x904_user_commands;
CREATE POLICY booking_refund_cancel_queued_activation ON sport_center.x904_user_commands
FOR UPDATE TO sport_center_app
USING (
  state='queued' AND command_type='ACTIVATE_USER'
  AND payload->>'source'='AUTO_NONMEMBER_GYM_12H'
  AND EXISTS (
    SELECT 1
    FROM sport_center.x904_nonmember_daily_access a
    JOIN sport_center.booking_refund_scope s ON s.booking_id=a.booking_id
    JOIN sport_center.booking_refund_requests q ON q.id=s.request_id
    JOIN public.sport_refunds r ON r.sc_refund_request_id=q.id
    WHERE q.status='pending' AND r.status='completed'
      AND a.booking_id=ANY(r.source_booking_ids)
      AND a.device_serial=x904_user_commands.device_serial
      AND a.user_pin=x904_user_commands.user_pin
      AND a.access_id::text=x904_user_commands.payload->>'accessId'
      AND a.device_uid::text=x904_user_commands.payload->>'expectedUid'
  )
)
WITH CHECK (
  state='cancelled' AND command_type='ACTIVATE_USER'
  AND payload->>'source'='AUTO_NONMEMBER_GYM_12H'
  AND completed_at=transaction_timestamp()
  AND EXISTS (
    SELECT 1
    FROM sport_center.x904_nonmember_daily_access a
    JOIN sport_center.booking_refund_scope s ON s.booking_id=a.booking_id
    JOIN sport_center.booking_refund_requests q ON q.id=s.request_id
    JOIN public.sport_refunds r ON r.sc_refund_request_id=q.id
    WHERE q.status='pending' AND r.status='completed'
      AND a.booking_id=ANY(r.source_booking_ids)
      AND a.device_serial=x904_user_commands.device_serial
      AND a.user_pin=x904_user_commands.user_pin
      AND a.access_id::text=x904_user_commands.payload->>'accessId'
      AND a.device_uid::text=x904_user_commands.payload->>'expectedUid'
      AND x904_user_commands.result=jsonb_build_object(
        'readBackConfirmed',false,'errorCode','BOOKING_REFUNDED','refundRequestId',q.id)
  )
);
COMMIT;
