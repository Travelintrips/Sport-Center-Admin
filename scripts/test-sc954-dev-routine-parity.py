#!/usr/bin/env python3
"""Local-only DEV routine parity probe. No live rows, DDL, or grants."""
import argparse
import base64
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import uuid
from urllib.parse import parse_qs, unquote, urlsplit

REPO = "Travelintrips/Sport-Center-Admin"
SERVICE = "sc-pr905-dev-staging.service"
DATABASE = "sc954_schedule_isolated"
# Exact reviewed CST-DEV post-PR955 routine fingerprints (pg_get_functiondef text).
DEV_PROJECT = "xssrfshdrtdfupgqwfdw"
POST_PATCH_SHA256 = {
    "create_payment_settlement_batch": "e4b1d1cf4105df08a9458cda226f374855ef6aea0c83e07277d1e8d5d2dd95c0",
    "create_payment_settlement_batch_legacy": "26c871d5c1df30d327e096555e647cd947deb1b854a96aaebfa3e236fa6de81c",
    "create_payment_settlement_supplemental_batch": "d6c5524da64393bf51600e6a1ac8c7959ba9b23435b2392a2e8bf778945aae30",
    "resolve_and_persist_payment_metadata": "e41267c049fb0b0f1b8e03b4e418bd9d1032bc3e7848cc274f85657d3b71317f",
    "sync_membership_payment_to_canonical": "0a5dea95b32c2b1d7e11ef55a2348113041f0381ae36ed56bf27ac1e6549af91",
}
FILES = (
    "test-membership-date-preserve-capture-954.sql",
    "patch-settlement-schedule-provenance-954.sql",
    "patch-membership-date-preserve-capture-954.sql",
    "patch-settlement-worker-correction-lock-954.sql",
    "sc954-dev-parity-addon.sql",
    "sc954-dev-parity-assertions.sql",
)
NAMES = {
    "sport_center": (
        "sync_membership_payment_to_canonical", "resolve_and_persist_payment_metadata",
        "guard_posted_accounting_journal", "sync_payment_accounting_journal",
        "mirror_confirmed_payment_to_public", "sync_admin_payment_date_projection",
        "guard_refunded_payment_source", "guard_refunded_payment_mirror",
        "calculate_settlement_mdr", "canonical_settlement_group_identity",
        "resolve_payment_settlement_config", "create_payment_settlement_batch_legacy",
        "create_payment_settlement_batch", "create_payment_settlement_supplemental_batch",
    ),
    "public": ("sync_sport_payment_to_accounting", "sync_sport_payment_entry_metadata"),
}


def fetch(revision, directory):
    for name in FILES:
        data = subprocess.check_output(
            ["gh", "api", f"repos/{REPO}/contents/scripts/{name}?ref={revision}",
             "--jq", ".content"], text=True
        )
        (directory / name).write_bytes(base64.b64decode(data))


def export_definitions(project, directory, post_patch=False):
    import psycopg
    if post_patch and project != DEV_PROJECT:
        raise RuntimeError("DEV_PROJECT_MISMATCH")
    pid = subprocess.check_output(
        ["systemctl", "show", SERVICE, "-p", "MainPID", "--value"], text=True
    ).strip()
    if not pid.isdigit() or int(pid) <= 1:
        raise RuntimeError("DEV_SERVICE_INACTIVE")
    env = dict(pair.decode().split("=", 1)
               for pair in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0") if b"=" in pair)
    url = env["SUPABASE_DATABASE_URL_DEV"]
    parsed = urlsplit(url)
    host, user = parsed.hostname or "", unquote(parsed.username or "")
    if parsed.scheme not in ("postgres", "postgresql") or not (
        host == f"db.{project}.supabase.co" or
        (host.endswith(".pooler.supabase.com") and user.endswith("." + project))
    ):
        raise RuntimeError("DEV_PROJECT_MISMATCH")
    query = parse_qs(parsed.query)
    # Reject URI options which could override the checked destination or credentials.
    if set(query) - {"sslmode", "sslrootcert", "sslcert", "sslkey", "connect_timeout"}:
        raise RuntimeError("UNREVIEWED_CONNECTION_OPTIONS")
    sslmode = query.get("sslmode", ["require"])[0]
    if sslmode not in ("require", "verify-ca", "verify-full"):
        raise RuntimeError("TLS_REQUIRED")
    if post_patch and sslmode != "verify-full":
        raise RuntimeError("VERIFIED_TLS_REQUIRED")
    with psycopg.connect(url, sslmode=sslmode, connect_timeout=10) as conn:
        conn.read_only = True
        if post_patch:
            conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
        with conn.cursor() as cur:
            cur.execute("SHOW transaction_read_only")
            if cur.fetchone()[0] != "on":
                raise RuntimeError("READ_ONLY_REQUIRED")
            for schema, names in NAMES.items():
                for name in names:
                    cur.execute(
                        "SELECT pg_get_functiondef(p.oid) FROM pg_proc p "
                        "JOIN pg_namespace n ON n.oid=p.pronamespace "
                        "WHERE n.nspname=%s AND p.proname=%s", (schema, name)
                    )
                    result = cur.fetchall()
                    if len(result) != 1:
                        raise RuntimeError("ROUTINE_MISSING_OR_OVERLOADED:" + name)
                    definition = result[0][0]
                    if post_patch and name in POST_PATCH_SHA256:
                        if hashlib.sha256(definition.encode("utf-8")).hexdigest() != POST_PATCH_SHA256[name]:
                            raise RuntimeError("POST_PATCH_FINGERPRINT_MISMATCH:" + name)
                    (directory / f".sc954-live-{name}.sql").write_text(
                        definition.rstrip().rstrip(";") + ";\n"
                    )
        conn.rollback()
    print("DEV_DEFINITION_EXPORT_READONLY=PASS", flush=True)
    if post_patch:
        print("SC954_POST_PATCH_FINGERPRINTS=PASS", flush=True)


def omit_patch_application(sql, setting, patch):
    # Omit exactly one local-only patch invocation and its adjacent prepatch
    # fingerprint setting. Never replace or rewrite any exported routine.
    start = "SELECT set_config('sport_center." + setting + "',"
    end = r"\ir " + patch + "\n"
    if sql.count(start) != 1 or sql.count(end) != 1:
        raise RuntimeError("POST_PATCH_ANCHOR_MISMATCH")
    begin = sql.index(start)
    finish = sql.index(end, begin) + len(end)
    block = sql[begin:finish]
    if block.count(r"\ir ") != 1 or block.count("SELECT set_config(") != 1:
        raise RuntimeError("POST_PATCH_BLOCK_MISMATCH")
    return sql[:begin] + sql[finish:]


RESTRICTED_ROLE_SQL = r'''
-- Additional role probe, inside disposable fixture transaction only.
DO $qa_guard$ BEGIN
 IF current_database() <> 'sc954_schedule_isolated'
 OR to_regclass('sport_center.fixture_journal_lines') IS NULL
 OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sc954_fixture_date_writer')
 THEN RAISE EXCEPTION 'DISPOSABLE_ROLE_PROBE_REQUIRED'; END IF;
END $qa_guard$;
CREATE ROLE sc954_fixture_date_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA sport_center TO sc954_fixture_date_writer;
-- No inherited refund role and no direct invocation of privileged settlement functions.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA sport_center FROM PUBLIC;
GRANT SELECT ON sport_center.sport_bookings,sport_center.sport_payments,
 sport_center.sport_membership_payments,sport_center.payment_settlement_items,
 sport_center.payment_settlement_batches TO sc954_fixture_date_writer;
GRANT UPDATE(paid_at) ON sport_center.sport_bookings TO sc954_fixture_date_writer;
GRANT UPDATE(paid_at,confirmed_at) ON sport_center.sport_payments TO sc954_fixture_date_writer;
GRANT UPDATE(payment_date,confirmed_at,updated_at) ON sport_center.sport_membership_payments TO sc954_fixture_date_writer;
ALTER TABLE sport_center.sport_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.sport_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.sport_membership_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.payment_settlement_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.payment_settlement_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY qa_booking_read ON sport_center.sport_bookings FOR SELECT TO sc954_fixture_date_writer USING(id=1);
CREATE POLICY qa_booking_date ON sport_center.sport_bookings FOR UPDATE TO sc954_fixture_date_writer USING(id=1) WITH CHECK(id=1);
CREATE POLICY qa_receipt_read ON sport_center.sport_payments FOR SELECT TO sc954_fixture_date_writer USING(id=1 AND booking_id=1);
CREATE POLICY qa_receipt_date ON sport_center.sport_payments FOR UPDATE TO sc954_fixture_date_writer USING(id=1 AND booking_id=1) WITH CHECK(id=1 AND booking_id=1);
CREATE POLICY qa_member_read ON sport_center.sport_membership_payments FOR SELECT TO sc954_fixture_date_writer USING(id=1);
CREATE POLICY qa_member_date ON sport_center.sport_membership_payments FOR UPDATE TO sc954_fixture_date_writer USING(id=1) WITH CHECK(id=1);
-- All allocation states for the target receipt must remain visible, not only non-final rows.
CREATE POLICY qa_allocation_read ON sport_center.payment_settlement_items FOR SELECT TO sc954_fixture_date_writer USING(payment_id=1);
CREATE POLICY qa_batch_read ON sport_center.payment_settlement_batches FOR SELECT TO sc954_fixture_date_writer
 USING(EXISTS(SELECT 1 FROM sport_center.payment_settlement_items i WHERE i.settlement_id=payment_settlement_batches.id AND i.payment_id=1));
INSERT INTO sport_center.sport_bookings(id,status,paid_at) VALUES(999,'confirmed','2026-11-24 12:00+07');
CREATE TEMP TABLE qa_role_financial_snapshot AS
 SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at','settlement_rule_version','expected_settlement_date','provider_metadata'] AS capture,
        to_jsonb(j)-'expected_settlement_date' AS journal
 FROM sport_center.sport_payments p JOIN sport_center.accounting_journals j ON j.payment_id=p.id WHERE p.id=1;
SET LOCAL ROLE sc954_fixture_date_writer;
DO $qa_role$
DECLARE changed integer; d date;
BEGIN
 IF current_user<>'sc954_fixture_date_writer' OR EXISTS(
  SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit)
 ) THEN RAISE EXCEPTION 'FIXTURE_ROLE_IDENTITY_INVALID'; END IF;
 IF NOT row_security_active('sport_center.sport_bookings'::regclass)
 OR NOT row_security_active('sport_center.sport_payments'::regclass)
 OR NOT row_security_active('sport_center.sport_membership_payments'::regclass)
 OR NOT row_security_active('sport_center.payment_settlement_items'::regclass)
 OR NOT row_security_active('sport_center.payment_settlement_batches'::regclass)
 THEN RAISE EXCEPTION 'FIXTURE_RLS_NOT_ACTIVE'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
  WHERE n.nspname='sport_center' AND p.proname IN ('create_payment_settlement_batch','create_payment_settlement_batch_legacy','create_payment_settlement_supplemental_batch','resolve_and_persist_payment_metadata')
  AND has_function_privilege(current_user,p.oid,'EXECUTE'))
 THEN RAISE EXCEPTION 'PRIVILEGED_DIRECT_EXECUTE_ALLOWED'; END IF;
 IF has_table_privilege(current_user,'sport_center.payment_settlement_batches','UPDATE')
 OR has_table_privilege(current_user,'sport_center.payment_settlement_items','INSERT')
 OR has_table_privilege(current_user,'sport_center.bank_mutations','UPDATE')
 OR has_table_privilege(current_user,'sport_center.bank_reconciliation_matches','INSERT')
 OR has_column_privilege(current_user,'sport_center.sport_payments','amount','UPDATE')
 THEN RAISE EXCEPTION 'FIXTURE_ROLE_OVERPRIVILEGED'; END IF;
 UPDATE sport_center.sport_bookings SET paid_at='2026-12-01 12:00+07' WHERE id=999;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>0 THEN RAISE EXCEPTION 'UNRELATED_BOOKING_WRITE_ALLOWED'; END IF;
 PERFORM set_config('sport_center.allow_posted_payment_metadata_correction','on',true);
 PERFORM set_config('sport_center.allow_posted_accounting_metadata_correction','on',true);
 FOREACH d IN ARRAY ARRAY[DATE '2026-12-01',DATE '2026-11-24'] LOOP
  UPDATE sport_center.sport_bookings SET paid_at=(d::text||' 12:00+07')::timestamptz WHERE id=1;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>1 THEN RAISE EXCEPTION 'FIXTURE_BOOKING_UPDATE_NOT_VISIBLE'; END IF;
  UPDATE sport_center.sport_payments SET paid_at=(d::text||' 12:00+07')::timestamptz,confirmed_at=(d::text||' 12:00+07')::timestamptz WHERE id=1;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>1 THEN RAISE EXCEPTION 'FIXTURE_RECEIPT_UPDATE_NOT_VISIBLE'; END IF;
  UPDATE sport_center.sport_membership_payments SET payment_date=d::text,confirmed_at=(d::text||' 12:00+07')::timestamptz,updated_at=now() WHERE id=1;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>1 OR NOT EXISTS(SELECT 1 FROM sport_center.sport_payments WHERE id=1 AND
    (paid_at AT TIME ZONE 'Asia/Jakarta')::date=d AND
    provider_metadata->'settlement_schedule'->>'config_id'=CASE WHEN d=DATE '2026-12-01' THEN '2' ELSE '1' END)
  THEN RAISE EXCEPTION 'FIXTURE_ROLE_DATE_OR_SCHEDULE_MISMATCH'; END IF;
 END LOOP;
 BEGIN
  UPDATE sport_center.sport_payments SET amount=42 WHERE id=1;
  RAISE EXCEPTION 'FIXTURE_AMOUNT_WRITE_ALLOWED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $qa_role$;
RESET ROLE;
DO $qa_owner$ BEGIN
 IF EXISTS(SELECT 1 FROM sport_center.sport_payments p JOIN sport_center.accounting_journals j ON j.payment_id=p.id CROSS JOIN qa_role_financial_snapshot s
  WHERE p.id=1 AND ((to_jsonb(p)-ARRAY['paid_at','confirmed_at','settlement_rule_version','expected_settlement_date','provider_metadata']) IS DISTINCT FROM s.capture OR (to_jsonb(j)-'expected_settlement_date') IS DISTINCT FROM s.journal))
 OR NOT EXISTS(SELECT 1 FROM public.sport_payments p JOIN public.accounting_entries e ON e.id=p.entry_id
  WHERE p.source_payment_id=1 AND (p.paid_at AT TIME ZONE 'Asia/Jakarta')::date=DATE '2026-11-24' AND e.date=DATE '2026-11-24' AND e.status='posted')
 OR NOT EXISTS(SELECT 1 FROM sport_center.sport_bookings WHERE id=999 AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date=DATE '2026-11-24')
 THEN RAISE EXCEPTION 'FIXTURE_ROLE_CAPTURE_OR_PROJECTION_CHANGED'; END IF;
END $qa_owner$;
INSERT INTO sport_center.payment_settlement_batches(id,status) VALUES(999,'posted');
INSERT INTO sport_center.payment_settlement_items(payment_id,item_status,settlement_id) VALUES(1,'active',999);
SET LOCAL ROLE sc954_fixture_date_writer;
DO $qa_final$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM sport_center.payment_settlement_items i JOIN sport_center.payment_settlement_batches b ON b.id=i.settlement_id
  WHERE i.payment_id=1 AND i.item_status='active' AND b.status='posted')
 THEN RAISE EXCEPTION 'FINAL_SETTLEMENT_EVIDENCE_HIDDEN_BY_RLS'; END IF;
 -- Deliberately exercise the actual trigger rollback, even after the role saw final evidence.
 BEGIN
  UPDATE sport_center.sport_bookings SET paid_at='2026-12-01 12:00+07' WHERE id=1;
  UPDATE sport_center.sport_payments SET paid_at='2026-12-01 12:00+07',confirmed_at='2026-12-01 12:00+07' WHERE id=1;
  UPDATE sport_center.sport_membership_payments SET payment_date='2026-12-01',confirmed_at='2026-12-01 12:00+07' WHERE id=1;
  RAISE EXCEPTION 'FIXTURE_FINAL_SETTLEMENT_CHANGED';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'MEMBERSHIP_DATE_CORRECTION_RECEIPT_MISMATCH' THEN RAISE; END IF;
 END;
 IF NOT EXISTS(SELECT 1 FROM sport_center.sport_payments WHERE id=1 AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date=DATE '2026-11-24')
 OR NOT EXISTS(SELECT 1 FROM sport_center.sport_bookings WHERE id=1 AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date=DATE '2026-11-24')
 OR NOT EXISTS(SELECT 1 FROM sport_center.sport_membership_payments WHERE id=1 AND payment_date='2026-11-24')
 THEN RAISE EXCEPTION 'FIXTURE_FINAL_ROLLBACK_FAILED'; END IF;
END $qa_final$;
RESET ROLE;
DELETE FROM sport_center.payment_settlement_items WHERE settlement_id=999;
DELETE FROM sport_center.payment_settlement_batches WHERE id=999;
DELETE FROM sport_center.sport_bookings WHERE id=999;
-- The encompassing transaction rolls back the role, grants, RLS, fixtures and routines.
\echo SC954_RESTRICTED_ACTUAL_TRIGGER_ROLE=PASS
'''


def build_fixture(directory, post_patch=False):
    sql = (directory / FILES[0]).read_text()
    if post_patch:
        sql = omit_patch_application(sql, "reviewed_schedule_resolver_md5", FILES[1])
        sql = omit_patch_application(sql, "reviewed_membership_mirror_md5", FILES[2])
        addon = directory / FILES[4]
        addon.write_text(omit_patch_application(addon.read_text(), "reviewed_settlement_worker_md5", FILES[3]))
    # Match the live text columns at fixture creation, before any trigger depends on them.
    if sql.count("expected_settlement_date date,") != 2:
        raise RuntimeError("FIXTURE_SETTLEMENT_DATE_TYPE_ANCHOR_MISMATCH")
    sql = sql.replace("expected_settlement_date date,", "expected_settlement_date text,")
    substitutions = {
        r"\ir patch_posted_accounting_metadata_correction.sql": r"\ir .sc954-live-guard_posted_accounting_journal.sql",
        r"\ir patch_internal_payment_journal_metadata_sync.sql": r"\ir .sc954-live-sync_payment_accounting_journal.sql" + """
CREATE TRIGGER trg_sync_payment_accounting_journal AFTER INSERT OR UPDATE OF
 payment_method,payment_provider,provider_name,provider_id,bank_account_id,expected_settlement_date,
 settlement_status,mdr_rate,mdr_amount,provider_reference,provider_order_id,merchant_trade_no,provider_trade_no,company_id
 ON sport_center.sport_payments FOR EACH ROW EXECUTE FUNCTION sport_center.sync_payment_accounting_journal();""",
        r"\ir .sc954-membership-baseline.sql": r"\ir .sc954-live-sync_membership_payment_to_canonical.sql",
        r"\ir patch_resolve_function.sql": r"\ir .sc954-live-resolve_and_persist_payment_metadata.sql",
        "2026-01-27": "2026-11-24", "2026-01-28": "2026-11-25",
        "2026-02-03": "2026-12-01", "2026-02-01": "2026-12-01",
        "2026-01-31": "2026-11-30",
    }
    for before, after in substitutions.items():
        if before not in sql:
            raise RuntimeError("FIXTURE_ANCHOR_MISSING")
        sql = sql.replace(before, after)
    start = sql.index("-- Actual checked-in membership and resolver functions; this adapter stands")
    end = sql.index("DO $tests$", start)
    sql = sql[:start] + r"\ir sc954-dev-parity-addon.sql" + """
CREATE TRIGGER trg_sync_membership_payment_to_canonical AFTER INSERT OR UPDATE OF
 amount,payment_method,payment_proof_url,status,confirmed_at,mutation_key,accounting_ref,updated_at
 ON sport_center.sport_membership_payments FOR EACH ROW
 WHEN (lower(COALESCE(NEW.status,''))='confirmed')
 EXECUTE FUNCTION sport_center.sync_membership_payment_to_canonical();

""" + sql[end:]
    # Check public paid date on each step, while preserving the original posted
    # journal and public historical schedule. A round trip alone could mask bugs.
    anchor = "  IF EXISTS (SELECT 1 FROM sport_center.sport_payments WHERE id=1 AND payment_method='qris'"
    check = """
  IF NOT EXISTS (
    SELECT 1 FROM public.sport_payments p JOIN public.accounting_entries e ON e.id=p.entry_id
    WHERE p.source_payment_id=1 AND (p.paid_at AT TIME ZONE 'Asia/Jakarta')::date=target
      AND p.posting_status='posted' AND e.status='posted' AND e.date=DATE '2026-11-24'
      AND p.expected_settlement_date='2026-11-25' AND p.settlement_rule_version='fixture-old'
  ) THEN RAISE EXCEPTION 'PUBLIC_DATE_OR_HISTORICAL_JOURNAL_MISMATCH'; END IF;
"""
    if sql.count(anchor) != 1 or sql.count("\nROLLBACK;") != 1:
        raise RuntimeError("PARITY_ASSERTION_ANCHOR_MISMATCH")
    sql = sql.replace(anchor, check + anchor)
    if post_patch:
        sql = sql.replace("\nROLLBACK;", "\n" + RESTRICTED_ROLE_SQL + "\nROLLBACK;")
    sql = sql.replace("\nROLLBACK;", "\n" + r"\ir sc954-dev-parity-assertions.sql" + "\nROLLBACK;")
    (directory / "fixture.sql").write_text(sql)


def run(revision, project, post_patch=False):
    with tempfile.TemporaryDirectory(prefix="sc954-parity-") as tmp:
        directory = Path(tmp)
        os.chmod(directory, 0o700)
        fetch(revision, directory)
        export_definitions(project, directory, post_patch)
        build_fixture(directory, post_patch)
        name = "sc954-isolated-" + uuid.uuid4().hex[:12]
        try:
            subprocess.run(
                ["docker", "run", "--rm", "-d", "--name", name, "--network", "none",
                 "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", f"POSTGRES_DB={DATABASE}",
                 "-v", f"{directory}:/qa:ro", "postgres:17-alpine"],
                check=True, stdout=subprocess.DEVNULL
            )
            for _ in range(60):
                probe = subprocess.run(["docker", "exec", name, "pg_isready", "-U", "postgres", "-d", DATABASE],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if probe.returncode == 0:
                    break
                time.sleep(1)
            else:
                raise RuntimeError("ISOLATED_DATABASE_NOT_READY")
            for small in (False, True):
                print("QRIS_TIER=" + ("80000" if small else "200000"), flush=True)
                args = ["docker", "exec", "-i", name, "psql", "-X", "-U", "postgres",
                        "-d", DATABASE, "-v", "ON_ERROR_STOP=1", "-v", "sc954_qris=1"]
                if small:
                    args += ["-v", "sc954_qris_small=1"]
                subprocess.run(args + ["-f", "/qa/fixture.sql"], check=True)
                if post_patch:
                    cleanup = subprocess.check_output(
                        ["docker", "exec", name, "psql", "-X", "-U", "postgres", "-d", DATABASE,
                         "-At", "-v", "ON_ERROR_STOP=1", "-c",
                         "SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=\'sc954_fixture_date_writer\') "
                         "AND to_regnamespace(\'sport_center\') IS NULL"], text=True
                    ).strip()
                    if cleanup != "t":
                        raise RuntimeError("FIXTURE_ROLE_CLEANUP_NOT_VERIFIED")
                    print("SC954_RESTRICTED_ROLE_CLEANUP=PASS", flush=True)
            print("SC954_DEV_ROUTINE_PARITY=PASS", flush=True)
            if post_patch:
                print("SC954_POST_PATCH_ROUTINE_PARITY=PASS", flush=True)
        finally:
            subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--post-patch", action="store_true", help="Verify already-installed CST-DEV PR955 routines without reapplying patches")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.revision) or not re.fullmatch(r"[a-z0-9]{20}", args.project):
        parser.error("Exact Git revision and DEV project reference required")
    try:
        run(args.revision, args.project, args.post_patch)
    except Exception as error:
        # Never print credential-bearing exception strings.
        print("SC954_DEV_ROUTINE_PARITY=NOT_VERIFIED")
        print("ERROR_TYPE=" + type(error).__name__)
        raise SystemExit(1)
    finally:
        print("LIVE_DATABASE_WRITES_BY_HARNESS=NO")
        print("SERVICES_RESTARTED=NO")
