const a=require('node:assert/strict'),c=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),m=require('./qaX904RelayAuthority.fixture.cjs'),g=require('./qaX904AlmanoSdkGate.fixture.cjs'),r=require('./qaX904AlmanoSemanticRegistry.fixture.cjs');
if(process.platform!=='win32')throw Error('WINDOWS_ONLY');let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(f,e)=>{a.throws(f,e);n++};
const valid={target:'FIXTURE_PROD',endpoint:'fixture-endpoint',serial:'fixture-serial'};
ok(r.runnerModel(valid,'local'),true);ok(r.runnerModel(valid,'repo'),true);
for(const v of [{endpoint:'wrong'},{serial:'wrong'},{endpoint:undefined},{serial:undefined}]){ok(r.runnerModel({...valid,...v},'local'),true);ok(r.runnerModel({...valid,...v},'repo'),false)}
for(const variant of ['local','repo']){ok(r.runnerModel({...valid,target:'DEV'},variant),false);ok(r.runnerModel({...valid,target:undefined},variant),false)}
for(const [age,local,repo] of [[-1,false,false],[0,true,true],[0.999,true,true],[1,true,false],[23.999,true,false],[24,false,false],[25,false,false],[NaN,false,false],['1',false,false]]){ok(r.freshnessModel(age,'local'),local);ok(r.freshnessModel(age,'repo'),repo)}
for(const b of [true,false]){const x=r.diagnosticModel(b,'local'),y=r.diagnosticModel(b,'repo');ok(x.success,y.success);ok(x.syntheticStage===y.syntheticStage,false);ok(x.actualAck,false);ok(y.actualAck,false)}
reject(r.actualAdmission,/HOLD/);
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-relay-fixture-'))),mutex='Local\\SC_X904_QA_FIXTURE_'+c.randomBytes(16).toString('hex');
const sourcePairs=Object.fromEntries(g.policy.slots.map(s=>[s.id,c.generateKeyPairSync('ed25519')])),sourceKeys=Object.fromEntries(Object.entries(sourcePairs).map(([k,v])=>[k,v.publicKey])),relayPairs=Object.fromEntries(Object.values(m.routes).map(k=>[k,c.generateKeyPairSync('ed25519')])),relayKeys=Object.fromEntries(Object.entries(relayPairs).map(([k,v])=>[k,v.publicKey])),registry=c.generateKeyPairSync('ed25519'),other=c.generateKeyPairSync('ed25519');
let db;const live=g.liveDigestCheck();ok(live.sources,7);ok(live.sdk,5);
function intent(slot,patch={}){const target=g.policy.slots.find(s=>s.id===slot.sourceId),e=m.sign(m.request('remote-mediated',Date.now()),relayPairs.VPS_MEDIATOR.privateKey);return [g.envelope(target,e,sourcePairs[target.id].privateKey,patch),e]}
function bridge(t){const p=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'qaX904AlmanoSdkMutex.fixture.ps1')],{input:JSON.stringify({...t,mutex}),encoding:'utf8',timeout:10000,windowsHide:true});if(p.status!==0||p.error)throw Error('BRIDGE_FAILURE');const v=JSON.parse(p.stdout.trim());for(const k of ['sourceId','sourceHash','id','fence','digest'])a.equal(v[k],t[k]);a.equal(v.actualCommands,0);a.equal(v.actualDispatch,false);return v}
try{
 db=m.open(dir,relayKeys);const gate=g.create(db,sourceKeys),reg=r.openRegistry(registry.publicKey,gate),slots=r.policy.slots;
 const one=slots[0];reject(()=>reg.reserve(one.id,'SYNTHETIC_METADATA_ONLY',...intent(one)),/REGISTRY_REQUIRED/);
 for(const patch of [{sourceHash:'0'.repeat(64)},{id:'UNKNOWN-9'},{sourceId:'SDK-9'},{classification:'READ_ONLY_VERIFIED'},{operation:'executeCmd'},{actualAdmission:true},{mode:'ACTUAL'},{head:'0'.repeat(40)},{review:0}])reject(()=>reg.register(r.signedRegistration(one,registry.privateKey,Date.now(),patch)),/REGISTRY_SCOPE/);
 reject(()=>reg.register(r.signedRegistration(one,registry.privateKey,Date.now()-31000)),/REGISTRY_FRESHNESS/);
 reject(()=>reg.register(r.signedRegistration(one,other.privateKey,Date.now())),/REGISTRY_SIGNATURE/);
 for(const s of slots){const e=r.signedRegistration(s,registry.privateKey,Date.now());const row=reg.register(e);ok(row.fixtureRegistered,true);ok(row.actualAdmission,false);reject(()=>reg.register(e),/REGISTRY_DUPLICATE/);
 for(const op of ['executeCmd','getUsers','getAttendances','SetUserGroup','DEVICE_COMMAND'])reject(()=>reg.reserve(s.id,op,...intent(s)),/LOW_LEVEL_OR_ACTUAL_DENIED/);
 const args=intent(s),t=reg.reserve(s.id,'SYNTHETIC_METADATA_ONLY',...args),v=bridge(t);ok(v.result,'MOCK_LOCKED_NO_IO');ok(v.bodyCount,1);ok(reg.finish(t,v.result),'FIXTURE_COMPLETE');reject(()=>reg.reserve(s.id,'SYNTHETIC_METADATA_ONLY',...args),/REPLAY/)}
 reject(()=>reg.reserve(one.id,'SYNTHETIC_METADATA_ONLY',...intent(slots[1])),/REGISTRY_SOURCE_CORRELATION/);
 const t=reg.reserve(one.id,'SYNTHETIC_METADATA_ONLY',...intent(one));for(const s of slots.slice(1))reject(()=>reg.reserve(s.id,'SYNTHETIC_METADATA_ONLY',...intent(s)),/BUSY_OR_PRIOR/);
 ok(reg.finish(t,'MOCK_AMBIGUOUS'),'HOLD_AMBIGUOUS');reject(()=>reg.reserve(one.id,'SYNTHETIC_METADATA_ONLY',...intent(one)),/AMBIGUOUS_HOLD/);
 ok(reg.status().fixtureCount,3);ok(reg.status().actualRegistryWrites,0);ok(reg.status().actualDispatch,false);
 const after=g.liveDigestCheck();ok(after.sources,7);ok(after.sdk,5);
 console.log(JSON.stringify({result:'ALMANO_SEMANTIC_UNKNOWN_REGISTRY_FIXTURE_PASS',passed:n,unknownFixtureRegistrations:3,actualRegistryWrites:0,actualCommands:0,actualExclusive:false,actualSourceChanged:false}));
}finally{db?.close();fs.rmSync(dir,{recursive:true,force:true})}
