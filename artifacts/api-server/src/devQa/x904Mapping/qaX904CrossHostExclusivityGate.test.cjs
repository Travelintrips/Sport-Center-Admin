const a=require('node:assert/strict'),{evaluatePassive,newMediationFixture,executeActual,witness:w}=require('./qaX904CrossHostExclusivityGate.cjs');let passed=0;
(async()=>{
 const ok=evaluatePassive();a.equal(ok.alternatePathProven,true);a.equal(ok.exclusiveActual,false);a.equal(ok.customerSnapshot,'PASS_AT_OBSERVATION');a.equal(ok.customerAccessActual,'NOT_PROVEN_NO_PHYSICAL_SCAN');a.equal(ok.activeRelayConnectionsAtObservation,0);a.equal(ok.receiptAtObservation,'STALE_OR_UNPROVEN');passed++;
 for(const [part,key,value] of [['review','state','DISMISSED'],['relay','reverseForwardIndicator',false],['vmscTargetMatch','relayTargetMatchesConfiguredVmscTarget',false],['vpsListener','noNetworkProbe',false],['snapshot','ageSeconds',301],['snapshot','devicePolled',true],['receipt','currentAgeSeconds',1]]){const x=structuredClone(w);x[part][key]=value;a.throws(()=>evaluatePassive(x));passed++}
 for(const [k,v] of [['canonicalRosterDigest','0'.repeat(64)],['unique',111],['complete',111],['other',1]]){const x=structuredClone(w);x.snapshot[k]=v;a.equal(evaluatePassive(x).customerSnapshot,'HOLD_RECONCILE_ROSTER');passed++}
 const x=structuredClone(w);x.snapshot.slots[0].group2Role0Enabled=0;a.equal(evaluatePassive(x).customerSnapshot,'HOLD_RECONCILE_ROSTER');passed++;
 for(const k of ['actualGlobalLockProven','actualCustomerScanObserved','operationalChange','actualDeployment']){const x=structuredClone(w);x[k]=true;a.throws(()=>evaluatePassive(x));passed++}
 a.throws(executeActual,/HOLD/);passed++;
 const f=newMediationFixture({mode:'FIXTURE_ONLY'}),local={route:'gateway-attendance',origin:'VMSC_FIXTURE',viaAuthority:'VMSC_FIXTURE_AUTHORITY'},remote={route:'remote-mediated',origin:'VPS_FIXTURE',viaAuthority:'VMSC_FIXTURE_AUTHORITY'};
 let release;const p=f.run(local,()=>new Promise(r=>{release=r}));a.equal(await f.run(remote,()=>{throw Error('BODY_MUST_NOT_RUN')}),'BUSY_NO_IO');a.equal(f.status().calls,1);release();a.equal(await p,'FIXTURE_MEDIATED');a.equal(await f.run(remote,async()=>{}),'FIXTURE_MEDIATED');passed++;
 for(const z of [{...remote,viaAuthority:'DIRECT_RELAY'},{...remote,origin:'ALMANO'},{...local,route:'unknown'}]){a.equal(await f.run(z,()=>{throw Error('MUST_NOT_RUN')}),'HOLD_BYPASS');passed++}
 a.equal(await f.run({...local,route:'qa',qaOnly:false},()=>{throw Error('MUST_NOT_RUN')}),'HOLD_CUSTOMER_SCOPE');passed++;
 a.equal(await f.run({...remote,customerImpact:true},()=>{throw Error('MUST_NOT_RUN')}),'HOLD_CUSTOMER_SCOPE');passed++;
 a.equal(await f.run({...local,route:'qa',qaOnly:true},async()=>{}),'FIXTURE_MEDIATED');passed++;
 a.equal(await f.run(remote,async()=>{throw Error('AMBIGUOUS')}),'HOLD_AMBIGUOUS');a.equal(await f.run(local,()=>{throw Error('MUST_NOT_RUN')}),'HOLD_AMBIGUOUS');passed++;
 console.log(JSON.stringify({result:'CROSS_HOST_SOURCE_POLICY_PASS',passed,physicalExclusivity:false,physicalAcceptance:false,actualCommands:0}));
})().catch(e=>{console.error(e);process.exitCode=1});
