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
test('reassignment is default OFF until narrow database function is provisioned',()=>{
 assert.match(route,/GYM_X904_REUSED_PIN_REASSIGN_ENABLED!=="true"/);
 assert.match(route,/REUSED_PIN_REASSIGN_NOT_PROVISIONED/);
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
 const fn=readFileSync(new URL('../artifacts/api-server/sql/x904_owner_reenrollment_narrow_function.sql',import.meta.url),'utf8');
 assert.match(fn,/x904_registry_reenrollment_verified/);
 assert.match(fn,/INSERT INTO sport_center\.audit_logs/);
 assert.doesNotMatch(route,/INSERT INTO sport_center\.audit_logs/);
 assert.match(fn,/oldVerifiedBy/);
 assert.match(fn,/oldVerifiedAt/);
 assert.match(fn,/verified_at=clock_timestamp\(\)/);
 assert.doesNotMatch(route,/UPDATE sport_center\.x904_verified_nonmember_identities/);
 assert.match(route,/x904_reassign_verified_nonmember/);
});
test('flag alone cannot enable action when private DB function is absent',()=>{
 assert.match(api,/has_function_privilege\('sport_center_app'/);
 assert.match(api,/to_regprocedure\('sport_center_internal\.x904_reassign_verified_nonmember/);
 assert.match(api,/reassignmentEnabled=process\.env\.GYM_X904_REUSED_PIN_REASSIGN_ENABLED==="true"/);
 assert.match(route,/privilege\.rows\[0\]\?\.executable!==true/);
 assert.match(route,/REUSED_PIN_REASSIGN_NOT_PROVISIONED/);
});
test('Owner list disables new-UID review until provisioned and UI blocks the action',()=>{
 assert.match(api,/requiresOperatorConfirmation:true,reassignmentEnabled/);
 assert.match(ui,/setReassignmentEnabled\(data\.reassignmentEnabled===true\)/);
 assert.match(ui,/row\.uid_reassigned\) && !reassignmentEnabled/);
});
test('frontend sends new UID and requires owner PIN reconfirmation',()=>{
 assert.match(ui,/row\.uid_reassigned/);
 assert.match(ui,/nonmember-registry-review\/reassign/);
 assert.match(ui,/newUid:Number\(row\.machine_uid\)/);
 assert.match(ui,/confirmedNewPerson:true/);
 assert.match(ui,/Booking dan pembayaran lama TIDAK diwariskan/);
 assert.match(ui,/Verifikasi UID baru/);
});
test('no broad RLS change; registry mutation occurs only in private function',()=>{
 const fs=readFileSync(new URL('../artifacts/api-server/sql/x904_owner_reenrollment_narrow_function.sql',import.meta.url),'utf8');
 assert.match(fs,/CREATE SCHEMA IF NOT EXISTS sport_center_internal/);
 assert.match(fs,/SECURITY DEFINER/);
 assert.match(fs,/session_user <> 'sport_center_app'/);
 assert.match(fs,/DO NOT GRANT EXECUTE/);
 assert.doesNotMatch(fs,/^GRANT EXECUTE ON FUNCTION/m);
 assert.match(fs,/X904_REASSIGN_FRESH_GROUP2_REQUIRED/);
 assert.match(fs,/X904_REASSIGN_CONFLICT/);
 assert.match(fs,/jsonb_array_elements\(v_users\) AS x\(item\)/);
 assert.match(fs,/x\.item->>'pin'=p_pin/);
 assert.doesNotMatch(fs,/CREATE POLICY/);
 assert.doesNotMatch(fs,/GRANT UPDATE ON sport_center\.x904_verified_nonmember_identities/);
});
test('original booking still enforces matching current verified UID',()=>{
 assert.match(booking,/r\.device_uid=u\.device_uid/);
 assert.match(booking,/r\.verification_state='verified'/);
 assert.match(booking,/payment_not_ready/);
});
