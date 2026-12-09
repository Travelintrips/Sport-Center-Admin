-- The existing booking allocator calls setval before nextval to catch up with
-- imported SC-* order numbers. UPDATE is required only on this counter.
BEGIN;

GRANT UPDATE ON SEQUENCE sport_center.booking_order_no_seq
  TO sport_center_app;

COMMIT;
