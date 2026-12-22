const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process'),g=require('./qaX904AlmanoSdkGate.fixture.cjs'),reg=require('./qaX904AlmanoSemanticRegistry.fixture.cjs'),m=require('./qaX904RelayAuthority.fixture.cjs'),v=require('./qaX904VmscMethodAdapter.fixture.cjs');
if(process.platform!=='win32')throw Error('WINDOWS_ONLY');
let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(f,r)=>{a.throws(f,r);n++};
const slots=g.policy.slots,gen=ids=>Object.fromEntries(ids.map(id=>[id,c.generateKeyPairSync('ed25519')])),pub=p=>Object.fromEntries(Object.entries(p).map(([k,v])=>[k,v.publicKey]));
const source=gen(slots.map(s=>s.id)),method=gen(slots.map(s=>s.id)),rp=gen(Object.values(m.routes)),rk=c.generateKeyPairSync('ed25519');
const mutex='Local\\SC_X904_QA_FIXTURE_'+c.randomBytes(16).toString('hex'),dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-relay-fixture-')));
const opts={dir,sourceKeys:pub(source),methodKeys:pub(method),registryKey:rk.publicKey,relayKeys:pub(rp),mutex};
let adapter,holder;
function request(s,patch={},wrongKey){const r=m.sign(m.request('remote-mediated',Date.now()),rp.VPS_MEDIATOR.privateKey);return [v.sign(s,r,method[wrongKey??s.id].privateKey,patch),g.envelope(s,r,source[s.id].privateKey),r]}
function held(){const script="$ErrorActionPreference='Stop';$m=[Threading.Mutex]::new($false,'"+mutex+"');try{if(-not $m.WaitOne(0)){throw 'BUSY'};[Console]::WriteLine('HELD');[Console]::In.ReadLine()|Out-Null;$m.ReleaseMutex()}finally{$m.Dispose()}";const p=cp.spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{stdio:['pipe','pipe','inherit'],windowsHide:true});return new Promise((resolve,reject)=>{let s='';const t=setTimeout(()=>{p.kill();reject(Error('HOLDER_TIMEOUT'))},7000);p.stdout.on('data',b=>{s+=b;if(s.includes('HELD')){clearTimeout(t);resolve(p)}});p.on('exit',code=>{clearTimeout(t);reject(Error('HOLDER_EXIT_'+code))})})}
(async()=>{try{
 reject(v.actualAdmission,/HOLD/);reject(()=>v.open({...opts,methodKeys:pub(source)}),/INDEPENDENT_KEYS/);
 adapter=v.open(opts);ok(adapter.status().count,0);ok(adapter.status().fixtureCount,0);
 for(const s of reg.policy.slots)reject(()=>adapter.call(...request(slots.find(z=>z.id===s.sourceId))),/REGISTRY_REQUIRED/);
 ok(adapter.status().count,0);
 for(const s of reg.policy.slots){const e=reg.signedRegistration(s,rk.privateKey,Date.now());ok(adapter.register(e).fixtureRegistered,true)}
 ok(adapter.status().fixtureCount,3);
 const s=slots[0];
 for(const patch of [{method:'executeCmd'},{method:'getUsers'},{method:'getAttendances'},{method:'SetUserGroup'},{method:'unknown'},{method:1000},{args:{command:1000}},{args:{view:'SUMMARY'}},{args:[]},{mode:'ACTUAL'},{dispatchAuthorized:true},{sourceHash:'0'.repeat(64)},{head:'0'.repeat(40)}])reject(()=>adapter.call(...request(s,patch)),/METHOD_DENIED/);
 reject(()=>adapter.call(...request(s,{rawCommand:1})),/METHOD_SCHEMA/);
 reject(()=>adapter.call(...request(s,{intentId:c.randomUUID()})),/METHOD_CORRELATION/);
 reject(()=>adapter.call(...request(s,{},slots[1].id)),/METHOD_SIGNATURE/);
 const bad=request(s);bad[1]=request(slots[1])[1];reject(()=>adapter.call(...bad),/METHOD_CORRELATION/);
 ok(adapter.status().count,0);
 for(const slot of slots){const args=request(slot);const z=adapter.call(...args);ok(z.state,'FIXTURE_COMPLETE');ok(z.sourceId,slot.id);ok(z.actualDispatch,false);ok(z.physicalAck,false);reject(()=>adapter.call(...args),/REPLAY/)}
 ok(adapter.status().count,5);
 holder=await held();const z=adapter.call(...request(slots[0]));ok(z.state,'HOLD_AMBIGUOUS');ok(z.actualDispatch,false);ok(adapter.status().halt,1);
 reject(()=>adapter.call(...request(slots[1])),/AMBIGUOUS_HOLD/);
 const end=new Promise(r=>holder.once('exit',r));holder.stdin.end('\n');await end;holder=null;
 adapter.close();adapter=v.open(opts);reject(()=>adapter.call(...request(slots[2])),/AMBIGUOUS_HOLD/);
 console.log(JSON.stringify({result:'VMSC_EXCLUSIVE_METHOD_ADAPTER_FIXTURE_PASS',passed:n,syntheticRoutes:5,unknownRegistrations:3,actualDispatch:false,actualDeviceCommands:0,physicalAck:false,actualExclusive:false}));
}finally{if(holder){holder.stdin.end('\n');holder.kill()}adapter?.close();fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
