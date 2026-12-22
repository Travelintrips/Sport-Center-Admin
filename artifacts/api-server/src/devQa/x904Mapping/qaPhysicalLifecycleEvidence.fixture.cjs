const assert=require('node:assert/strict'),{generateKeyPairSync,sign,randomUUID}=require('node:crypto'),{canon}=require('./qaRegistryConnectorWitness.cjs');
const {evaluateFixture,sha,flows,serial,candidate,pair,executor}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const roles=['ledger','executor','observer','attendance','custody'];
const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
const roots=Object.fromEntries(roles.map(r=>[r,keys[r].publicKey.export({format:'der',type:'spki'}).toString('base64')]));
const domains={ledger:'QA_PHYSICAL_MANIFEST_FIXTURE_V1',executor:'QA_PHYSICAL_ACK_FIXTURE_V1',observer:'QA_PHYSICAL_GROUP_FIXTURE_V1',attendance:'QA_PHYSICAL_ATTENDANCE_FIXTURE_V1',custody:'QA_PHYSICAL_CUSTODY_FIXTURE_V1'};
const wrap=(role,payload,domain=domains[role])=>({payload,signature:sign(null,Buffer.from(domain+'\0'+canon(payload)),keys[role].privateKey).toString('base64url')});
const now=Date.now(),start=now-600000,iso=t=>new Date(t).toISOString(),runId=randomUUID(),ref={PIN:sha('fake PIN'),VIS:sha('fake VIS')};
const cases=Object.entries(flows).map(([flow,kind])=>({flow,kind,caseId:randomUUID(),bookingDigest:sha(flow+'booking'),paymentDigest:sha(flow+'payment'),grantDigest:sha(flow+'grant'),identityRef:ref[kind]}));
function fixture(){
 const manifest=wrap('ledger',{mode:'FIXTURE_ONLY',serial,candidate,pairDigest:pair,executorHash:executor,runId,createdAt:iso(start),expiresAt:iso(now+600000),cases:structuredClone(cases),workerMode:'NO_QA_WORKER',operationalWrites:false,realMoney:false,qaOnly:true});
 const records=cases.map((c,i)=>{
  const at=start+i*90000+1000,b={runId,serial,caseDigest:sha(c),identityRef:c.identityRef};
  const ack=(action,before,after,t)=>wrap('executor',{...b,action,commandId:randomUUID(),leaseId:randomUUID(),sentAt:iso(t),ackAt:iso(t+1000),before,after,readBackConfirmed:true,sdkSetSucceeded:true,dryRun:false,sourceHash:executor,result:'DEVICE_READBACK',targetOnly:true});
  const group=(a,group,t)=>wrap('observer',{...b,observedAt:iso(t),ackDigest:sha(a),group,complete:true,unique:true,count:112,role:0,enabled:true,nonTargetUnchanged:true,other:0});
  const activation=ack('ACTIVATE_USER',2,1,at),group1=group(activation,1,at+2000);
  const checkIn=wrap('attendance',{...b,eventId:randomUUID(),observedAt:iso(at+3000),activationAckDigest:sha(activation),actualDeviceEvent:true,accepted:true});
  const endCase=wrap('ledger',{...b,eventId:randomUUID(),observedAt:iso(at+3500),reason:i%2?'EXPIRED':'CANCELLED',syntheticCaseOnly:true,checkInDigest:sha(checkIn)},'QA_PHYSICAL_CASE_END_FIXTURE_V1');
  const suspend=ack('SUSPEND_USER',1,2,at+4000),group2=group(suspend,2,at+6000);
  const custody=c.kind==='VIS'?wrap('custody',{...b,handoverAt:iso(at),returnAt:iso(at+7000),qaCustodian:true,operationalPool:false,suspendAckDigest:sha(suspend)}):null;
  return {activation,group1,checkIn,endCase,suspend,group2,custody};
 });
 return {mode:'FIXTURE_ONLY',roots:structuredClone(roots),manifest,records,now};
}
const modify=(x,i,field,role,changes)=>{x.records[i][field]=wrap(role,{...x.records[i][field].payload,...changes})};
const tests=[
 x=>{x.mode='ACTUAL'},
 x=>{x.roots.observer=x.roots.executor},
 x=>{x.records.pop()},
 x=>{x.records[0].activation.signature='a'.repeat(86)},
 x=>modify(x,0,'activation','executor',{dryRun:true}),
 x=>modify(x,0,'activation','executor',{before:1}),
 x=>modify(x,0,'activation','executor',{readBackConfirmed:false}),
 x=>modify(x,0,'activation','executor',{sdkSetSucceeded:false}),
 x=>modify(x,0,'activation','executor',{serial:'wrong'}),
 x=>modify(x,0,'activation','executor',{identityRef:ref.VIS}),
 x=>modify(x,0,'activation','executor',{caseDigest:sha('other')}),
 x=>modify(x,0,'activation','executor',{result:'HTTP_ACK'}),
 x=>modify(x,0,'group1','observer',{group:2}),
 x=>modify(x,0,'group1','observer',{complete:false}),
 x=>modify(x,0,'group1','observer',{nonTargetUnchanged:false}),
 x=>modify(x,0,'group1','observer',{ackDigest:sha('other')}),
 x=>modify(x,0,'checkIn','attendance',{actualDeviceEvent:false}),
 x=>modify(x,0,'checkIn','attendance',{accepted:false}),
 x=>modify(x,0,'suspend','executor',{after:1}),
 x=>modify(x,0,'group2','observer',{observedAt:iso(start)}),
 x=>modify(x,3,'custody','custody',{operationalPool:true}),
 x=>modify(x,3,'custody','custody',{returnAt:iso(start)}),
 x=>{x.records[3].custody=null},
 x=>{x.records[0].endCase=wrap('ledger',{...x.records[0].endCase.payload,reason:'INVALID'},'QA_PHYSICAL_CASE_END_FIXTURE_V1')},
 x=>{x.records[0].endCase=wrap('ledger',{...x.records[0].endCase.payload,syntheticCaseOnly:false},'QA_PHYSICAL_CASE_END_FIXTURE_V1')},
 x=>modify(x,1,'activation','executor',{leaseId:x.records[0].activation.payload.leaseId}),
 x=>{x.manifest=wrap('ledger',{...x.manifest.payload,operationalWrites:true})},
 x=>{x.manifest=wrap('ledger',{...x.manifest.payload,expiresAt:iso(now-1)})},
 x=>{x.manifest=wrap('ledger',{...x.manifest.payload,executorHash:sha('wrong')})}
];
const positive=evaluateFixture(fixture());assert.equal(positive.result,'FIXTURE_CONTRACT_PASS');assert.equal(positive.physicalAcceptance,false);assert.equal(positive.executionAuthorized,false);
for(const change of tests){const x=fixture();change(x);assert.throws(()=>evaluateFixture(x))}
console.log('PHYSICAL_EVIDENCE_FIXTURE '+(tests.length+1)+'/'+(tests.length+1)+' PASS; PHYSICAL_ACCEPTANCE=false; EXECUTION_AUTHORIZED=false');
