import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const api=readFileSync(new URL('../artifacts/api-server/src/routes/gymX904Integration.ts',import.meta.url),'utf8');
const ui=readFileSync(new URL('../artifacts/sport-center/src/pages/admin/X904NonmemberRegistryReview.tsx',import.meta.url),'utf8');
const booking=readFileSync(new URL('../artifacts/api-server/src/routes/bookings.ts',import.meta.url),'utf8');
const begin=api.indexOf('router.post("/admin/gym-x904/nonmember-registry-review/reassign"');
const end=api.indexOf('router.post("/admin/gym-x904/nonmember-registry-review/verify"',begin);
const route=api.slice(begin,end);
test('UID mismatch is listed in Owner review with device UID and name',()=>{
 assert.match(api,/u\.device_uid AS machine_uid/);
 assert.match(api,/u\.device_uid<>r\.device_uid/);
 assert.match(api,/uid_reassigned/);
});
test('explicit Owner confirmation required for changed UID, name, PIN, distinct person',()=>{
 assert.match(route,/owner","super_admin/);
 for(const x of ['oldUid','newUid','newName','confirmPin','confirmedNewPerson','confirmedNonmember','EXPLICIT_REENROLLMENT_IDENTITY_CONFIRMATION_REQUIRED']) assert.ok(route.includes(x),x);
 assert.match(route,/oldUid===newUid/);
 assert.match(route,/PREVIOUS_REGISTRY_CHANGED/);
});
test('no old entitlement inherited, physical Group 2 and fresh device snapshot mandatory',()=>{
 for(const x of ['NEW_IDENTITY_NOT_SUSPENDED_IN_DEVICE','SNAPSHOT_STALE','Number\(match\[0\]\.group\)!==2','members','same_name_members','duplicate_names','grants','commands','REASSIGNMENT_CONFLICT']) assert.ok(route.includes(x),x);
 assert.match(route,/inheritedBooking:false,inheritedPayment:false/);
 assert.doesNotMatch(route,/INSERT INTO sport_center\.x904_user_commands/);
 assert.doesNotMatch(route,/INSERT INTO sport_center\.x904_nonmember_daily_access/);
});
test('old identity is preserved in audit and new verification is re-attested',()=>{
 assert.match(route,/x904_registry_reenrollment_verified/);
 assert.match(route,/oldVerifiedBy/);
 assert.match(route,/oldVerifiedAt/);
 assert.match(route,/verified_at=now\(\)/);
 assert.match(route,/device_uid=\$\{oldUid\}/);
});
test('frontend sends new UID and requires owner PIN reconfirmation',()=>{
 assert.match(ui,/row\.uid_reassigned/);
 assert.match(ui,/nonmember-registry-review\/reassign/);
 assert.match(ui,/newUid:Number\(row\.machine_uid\)/);
 assert.match(ui,/confirmedNewPerson:true/);
 assert.match(ui,/Booking dan pembayaran lama TIDAK diwariskan/);
 assert.match(ui,/Verifikasi UID baru/);
});
test('original booking still enforces matching current verified UID',()=>{
 assert.match(booking,/r\.device_uid=u\.device_uid/);
 assert.match(booking,/r\.verification_state='verified'/);
 assert.match(booking,/payment_not_ready/);
});
