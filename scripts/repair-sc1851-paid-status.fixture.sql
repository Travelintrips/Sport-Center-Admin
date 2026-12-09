-- Synthetic PostgreSQL17 fixture for the one-off SC1851 repair.
-- Enum labels and relevant column types/nullability match the read-only PROD
-- catalog inspected 2026-12-10. Unrelated product columns/constraints are omitted.
-- All contact/identity content below is synthetic; no customer rows were copied.
-- The source status cascade and refund guards use the actual inspected trigger
-- semantics. This fixture is never a production migration.
DROP SCHEMA IF EXISTS sport_center CASCADE;
DROP TABLE IF EXISTS public.sport_refunds CASCADE;
DROP TABLE IF EXISTS public.sport_bookings CASCADE;
CREATE SCHEMA sport_center;

CREATE TYPE sport_center.booking_status AS ENUM
 ('pending_payment','waiting_confirmation','paid','confirmed','completed',
  'cancelled','rejected','expired','refunded','waiting_admin_approval');
CREATE TYPE sport_center.payment_status AS ENUM
 ('pending','confirmed','rejected','waiting_confirmation');
CREATE TYPE sport_center.payment_type AS ENUM ('dp','pelunasan','full_payment');

CREATE TABLE sport_center.sport_bookings (
 id integer PRIMARY KEY,
 order_number text NOT NULL UNIQUE,
 source text,
 facility_id integer NOT NULL,
 booking_date text NOT NULL,
 start_time text NOT NULL,
 end_time text NOT NULL,
 total_price numeric NOT NULL,
 grand_total numeric,
 net_amount numeric,
 down_payment numeric NOT NULL DEFAULT 0,
 paid_at timestamptz,
 approved_at timestamptz,
 group_ref text,
 booking_group_id integer,
 membership_id integer,
 membership_payment_id integer,
 checked_in_at timestamptz,
 completed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 status sport_center.booking_status NOT NULL DEFAULT 'pending_payment',
 customer_name text NOT NULL,
 customer_email text NOT NULL,
 customer_phone text NOT NULL,
 notes text,
 approved_by_admin_phone text,
 additional_charges jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE sport_center.sport_payments (
 id integer PRIMARY KEY,
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 status sport_center.payment_status NOT NULL DEFAULT 'pending',
 amount numeric NOT NULL,
 net_amount numeric NOT NULL DEFAULT 0,
 payment_type sport_center.payment_type NOT NULL DEFAULT 'full_payment',
 payment_method text,
 company_id integer,
 confirmed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 proof_url text,
 provider_metadata jsonb NOT NULL DEFAULT '{}',
 settlement_status text NOT NULL DEFAULT 'unsettled'
);
CREATE TABLE sport_center.payment_accounting_outbox (
 id integer PRIMARY KEY,
 booking_id integer,
 payment_id integer NOT NULL REFERENCES sport_center.sport_payments(id),
 event_type text NOT NULL DEFAULT 'payment_confirmed',
 status text NOT NULL DEFAULT 'pending',
 amount numeric,
 company_id integer,
 source_project text NOT NULL,
 source_schema text NOT NULL,
 source_table text NOT NULL,
 attempts integer NOT NULL DEFAULT 0,
 processed_at timestamptz,
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sport_center.accounting_journals (
 id integer PRIMARY KEY,
 booking_id integer REFERENCES sport_center.sport_bookings(id),
 payment_id integer REFERENCES sport_center.sport_payments(id),
 order_number text NOT NULL,
 journal_type text NOT NULL,
 status text NOT NULL,
 is_reversal boolean NOT NULL DEFAULT false,
 reversal_of_id integer REFERENCES sport_center.accounting_journals(id),
 debit_amount numeric NOT NULL,
 credit_revenue_amount numeric NOT NULL,
 credit_ppn_amount numeric NOT NULL,
 gross_amount numeric,
 company_id integer,
 source_schema text,
 source_table text,
 source_id text,
 posted_at timestamptz,
 voided_at timestamptz,
 reversed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz,
 notes text
);
CREATE TABLE sport_center.accounting_journal_lines (
 id integer PRIMARY KEY,
 journal_id integer NOT NULL REFERENCES sport_center.accounting_journals(id),
 line_type text NOT NULL,
 account_code text NOT NULL,
 account_name text NOT NULL,
 amount numeric NOT NULL,
 description text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.sport_bookings (
 id integer PRIMARY KEY,
 sc_booking_id integer REFERENCES sport_center.sport_bookings(id),
 booking_number text NOT NULL,
 company_id integer,
 total_amount numeric NOT NULL,
 payment_status text NOT NULL,
 status text NOT NULL,
 checked_in_at timestamptz,
 cancelled_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 customer_name text NOT NULL,
 customer_phone text,
 customer_email text,
 notes text
);
CREATE SEQUENCE sport_center.booking_history_id_seq START WITH 4000;
CREATE TABLE sport_center.booking_history (
 id integer PRIMARY KEY DEFAULT nextval('sport_center.booking_history_id_seq'),
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 from_status text,
 to_status text NOT NULL,
 changed_by integer,
 changed_by_name text,
 note text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE sport_center.audit_logs_id_seq START WITH 7000;
CREATE TABLE sport_center.audit_logs (
 id integer PRIMARY KEY DEFAULT nextval('sport_center.audit_logs_id_seq'),
 user_id integer,
 user_name text,
 user_role text,
 action text NOT NULL,
 entity text,
 entity_id integer,
 "before" jsonb,
 "after" jsonb,
 ip_address text,
 user_agent text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sport_center.booking_groups (group_ref text PRIMARY KEY);
CREATE TABLE sport_center.booking_cancellations (
 id integer PRIMARY KEY,
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id)
);
CREATE TABLE sport_center.booking_refund_requests (
 id integer PRIMARY KEY,
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 group_ref text,
 status text NOT NULL DEFAULT 'pending'
);
CREATE TABLE sport_center.booking_refund_scope (
 request_id integer NOT NULL REFERENCES sport_center.booking_refund_requests(id),
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 PRIMARY KEY(request_id,booking_id)
);
CREATE TABLE sport_center.booking_refund_payments (
 request_id integer NOT NULL REFERENCES sport_center.booking_refund_requests(id),
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 payment_id integer NOT NULL REFERENCES sport_center.sport_payments(id),
 PRIMARY KEY(request_id,payment_id)
);
CREATE TABLE public.sport_refunds (
 id integer PRIMARY KEY,
 booking_id integer NOT NULL REFERENCES public.sport_bookings(id),
 source_booking_ids integer[],
 source_payment_ids integer[],
 status text NOT NULL DEFAULT 'pending'
);
CREATE TABLE sport_center.x904_nonmember_daily_access (
 access_id bigint PRIMARY KEY,
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 access_state text NOT NULL DEFAULT 'pending'
);
CREATE TABLE sport_center.gym_vis_card_reservations (
 id bigint PRIMARY KEY,
 booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id),
 payment_id integer NOT NULL REFERENCES sport_center.sport_payments(id),
 state text NOT NULL DEFAULT 'reserved'
);
CREATE TABLE sport_center.x904_user_commands (id text PRIMARY KEY, state text NOT NULL);

-- Exact inspected source-to-public mirror status mapping. Normal production
-- behavior, not a test substitute for a second explicit repair UPDATE.
CREATE FUNCTION sport_center.cascade_update_public_booking()
 RETURNS trigger LANGUAGE plpgsql
 SET search_path TO 'pg_catalog','sport_center','public','ai_platform','pg_temp'
AS $function$
BEGIN
 UPDATE public.sport_bookings
 SET status=CASE NEW.status::text
   WHEN 'cancelled' THEN 'cancelled'
   WHEN 'completed' THEN 'completed'
   WHEN 'confirmed' THEN 'confirmed'
   WHEN 'rejected' THEN 'cancelled'
   WHEN 'expired' THEN 'cancelled'
   WHEN 'pending_payment' THEN 'pending'
   WHEN 'waiting_confirmation' THEN 'pending'
   WHEN 'waiting_admin_approval' THEN 'pending'
   ELSE NEW.status::text END,
 updated_at=NOW()
 WHERE sc_booking_id=NEW.id;
 RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_cascade_update_public_booking
 AFTER UPDATE OF status ON sport_center.sport_bookings
 FOR EACH ROW EXECUTE FUNCTION sport_center.cascade_update_public_booking();

CREATE FUNCTION sport_center.guard_refunded_booking_status()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog','sport_center'
AS $function$
BEGIN
 IF OLD.status::text='refunded' AND NEW.status IS DISTINCT FROM OLD.status THEN
   RAISE EXCEPTION 'BOOKING_REFUND_FINAL' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$function$;
CREATE TRIGGER guard_completed_booking_refund
 BEFORE UPDATE OF status ON sport_center.sport_bookings
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_refunded_booking_status();

CREATE FUNCTION sport_center.guard_refunded_booking_mirror()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'pg_catalog','sport_center','public'
AS $function$
BEGIN
 IF EXISTS(SELECT 1 FROM sport_center.booking_refund_scope s
           JOIN sport_center.booking_refund_requests r ON r.id=s.request_id
           WHERE s.booking_id=OLD.sc_booking_id AND r.status='completed') THEN
   IF TG_OP='DELETE' THEN
     RAISE EXCEPTION 'REFUNDED_BOOKING_MIRROR_IMMUTABLE' USING ERRCODE='23514';
   END IF;
   IF ROW(NEW.sc_booking_id,NEW.company_id,NEW.status,NEW.payment_status)
      IS DISTINCT FROM ROW(OLD.sc_booking_id,OLD.company_id,OLD.status,OLD.payment_status) THEN
     RAISE EXCEPTION 'REFUNDED_BOOKING_MIRROR_IMMUTABLE' USING ERRCODE='23514';
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$function$;
CREATE TRIGGER guard_refunded_booking_mirror
 BEFORE DELETE OR UPDATE ON public.sport_bookings
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_refunded_booking_mirror();

INSERT INTO sport_center.sport_bookings
 (id,order_number,source,facility_id,booking_date,start_time,end_time,
  total_price,grand_total,net_amount,down_payment,paid_at,approved_at,
  created_at,updated_at,status,customer_name,customer_email,customer_phone,
  notes,approved_by_admin_phone,additional_charges)
VALUES
 (1887,'SC-1851','web',6,'2026-12-09','06:00','07:00',30000,30000,30000,0,
  '2026-12-09 11:03:10.872+00','2026-12-09 11:05:47.651+00',
  '2026-12-09 11:02:34.571332+00','2026-12-09 11:05:47.651+00',
  'pending_payment','Synthetic incident fixture','fixture@example.invalid',
  'SYNTHETIC-PHONE','preserve synthetic note','SYNTHETIC-APPROVER',
  '[{"description":"synthetic protected field","amount":0}]'),
 (1888,'QA-UNRELATED','admin',6,'2026-12-09','08:00','09:00',35000,35000,35000,0,
  NULL,NULL,'2026-12-08 00:00+00','2026-12-08 00:00+00',
  'pending_payment','Synthetic unrelated fixture','unrelated@example.invalid',
  'SYNTHETIC-OTHER',NULL,NULL,'[]');

INSERT INTO sport_center.sport_payments
 (id,booking_id,status,amount,net_amount,payment_type,payment_method,company_id,
  confirmed_at,created_at,updated_at,proof_url,provider_metadata)
VALUES
 (923,1887,'confirmed',30000,30000,'full_payment','QRIS',1,
  '2026-12-09 11:03:10.872+00','2026-12-09 11:03:15.351+00',
  '2026-12-09 11:03:41.550+00','https://example.invalid/synthetic-proof',
  '{"synthetic":true,"mustRemain":"unchanged"}');

INSERT INTO sport_center.payment_accounting_outbox
 (id,booking_id,payment_id,event_type,status,amount,company_id,
  source_project,source_schema,source_table,attempts,processed_at)
VALUES
 (126515,1887,923,'payment_confirmed','posted',30000,1,
  'SPORT_CENTER','sport_center','sport_payments',1,
  '2026-12-09 11:04:58.017064+00');

INSERT INTO sport_center.accounting_journals
 (id,booking_id,payment_id,order_number,journal_type,status,is_reversal,
  debit_amount,credit_revenue_amount,credit_ppn_amount,gross_amount,
  company_id,source_schema,source_table,source_id,notes)
VALUES
 (19666,1887,923,'SC-1851','payment_confirmed','posted',false,
  30000,30000,0,30000,1,'sport_center','sport_payments','923',
  'Synthetic journal; posted_at intentionally remains NULL as observed');

INSERT INTO sport_center.accounting_journal_lines
 (id,journal_id,line_type,account_code,account_name,amount)
VALUES
 (1,19666,'debit','SYNTHETIC-DR','Synthetic debit',30000),
 (2,19666,'credit','SYNTHETIC-CR','Synthetic credit',30000);

INSERT INTO public.sport_bookings
 (id,sc_booking_id,booking_number,company_id,total_amount,payment_status,status,
  created_at,updated_at,customer_name,customer_phone,customer_email,notes)
VALUES
 (16301,1887,'SC-1851',1,30000,'paid','pending',
  '2026-12-09 11:02:34.571332+00','2026-12-09 11:05:47.651+00',
  'Synthetic incident fixture','SYNTHETIC-PHONE','fixture@example.invalid',
  'Preserve mirror metadata'),
 (16302,1888,'QA-UNRELATED',1,35000,'unpaid','pending',
  '2026-12-08 00:00+00','2026-12-08 00:00+00',
  'Synthetic unrelated fixture','SYNTHETIC-OTHER','unrelated@example.invalid',NULL);

INSERT INTO sport_center.booking_history
 (id,booking_id,from_status,to_status,changed_by,changed_by_name,note,created_at)
VALUES
 (3905,1887,'confirmed','pending_payment',NULL,'Synthetic prior process',
  'Synthetic approval downgrade','2026-12-09 11:05:48.870454+00');
