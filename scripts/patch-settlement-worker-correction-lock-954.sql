-- Issue #954. Manual, reviewed worker-lock patch only. Not a migration.
-- Caller sets sport_center.reviewed_settlement_worker_md5 to a JSON object
-- mapping the three routine names to independently reviewed fingerprints.
-- All three definitions must match before this transaction can commit.
DO $patch$
DECLARE
 routine_name text;
 signature text;
 definition text;
 reviewed jsonb := current_setting('sport_center.reviewed_settlement_worker_md5',true)::jsonb;
 anchor constant text := 'v_input_count :=';
 addition constant text := $body$
      -- Lock canonical receipts in deterministic ID order before group
      -- validation/fee calculation. Admin date UPDATE takes a conflicting row
      -- lock. Revalidate the requested date AFTER waiting, including legacy
      -- direct entry so an old candidate cannot be allocated after correction.
      PERFORM p.id FROM sport_center.sport_payments p
       WHERE p.id = ANY(p_payment_ids)
       ORDER BY p.id FOR UPDATE OF p;
      IF EXISTS (
        SELECT 1 FROM sport_center.sport_payments p
         WHERE p.id=ANY(p_payment_ids)
           AND p.expected_settlement_date::text IS DISTINCT FROM p_settlement_date::text
      ) THEN RAISE EXCEPTION 'SC954_SETTLEMENT_DATE_CHANGED'; END IF;
      v_input_count :=$body$;
BEGIN
 IF reviewed IS NULL OR jsonb_typeof(reviewed)<>'object' THEN
  RAISE EXCEPTION 'SC954_WORKER_REVIEWED_BASELINE_REQUIRED';
 END IF;
 FOREACH routine_name IN ARRAY ARRAY['create_payment_settlement_batch','create_payment_settlement_batch_legacy','create_payment_settlement_supplemental_batch'] LOOP
  signature := 'sport_center.'||routine_name||CASE
    WHEN routine_name='create_payment_settlement_supplemental_batch' THEN '(integer,text,text,date,text,integer[],text)'
    ELSE '(text,integer,text,text,date,integer[],text)' END;
  SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
  IF coalesce(reviewed->>routine_name,'') !~ '^[0-9a-f]{32}$'
     OR md5(definition) IS DISTINCT FROM reviewed->>routine_name
     OR length(definition)-length(replace(definition,anchor,''))<>length(anchor)
     OR position('SC954_SETTLEMENT_DATE_CHANGED' IN definition)>0
  THEN RAISE EXCEPTION 'SC954_WORKER_BASELINE_OR_ANCHOR_MISMATCH: %',routine_name; END IF;
  EXECUTE replace(definition,anchor,addition);
 END LOOP;
END $patch$;
