"""Two real PostgreSQL sessions; no live database URL accepted."""
import os
import subprocess
import time

base = ["psql", "-X", "-w", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres",
        "-d", "sc954_schedule_isolated", "-v", "ON_ERROR_STOP=1", "-Atq"]
def env(name):
    return {**os.environ, "PGAPPNAME": name, "PGOPTIONS": "-c statement_timeout=15000"}
def once(sql):
    return subprocess.check_output(base + ["-c", sql], text=True, env=env("sc954_controller")).strip()
def start(name, sql):
    return subprocess.Popen(base+["-c",sql], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env(name))
def session(name, sql):
    p = subprocess.Popen(base, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env(name))
    p.stdin.write(sql+"\nSELECT 'READY';\n")
    p.stdin.flush()
    while True:
        line = p.stdout.readline()
        if not line:
            raise AssertionError("session failed: "+p.stderr.read())
        if line.strip()=="READY": return p
def commit(p):
    p.stdin.write("COMMIT;\n\\q\n")
    p.stdin.flush()
    assert p.wait(timeout=20)==0, p.stderr.read()
def wait_lock(name):
    for _ in range(100):
        if once("SELECT count(*) FROM pg_stat_activity WHERE application_name='"+name+"' AND wait_event_type='Lock'")=="1":
            return
        time.sleep(0.1)
    raise AssertionError("contender did not wait for canonical row")
def reject(p, message):
    out,err=p.communicate(timeout=20)
    assert p.returncode!=0 and message in err,(out,err)

assert once("SELECT current_database()")=="sc954_schedule_isolated"
# Correction wins. An old settlement candidate must block, then reject.
a=session("sc954_correction_holder","BEGIN; UPDATE sport_center.sport_payments SET expected_settlement_date='2026-02-04' WHERE id=1;")
b=start("sc954_worker_waiter","SELECT sport_center.create_payment_settlement_batch('synthetic',1,'mandiri_direct','synthetic',DATE '2026-01-28',ARRAY[1],'fixture')")
try:
    wait_lock("sc954_worker_waiter")
    commit(a)
    reject(b,"SC954_SETTLEMENT_DATE_CHANGED")
finally:
    if a.poll() is None: a.kill()
    if b.poll() is None: b.kill()
assert once("SELECT count(*) FROM sport_center.payment_settlement_items")=="0"
# Both alternate worker entry points independently reject stale dates.
for sql in [
    "SELECT sport_center.create_payment_settlement_batch_legacy('synthetic',1,'mandiri_direct','synthetic',DATE '2026-01-28',ARRAY[1],'fixture')",
    "SELECT sport_center.create_payment_settlement_supplemental_batch(1,'mandiri_direct','synthetic',DATE '2026-01-28','fixture-rule',ARRAY[1],'fixture')"]:
    reject(start("sc954_alternate",sql),"SC954_SETTLEMENT_DATE_CHANGED")
# Worker wins. The date UPDATE must wait on the same receipt; the actual
# membership guard is tested in the sibling fixture. Its active-item rule
# is modeled here to show transaction rollback after the concurrent wait.
a=session("sc954_worker_holder","BEGIN; SELECT sport_center.create_payment_settlement_batch('synthetic',1,'mandiri_direct','synthetic',DATE '2026-01-28',ARRAY[2],'fixture');")
b=start("sc954_correction_waiter","BEGIN; UPDATE sport_center.sport_payments SET expected_settlement_date='2026-02-04' WHERE id=2; DO $$ BEGIN IF EXISTS (SELECT 1 FROM sport_center.payment_settlement_items WHERE payment_id=2 AND item_status='active') THEN RAISE EXCEPTION 'CORRECTION_ACTIVE_ITEM'; END IF; END $$; COMMIT;")
try:
    wait_lock("sc954_correction_waiter")
    commit(a)
    reject(b,"CORRECTION_ACTIVE_ITEM")
finally:
    if a.poll() is None: a.kill()
    if b.poll() is None: b.kill()
assert once("SELECT expected_settlement_date FROM sport_center.sport_payments WHERE id=2")=="2026-01-28"
assert once("SELECT count(*) FROM sport_center.payment_settlement_items WHERE payment_id=2 AND item_status='active'")=="1"
print("SC954_ISOLATED_CONCURRENT_LOCK_REGRESSION=PASS")
