-- DRAFT FOR REVIEW AND ISOLATED REGRESSION ONLY. Not applied to any hosted database.
-- Incident: SC-1851 was downgraded from confirmed to pending_payment after receipt923.
-- Intended target: PROD nzdweipzckfszczzqtuw; this is a one-off incident repair,
-- NOT a schema migration and NOT an automatic deployment step.
-- Evidence refreshed 2026-12-10 01:36:42 Asia/Jakarta:
-- booking1887; confirmed full QRIS payment923 Rp30000; posted outbox126515;
-- posted internal journal19666 (2 balanced lines); mirror16301 pending/paid.
-- No refund/cancellation, check-in/completion, X904 grant or VIS custody.
--
-- The operator must select the intended project explicitly. Exact row/source/
-- amount/history guards below reject changed or unrelated evidence.
-- Execute the complete transaction only after review and isolated tests.
-- For an isolated dry run, replace only the final COMMIT with ROLLBACK.
-- Any exception aborts the transaction. Do not retry by relaxing a guard.
--
-- Direct mutation: source booking status and updated_at, one history, one audit.
-- Existing canonical trigger also updates the matching public booking mirror's
-- status and updated_at. No payment, ledger, approval, identity, attendance,
-- custody, or device-command rows are created or modified by this script.
-- Application user IDs remain NULL; actor is the real database session identity.

BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
SET LOCAL idle_in_transaction_session_timeout = '30s';
SET LOCAL search_path = pg_catalog;
-- Fail rather than silently evaluating incomplete evidence through an app RLS view.
-- This does not alter any table policy or grant; use the reviewed maintenance session.
SET LOCAL row_security = off;
SET LOCAL application_name = 'incident-SC1851-paid-status-20261210';

DO $repair$
DECLARE
  v_incident constant text := 'SC1851_PAID_STATUS_20261210';
  v_action constant text := 'incident_paid_status_repair';
  v_note constant text :=
    '[INCIDENT:SC1851_PAID_STATUS_20261210] Restore confirmed payment status after approval downgrade;'
    ' confirmed payment923 Rp30000, posted outbox126515 and journal19666.'
    ' No identity, machine access, custody or attendance is inferred or created.';
  v_booking sport_center.sport_bookings%ROWTYPE;
  v_payment sport_center.sport_payments%ROWTYPE;
  v_outbox sport_center.payment_accounting_outbox%ROWTYPE;
  v_journal sport_center.accounting_journals%ROWTYPE;
  v_mirror public.sport_bookings%ROWTYPE;
  v_history sport_center.booking_history%ROWTYPE;
  v_booking_before jsonb;
  v_payment_before jsonb;
  v_outbox_before jsonb;
  v_journal_before jsonb;
  v_journal_lines_before jsonb;
  v_mirror_before jsonb;
  v_changed_at timestamptz := transaction_timestamp();
  v_actor text := 'database-session:' || session_user;
  v_existing_audit bigint;
  v_existing_history bigint;
  v_lines bigint;
  v_debit numeric;
  v_credit numeric;
  v_count bigint;
  v_history_id integer;
  v_audit_id integer;
BEGIN
  -- A row lock serializes duplicate repair attempts and existing booking writers.
  -- Financial evidence is locked too; no payment re-confirmation is performed.
  SELECT * INTO STRICT v_booking
    FROM sport_center.sport_bookings WHERE id = 1887 FOR UPDATE;
  SELECT * INTO STRICT v_payment
    FROM sport_center.sport_payments WHERE id = 923 FOR UPDATE;
  SELECT * INTO STRICT v_outbox
    FROM sport_center.payment_accounting_outbox WHERE id = 126515 FOR UPDATE;
  SELECT * INTO STRICT v_journal
    FROM sport_center.accounting_journals WHERE id = 19666 FOR UPDATE;
  SELECT * INTO STRICT v_mirror
    FROM public.sport_bookings WHERE id = 16301 FOR UPDATE;
  PERFORM 1 FROM sport_center.accounting_journal_lines
    WHERE journal_id = 19666 ORDER BY id FOR UPDATE;

  IF ROW(v_booking.id, v_booking.order_number, v_booking.source,
         v_booking.facility_id, v_booking.booking_date,
         v_booking.start_time, v_booking.end_time,
         v_booking.total_price, v_booking.grand_total, v_booking.net_amount,
         v_booking.down_payment, v_booking.paid_at,
         v_booking.approved_at, v_booking.group_ref, v_booking.booking_group_id,
         v_booking.membership_id, v_booking.membership_payment_id,
         v_booking.checked_in_at, v_booking.completed_at)
     IS DISTINCT FROM
     ROW(1887, 'SC-1851'::text, 'web'::text, 6, '2026-12-09'::text,
         '06:00'::text, '07:00'::text, 30000::numeric, 30000::numeric,
         30000::numeric, 0::numeric, TIMESTAMPTZ '2026-12-09 11:03:10.872+00',
         TIMESTAMPTZ '2026-12-09 11:05:47.651+00', NULL::text, NULL::integer,
         NULL::integer, NULL::integer, NULL::timestamptz, NULL::timestamptz)
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_BOOKING_EVIDENCE_CHANGED';
  END IF;

  IF ROW(v_payment.id, v_payment.booking_id, v_payment.status::text,
         v_payment.amount, v_payment.net_amount, v_payment.payment_type::text,
         v_payment.payment_method, v_payment.company_id,
         v_payment.confirmed_at, v_payment.updated_at)
     IS DISTINCT FROM
     ROW(923, 1887, 'confirmed'::text, 30000::numeric, 30000::numeric,
         'full_payment'::text, 'QRIS'::text, 1,
         TIMESTAMPTZ '2026-12-09 11:03:10.872+00',
         TIMESTAMPTZ '2026-12-09 11:03:41.550+00')
     OR (SELECT count(*) FROM sport_center.sport_payments WHERE booking_id=1887) <> 1
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_PAYMENT_EVIDENCE_CHANGED';
  END IF;

  IF ROW(v_outbox.id, v_outbox.booking_id, v_outbox.payment_id,
         v_outbox.event_type, v_outbox.status, v_outbox.amount,
         v_outbox.company_id, v_outbox.source_project,
         v_outbox.source_schema, v_outbox.source_table,
         v_outbox.processed_at, v_outbox.last_error)
     IS DISTINCT FROM
     ROW(126515, 1887, 923, 'payment_confirmed'::text, 'posted'::text,
         30000::numeric, 1, 'SPORT_CENTER'::text, 'sport_center'::text,
         'sport_payments'::text, TIMESTAMPTZ '2026-12-09 11:04:58.017064+00',
         NULL::text)
     OR (SELECT count(*) FROM sport_center.payment_accounting_outbox WHERE payment_id=923) <> 1
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_OUTBOX_EVIDENCE_CHANGED';
  END IF;

  IF ROW(v_journal.id, v_journal.booking_id, v_journal.payment_id,
         v_journal.order_number, v_journal.journal_type, v_journal.status,
         v_journal.is_reversal, v_journal.reversal_of_id,
         v_journal.debit_amount, v_journal.credit_revenue_amount,
         v_journal.credit_ppn_amount, v_journal.gross_amount,
         v_journal.company_id, v_journal.source_schema,
         v_journal.source_table, v_journal.source_id,
         v_journal.voided_at, v_journal.reversed_at)
     IS DISTINCT FROM
     ROW(19666, 1887, 923, 'SC-1851'::text, 'payment_confirmed'::text,
         'posted'::text, false, NULL::integer,
         30000::numeric, 30000::numeric, 0::numeric, 30000::numeric, 1,
         'sport_center'::text, 'sport_payments'::text, '923'::text,
         NULL::timestamptz, NULL::timestamptz)
     OR (SELECT count(*) FROM sport_center.accounting_journals
         WHERE payment_id=923 OR reversal_of_id=19666) <> 1
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_JOURNAL_EVIDENCE_CHANGED';
  END IF;

  SELECT count(*),
         coalesce(sum(amount) FILTER (WHERE line_type='debit'), 0),
         coalesce(sum(amount) FILTER (WHERE line_type='credit'), 0)
    INTO v_lines, v_debit, v_credit
    FROM sport_center.accounting_journal_lines WHERE journal_id=19666;
  IF ROW(v_lines, v_debit, v_credit)
     IS DISTINCT FROM ROW(2::bigint, 30000::numeric, 30000::numeric)
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_JOURNAL_LINES_CHANGED';
  END IF;

  IF ROW(v_mirror.id, v_mirror.sc_booking_id, v_mirror.booking_number,
         v_mirror.company_id, v_mirror.total_amount, v_mirror.payment_status,
         v_mirror.checked_in_at, v_mirror.cancelled_at)
     IS DISTINCT FROM
     ROW(16301, 1887, 'SC-1851'::text, 1, 30000::numeric, 'paid'::text,
         NULL::timestamptz, NULL::timestamptz)
     OR (SELECT count(*) FROM public.sport_bookings WHERE sc_booking_id=1887) <> 1
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_MIRROR_EVIDENCE_CHANGED';
  END IF;

  -- Absence checks are part of the SERIALIZABLE snapshot; a changed business
  -- context must be reviewed, never repaired by relaxing these guards.
  IF EXISTS (SELECT 1 FROM sport_center.booking_cancellations WHERE booking_id=1887)
     OR EXISTS (SELECT 1 FROM sport_center.booking_refund_requests WHERE booking_id=1887)
     OR EXISTS (SELECT 1 FROM sport_center.booking_refund_scope WHERE booking_id=1887)
     OR EXISTS (SELECT 1 FROM sport_center.booking_refund_payments
                WHERE booking_id=1887 OR payment_id=923)
     OR EXISTS (SELECT 1 FROM public.sport_refunds
                WHERE booking_id=16301 OR 1887=ANY(source_booking_ids)
                   OR 923=ANY(source_payment_ids))
     OR EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access WHERE booking_id=1887)
     OR EXISTS (SELECT 1 FROM sport_center.gym_vis_card_reservations WHERE booking_id=1887)
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_BUSINESS_CONTEXT_CHANGED';
  END IF;

  SELECT count(*) INTO v_existing_audit
    FROM sport_center.audit_logs
   WHERE action=v_action AND entity='booking' AND entity_id=1887
     AND "after"->>'incident_id'=v_incident;
  SELECT count(*) INTO v_existing_history
    FROM sport_center.booking_history
   WHERE booking_id=1887 AND note=v_note;

  IF v_existing_audit<>0 OR v_existing_history<>0 THEN
    IF v_existing_audit=1 AND v_existing_history=1
       AND v_booking.status::text='confirmed' AND v_mirror.status='confirmed'
       AND EXISTS (
         SELECT 1 FROM sport_center.audit_logs
          WHERE action=v_action AND entity='booking' AND entity_id=1887
            AND user_id IS NULL AND "after"->>'incident_id'=v_incident
            AND "before"->>'status'='pending_payment'
            AND "after"->>'status'='confirmed'
            AND "after"->>'payment_id'='923'
            AND "after"->>'outbox_id'='126515'
            AND "after"->>'journal_id'='19666')
       AND EXISTS (
         SELECT 1 FROM sport_center.booking_history
          WHERE booking_id=1887 AND note=v_note AND changed_by IS NULL
            AND from_status='pending_payment' AND to_status='confirmed')
    THEN
      RAISE NOTICE 'SC1851_REPAIR_ALREADY_APPLIED: no changes or repeated audit';
      RETURN;
    END IF;
    RAISE EXCEPTION 'SC1851_REPAIR_PARTIAL_OR_CONFLICTING_PRIOR_RECEIPT';
  END IF;

  SELECT * INTO STRICT v_history FROM sport_center.booking_history
   WHERE booking_id=1887 ORDER BY id DESC LIMIT 1 FOR UPDATE;
  IF ROW(v_booking.status::text, v_booking.updated_at, v_mirror.status,
         v_history.id, v_history.from_status, v_history.to_status,
         v_history.created_at)
     IS DISTINCT FROM
     ROW('pending_payment'::text, TIMESTAMPTZ '2026-12-09 11:05:47.651+00',
         'pending'::text, 3905, 'confirmed'::text, 'pending_payment'::text,
         TIMESTAMPTZ '2026-12-09 11:05:48.870454+00')
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_STATUS_OR_HISTORY_CHANGED';
  END IF;

  -- Full row comparisons stay inside this transaction; no personal fields are
  -- returned, printed, or copied into audit/history.
  v_booking_before := to_jsonb(v_booking);
  v_payment_before := to_jsonb(v_payment);
  v_outbox_before := to_jsonb(v_outbox);
  v_journal_before := to_jsonb(v_journal);
  SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]'::jsonb)
    INTO v_journal_lines_before
    FROM sport_center.accounting_journal_lines l WHERE journal_id=19666;
  v_mirror_before := to_jsonb(v_mirror);

  UPDATE sport_center.sport_bookings
     SET status='confirmed', updated_at=v_changed_at
   WHERE id=1887 AND order_number='SC-1851' AND status::text='pending_payment';
  GET DIAGNOSTICS v_count=ROW_COUNT;
  IF v_count<>1 THEN
    RAISE EXCEPTION 'SC1851_REPAIR_UPDATE_NOT_APPLIED';
  END IF;

  SELECT * INTO STRICT v_booking FROM sport_center.sport_bookings WHERE id=1887;
  SELECT * INTO STRICT v_mirror FROM public.sport_bookings WHERE id=16301;
  IF v_booking.status::text<>'confirmed' OR v_booking.updated_at<>v_changed_at
     OR (to_jsonb(v_booking)-ARRAY['status','updated_at']) IS DISTINCT FROM
        (v_booking_before-ARRAY['status','updated_at'])
     OR v_mirror.status<>'confirmed' OR v_mirror.updated_at<>v_changed_at
     OR (to_jsonb(v_mirror)-ARRAY['status','updated_at']) IS DISTINCT FROM
        (v_mirror_before-ARRAY['status','updated_at'])
     OR (SELECT to_jsonb(p) FROM sport_center.sport_payments p WHERE id=923)
          IS DISTINCT FROM v_payment_before
     OR (SELECT to_jsonb(o) FROM sport_center.payment_accounting_outbox o WHERE id=126515)
          IS DISTINCT FROM v_outbox_before
     OR (SELECT to_jsonb(j) FROM sport_center.accounting_journals j WHERE id=19666)
          IS DISTINCT FROM v_journal_before
     OR (SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]'::jsonb)
           FROM sport_center.accounting_journal_lines l WHERE journal_id=19666)
          IS DISTINCT FROM v_journal_lines_before
     OR EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access WHERE booking_id=1887)
     OR EXISTS (SELECT 1 FROM sport_center.gym_vis_card_reservations WHERE booking_id=1887)
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_POSTCONDITION_FAILED';
  END IF;

  INSERT INTO sport_center.booking_history
    (booking_id,from_status,to_status,changed_by,changed_by_name,note,created_at)
  VALUES
    (1887,'pending_payment','confirmed',NULL,v_actor,v_note,v_changed_at)
  RETURNING id INTO STRICT v_history_id;

  INSERT INTO sport_center.audit_logs
    (user_id,user_name,user_role,action,entity,entity_id,"before","after",
     ip_address,user_agent,created_at)
  VALUES
    (NULL,v_actor,'database-maintenance',v_action,'booking',1887,
     jsonb_build_object('incident_id',v_incident,'status','pending_payment',
       'updated_at',v_booking_before->'updated_at','history_id',3905,
       'mirror_id',16301,'mirror_status','pending'),
     jsonb_build_object('incident_id',v_incident,'status','confirmed',
       'updated_at',v_changed_at,'history_id',v_history_id,
       'mirror_id',16301,'mirror_status','confirmed',
       'payment_id',923,'payment_amount',30000,'outbox_id',126515,'journal_id',19666,
       'database_session_user',session_user,'database_current_role',current_user,
       'application_user_impersonated',false,'identity_or_attendance_created',false),
     NULL,'reviewed-one-off-sql:SC1851_PAID_STATUS_20261210',v_changed_at)
  RETURNING id INTO STRICT v_audit_id;

  IF (SELECT count(*) FROM sport_center.booking_history
       WHERE booking_id=1887 AND note=v_note)<>1
     OR (SELECT count(*) FROM sport_center.audit_logs
          WHERE action=v_action AND entity='booking' AND entity_id=1887
            AND "after"->>'incident_id'=v_incident)<>1
  THEN
    RAISE EXCEPTION 'SC1851_REPAIR_REQUIRED_AUDIT_NOT_UNIQUE';
  END IF;

  RAISE NOTICE 'SC1851_REPAIR_APPLIED: booking1887, history%, audit%; no access or attendance inferred',
    v_history_id,v_audit_id;
END;
$repair$;

COMMIT;
