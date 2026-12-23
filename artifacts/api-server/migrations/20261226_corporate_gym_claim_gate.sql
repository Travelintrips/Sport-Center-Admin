-- Source-only candidate. Does not enable any worker or authorize a device write.
BEGIN;
-- The general VMSC claim RPC must re-evaluate corporate authorization using the
-- current WIB date, committed invoice/AR and physical inventory, not a queued hint.
CREATE FUNCTION sport_center.cg_claim_allowed(p_command_id uuid,p_lease uuid DEFAULT NULL,p_replan boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
DECLARE q record; a record; c record; i record; snap record; actual_user jsonb; target integer;
        today date := (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
        n integer; past_due boolean; replacement_due boolean; company_active boolean; credit_enabled boolean;
BEGIN
 SELECT * INTO q FROM sport_center.x904_user_commands WHERE command_id=p_command_id;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_lease IS NULL THEN
    IF q.state<>'queued' OR q.attempts<>0 THEN RETURN false; END IF;
 ELSE
    IF p_replan OR q.state<>'claimed' OR q.attempts<>1 OR q.lease_token IS DISTINCT FROM p_lease
       OR q.leased_until IS NULL OR q.leased_until<=clock_timestamp() THEN RETURN false; END IF;
 END IF;
 IF q.payload->>'source' IS DISTINCT FROM 'CORPORATE_GYM_CONTRACT' THEN
   -- Corporate-only CREATE_USER remains held pending physical deny-first validation.
   IF q.payload ? 'corporateContractId' OR q.idempotency_key LIKE 'cg-%' OR EXISTS(
      SELECT 1 FROM sport_center.corporate_gym_device_assignments d WHERE d.device_serial=q.device_serial AND d.user_pin=q.user_pin
      UNION ALL SELECT 1 FROM sport_center.corporate_gym_new_enrollments d WHERE d.device_serial=q.device_serial AND d.user_pin=q.user_pin)
   THEN RETURN false; END IF;
   RETURN NOT p_replan AND p_lease IS NULL;
 END IF;
 IF q.device_serial<>'TDBD234200545' OR q.command_type NOT IN ('ACTIVATE_USER','SUSPEND_USER') THEN RETURN false; END IF;
 SELECT d.*,r.contract_id,r.replaced_at,x.target_group,x.replacement_id INTO a
 FROM sport_center.corporate_gym_access_actions x JOIN sport_center.corporate_gym_device_assignments d ON d.roster_id=x.roster_id
 JOIN sport_center.corporate_gym_roster_drafts r ON r.id=d.roster_id
 WHERE x.command_id=q.command_id AND x.action_key=q.idempotency_key AND d.device_serial=q.device_serial AND d.user_pin=q.user_pin
   AND d.roster_id::text=q.payload->>'rosterId' AND d.device_uid::text=q.payload->>'expectedUid' AND d.device_name=q.payload->>'expectedName'
   AND r.contract_id::text=q.payload->>'contractId' AND x.actor_id=q.requested_by;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT pg_try_advisory_xact_lock(904203,a.contract_id) THEN RETURN false; END IF;
 -- There is no proven general-purpose ENABLE_USER SDK route. A disabled
 -- account may not get group-1 authorization; its activation stays held.
 SELECT * INTO snap FROM sport_center.gym_x904_access_snapshots
 WHERE device_serial=q.device_serial ORDER BY snapshot_id DESC LIMIT 1;
 IF NOT FOUND OR snap.observed_at>clock_timestamp() OR snap.observed_at<clock_timestamp()-interval '5 min'
   OR jsonb_typeof(snap.users) IS DISTINCT FROM 'array' OR jsonb_array_length(snap.users)<>snap.user_count THEN RETURN false; END IF;
 SELECT count(*) INTO n FROM jsonb_array_elements(snap.users) j WHERE j->>'pin'=q.user_pin;
 IF n<>1 THEN RETURN false; END IF;
 SELECT j INTO actual_user FROM jsonb_array_elements(snap.users) j WHERE j->>'pin'=q.user_pin;
 IF actual_user->>'name' IS DISTINCT FROM a.device_name OR actual_user->>'role' IS DISTINCT FROM '0'
   OR COALESCE(actual_user->>'group','') NOT IN ('1','2') OR jsonb_typeof(actual_user->'enabled') IS DISTINCT FROM 'boolean'
   OR q.user_pin IN ('78','90','13','17','11','15','700') THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM sport_center.gym_x904_lan_users u WHERE u.device_serial=q.device_serial AND u.user_pin=q.user_pin
  AND u.device_uid=a.device_uid AND u.display_name=a.device_name AND u.device_role=0) THEN RETURN false; END IF;
 IF a.membership_id IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM sport_center.gym_x904_member_mapping m
  WHERE m.membership_id=a.membership_id AND m.device_serial=q.device_serial AND m.user_pin=q.user_pin AND m.status='verified')
  OR EXISTS(SELECT 1 FROM sport_center.sport_membership_payments m WHERE m.membership_id=a.membership_id
      AND (m.status IN ('pending_payment','waiting_confirmation') OR (m.status='confirmed' AND m.period_end::text>=today::text)))) THEN RETURN false; END IF;
 SELECT d.start_date,d.end_date,d.company_id,b.grace_days INTO c FROM sport_center.corporate_gym_contract_drafts d
 JOIN sport_center.corporate_gym_credit_approvals b ON b.contract_id=d.id WHERE d.id=a.contract_id;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT u.account_status='active',u.allow_monthly_billing INTO company_active,credit_enabled
 FROM sport_center.users u WHERE u.id=c.company_id AND u.account_type='company';
 IF NOT FOUND OR company_active IS NULL THEN RETURN false; END IF;
 SELECT EXISTS(SELECT 1 FROM sport_center.corporate_gym_replacement_requests r WHERE r.old_roster_id=a.roster_id
   AND r.contract_id=a.contract_id AND r.desired_effective_date<=today
   AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_replacement_completions x WHERE x.replacement_id=r.id)) INTO replacement_due;
 SELECT EXISTS(SELECT 1 FROM sport_center.corporate_gym_finance_requests f
   JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id JOIN sport_center.company_invoices v ON v.id=b.invoice_id
   WHERE f.contract_id=a.contract_id AND v.remaining_amount>0 AND today>b.due_on+c.grace_days) INTO past_due;
 IF a.replaced_at IS NOT NULL OR replacement_due OR NOT company_active OR today<c.start_date OR today>c.end_date OR past_due THEN target:=2;
 ELSE
   SELECT count(*) INTO n FROM sport_center.corporate_gym_finance_requests f
     JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id WHERE f.contract_id=a.contract_id AND today BETWEEN f.period_start AND f.period_end;
   IF n=0 THEN target:=2;
   ELSIF n<>1 THEN RETURN false;
   ELSE
     SELECT v.invoice_status::text AS status,v.remaining_amount,v.net_amount,v.pph_amount,b.due_on,e.status::text AS ar_status,
     (SELECT w.amount FROM sport_center.corporate_gym_withholding_allocations w WHERE w.finance_request_id=f.id) AS pph_allocated,
     (SELECT COALESCE(sum(s.settled_amount),0) FROM sport_center.corporate_gym_settlements s WHERE s.finance_request_id=f.id) AS settled
     INTO i FROM sport_center.corporate_gym_finance_requests f JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
     JOIN sport_center.company_invoices v ON v.id=b.invoice_id JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=f.id
     JOIN public.accounting_entries e ON e.id=p.public_entry_id
     WHERE f.contract_id=a.contract_id AND today BETWEEN f.period_start AND f.period_end;
     IF NOT FOUND OR i.ar_status<>'posted' OR i.remaining_amount IS NULL OR i.remaining_amount<0 THEN RETURN false; END IF;
     IF i.status IN ('cancelled','voided') THEN target:=2;
     ELSIF i.remaining_amount=0 THEN
       IF i.status='paid' AND i.net_amount=i.settled AND (i.pph_amount=0 OR i.pph_amount=i.pph_allocated) THEN target:=1; ELSE RETURN false; END IF;
     ELSIF i.status NOT IN ('unpaid','partial_paid') THEN RETURN false;
     ELSIF credit_enabled IS TRUE AND today<=i.due_on+c.grace_days THEN target:=1;
     ELSE target:=2; END IF;
   END IF;
 END IF;
 IF p_replan THEN RETURN COALESCE(target<>a.target_group,false); END IF;
 RETURN COALESCE(target=a.target_group AND ((target=1 AND q.command_type='ACTIVATE_USER' AND actual_user->>'enabled'='true')
    OR (target=2 AND q.command_type='SUSPEND_USER')),false);
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_claim_allowed(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,sport_center_app;
-- Only cancel a never-claimed action when the authoritative direction changed.
-- Snapshot/identity failures alone do not permit cancellation or blind replay.
CREATE FUNCTION sport_center.cg_cancel_stale_queued(p_command_id uuid,p_actor int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sport_center.users WHERE id=p_actor) THEN RETURN false; END IF;
 PERFORM 1 FROM sport_center.x904_user_commands WHERE command_id=p_command_id AND state='queued' AND attempts=0 FOR UPDATE;
 IF NOT FOUND OR NOT sport_center.cg_claim_allowed(p_command_id,NULL,true) THEN RETURN false; END IF;
 UPDATE sport_center.x904_user_commands SET state='cancelled',completed_at=clock_timestamp(),
  result=jsonb_build_object('errorCode','CG_ENTITLEMENT_CHANGED_BEFORE_CLAIM','readBackConfirmed',false,'deviceCommandIssued',false,'cancelledBy',p_actor)
 WHERE command_id=p_command_id AND state='queued' AND attempts=0;
 RETURN FOUND;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_cancel_stale_queued(uuid,int) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION sport_center.cg_cancel_stale_queued(uuid,int) TO sport_center_app;
-- VMSC uses its existing evidence role over the separately configured DEV
-- connection. The check is read-only and binds the exact still-valid lease.
CREATE FUNCTION sport_center.cg_revalidate_claimed_command(p_command_id uuid,p_lease uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF session_user NOT IN ('x904_vmsc_evidence_login','postgres') OR p_lease IS NULL THEN RETURN false; END IF;
 RETURN sport_center.cg_claim_allowed(p_command_id,p_lease,false);
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_revalidate_claimed_command(uuid,uuid) FROM PUBLIC,anon,authenticated,sport_center_app;
DO $cg$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='x904_vmsc_evidence_login') THEN
   GRANT EXECUTE ON FUNCTION sport_center.cg_revalidate_claimed_command(uuid,uuid) TO x904_vmsc_evidence_login;
 END IF;
END $cg$;
-- Cover both existing claim overloads as well as any future direct state update.
-- Skip stale candidates in generic claim so unrelated existing jobs can proceed.
CREATE FUNCTION sport_center.cg_guard_claim_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF OLD.state='queued' AND NEW.state='claimed' AND NOT sport_center.cg_claim_allowed(OLD.command_id) THEN RETURN NULL; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_guard_claim_transition() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cg_claim_guard BEFORE UPDATE OF state ON sport_center.x904_user_commands
 FOR EACH ROW EXECUTE FUNCTION sport_center.cg_guard_claim_transition();
-- Exact no-argument CST-DEV claim RPC shape, unchanged authorization/lease.
CREATE OR REPLACE FUNCTION sport_center.x904_claim_user_command() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
DECLARE c record;
BEGIN
 IF session_user NOT IN ('x904_vmsc_evidence_login','postgres') THEN RAISE EXCEPTION 'X904_WORKER_UNAUTHORIZED'; END IF;
 WITH candidate AS (
   SELECT command_id FROM sport_center.x904_user_commands
   WHERE device_serial='TDBD234200545' AND state='queued' AND attempts=0 AND sport_center.cg_claim_allowed(command_id)
   ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1
 )
 UPDATE sport_center.x904_user_commands q SET state='claimed',lease_token=gen_random_uuid(),leased_until=now()+interval '120 seconds',attempts=attempts+1
 FROM candidate WHERE q.command_id=candidate.command_id RETURNING q.command_id,q.command_type,q.user_pin,q.payload,q.lease_token INTO c;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('commandId',c.command_id,'commandType',c.command_type,'userPin',c.user_pin,'payload',c.payload,
 'leaseToken',c.lease_token,'deviceSerial','TDBD234200545');
END $cg$;
REVOKE ALL ON FUNCTION sport_center.x904_claim_user_command() FROM PUBLIC,anon,authenticated;
COMMIT;
