import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,sign,createHash} from 'node:crypto';
import {createQaDurableBridge} from './qaDurableBridge.mjs';
import {message} from './qaDurableAttestation.mjs';
const roles=['observer','registry','owner'];
const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
const roots=Object.fromEntries(roles.map(r=>[r,keys[r].publicKey.export({format:'pem',type:'spki'})]));
const digest=()=>createHash('sha256').update(randomUUID()).digest('hex');
const refs={PIN:'sha256:'+digest(),VIS:'sha256:'+digest()};
const target={projectRef:'DISPOSABLE_QA_ONLY',database:'x904_qa_durable_fixture'};
const options={scope:'FIXTURE_ATTESTATION',roots,workerMode:'disabled',physicalMode:'disabled',target};
function evidence(overrides={}){
 const d=digest(),t=new Date(Date.now()-1000).toISOString();
 const p={scope:'FIXTURE_ATTESTATION',serial:'TDBD234200545',candidate:'32d9f0174e288dcf7d01d454f1b5b31e846baf7e',evidenceId:randomUUID(),observedAt:t,registryObservedAt:t,rosterDigest:d,registryDigest:d,rosterComplete:true,group1:26,group2:86,other:0,slots:['PIN','VIS'].map(kind=>({slot:'QA-X904-'+kind,kind,identityRef:refs[kind],group:2,role:0,enabled:true,uniqueRoster:true,customerLinks:0,memberLinks:0,bookingLinks:0,grantLinks:0,custodyLinks:0,poolConflicts:0,pendingCommands:0})),ownerDesignation:true,visCustody:true,...overrides};
 return {payload:p,signatures:Object.fromEntries(roles.map(r=>[r,sign(null,message(r,p),keys[r].privateKey).toString('base64url')]))};
}
const caseFor=(flow='ADMIN_PIN',kind='PIN')=>({caseId:randomUUID(),evidenceId:randomUUID(),flow,kind,bookingRef:'QA_BOOKING:'+randomUUID(),paymentRef:'QA_PAYMENT:'+randomUUID(),grantRef:'QA_GRANT:'+randomUUID()});
const row=result=>({rows:[{result}]});
function transport(fault={}){
 const calls=[],sessions=[];
 return {calls,sessions,open:async descriptor=>{
  sessions.push(descriptor);let readOnly=false;
  if(fault.open)throw Error('private connection error');
  return {...descriptor,...fault.pin,release:async()=>calls.push(['RELEASE']),query:async(q,p)=>{
   calls.push([q,p]);if(q.startsWith('BEGIN'))readOnly=q.endsWith('READ ONLY');
   if(q==='COMMIT'&&fault.commit)throw Error('private server details');
   if(q.startsWith('SELECT current_database'))return {rows:[{db:descriptor.database,session_role:descriptor.role,effective_role:descriptor.role,db_now:new Date(),read_only:readOnly?'on':'off',...fault.identity}]};
   if(q.includes('publish_evidence')||q.includes('admit_case')){if(fault.reject)throw Error('private DB data');return row(fault.result??p[0]);}
   if(q.includes('close_case'))return row(fault.result??true);
   if(q.includes('aggregate_status'))return row(fault.result??{evidenceCount:1,caseCount:6,openCount:0,physicalCommandsEnabled:false,physicalAcceptance:false,operationalBookingWrites:false});
   return {rows:[]};
  }};
 }};
}
function bridge(fault={},config={}){const t=transport(fault);return {t,b:createQaDurableBridge({...options,...config,openRoleSession:t.open})};}
const queryFor=(t,needle)=>t.calls.filter(([q])=>q.includes(needle));
test('rejects production project and rejects enabled physical mode',()=>{
 assert.throws(()=>bridge({}, {target:{projectRef:'wrong-project',database:'postgres'}}),/QA_TARGET_NOT_PINNED/);
 assert.throws(()=>bridge({}, {physicalMode:'enabled'}),/INVALID_TRUST_CONFIGURATION/);
 assert.throws(()=>bridge({}, {workerMode:'enabled'}),/INVALID_TRUST_CONFIGURATION/);
});
test('DEV rejects fixture target and accepts only precise DEV target configuration (no session)',()=>{
 assert.throws(()=>bridge({}, {scope:'DEV_ATTESTATION'}),/QA_TARGET_NOT_PINNED/);
 const {t}=bridge({}, {scope:'DEV_ATTESTATION',target:{projectRef:'xssrfshdrtdfupgqwfdw',database:'postgres'}});
 assert.equal(t.sessions.length,0);
});
test('signed synthetic envelope is published through parameter binding and evidence role',async()=>{
 const {t,b}=bridge();const e=evidence();const r=await b.publish(e);
 assert.equal(r.evidenceId,e.payload.evidenceId);assert.equal(r.physicalAcceptance,false);
 assert.equal(t.sessions[0].role,'sc_qa_x904_evidence');const [[q,p]]=queryFor(t,'publish_evidence');
 assert.match(q,/\$7::text/);assert.equal(p.length,7);assert.ok(!q.includes(e.payload.evidenceId));
 assert.deepEqual(t.calls.slice(-2).map(x=>x[0]),['COMMIT','RELEASE']);
});
test('signature mismatch rejected before opening DB session',async()=>{
 const {t,b}=bridge();const e=evidence();e.payload.group1++;
 await assert.rejects(b.publish(e),/SIGNATURE_INVALID/);assert.equal(t.sessions.length,0);
});
test('expired evidence rejected before opening DB session',async()=>{
 const {t,b}=bridge();await assert.rejects(b.publish(evidence({observedAt:new Date(Date.now()-301000).toISOString()})),/STALE_EVIDENCE/);assert.equal(t.sessions.length,0);
});
test('fixture attestation cannot enter DEV bridge',async()=>{
 const {t,b}=bridge({}, {scope:'DEV_ATTESTATION',target:{projectRef:'xssrfshdrtdfupgqwfdw',database:'postgres'}});
 await assert.rejects(b.publish(evidence()),/WRONG_SCOPE/);assert.equal(t.sessions.length,0);
});
test('connection target mismatch stops before BEGIN',async()=>{
 const {t,b}=bridge({pin:{projectRef:'other'}});await assert.rejects(b.publish(evidence()),/QA_CONNECTION_PIN_MISMATCH/);
 assert.equal(t.calls.length,1);assert.equal(t.calls[0][0],'RELEASE');
});
for(const fault of [{session_role:'postgres'},{effective_role:'postgres'},{db:'postgres'},{read_only:'on'},{db_now:new Date(Date.now()-60000)}]){
 test('session mismatch blocks SQL '+Object.keys(fault)[0],async()=>{
  const {t,b}=bridge({identity:fault});await assert.rejects(b.publish(evidence()),/QA_SESSION_IDENTITY_OR_CLOCK_MISMATCH/);
  assert.equal(queryFor(t,'publish_evidence').length,0);assert.ok(t.calls.some(x=>x[0]==='ROLLBACK'));
 });
}
for(const flow of ['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS']){
 test('durable bridge admission '+flow,async()=>{
  const {t,b}=bridge();const p=caseFor(flow,flow.endsWith('PIN')?'PIN':'VIS');const r=await b.admit(p);
  assert.equal(r.caseId,p.caseId);assert.equal(r.physicalCommandsEnabled,false);assert.equal(r.operationalBookingWrites,false);
  assert.equal(t.sessions[0].role,'sc_qa_x904_writer');assert.equal(queryFor(t,'admit_case')[0][1].length,7);
 });
}
test('wrong kind, operational references and extra fields rejected before session',async()=>{
 const {t,b}=bridge();for(const p of [{...caseFor(),kind:'VIS'},{...caseFor(),bookingRef:'LIVE_BOOKING:1'},{...caseFor(),paymentRef:'QA_PAYMENT:'+randomUUID()+':extra'},{...caseFor(),card:'forbidden'}])await assert.rejects(b.admit(p),/INVALID_QA_CASE/);
 assert.equal(t.sessions.length,0);
});
test('database rejection rolls back and hides raw error',async()=>{
 const {t,b}=bridge({reject:true});await assert.rejects(b.admit(caseFor()),/^Error: QA_OPERATION_REJECTED$/);assert.ok(t.calls.some(x=>x[0]==='ROLLBACK'));
});
test('uncertain commit does not retry or return PASS',async()=>{
 const {t,b}=bridge({commit:true});await assert.rejects(b.admit(caseFor()),/QA_COMMIT_OUTCOME_UNKNOWN_READBACK_REQUIRED/);
 assert.equal(queryFor(t,'admit_case').length,1);assert.equal(t.sessions.length,1);
});
test('incorrect database result rolls back',async()=>{
 const {t,b}=bridge({result:randomUUID()});await assert.rejects(b.admit(caseFor()),/QA_RESULT_MISMATCH/);assert.ok(t.calls.some(x=>x[0]==='ROLLBACK'));
});
test('close is marker only and never claims physical ACK',async()=>{
 const {t,b}=bridge();const r=await b.closeMarker(randomUUID());assert.equal(r.outcome,'QA_CASE_MARKER_CLOSED');assert.equal(r.physicalAcceptance,false);assert.equal(t.sessions[0].role,'sc_qa_x904_writer');
});
test('aggregate read-only role, no raw identity',async()=>{
 const {t,b}=bridge();const r=await b.status();assert.equal(r.caseCount,6);assert.equal(r.openCount,0);assert.equal(t.sessions[0].role,'sc_qa_x904_auditor');assert.equal(t.calls[0][0],'BEGIN READ ONLY');assert.ok(!Object.hasOwn(r,'identityRef'));
});
test('aggregate rejects a claimed physical PASS',async()=>{
 const {b}=bridge({result:{evidenceCount:1,caseCount:6,openCount:0,physicalCommandsEnabled:false,physicalAcceptance:true,operationalBookingWrites:false}});await assert.rejects(b.status(),/QA_RESULT_MISMATCH/);
});
test('missing connection remains fail closed',async()=>{
 const {b}=bridge({open:true});await assert.rejects(b.status(),/QA_OPERATION_REJECTED/);
});
