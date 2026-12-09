"""Real PostgreSQL 17 isolated permission test; never connects to a project or device."""
import argparse
import json
import os
import pathlib
import subprocess
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
PGBIN = pathlib.Path(r"C:\Program Files\PostgreSQL\17\bin")
PORT = 55448
PS = pathlib.Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
LOGIN = "x904_vmsc_evidence_login"
results = []


def record(name, condition, detail=None):
    item = {"name": name, "pass": bool(condition)}
    if detail is not None:
        item["detail"] = detail
    results.append(item)
    if not condition:
        raise AssertionError(name)


def command(args, **kwargs):
    return subprocess.run([str(x) for x in args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=45, **kwargs)


def sql(statement, user="postgres"):
    return command([PGBIN / "psql.exe", "-h", "127.0.0.1", "-p", PORT,
                    "-U", user, "-d", "postgres", "-X", "-t", "-A",
                    "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
                    "-c", statement])


def must_sql(statement, user="postgres"):
    out = sql(statement, user)
    if out.returncode:
        raise RuntimeError(out.stderr)
    return out.stdout.strip()


def denied(name, statement, user=LOGIN, expected="42501"):
    out = sql(statement, user)
    record(name, out.returncode != 0 and expected in out.stderr)


parser = argparse.ArgumentParser()
parser.add_argument("--evidence-dir", required=True)
args = parser.parse_args()
evidence = pathlib.Path(args.evidence_dir).resolve()
evidence.mkdir(parents=True, exist_ok=True)
started = False
cluster = tempfile.TemporaryDirectory(prefix="x904-dev-publisher-pg17-")
data = pathlib.Path(cluster.name) / "data"
server_log = evidence / "postgres.log"
try:
    for filename, flag in [("collect.ps1", "-Collect"), ("publish.ps1", "-Publish"), ("cycle.ps1", "-Run")]:
        path = ROOT / filename
        parse = command([PS, "-NoProfile", "-NonInteractive", "-Command",
                         "$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile("
                         "'" + str(path) + "',[ref]$tokens,[ref]$errors);if($errors.Count){$errors|Out-String;exit 1}"])
        record(filename + " parses", parse.returncode == 0, (parse.stderr + parse.stdout).strip() or None)
        plan = command([PS, "-NoProfile", "-NonInteractive", "-File", path])
        record(filename + " defaults to plan only", plan.returncode == 0 and "PLAN_ONLY" in plan.stdout)
        wrong_location = command([PS, "-NoProfile", "-NonInteractive", "-File", path, flag])
        record(filename + " rejects uninstalled execution", wrong_location.returncode != 0 and
               "DEV_INSTALL_PATH_REQUIRED" in wrong_location.stderr)

    init = command([PGBIN / "initdb.exe", "-D", data, "-U", "postgres",
                    "--auth-local=trust", "--auth-host=trust", "--encoding=UTF8", "--no-locale"])
    record("isolated cluster initialized", init.returncode == 0)
    with (evidence / "pgctl-start.log").open("w", encoding="utf-8") as pgout:
        start = subprocess.run([str(x) for x in [PGBIN / "pg_ctl.exe", "-D", data, "-l", server_log,
                     "-o", "-h 127.0.0.1 -p " + str(PORT), "-w", "start"]],
                     stdout=pgout, stderr=subprocess.STDOUT, timeout=45)
    if start.returncode:
        raise RuntimeError("Isolated cluster failed to start; see pgctl-start.log")
    started = True
    record("isolated PG17 loopback", must_sql("SELECT (current_setting('server_version_num')::int BETWEEN 170000 AND 179999)::text || '|' || host(inet_server_addr()) || '|' || inet_server_port()::text") ==
           "true|127.0.0.1|55448")
    must_sql("""
CREATE SCHEMA sport_center AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA sport_center FROM PUBLIC;
CREATE TABLE sport_center.gym_x904_access_snapshots(
  snapshot_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_serial text NOT NULL, observed_at timestamptz NOT NULL DEFAULT now(),
  user_count integer NOT NULL, users jsonb NOT NULL
);
CREATE TABLE sport_center.x904_user_commands(id integer);
CREATE TABLE sport_center.business_audit(id integer);
CREATE FUNCTION sport_center.x904_apply_first_daily_checkin(text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
  BEGIN INSERT INTO sport_center.business_audit VALUES(1); RETURN 'created'; END $f$;
GRANT EXECUTE ON FUNCTION sport_center.x904_apply_first_daily_checkin(text) TO PUBLIC;
CREATE ROLE unexpected_evidence_test LOGIN NOINHERIT;
""")
    must_sql((ROOT / "tests/existing-publish-contract.sql").read_text())
    must_sql("REVOKE ALL ON FUNCTION sport_center.x904_publish_access_snapshot(jsonb,integer) FROM PUBLIC")
    must_sql((ROOT / "publisher-role.sql").read_text())
    record("role initially NOLOGIN without elevated privileges", must_sql(
        "SELECT (NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole "
        "AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls)::text "
        "FROM pg_roles WHERE rolname='" + LOGIN + "'") == "true")
    must_sql("ALTER ROLE " + LOGIN + " LOGIN")  # Isolated trust-auth test cluster only.
    record("actual publisher session has no business schema", must_sql(
        "SELECT session_user || '|' || has_schema_privilege(session_user,'sport_center','USAGE')::text || '|' "
        "|| has_schema_privilege(session_user,'x904_dev_evidence','USAGE')::text", LOGIN) ==
        LOGIN + "|false|true")

    valid = """'[{"pin":"15","name":"VIS 006","role":0,"group":2,"enabled":true}]'::jsonb"""
    denied("publisher cannot read device command queue", "SELECT * FROM sport_center.x904_user_commands")
    denied("publisher cannot insert device command", "INSERT INTO sport_center.x904_user_commands VALUES(1)")
    denied("publisher cannot directly write access snapshots",
           "INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,user_count,users) VALUES('TDBD234200545',1," + valid + ")")
    denied("publisher cannot call inherited PUBLIC business mutator", "SELECT sport_center.x904_apply_first_daily_checkin('test')")
    denied("publisher cannot bypass wrapper", "SELECT sport_center.x904_publish_access_snapshot(" + valid + ",1)")
    denied("publisher cannot SET ROLE postgres", "SET ROLE postgres")
    denied("unexpected login cannot reach wrapper",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",1,clock_timestamp())", "unexpected_evidence_test")
    denied("postgres cannot claim publisher session through wrapper",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",1,clock_timestamp())", "postgres")
    must_sql("GRANT USAGE ON SCHEMA x904_dev_evidence TO unexpected_evidence_test; GRANT EXECUTE ON FUNCTION x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamp with time zone) TO unexpected_evidence_test")
    denied("wrapper rejects wrong real session after explicit EXECUTE",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",1,clock_timestamp())", "unexpected_evidence_test")
    denied("publisher rejects inconsistent snapshot count",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",2,clock_timestamp())", expected="22023")
    duplicate = """'[{"pin":"15","name":"VIS 006","role":0,"group":2,"enabled":true},{"pin":"15","name":"VIS 006","role":0,"group":2,"enabled":true}]'::jsonb"""
    denied("publisher rejects duplicate pins",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + duplicate + ",2,clock_timestamp())", expected="P0001")
    denied("wrapper rejects missing metadata fields",
           "SELECT x904_dev_evidence.publish_access_snapshot('[{\"pin\":\"15\"}]',1,clock_timestamp())", expected="22023")
    denied("wrapper rejects additional sensitive metadata fields",
           "SELECT x904_dev_evidence.publish_access_snapshot('[{\"pin\":\"15\",\"name\":\"VIS 006\",\"role\":0,\"group\":2,\"enabled\":true,\"password\":\"fixture\"}]',1,clock_timestamp())", expected="22023")
    denied("wrapper rejects fractional access groups",
           "SELECT x904_dev_evidence.publish_access_snapshot('[{\"pin\":\"15\",\"name\":\"VIS 006\",\"role\":0,\"group\":2.5,\"enabled\":true}]',1,clock_timestamp())", expected="22023")
    denied("wrapper rejects stale observations",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",1,clock_timestamp()-interval '121 seconds')", expected="22023")
    denied("wrapper rejects future observations",
           "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",1,clock_timestamp()+interval '11 seconds')", expected="22023")
    observation = must_sql("SELECT clock_timestamp()-interval '5 seconds'")
    record("valid snapshot publishes through real session", must_sql(
        "SELECT x904_dev_evidence.publish_access_snapshot(" + valid + ",1,'" + observation + "'::timestamptz)", LOGIN) == "1")
    record("snapshot stores actual observation time exactly", must_sql(
        "SELECT observed_at::text FROM sport_center.gym_x904_access_snapshots") == observation)
    record("published data retains device identity and access group", must_sql(
        "SELECT device_serial || '|' || user_count::text || '|' || (users->0->>'pin') || '|' "
        "|| (users->0->>'group') FROM sport_center.gym_x904_access_snapshots") ==
        "TDBD234200545|1|15|2")
    record("all negative paths left business data and command queue untouched", must_sql(
        "SELECT (SELECT count(*) FROM sport_center.business_audit)::text || '|' || "
        "(SELECT count(*) FROM sport_center.x904_user_commands)::text || '|' || "
        "(SELECT count(*) FROM sport_center.gym_x904_access_snapshots)::text") == "0|0|1")
finally:
    if started:
        stop = command([PGBIN / "pg_ctl.exe", "-D", data, "-m", "immediate", "-w", "stop"])
        results.append({"name": "isolated cluster stopped", "pass": stop.returncode == 0})
    cluster.cleanup()
    output = {"tests": results, "passed": sum(x["pass"] for x in results),
              "total": len(results), "hardwareContacted": False, "remoteDatabaseContacted": False}
    (evidence / "permissions-results.json").write_text(json.dumps(output, indent=2), encoding="utf-8")
    print(json.dumps(output, indent=2))
