-- The existing invoker trigger projects only status and update time.
-- Match the canonical booking bridge and its single approved facility owner.
-- A stale projected status is readable for UPDATE, but the new status must
-- equal the current source booking; amounts, identity and payment fields stay closed.
BEGIN;

DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class
    WHERE oid = 'public.sport_bookings'::regclass
      AND relrowsecurity IS TRUE
  ) THEN
    RAISE EXCEPTION 'BOOKING_MIRROR_RLS_REQUIRED: public.sport_bookings';
  END IF;
END;
$guard$;

GRANT SELECT (sc_booking_id)
  ON TABLE public.sport_bookings TO sport_center_app;
GRANT UPDATE (status, updated_at)
  ON TABLE public.sport_bookings TO sport_center_app;

DROP POLICY IF EXISTS sport_center_app_booking_mirror_read ON public.sport_bookings;
CREATE POLICY sport_center_app_booking_mirror_read
  ON public.sport_bookings
  FOR SELECT TO sport_center_app
  USING (
    EXISTS (
      SELECT 1
      FROM sport_center.sport_bookings source_booking
      JOIN sport_center.facility_company_mappings mapping
        ON mapping.facility_id = source_booking.facility_id
       AND mapping.is_active IS TRUE
       AND mapping.approval_status = 'OWNER_APPROVED'
      WHERE source_booking.id = sport_bookings.sc_booking_id
        AND source_booking.order_number = sport_bookings.booking_number
      GROUP BY source_booking.id
      HAVING COUNT(*) = 1
         AND MIN(mapping.company_id) = sport_bookings.company_id
    )
  );

DROP POLICY IF EXISTS sport_center_app_booking_mirror_status ON public.sport_bookings;
CREATE POLICY sport_center_app_booking_mirror_status
  ON public.sport_bookings
  FOR UPDATE TO sport_center_app
  USING (
    EXISTS (
      SELECT 1
      FROM sport_center.sport_bookings source_booking
      JOIN sport_center.facility_company_mappings mapping
        ON mapping.facility_id = source_booking.facility_id
       AND mapping.is_active IS TRUE
       AND mapping.approval_status = 'OWNER_APPROVED'
      WHERE source_booking.id = sport_bookings.sc_booking_id
        AND source_booking.order_number = sport_bookings.booking_number
      GROUP BY source_booking.id
      HAVING COUNT(*) = 1
         AND MIN(mapping.company_id) = sport_bookings.company_id
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM sport_center.sport_bookings source_booking
      JOIN sport_center.facility_company_mappings mapping
        ON mapping.facility_id = source_booking.facility_id
       AND mapping.is_active IS TRUE
       AND mapping.approval_status = 'OWNER_APPROVED'
      WHERE source_booking.id = sport_bookings.sc_booking_id
        AND source_booking.order_number = sport_bookings.booking_number
        AND sport_bookings.status = CASE source_booking.status::text
          WHEN 'cancelled' THEN 'cancelled'
          WHEN 'completed' THEN 'completed'
          WHEN 'confirmed' THEN 'confirmed'
          WHEN 'rejected' THEN 'cancelled'
          WHEN 'expired' THEN 'cancelled'
          WHEN 'pending_payment' THEN 'pending'
          WHEN 'waiting_confirmation' THEN 'pending'
          WHEN 'waiting_admin_approval' THEN 'pending'
          ELSE source_booking.status::text
        END
      GROUP BY source_booking.id
      HAVING COUNT(*) = 1
         AND MIN(mapping.company_id) = sport_bookings.company_id
    )
  );

COMMIT;
