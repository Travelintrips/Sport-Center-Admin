const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process'),m=require('./qaX904RelayAuthority.fixture.cjs');
if(process.argv[2]==='compete'){
 const x=JSON.parse(fs.readFileSync(0,'utf8')),keys=Object.fromEntries(Object.entries(x.keys).map(([k,v])=>[k,c.createPublicKey(v)]));
 let db;try{db=m.open(x.dir,keys,()=>x.now);db.reserve(x.envelope);console.log('UNEXPECTED_ADMISSION');process.exitCode=1}catch(e){console.log(e.message)}finally{db?.close()}return
}
let n=0;const ok=(v,w)=>{a.equal(v,w);n++},reject=(f,r)=>{a.throws(f,r);n++};
const raw=fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-relay-fixture-')),dir=fs.realpathSync(raw);
const pairs=Object.fromEntries(Object.values(m.routes).map(k=>[k,c.generateKeyPairSync('ed25519')])),keys=Object.fromEntries(Object.entries(pairs).map(([k,v])=>[k,v.publicKey]));
let now=Date.now(),db;
const make=(r,patch={},key)=>{const p={...m.request(r,now),...patch};return m.sign(p,pairs[key??m.routes[r]].privateKey)};
try{
 db=m.open(dir,keys,()=>now);reject(m.actualAdmission,/HOLD_ACTUAL/);
 for(const r of Object.keys(m.routes)){const e=make(r),t=db.reserve(e);ok(t.actualDispatch,false);ok(db.finish(t,'SYNTHETIC_COMPLETE'),'FIXTURE_COMPLETE');reject(()=>db.reserve(e),/REPLAY/)}
 const r='remote-mediated',p=m.routes[r];
 for(const v of [{route:'raw-relay'},{principal:'ALMANO_RAW'},{authority:'DIRECT_RELAY'},{mode:'ACTUAL'},{operation:'DEVICE_COMMAND'},{dispatchAuthorized:true},{head:'0'.repeat(40)},{review:0}])reject(()=>db.reserve(make(r,v,p)),/HOLD_BYPASS/);
 reject(()=>db.reserve(make(r,{},'VMSC_QA')),/SIGNATURE/);
 reject(()=>db.reserve(make(r,{issuedAt:now+1})),/FRESHNESS/);
 reject(()=>db.reserve(make(r,{expiresAt:now})),/FRESHNESS/);
 reject(()=>db.reserve(make(r,{expiresAt:now+30001})),/FRESHNESS/);
 reject(()=>db.reserve({...make(r),extra:true}),/ENVELOPE_SCHEMA/);
 reject(()=>m.sign({...m.request(r,now),rawPayload:'not allowed'},pairs[p].privateKey),/REQUEST_SCHEMA/);
 const e=make(r),t=db.reserve(e),other=make('gateway-attendance');
 const out=cp.spawnSync(process.execPath,[__filename,'compete'],{input:JSON.stringify({dir,now,envelope:other,keys:Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,v.export({type:'spki',format:'pem'})]))}),encoding:'utf8'});
 ok(out.status,0);ok(out.stdout.trim(),'BUSY_OR_PRIOR_UNRECONCILED_HOLD');
 reject(()=>db.finish({...t,fence:t.fence-1},'SYNTHETIC_COMPLETE'),/FENCE_OR_TICKET/);
 db.close();db=m.open(dir,keys,()=>now);reject(()=>db.reserve(other),/BUSY_OR_PRIOR/);
 ok(db.finish(t,'SYNTHETIC_COMPLETE'),'FIXTURE_COMPLETE');
 const next=db.reserve(other);ok(next.fence,t.fence+1);now+=30001;
 ok(db.finish(next,'SYNTHETIC_COMPLETE'),'HOLD_AMBIGUOUS');db.close();db=m.open(dir,keys,()=>now);
 reject(()=>db.reserve(make('qa')),/AMBIGUOUS_HOLD/);
 ok(db.status().halt,1);ok(db.status().actualDispatch,false);
 const changed={...keys,VPS_MEDIATOR:c.generateKeyPairSync('ed25519').publicKey};reject(()=>m.open(dir,changed,()=>now),/KEYSET_DRIFT/);
 reject(()=>m.open(dir,{...keys,VPS_MEDIATOR:keys.VMSC_QA},()=>now),/INDEPENDENT_ROUTE_KEYS/);
 console.log(JSON.stringify({result:'CROSS_PROCESS_RELAY_PROTOCOL_FIXTURE_PASS',passed:n,actualExclusivity:false,actualCommandCount:0,actualDeployment:false}));
}finally{db?.close();fs.rmSync(dir,{recursive:true,force:true})}
