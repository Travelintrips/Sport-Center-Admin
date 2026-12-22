// Source-only collector/receiver integration. Trusted in-process loopback
// simulator only; no actual SDK import, new device command, or real deployment.
const c=require('node:crypto'),net=require('node:net'),prior=require('./qaX904EndpointAttestation.fixture.cjs');
const head='afb89bf261c99b7eefbbda403e2f5b79951f24be',review=6462568760;
const guard=(x,e)=>{if(!x)throw Error(e)},hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const exact=(x,k)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const sha=x=>c.createHash('sha256').update(x).digest('hex'),fp=k=>sha(k.export({type:'spki',format:'der'}));
const fields=['mode','head','review','challenge','sessionId','endpointDigest','clientEndpointDigest','machineSerialDigest','sourceLogDigest','observedAt','authenticated','dispatchAuthorized'];
function endpointDigest(ip,port){guard(ip==='127.0.0.1'&&Number.isSafeInteger(port)&&port>=1&&port<=65535,'LOOPBACK_FIXTURE_ONLY');return sha(JSON.stringify(['TCP_FIXTURE',ip,port]))}
function bytes(p){guard(exact(p,fields),'PEER_SCHEMA');return Buffer.from('X904_SIMULATED_MACHINE_PROOF_V3\0'+JSON.stringify(fields.map(k=>p[k])))}
function simulatedMachineProof(socket,challenge,serial,now,key,patch={}){
 guard(socket instanceof net.Socket&&!socket.destroyed&&socket.readyState==='open','SIMULATOR_SOCKET');
 const p={mode:'FIXTURE_ONLY',head,review,challenge,sessionId:c.randomUUID(),endpointDigest:endpointDigest(socket.localAddress,socket.localPort),clientEndpointDigest:endpointDigest(socket.remoteAddress,socket.remotePort),machineSerialDigest:serial,sourceLogDigest:sha(c.randomUUID()),observedAt:now,authenticated:true,dispatchAuthorized:false,...patch};
 return {payload:p,signature:c.sign(null,bytes(p),key).toString('base64url')};
}
function verifyProof(e,key,now){guard(exact(e,['payload','signature']),'PEER_ENVELOPE');const p=e.payload,b=bytes(p);guard(p.mode==='FIXTURE_ONLY'&&p.head===head&&p.review===review&&uuid(p.challenge)&&uuid(p.sessionId)&&hex(p.endpointDigest)&&hex(p.clientEndpointDigest)&&hex(p.machineSerialDigest)&&hex(p.sourceLogDigest)&&p.authenticated===true&&p.dispatchAuthorized===false,'PEER_SCOPE');
 guard(Number.isSafeInteger(p.observedAt)&&p.observedAt<=now&&now-p.observedAt<=30000,'PEER_FRESHNESS');
 guard(typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&c.verify(null,b,key,Buffer.from(e.signature,'base64url')),'PEER_SIGNATURE');return p}
function createCollector(observerKey,machinePub,clock=Date.now){
 guard(observerKey.type==='private'&&machinePub.type==='public'&&fp(c.createPublicKey(observerKey))!==fp(machinePub),'INDEPENDENT_COLLECTOR_KEYS');
 const captured=new WeakSet();
 return Object.freeze({collect(wrapper,proof,challenge){
  // Mirrors the pinned node-zklib 1.3.0 TCP object shape. Never calls its SDK
  // methods. Trusted gateway ingress must supply the proof from this session.
  guard(wrapper?.connectionType==='tcp','TCP_REQUIRED');
  const s=wrapper?.zklibTcp?.socket;guard(s instanceof net.Socket&&!s.destroyed&&s.readyState==='open'&&!captured.has(s),'EXISTING_SOCKET_REQUIRED');
  const now=clock(),p=verifyProof(proof,machinePub,now);
  const remote=endpointDigest(s.remoteAddress,s.remotePort),local=endpointDigest(s.localAddress,s.localPort);
  guard(p.challenge===challenge&&p.endpointDigest===remote&&p.clientEndpointDigest===local,'SOCKET_PROOF_CORRELATION');
  const oe=prior.observe(challenge,remote,p.machineSerialDigest,now,observerKey,{sessionId:p.sessionId,sourceLogDigest:sha(JSON.stringify(proof)),provenance:'AUTHENTICATED_EXISTING_SOCKET_FIXTURE'});
  captured.add(s);return Object.freeze({proof,observer:oe});
 }});
}
function createReceiver(dir,keys,expected,clock=Date.now){
 guard(exact(keys,['config','observer','receiver','machine'])&&keys.machine.type==='public','RECEIVER_KEYS');
 const all=[keys.config,keys.observer,c.createPublicKey(keys.receiver),keys.machine];guard(new Set(all.map(fp)).size===4,'INDEPENDENT_RECEIVER_KEYS');
 const ledger=prior.open(dir,{config:keys.config,observer:keys.observer,receiver:keys.receiver},expected,clock);
 return Object.freeze({challenge:ledger.challenge,status:ledger.status,close:ledger.close,accept(config,collection){
  guard(exact(collection,['proof','observer']),'COLLECTION_SCHEMA');
  const p=verifyProof(collection.proof,keys.machine,clock()),o=collection.observer?.payload;
  guard(p.endpointDigest===expected.endpointDigest&&p.machineSerialDigest===expected.serialDigest&&p.challenge===config?.payload?.challenge&&p.challenge===o?.challenge&&p.sessionId===o?.sessionId&&p.endpointDigest===o?.endpointDigest&&p.machineSerialDigest===o?.serialDigest&&o?.sourceLogDigest===sha(JSON.stringify(collection.proof)),'RECEIVER_PROOF_CORRELATION');
  return ledger.accept(config,collection.observer);
 }});
}
function actualAdmission(){throw Error('HOLD_ACTUAL_SERIAL_FROM_CONFIG_AND_NO_MACHINE_ATTESTATION')}
module.exports={endpointDigest,simulatedMachineProof,createCollector,createReceiver,actualAdmission};
