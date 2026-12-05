import {readFileSync} from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const page=readFileSync(new URL("../artifacts/sport-center/src/pages/admin/PostedSettlementCorrectionDev.tsx",import.meta.url),"utf8");
const app=readFileSync(new URL("../artifacts/sport-center/src/App.tsx",import.meta.url),"utf8");
test("Owner correction flow is a separate admin route, not linked to normal payment confirmation",()=>{
  assert.match(app,/path="\/admin\/settlement-correction-dev"/);
  assert.match(app,/AdminPostedSettlementCorrectionDev/);
  assert.match(page,/if \(!isDevHost\(\)\)/);
  assert.match(page,/host\.startsWith\("dev-"\)/);
  assert.match(page,/Hanya Owner\/Super Admin/);
});
test("OTP is purpose-verified before any explicit DEV execution",()=>{
  assert.match(page,/\/admin\/settlement-corrections\/dev\/otp\/request/);
  assert.match(page,/\/admin\/settlement-corrections\/dev\/otp\/verify/);
  assert.match(page,/\/admin\/settlement-corrections\/dev\/execute/);
  assert.match(page,/stage !== "approved" \|\| !confirm \|\| !approvalId/);
  assert.match(page,/Bearer " \+ getToken\(\)/);
  assert.match(page,/3\. Eksekusi koreksi DEV/);
});
test("UI does not pretend this is PROD settlement posting or bank approval",()=>{
  assert.match(page,/Data historis PROD tidak otomatis disalin ke DEV/);
  assert.match(page,/tidak akan mengubah PROD/);
  assert.match(page,/belum ada jurnal yang diposting/);
  assert.doesNotMatch(page,/autoApprove|automaticApprove|autoPost/);
});

test("OTP can be resent and prior consent is reset on every source ID change",()=>{
  assert.match(page,/Minta OTP baru jika kode kedaluwarsa atau habis percobaan/);
  assert.equal((page.match(/setStage\("ready"\);setApprovalId\(null\);setConfirm\(false\);setOtp\(""\);/g)??[]).length,3);
  assert.match(page,/setStage\("otp_sent"\);\s*setOtp\(""\);\s*setApprovalId\(null\);\s*setConfirm\(false\);/);
  assert.match(page,/setStage\("approved"\);\s*setConfirm\(false\);/);
});
