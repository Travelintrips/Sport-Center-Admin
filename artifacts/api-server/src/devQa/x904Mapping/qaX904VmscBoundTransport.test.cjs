const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),net=require('node:net'),cp=require('node:child_process');
const t=require('./qaX904VmscBoundTransport.fixture.cjs'),v=require('./qaX904VmscMethodAdapter.fixture.cjs'),g=require('./qaX904AlmanoSdkGate.fixture.cjs'),reg=require('./qaX904AlmanoSemanticRegistry.fixture.cjs'),m=require('./qaX904RelayAuthority.fixture.cjs');
let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(f,r)=>{a.throws(f,r);n++};
const gen=()=>c.generateKeyPairSync('ed25519'),slots=g.policy.slots,genMap=ids=>Object.fromEntries(ids.map(id=>[id,gen()])),pub=k=>k.publicKey.export({type:'spki',format:'pem'}),pubMap=k=>Object.fromEntries(Object.entries(k).map(([id,k])=>[id,pub(k)]));
const source=genMap(slots.map(s=>s.id)),method=genMap(slots.map(s=>s.id)),relay=genMap(Object.values(m.routes)),registry=gen(),conf=gen(),obs=gen(),client=gen(),reply=gen();
const now=Date.now(),expected={endpointDigest:t.hash('SYNTHETIC_ENDPOINT_ONLY'),serialDigest:t.hash('SYNTHETIC_SERIAL_ONLY')};
const keys={configuration:conf.publicKey,observer:obs.publicKey};
const mk=(role,k,patch={})=>t.binding(role,expected.endpointDigest,expected.serialDigest,now,k.privateKey,patch);
const binding={configuration:mk('configuration',conf),observer:mk('observer',obs)},digest=t.verifyBinding(binding,keys,expected,now);
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-relay-fixture-'))),pipe='\\\\.\\pipe\\SC_X904_QA_FIXTURE_'+c.randomBytes(16).toString('hex'),mutex='Local\\SC_X904_QA_FIXTURE_'+c.randomBytes(16).toString('hex');
const opts={pipe,binding,expected,configurationKey:pub(conf),observerKey:pub(obs),clientKey:pub(client),replyKey:reply.privateKey.export({type:'pkcs8',format:'pem'}),adapter:{dir,mutex,sourceKeys:pubMap(source),methodKeys:pubMap(method),relayKeys:pubMap(relay),registryKey:pub(registry)},registrations:reg.policy.slots.map(s=>reg.signedRegistration(s,registry.privateKey,now))};
function request(s,patch={},key=client.privateKey,methodPatch={}){
 const r=m.sign(m.request('remote-mediated',Date.now()),relay.VPS_MEDIATOR.privateKey),src=g.envelope(s,r,source[s.id].privateKey),met=v.sign(s,r,method[s.id].privateKey,methodPatch);
 return t.request(r.payload.id,digest,met,src,r,key,patch);
}
let child;
function message(event){return new Promise((res,rej)=>{const timer=setTimeout(()=>{child.off('message',listener);rej(Error('CHILD_TIMEOUT'))},12000);const listener=m=>{if(m.event===event||m.event==='fatal'){clearTimeout(timer);child.off('message',listener);m.event==='fatal'?rej(Error('CHILD_FATAL')):res(m)}};child.on('message',listener)})}
function round(raw){return new Promise((res,rej)=>{const s=net.createConnection(pipe);let data='';s.setTimeout(5000,()=>s.destroy(Error('TIMEOUT')));s.on('connect',()=>s.write(raw));s.on('data',d=>data+=d);s.on('close',()=>res(data));s.on('error',e=>{if(e.code==='ECONNRESET')res(data);else rej(e)})})}
async function send(r){const b=await round(JSON.stringify(r)+'\n');return b?t.verifyResponse(JSON.parse(b),reply.publicKey,r):null}
(async()=>{try{
 ok(process.platform,'win32');ok(digest.length,64);reject(t.actualAdmission,/HOLD/);
 for(const patch of [{endpointDigest:'0'.repeat(64)},{serialDigest:'0'.repeat(64)},{host:'OTHER'},{role:'configuration'},{actualDispatch:true},{head:'0'.repeat(40)}])reject(()=>t.verifyBinding({...binding,observer:mk('observer',obs,patch)},keys,expected,now),/BINDING_MISMATCH/);
 reject(()=>t.verifyBinding(binding,keys,expected,now+30000),/FRESHNESS/);reject(()=>t.verifyBinding(binding,{configuration:conf.publicKey,observer:conf.publicKey},expected,now),/BINDING_KEYS/);
 reject(()=>t.verifyBinding({...binding,observer:mk('observer',client)},keys,expected,now),/SIGNATURE/);
 child=cp.fork(path.join(__dirname,'qaX904VmscBoundTransport.fixture.cjs'),[],{stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
 child.on('message',m=>{if(m.event==='denied')console.log('DENIED_'+m.code)});const ready=message('ready');child.send(opts);await ready;ok(true,true);
 for(const s of slots){const r=request(s),z=await send(r);ok(z.state,'FIXTURE_COMPLETE');ok(z.actualDispatch,false);ok(z.physicalAck,false);ok((await send(r)).state,'HOLD_DENIED')}
 const s=slots[2];for(const patch of [{bindingDigest:'0'.repeat(64)},{id:c.randomUUID()},{actualDispatch:true},{head:'0'.repeat(40)}])ok(await send(request(s,patch)),null);
 ok(await send(request(s,{},obs.privateKey)),null);
 ok((await send(request(s,{},client.privateKey,{method:'executeCmd'}))).state,'HOLD_DENIED');
 ok(await round('x\n'),'');ok(await round('x'.repeat(17000)+'\n'),'');
 const r=request(s);const z=await round(JSON.stringify(r)+'\n');ok(t.verifyResponse(JSON.parse(z),reply.publicKey,r).state,'FIXTURE_COMPLETE');reject(()=>t.verifyResponse(JSON.parse(z),obs.publicKey,r),/SIGNATURE/);reject(()=>t.verifyResponse(JSON.parse(z),reply.publicKey,request(s)),/CORRELATION/);
 const status=message('status');child.send('status');const st=await status;ok(st.count,6);ok(st.actualDispatch,false);
 const end=new Promise((res,rej)=>child.once('exit',code=>code===0?res():rej(Error('CHILD_EXIT'))));child.send('stop');await end;child=null;
 console.log(JSON.stringify({result:'VMSC_BOUND_PIPE_TRANSPORT_FIXTURE_PASS',passed:n,syntheticRoutes:5,actualTcpListeners:0,actualDeviceCommands:0,actualDispatch:false,physicalAck:false,actualExclusive:false}));
}finally{if(child){child.kill();await new Promise(r=>child.once('exit',r))}fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
