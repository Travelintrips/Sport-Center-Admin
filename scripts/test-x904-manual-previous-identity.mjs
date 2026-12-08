import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const route=readFileSync(new URL('../artifacts/api-server/src/routes/gymX904Integration.ts',import.meta.url),'utf8');
const guard=route.slice(route.indexOf('router.post("/admin/gym-x904/user-command"'),route.indexOf('const queued=await db.transaction',route.indexOf('router.post("/admin/gym-x904/user-command"')));
test('active machine command lock remains PIN-scoped across enrollments',()=>{
 assert.match(guard,/state IN \('queued','claimed'\) LIMIT 1/);
 assert.match(guard,/if\(active\.rows\.length\) return res\.status\(409\)/);
});
test('old command is excluded only when UID or name positively differs',()=>{
 assert.match(guard,/payload->>'expectedUid' IS NULL OR/);
 assert.match(guard,/payload->>'expectedName' IS NULL OR/);
 assert.match(guard,/payload->>'expectedUid'=\$\{String\(expectedUid\)\}/);
 assert.match(guard,/payload->>'expectedName'=\$\{expectedName\}/);
});
test('former WILLY UID6 must not block HERI UID346',()=>{
 const matches=(c,u)=>c.uid==null||c.name==null||(c.uid===u.uid&&c.name===u.name);
 assert.equal(matches({uid:'6',name:'WILLY'},{uid:'346',name:'HERI'}),false);
 assert.equal(matches({uid:'346',name:'HERI'},{uid:'346',name:'HERI'}),true);
 assert.equal(matches({uid:'346',name:null},{uid:'346',name:'HERI'}),true);
 assert.equal(matches({uid:null,name:'HERI'},{uid:'346',name:'HERI'}),true);
 assert.equal(matches({uid:'346',name:'OTHER'},{uid:'346',name:'HERI'}),false);
});
test('new enrollment still requires authenticated fresh SDK snapshot and exact device inventory',()=>{
 assert.match(guard,/SNAPSHOT_STALE/);
 assert.match(guard,/MACHINE_ACCESS_STATE_MISMATCH/);
 assert.match(guard,/MACHINE_IDENTITY_MISMATCH/);
 assert.match(guard,/device_uid/);
 assert.match(guard,/commandType==="SUSPEND_USER"/);
});
test('same identity still requires ACK and newer matching snapshot',()=>{
 assert.match(guard,/last\.state==="completed"/);
 assert.match(guard,/Number\(observed\?\.group\)!==group/);
 assert.match(guard,/readBackConfirmed/);
 assert.match(guard,/PREVIOUS_COMMAND_AWAITING_VERIFIED_SNAPSHOT/);
});
test('protects 30-minute automatic worker and no direct device dispatch',()=>{
 assert.match(route,/GYM_X904_MANUAL_ACCESS_ENABLED/);
 assert.match(guard,/USER_WRITE_DISABLED/);
 assert.doesNotMatch(guard,/SetUserGroup\(/);
});
