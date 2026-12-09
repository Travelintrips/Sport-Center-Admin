-- The existing SECURITY INVOKER confirmation trigger inserts an outbox row.
-- Its table grants are already present; nextval requires only this sequence's USAGE.
BEGIN;

GRANT USAGE ON SEQUENCE sport_center.payment_accounting_outbox_id_seq
  TO sport_center_app;

COMMIT;
