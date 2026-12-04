import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const page=readFileSync(new URL("../artifacts/sport-center/src/pages/admin/QrisMdrCorrection894Dev.tsx",import.meta.url),"utf8");
const app=readFileSync(new URL("../artifacts/sport-center/src/App.tsx",import.meta.url),"utf8");
test("owner fee-correction page is separate and explicitly DEV-gated",()=>{
 assert.match(app,/admin\/qris-mdr-correction-dev/);
 assert.match(app,/QrisMdrCorrection894Dev/);
 assert.match(page,/if\(!allowedDevHost\(\)\)/);
 assert.match(page,/host\.startsWith\("dev-"\)/);
 assert.match(page,/Khusus Owner\/Super Admin/);
});
test("readiness must be established before requesting an Owner OTP",()=>{
 assert.match(page,/\/readiness/);
 assert.match(page,/!readiness\?\.readyForOtp/);
 assert.match(page,/Sumber DEV atau bukti laporan belum siap/);
 assert.match(page,/checkingReadiness/);
});
test("OTP and financial consent are required before manual execution",()=>{
 assert.match(page,/\/admin\/qris-mdr-corrections\/dev/);
 assert.match(page,/\/otp\/request/);
 assert.match(page,/\/otp\/verify/);
 assert.match(page,/\/execute/);
 assert.match(page,/stage!=="approved" \|\| !confirmed \|\| !approvalId/);
 assert.match(page,/type="checkbox"/);
 assert.match(page,/3\. Eksekusi koreksi DEV/);
});
test("UI does not claim real bank fee allocation or automatic approval",()=>{
 assert.match(page,/secara agregat/);
 assert.match(page,/tidak menyetujui mutasi bank/);
 assert.match(page,/tidak mengubah PROD/);
 assert.doesNotMatch(page,/autoPost|autoApprove/);
});
