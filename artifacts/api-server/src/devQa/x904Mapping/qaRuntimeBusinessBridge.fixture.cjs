const assert=require('node:assert/strict'),{createBridge,scope}=require('./qaRuntimeBusinessBridge.cjs'),{flows,scope:runtimeScope}=require('./qaConnectorRuntime.cjs');
const caseRef=i=>'QA_RUNTIME_CASE:00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const alias='QA_RUNTIME_ID:00000000-0000-4000-8000-000000000001';
const input={flow:'ADMIN_PIN',kind:'PIN',caseRef:caseRef(1)};
const row=x=>({status:200,body:{code:'DEV_QA_RUNTIME_MAPPING_RESOLVED',scope:runtimeScope,...x,slot:'QA-X904-'+x.kind,identityRef:alias,physicalCommandsEnabled:false,physicalAcceptance:false,bookingWritesEnabled:false,workerEnabled:false,operationalPool:false}});
(async()=>{let n=0,calls=0,rows=new Map();
 const base={scope,target:'pin700_pipeline_isolated',workerMode:'disabled',physicalMode:'disabled',selector:{resolve:async x=>row(x)},guardDatabase:async()=>true,reserveCase:async x=>{if(rows.has(x.caseRef))return false;rows.set(x.caseRef,{state:'RESERVED',...x});return true},fixtureCheckout:async x=>{assert(!Object.hasOwn(x,'opaqueRef'));calls++;return calls},finalizeCase:async x=>{rows.get(x.caseRef).state='RECORDED';return true}};
 const b=createBridge(base);
 for(const [flow,kind] of Object.entries(flows)){const r=await b.checkout({flow,kind,caseRef:caseRef(n+1)});assert.equal(r.status,201);assert.equal(r.slot,'QA-X904-'+kind);assert.equal(r.operationalBookingWrites,false);n++}
 assert.equal((await b.checkout(input)).code,'CASE_ALREADY_RESERVED');assert.equal(calls,6);n++;
 for(const f of [{target:'postgres'},{workerMode:'enabled'},{physicalMode:'enabled'},{scope:'DEV'}]){assert.throws(()=>createBridge({...base,...f}));n++}
 const bad=await b.checkout({...input,kind:'VIS'});assert.equal(bad.status,400);n++;
 for(const change of [{operationalPool:true},{workerEnabled:true},{physicalAcceptance:true},{physicalCommandsEnabled:true},{bookingWritesEnabled:true},{identityRef:'raw'},{slot:'QA-X904-VIS'},{flow:'MANDIRI_PIN'}]){
  const c=createBridge({...base,selector:{resolve:async x=>{const r=row(x);Object.assign(r.body,change);return r}}});assert.equal((await c.checkout({...input,caseRef:caseRef(19)})).code,'MAPPING_REJECTED');n++}
 const noDb=createBridge({...base,guardDatabase:async()=>false});assert.equal((await noDb.checkout({...input,caseRef:caseRef(20)})).code,'DATABASE_GUARD');n++;
 const uncertain=createBridge({...base,fixtureCheckout:async()=>{throw Error('network')}});
 const u={...input,caseRef:caseRef(21)};assert.equal((await uncertain.checkout(u)).code,'CHECKOUT_OUTCOME_UNKNOWN');assert.equal((await uncertain.checkout(u)).code,'CASE_ALREADY_RESERVED');assert.equal(rows.get(u.caseRef).state,'RESERVED');n++;
 const fail=createBridge({...base,finalizeCase:async()=>false});const f={...input,caseRef:caseRef(22)};assert.equal((await fail.checkout(f)).code,'CHECKOUT_OUTCOME_UNKNOWN');assert.equal((await fail.checkout(f)).code,'CASE_ALREADY_RESERVED');n++;
 assert(!rows.has(caseRef(19)));n++;
 console.log('BUSINESS_BRIDGE '+n+'/'+n+' PASS');
})().catch(e=>{console.error(e.message);process.exitCode=1});
