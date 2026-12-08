import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const root=new URL('../',import.meta.url);
const staging=readFileSync(new URL('artifacts/api-server/migrations/20261110_x904_stage_new_nonmember_candidate_fn.sql',root),'utf8');
const booking=readFileSync(new URL('artifacts/api-server/src/routes/bookings.ts',root),'utf8');

// Representative identifiers and state recorded during the read-only X904
// investigation. No query or device writes occur in this test.
const old={pin:'6',uid:6,name:'WILLY',verified:true};
const machine={pin:'6',uid:346,name:'HERI',role:0,group:2,enabled:true};
const ack={pin:'6',uid:346,name:'HERI',state:'completed',afterGroup:2,readBackConfirmed:true};
const observations=[
  {pinPresent:false,complete:true},{pinPresent:false,complete:true},
  {pinPresent:true,complete:true,name:'HERI',role:0},
  {pinPresent:true,complete:true,name:'HERI',role:0},
];

function classifyReusedPinEvidence({old,machine,ack,observations,activeGrants=0,memberMappings=0,pendingCommands=0}) {
  if(old.pin!==machine.pin || old.uid===machine.uid || !old.verified) return 'unchanged_or_unverified';
  if(machine.role!==0 || machine.group!==2 || machine.enabled!==true || !machine.name) return 'device_not_suspended';
  if(ack.pin!==machine.pin || ack.uid!==machine.uid || ack.name!==machine.name
      || ack.state!=='completed' || ack.afterGroup!==2 || ack.readBackConfirmed!==true) return 'missing_verified_ack';
  const firstPresent=observations.findIndex(x=>x.pinPresent);
  if(firstPresent<2 || !observations.every(x=>x.complete)
      || observations.slice(0,firstPresent).some(x=>x.pinPresent)
      || observations.slice(firstPresent).some(x=>!x.pinPresent || x.name!==machine.name || x.role!==0))
    return 'insufficient_reenrollment_history';
  if(activeGrants || memberMappings || pendingCommands) return 'entitlement_conflict';
  return 'reconciliation_candidate_only';
}

test('HERI UID346 is distinct from deleted WILLY UID6, but not yet authorized for booking',()=>{
 assert.equal(classifyReusedPinEvidence({old,machine,ack,observations}),'reconciliation_candidate_only');
 assert.notEqual(old.uid,machine.uid);
});
test('same user and same UID are not reincorporated as a new registration',()=>{
 assert.equal(classifyReusedPinEvidence({old:{...old,uid:346},machine,ack,observations}),'unchanged_or_unverified');
});
test('a missing or wrong Group-2 machine acknowledgment blocks automatic reconciliation',()=>{
 assert.equal(classifyReusedPinEvidence({old,machine,ack:{...ack,uid:6},observations}),'missing_verified_ack');
 assert.equal(classifyReusedPinEvidence({old,machine:{...machine,group:1},ack,observations}),'device_not_suspended');
});
test('no proved absence and reappearance means review, not an automatic identity change',()=>{
 assert.equal(classifyReusedPinEvidence({old,machine,ack,observations:observations.slice(2)}),'insufficient_reenrollment_history');
 assert.equal(classifyReusedPinEvidence({old,machine,ack,observations:[...observations.slice(0,2),{...observations[2],name:'WILLY'}]}),'insufficient_reenrollment_history');
});
test('a prior live booking, membership or pending device command blocks reconciliation',()=>{
 for(const extra of [{activeGrants:1},{memberMappings:1},{pendingCommands:1}])
  assert.equal(classifyReusedPinEvidence({old,machine,ack,observations,...extra}),'entitlement_conflict');
});
test('current staging rejects manual suspend and cannot silently overwrite verified prior UID',()=>{
 assert.match(staging,/payload->>'source'='AUTO_NEW_ORDINARY_USER_DEFAULT_SUSPEND'/);
 assert.match(staging,/verification_state='review_required'/);
 assert.match(staging,/device_uid=EXCLUDED.device_uid/);
});
test('booking continues to require the exact verified machine UID and paid eligibility',()=>{
 assert.match(booking,/r\.device_uid=u\.device_uid/);
 assert.match(booking,/payment_not_ready/);
});
