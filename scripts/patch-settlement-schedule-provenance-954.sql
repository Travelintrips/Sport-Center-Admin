-- Issue #954: manual reviewed patch; NOT an automatic migration.
-- In an explicit transaction, a DBA must set a reviewed baseline fingerprint:
-- SET LOCAL sport_center.reviewed_schedule_resolver_md5 = '<approved md5>';
-- Do not apply until full trigger-chain review and environment approval.
DO $patch$
DECLARE
  definition text;
  baseline text := current_setting('sport_center.reviewed_schedule_resolver_md5', true);
  known_anchor constant text := '             settlement_rule_version = v_rule_version' || chr(10) ||
                                '       WHERE id = p_payment_id';
  unknown_anchor constant text := '                settlement_rule_version = NULL' || chr(10) ||
                                  '          WHERE id = p_payment_id';
  known_replacement constant text := $sql$             settlement_rule_version = v_rule_version
       WHERE id = p_payment_id;
      -- Keep capture metadata out of the posted-journal sync UPDATE. The
      -- canonical receipt remains locked by the resolver in this transaction.
      UPDATE sport_center.sport_payments
         SET provider_metadata = jsonb_set(
               COALESCE(v_payment.provider_metadata, '{}'::jsonb),
               '{settlement_schedule}',
               jsonb_build_object(
                 'config_id', v_rule_id,
                 'rule_version', v_rule_version,
                 'payment_date', v_payment_date,
                 'expected_settlement_date', v_expected_settlement_date
               ), true)
       WHERE id = p_payment_id$sql$;
  unknown_replacement constant text := $sql$                settlement_rule_version = NULL
          WHERE id = p_payment_id;
         UPDATE sport_center.sport_payments
            SET provider_metadata = CASE
                  WHEN jsonb_typeof(v_payment.provider_metadata) = 'object'
                  THEN v_payment.provider_metadata - 'settlement_schedule'
                  ELSE v_payment.provider_metadata
                END
          WHERE id = p_payment_id$sql$;
  validation_anchor constant text := '      v_payment_date := (COALESCE(';
  validation_replacement constant text := $sql$      IF v_payment.provider_metadata IS NOT NULL
         AND jsonb_typeof(v_payment.provider_metadata) <> 'object' THEN
        RAISE EXCEPTION 'CANONICAL_PROVIDER_METADATA_NOT_OBJECT';
      END IF;

      v_payment_date := (COALESCE($sql$;
BEGIN
  SELECT pg_get_functiondef('sport_center.resolve_and_persist_payment_metadata(integer)'::regprocedure)
    INTO definition;
  IF baseline IS NULL OR baseline !~ '^[0-9a-f]{32}$' OR md5(definition) <> baseline THEN
    RAISE EXCEPTION 'SCHEDULE_RESOLVER_BASELINE_MISMATCH';
  END IF;
  IF length(definition)-length(replace(definition,known_anchor,'')) <> length(known_anchor)
     OR length(definition)-length(replace(definition,unknown_anchor,'')) <> length(unknown_anchor)
     OR length(definition)-length(replace(definition,validation_anchor,'')) <> length(validation_anchor)
     OR strpos(definition, 'settlement_schedule') <> 0 THEN
    RAISE EXCEPTION 'SCHEDULE_RESOLVER_ANCHOR_MISMATCH';
  END IF;
  -- Existing settlement_config_id is historical capture/fee provenance.
  -- This separate schedule object follows the date-effective rule. No fees,
  -- identity, grants, RLS policies, or accounting journals are rewritten here.
  EXECUTE replace(replace(replace(definition,known_anchor,known_replacement),
                          unknown_anchor,unknown_replacement),
                          validation_anchor,validation_replacement);
END
$patch$;
