// Windows-only synthetic named-pipe transport. No TCP, device SDK or real endpoint.
const c=require('node:crypto'),net=require('node:net'),v=require('./qaX904VmscMethodAdapter.fixture.cjs');
const head='85508ce4c878dadc8cd2f6f87556c829e18ad73f',review=6461920223;
const limit=16384,pipePattern=/^\\\\\.\\pipe\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$/;
const guard=(x,e)=>{if(!x)throw Error(e)},exact=(x,k)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const hash=x=>c.createHash('sha256').update(x).digest('hex'),uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const fp=k=>hash(k.export({type:'spki',format:'der'})),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const bindingFields=['mode','head','review','role','host','endpointDigest','serialDigest','issuedAt','expiresAt','actualDispatch'];
const requestFields=['mode','head','review','id','bindingDigest','method','source','relay','actualDispatch'];
const responseFields=['mode','head','review','id','requestDigest','state','actualDispatch','physicalAck'];
function bytes(domain,p,fields){guard(exact(p,fields),'SCHEMA');return Buffer.from(domain+'\0'+JSON.stringify(fields.map(k=>p[k])))}
function sign(domain,p,fields,key){return {payload:p,signature:c.sign(null,bytes(domain,p,fields),key).toString('base64url')}}
function verify(domain,e,fields,key){guard(exact(e,['payload','signature']),'ENVELOPE');guard(typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&c.verify(null,bytes(domain,e.payload,fields),key,Buffer.from(e.signature,'base64url')),'SIGNATURE');return e.payload}
const scope=p=>p.mode==='FIXTURE_ONLY'&&p.head===head&&p.review===review&&p.actualDispatch===false;
function binding(role,endpointDigest,serialDigest,now,key,patch={}){return sign('X904-BINDING-V1',{mode:'FIXTURE_ONLY',head,review,role,host:'VMSC_FIXTURE',endpointDigest,serialDigest,issuedAt:now,expiresAt:now+30000,actualDispatch:false,...patch},bindingFields,key)}
function verifyBinding(pair,keys,expected,now){
 guard(exact(pair,['configuration','observer'])&&exact(expected,['endpointDigest','serialDigest'])&&hex(expected.endpointDigest)&&hex(expected.serialDigest),'BINDING_SCHEMA');
 guard(fp(keys.configuration)!==fp(keys.observer),'BINDING_KEYS');
 for(const role of ['configuration','observer']){
  const p=verify('X904-BINDING-V1',pair[role],bindingFields,keys[role]);
  guard(scope(p)&&p.role===role&&p.host==='VMSC_FIXTURE'&&p.endpointDigest===expected.endpointDigest&&p.serialDigest===expected.serialDigest,'BINDING_MISMATCH');
  guard(Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt)&&p.issuedAt<=now&&now<p.expiresAt&&p.expiresAt-p.issuedAt<=30000,'BINDING_FRESHNESS');
 }
 return hash(JSON.stringify(pair));
}
function request(id,bindingDigest,method,source,relay,key,patch={}){return sign('X904-PIPE-REQUEST-V1',{mode:'FIXTURE_ONLY',head,review,id,bindingDigest,method,source,relay,actualDispatch:false,...patch},requestFields,key)}
function verifyResponse(e,key,req){
 const p=verify('X904-PIPE-RESPONSE-V1',e,responseFields,key);
 guard(scope(p)&&p.id===req.payload.id&&p.requestDigest===hash(JSON.stringify(req))&&['FIXTURE_COMPLETE','HOLD_AMBIGUOUS','HOLD_DENIED'].includes(p.state)&&p.physicalAck===false,'RESPONSE_CORRELATION');return p;
}
function actualAdmission(){throw Error('HOLD_ACTUAL_ENDPOINT_TRANSPORT_AND_OFFLINE_HOSTS')}
function boot(x){
 guard(process.platform==='win32'&&process.send&&pipePattern.test(x.pipe),'WINDOWS_FIXTURE_PIPE');
 const key=k=>c.createPublicKey(k),keys={configuration:key(x.configurationKey),observer:key(x.observerKey)},client=key(x.clientKey),reply=c.createPrivateKey(x.replyKey);
 const opts={...x.adapter,sourceKeys:Object.fromEntries(Object.entries(x.adapter.sourceKeys).map(([k,e])=>[k,key(e)])),methodKeys:Object.fromEntries(Object.entries(x.adapter.methodKeys).map(([k,e])=>[k,key(e)])),relayKeys:Object.fromEntries(Object.entries(x.adapter.relayKeys).map(([k,e])=>[k,key(e)])),registryKey:key(x.adapter.registryKey)};
 const all=[...Object.values(keys),client,c.createPublicKey(reply),...Object.values(opts.sourceKeys),...Object.values(opts.methodKeys),...Object.values(opts.relayKeys),opts.registryKey];
 guard(new Set(all.map(fp)).size===all.length&&all.every(k=>k.asymmetricKeyType==='ed25519'),'INDEPENDENT_TRANSPORT_KEYS');
 verifyBinding(x.binding,keys,x.expected,Date.now());
 const adapter=v.open(opts);for(const e of x.registrations)adapter.register(e);
 const server=net.createServer(socket=>{
  let chunks=[],n=0,done=false;
  socket.setTimeout(1500,()=>socket.destroy());socket.on('error',()=>{});
  socket.on('data',d=>{
   if(done)return socket.destroy();n+=d.length;if(n>limit)return socket.destroy();chunks.push(d);
   const buf=Buffer.concat(chunks);const i=buf.indexOf(10);if(i<0)return;
   done=true;if(i!==buf.length-1)return socket.destroy();
   let req,p,state='HOLD_DENIED';try{
    const raw=buf.subarray(0,i).toString('utf8');req=JSON.parse(raw);guard(JSON.stringify(req)===raw,'WIRE_CANONICAL');
    p=verify('X904-PIPE-REQUEST-V1',req,requestFields,client);
    guard(scope(p)&&uuid(p.id)&&p.id===p.relay?.payload?.id&&p.bindingDigest===verifyBinding(x.binding,keys,x.expected,Date.now()),'TRANSPORT_SCOPE');
   }catch{return socket.destroy()}
   try{state=adapter.call(p.method,p.source,p.relay).state}catch(e){process.send({event:'denied',code:/^[A-Z_]+$/.test(e.message)?e.message:'OTHER'})}
   const response=sign('X904-PIPE-RESPONSE-V1',{mode:'FIXTURE_ONLY',head,review,id:p.id,requestDigest:hash(JSON.stringify(req)),state,actualDispatch:false,physicalAck:false},responseFields,reply);
   socket.end(JSON.stringify(response)+'\n');
  });
 });
 server.on('error',()=>{process.send({event:'fatal'});process.exit(1)});
 server.listen(x.pipe,()=>process.send({event:'ready'}));
 process.on('message',m=>{if(m==='status')process.send({event:'status',...adapter.status()});if(m==='stop')server.close(()=>{adapter.close();process.exit(0)})});
}
if(require.main===module){guard(process.send,'IPC_REQUIRED');process.once('message',x=>{try{boot(x)}catch{process.send({event:'fatal'});process.exit(1)}})}
module.exports={head,review,hash,binding,verifyBinding,request,verifyResponse,actualAdmission};
