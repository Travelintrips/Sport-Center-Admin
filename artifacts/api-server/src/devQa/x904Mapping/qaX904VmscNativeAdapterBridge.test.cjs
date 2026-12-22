// Actual Windows local-only fixture pipe -> exact peer -> signed endpoint
// evidence -> existing exclusive synthetic method adapter. No device transport.
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),net=require('node:net'),cp=require('node:child_process'),rl=require('node:readline');
const t=require('./qaX904EndpointAttestation.fixture.cjs'),v=require('./qaX904VmscMethodAdapter.fixture.cjs'),g=require('./qaX904AlmanoSdkGate.fixture.cjs'),reg=require('./qaX904AlmanoSemanticRegistry.fixture.cjs'),m=require('./qaX904RelayAuthority.fixture.cjs');
let n=0,frames=0;const ok=(x,y)=>{a.equal(x,y);n++},gen=()=>c.generateKeyPairSync('ed25519'),slots=g.policy.slots,genMap=ids=>Object.fromEntries(ids.map(id=>[id,gen()])),pubMap=k=>Object.fromEntries(Object.entries(k).map(([id,k])=>[id,k.publicKey]));
const source=genMap(slots.map(s=>s.id)),method=genMap(slots.map(s=>s.id)),relay=genMap(Object.values(m.routes)),registry=gen(),cfg=gen(),obs=gen(),rec=gen(),client=gen();
const expected={endpointDigest:t.sha('FIXTURE_ENDPOINT'),serialDigest:t.sha('FIXTURE_SERIAL')},dir=prefix=>fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix)));
const adir=dir('sc-x904-attestation-fixture-'),rdir=dir('sc-x904-relay-fixture-');
let evidence,adapter;
const canonical=p=>Buffer.from('X904_NATIVE_BRIDGE_FIXTURE_V1\0'+JSON.stringify(p));
function bundle(s,patch={},op={},key=client.privateKey){
 const ch=evidence.challenge(),now=Date.now(),ce=t.config(ch,expected.endpointDigest,expected.serialDigest,now,cfg.privateKey),oe=t.observe(ch,expected.endpointDigest,expected.serialDigest,now,obs.privateKey,{sourceLogDigest:t.sha(c.randomUUID()),...op}),r=m.sign(m.request('remote-mediated',now),relay.VPS_MEDIATOR.privateKey);
 const payload={mode:'FIXTURE_ONLY',actualDispatch:false,ce,oe,method:v.sign(s,r,method[s.id].privateKey,patch),source:g.envelope(s,r,source[s.id].privateKey),relay:r};
 return {payload,signature:c.sign(null,canonical(payload),key).toString('base64url')};
}
function admit(raw){
 let state='HOLD_DENIED';try{
  const e=JSON.parse(raw),p=e.payload;
  if(JSON.stringify(e)!==raw||Object.keys(e).length!==2||Object.keys(p).length!==7||p.mode!=='FIXTURE_ONLY'||p.actualDispatch!==false||!c.verify(null,canonical(p),client.publicKey,Buffer.from(e.signature,'base64url')))throw Error('BUNDLE_AUTH');
  const r=evidence.accept(p.ce,p.oe);t.verifyReceipt(r,rec.publicKey,p.ce,p.oe,Date.now());
  // Evidence challenge consumed before method gate. A method denial does not
  // restore or allow reuse of the evidence. No transport callback is exposed.
  state=adapter.call(p.method,p.source,p.relay).state;
 }catch(e){console.log('BRIDGE_DENIAL_'+(/^[A-Z_]+$/.test(e.message)?e.message:'OTHER'))}
 return {state,actualDispatch:false,physicalAck:false};
}
async function exchange(e,peer='CURRENT'){
 const name='SC_X904_NATIVE_FIXTURE_'+c.randomBytes(16).toString('hex'),pipe='\\\\.\\pipe\\'+name;
 const ps=cp.spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'qaX904VmscNativeAdapterBridge.fixture.ps1'),'-Name',name,'-Peer',peer],{stdio:['pipe','pipe','inherit'],windowsHide:true});
 let socket,lines,frameCount=0,timer;
 try{return await new Promise((resolve,reject)=>{
  let response='',handshake=false,exit=false,closed=false,result;
  const done=()=>{if(exit&&closed)resolve({result,frameCount})};
  timer=setTimeout(()=>{ps.kill();socket?.destroy();reject(Error('BRIDGE_TIMEOUT'))},12000);
  lines=rl.createInterface({input:ps.stdout});
  lines.on('line',line=>{
   if(line==='READY'){
    socket=net.createConnection(pipe);socket.on('error',reject);socket.on('connect',()=>socket.write(Buffer.from([42])));
    socket.on('data',buf=>{if(!handshake){handshake=true;if(buf[0]===0){result={state:'HOLD_PEER'};return}if(buf[0]!==43)return reject(Error('HANDSHAKE'));socket.write(JSON.stringify(e)+'\n');buf=buf.subarray(1)}response+=buf.toString('utf8')});
    socket.on('close',()=>{try{if(!result)result=JSON.parse(response);closed=true;done()}catch(e){reject(e)}});
   }else if(line.startsWith('FRAME:')){
    frameCount++;frames++;const r=admit(Buffer.from(line.slice(6),'base64').toString('utf8'));ps.stdin.write(Buffer.from(JSON.stringify(r)).toString('base64')+'\n');
   }else if(line!=='DENIED_PEER')reject(Error('UNEXPECTED_BRIDGE_OUTPUT'));
  });
  ps.on('error',reject);ps.on('exit',code=>{if(code!==0)return reject(Error('BRIDGE_EXIT_'+code));exit=true;done()});
 })}finally{clearTimeout(timer);socket?.destroy();lines?.close();ps.stdin.end();if(ps.exitCode===null)ps.kill()}
}
(async()=>{try{
 ok(process.platform,'win32');
 evidence=t.open(adir,{config:cfg.publicKey,observer:obs.publicKey,receiver:rec.privateKey},expected);
 adapter=v.open({dir:rdir,sourceKeys:pubMap(source),methodKeys:pubMap(method),relayKeys:pubMap(relay),registryKey:registry.publicKey,mutex:'Local\\SC_X904_QA_FIXTURE_'+c.randomBytes(16).toString('hex')});
 for(const s of reg.policy.slots)adapter.register(reg.signedRegistration(s,registry.privateKey,Date.now()));
 const named=slots.find(s=>s.role!=='unregistered-source'),unknown=slots.find(s=>s.role==='unregistered-source');
 const one=bundle(named),r=await exchange(one);ok(r.result.state,'FIXTURE_COMPLETE');ok(r.result.actualDispatch,false);ok(r.result.physicalAck,false);ok(r.frameCount,1);
 const replay=await exchange(one);ok(replay.result.state,'HOLD_DENIED');ok(adapter.status().count,1);
 const two=await exchange(bundle(unknown));ok(two.result.state,'FIXTURE_COMPLETE');ok(adapter.status().count,2);
 const raw=await exchange(bundle(named,{method:'executeCmd'}));ok(raw.result.state,'HOLD_DENIED');ok(adapter.status().count,2);
 const configOnly=await exchange(bundle(named,{}, {provenance:'CONFIG_ONLY'}));ok(configOnly.result.state,'HOLD_DENIED');
 const wrong=await exchange(bundle(named),'WRONG_FIXTURE_SERVICE');ok(wrong.result.state,'HOLD_PEER');ok(wrong.frameCount,0);
 const bad=await exchange(bundle(named,{}, {},obs.privateKey));ok(bad.result.state,'HOLD_DENIED');ok(adapter.status().count,2);ok(evidence.status().used,3);ok(frames,6);
 console.log(JSON.stringify({result:'VMSC_NATIVE_ATTESTED_ADAPTER_FIXTURE_PASS',passed:n,syntheticRoutes:2,actualDeviceCommands:0,actualDispatch:false,physicalAck:false,actualBinding:false,actualServiceInstalled:false}));
}finally{adapter?.close();evidence?.close();fs.rmSync(adir,{recursive:true,force:true});fs.rmSync(rdir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
