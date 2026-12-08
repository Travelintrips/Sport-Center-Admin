import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const api=readFileSync(new URL("../artifacts/api-server/src/routes/gymX904Integration.ts",import.meta.url),"utf8");
const ui=readFileSync(new URL("../artifacts/sport-center/src/pages/admin/GymX904.tsx",import.meta.url),"utf8");
const section=api.slice(api.indexOf('router.get("/admin/gym-x904/user-command/capabilities"'),api.indexOf('router.get("/admin/gym-x904/live-access-status"'));
test("Owner-only configuration diagnostic; not public",()=>{
  assert.match(section,/allowed=role==="owner" \|\| role==="super_admin"/);
  assert.match(section,/newUserSuspendConfiguration=allowed\?/);
  assert.match(section,/newUserSuspendConfiguration,enabled:/);
});
test("all 30-minute worker gates and valid baseline included",()=>{
  for(const flag of ["GYM_X904_NEW_USER_DEFAULT_SUSPEND_ENABLED","GYM_X904_NONMEMBER_ACCESS_ENABLED","GYM_X904_MANUAL_ACCESS_ENABLED","GYM_X904_USER_WRITE_ENABLED","GYM_X904_AUTOMATIC_REQUESTED_BY","GYM_X904_NEW_USER_BASELINE_AT"])assert.ok(section.includes(flag),flag);
  assert.match(section,/baselineAt<=Date\.now\(\)/);
  assert.match(section,/newUserReasons\.length===0/);
});
test("does not expose worker secrets, password, actor identifier or baseline value",()=>{
  assert.doesNotMatch(section,/newUserSuspendConfiguration=allowed\?[\s\S]*?password:/);
  assert.match(section,/verifiedDeviceReadback:false/);
  assert.match(section,/Configuration only; device ACK and fresh Group 2 snapshot required for PASS/);
});
test("Admin UI distinguishes configuration from physical confirmation",()=>{
  assert.match(ui,/Suspend otomatis PIN baru \/ PIN daur ulang/);
  assert.match(ui,/Konfigurasi worker lengkap\. Belum menjadi bukti/);
  assert.match(ui,/PASS hanya setelah ada perintah suspend, ACK, dan snapshot X904 Grup 2 terbaru/);
});
