-- Actual source functions, candidate patches, synthetic records only.
DO $actual$
DECLARE batch bigint; gross numeric; fee numeric; net numeric; settle_date date;
BEGIN
 PERFORM set_config('sport_center.allow_posted_payment_metadata_correction','on',true);
 PERFORM set_config('sport_center.allow_posted_accounting_metadata_correction','on',true);
 UPDATE sport_center.sport_bookings SET paid_at='2026-12-01 12:00+07' WHERE id=1;
 UPDATE sport_center.sport_payments SET paid_at='2026-12-01 12:00+07',confirmed_at='2026-12-01 12:00+07' WHERE id=1;
 UPDATE sport_center.sport_membership_payments SET payment_date='2026-12-01',confirmed_at='2026-12-01 12:00+07',updated_at=now() WHERE id=1;
 SELECT amount,mdr_amount,net_amount,expected_settlement_date::date INTO gross,fee,net,settle_date
 FROM sport_center.sport_payments WHERE id=1;
 IF NOT EXISTS (
  SELECT 1 FROM public.sport_payments p JOIN sport_center.sport_payments c ON c.id=p.source_payment_id
  JOIN public.accounting_entries e ON e.id=p.entry_id
  WHERE c.id=1 AND p.amount=c.amount AND p.paid_at=c.paid_at
    AND p.provider_code=c.payment_provider::text AND p.method=c.payment_method
    AND p.posting_status='posted' AND e.status='posted'
    AND e.total_debit=gross AND e.total_credit=gross AND e.date=DATE '2026-11-24'
 ) OR (SELECT count(*) FROM public.sport_payments)<>1 THEN RAISE EXCEPTION 'PUBLIC_PROJECTION_OR_POSTED_ENTRY_MISMATCH'; END IF;
 IF settle_date IS DISTINCT FROM DATE '2026-12-02' THEN RAISE EXCEPTION 'CORRECTED_SETTLEMENT_DATE_MISMATCH'; END IF;
 BEGIN
  PERFORM sport_center.create_payment_settlement_batch('synthetic',1,'mandiri_direct','synthetic-bank',DATE '2026-11-25',ARRAY[1],'fixture');
  RAISE EXCEPTION 'STALE_PRIMARY_UNEXPECTED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'SC954_SETTLEMENT_DATE_CHANGED' THEN RAISE; END IF; END;
 SELECT sport_center.create_payment_settlement_batch('synthetic',1,'mandiri_direct','synthetic-bank',settle_date,ARRAY[1],'fixture') INTO batch;
 IF NOT EXISTS (SELECT 1 FROM sport_center.payment_settlement_batches b WHERE b.id=batch AND b.status='calculated'
   AND b.gross_amount=gross AND b.mdr_amount=fee AND b.net_amount=net AND b.settlement_date=settle_date)
 OR (SELECT count(*) FROM sport_center.payment_settlement_items i WHERE i.settlement_id=batch AND i.payment_id=1 AND i.item_status='active')<>1
 THEN RAISE EXCEPTION 'ACTUAL_BATCH_FEE_OR_ITEM_MISMATCH'; END IF;
 IF sport_center.create_payment_settlement_batch('synthetic',1,'mandiri_direct','synthetic-bank',settle_date,ARRAY[1],'fixture')<>batch
 THEN RAISE EXCEPTION 'ACTUAL_BATCH_RETRY_MISMATCH'; END IF;
 BEGIN
  PERFORM sport_center.create_payment_settlement_supplemental_batch(1,'mandiri_direct','synthetic-bank',settle_date+1,'fixture-old',ARRAY[1],'fixture');
  RAISE EXCEPTION 'STALE_SUPPLEMENTAL_UNEXPECTED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'SC954_SETTLEMENT_DATE_CHANGED' THEN RAISE; END IF; END;
END $actual$;
\echo SC954_ACTUAL_SOURCE_QRIS_MIRROR_AND_BATCH=PASS
