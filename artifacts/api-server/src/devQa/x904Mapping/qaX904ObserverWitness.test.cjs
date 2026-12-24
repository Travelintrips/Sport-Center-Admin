'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'), c=require('node:crypto'), fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const m=require('./qaX904ObserverWitness.cjs');
const src='eea36c7c5a68244bfbe338e2274e3fd81226a31c35d33ce52a6e807838e15e53';
const h=x=>m.hash(x), ft=n=>(116444736000000000n+BigInt(n)*10000n).toString();
function get(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-observer-dev-qa-')));
  const obs=c.generateKeyPairSync('ed25519'), rec=c.generateKeyPairSync('ed25519');
  const p={scope:m.SCOPE,host:'VMSC',hookHead:'42eeaa2f29ddf1081be21f9eab4f6b5e364750fe',sourceDigest:src,serialDigest:h('serial'),endpointDigest:h('peer'),observerKeyId:m.fp(obs.publicKey),receiverKeyId:m.fp(rec.publicKey)};
  let now=1798020000000, receiver=m.openReceiver(dir,p,obs.publicKey,rec.privateKey,()=>now);
  t.after(()=>{try{receiver.close()}catch{} fs.rmSync(dir,{recursive:true,force:true})});
  const challenge=receiver.challenge(); now+=4000;
  const raw=(patch={})=>{
    const base={SessionId:c.randomUUID(),SourceDigest:src,SerialDigest:p.serialDigest,EndpointDigest:p.endpointDigest,SocketDigest:h(c.randomUUID()),Pid:42,ProcessStartFileTime:ft(now-6000),BeforeFileTime:ft(now-2000),AfterFileTime:ft(now-500),SocketCreatedFileTime:ft(now-1500),ProofClass:'UNSIGNED_SDK_READBACK_WITH_OS_TCP_WITNESS',ActualBinding:'HOLD_ACTUAL_BINDING',ActualMachineSerialSigned:false,ActualPeerEndpointSigned:false,DeviceConnectionsInitiated:0,DeviceCommandsIssued:0,...patch};
    return Buffer.from(JSON.stringify(base).replace(/("(?:ProcessStartFileTime|BeforeFileTime|AfterFileTime|SocketCreatedFileTime)":)"([0-9]+)"/g,'$1$2'));
  };
  const sign=(event,ch=challenge)=>m.signObservation(event,ch,p,obs.privateKey,rec.publicKey,now);
  return {dir,p,obs,rec,challenge,raw,sign,clock:()=>now,advance:n=>now+=n,receiver:()=>receiver,reopen:()=>{receiver.close();receiver=m.openReceiver(dir,p,obs.publicKey,rec.privateKey,()=>now);}};
}
test('exact FILETIME, authenticated observation and receiver receipt, no hardware or ACK claim',t=>{
 const f=get(t), raw=f.raw(), o=f.sign(raw), r=f.receiver().accept(raw,f.challenge,o);
 assert.equal(m.parseEvent(raw).AfterFileTime.toString(),o.payload.afterFileTime);
 assert.equal(m.verifyReceipt(r,raw,f.challenge,o,f.p,f.obs.publicKey,f.rec.publicKey,f.clock()).status,'DEV_OBSERVER_WITNESS_ACCEPTED');
 assert.equal(r.payload.actualBinding,'HOLD_ACTUAL_BINDING');assert.equal(r.payload.hardwareSignature,false);assert.equal(r.payload.physicalAck,false);assert.equal(r.payload.dispatchAuthorized,false);
 assert.equal(f.receiver().count(),1);
});
for (const [name,patch,error] of [
 ['wrong serial',{SerialDigest:h('wrong')},'EVENT_IDENTITY'],
 ['wrong endpoint',{EndpointDigest:h('wrong')},'EVENT_IDENTITY'],
 ['source drift',{SourceDigest:h('wrong')},'EVENT_IDENTITY'],
 ['hardware signature asserted',{ActualMachineSerialSigned:true},'EVENT_SCOPE'],
 ['peer signature asserted',{ActualPeerEndpointSigned:true},'EVENT_SCOPE'],
 ['dispatch status forged',{ActualBinding:'PASS'},'EVENT_SCOPE'],
 ['extra connection',{DeviceConnectionsInitiated:1},'EVENT_SCOPE'],
 ['extra command',{DeviceCommandsIssued:1},'EVENT_SCOPE'],
 ['zero PID',{Pid:0},'EVENT_TIME_ORDER'],
 ['overflow PID',{Pid:2147483648},'EVENT_TIME_ORDER'],
 ['non-integer PID',{Pid:1.5},'EVENT_JSON'],
 ['empty UUID',{SessionId:'00000000-0000-0000-0000-000000000000'},'EVENT_IDENTITY'],
 ['wrong socket digest',{SocketDigest:'bad'},'EVENT_IDENTITY'],
 ['wrong proof class',{ProofClass:'HARDWARE'},'EVENT_SCOPE'],
 ['unknown field',{Unexpected:1},'EVENT_FIELD'],
 ]) test(name,t=>{const f=get(t);assert.throws(()=>f.sign(f.raw(patch)),new RegExp(error));assert.equal(f.receiver().count(),0)});
test('duplicate fields rejected',t=>{const f=get(t);const raw=Buffer.from(f.raw().toString().replace('{','{"Pid":42,'));assert.throws(()=>f.sign(raw),/EVENT_FIELD/)});
test('trailing data rejected',t=>{const f=get(t);assert.throws(()=>f.sign(Buffer.concat([f.raw(),Buffer.from('{}')])),/EVENT_SCHEMA/)});
test('oversized input rejected',t=>{const f=get(t);assert.throws(()=>f.sign(Buffer.alloc(4097)),/EVENT_SIZE/)});
test('stale event captured before challenge rejected',t=>{const f=get(t);const before=f.clock()-10000;const raw=f.raw({ProcessStartFileTime:ft(before-1000),BeforeFileTime:ft(before),SocketCreatedFileTime:ft(before+100),AfterFileTime:ft(before+1000)});assert.throws(()=>f.sign(raw),/EVENT_FRESHNESS/)});
test('future event rejected',t=>{const f=get(t);assert.throws(()=>f.sign(f.raw({AfterFileTime:ft(f.clock()+1)})),/EVENT_FRESHNESS/)});
test('socket creation outside window rejected',t=>{const f=get(t);assert.throws(()=>f.sign(f.raw({SocketCreatedFileTime:ft(f.clock()-3000)})),/EVENT_TIME_ORDER/)});
test('capture window >30 sec rejected',t=>{const f=get(t);assert.throws(()=>f.sign(f.raw({ProcessStartFileTime:ft(f.clock()-40000),BeforeFileTime:ft(f.clock()-31000)})),/EVENT_TIME_ORDER/)});
test('expired challenge rejected',t=>{const f=get(t);f.advance(301000);assert.throws(()=>f.sign(f.raw()),/CHALLENGE_SCOPE_OR_TIME/)});
test('old observer signature rejected',t=>{const f=get(t),raw=f.raw(),o=f.sign(raw);f.advance(31000);assert.throws(()=>f.receiver().accept(raw,f.challenge,o),/OBSERVATION_SCOPE_OR_TIME/)});
test('tampered challenge rejected',t=>{const f=get(t);const ch=structuredClone(f.challenge);ch.payload.challenge=c.randomUUID();assert.throws(()=>f.sign(f.raw(),ch),/SIGNATURE/)});
test('tampered observation rejected',t=>{const f=get(t),raw=f.raw(),o=f.sign(raw);o.payload.eventDigest=h('tamper');assert.throws(()=>f.receiver().accept(raw,f.challenge,o),/SIGNATURE/)});
test('raw event switched after signing rejected',t=>{const f=get(t),raw=f.raw(),o=f.sign(raw);assert.throws(()=>f.receiver().accept(f.raw(),f.challenge,o),/OBSERVATION_CORRELATION/)});
test('observer and receiver keys cannot substitute',t=>{const f=get(t);assert.throws(()=>m.signObservation(f.raw(),f.challenge,f.p,f.rec.privateKey,f.rec.publicKey,f.clock()),/KEY_PIN/)});
test('policy cannot select unapproved source',t=>{const f=get(t);assert.throws(()=>m.validateEvent(f.raw(),{...f.p,sourceDigest:h('different')},f.clock(),f.challenge.payload.issuedAt),/POLICY/)});
test('replay rejected before and after process reopen',t=>{const f=get(t),raw=f.raw(),o=f.sign(raw);f.receiver().accept(raw,f.challenge,o);assert.throws(()=>f.receiver().accept(raw,f.challenge,o),/CHALLENGE_REPLAY_OR_UNKNOWN/);f.reopen();assert.equal(f.receiver().count(),1);assert.throws(()=>f.receiver().accept(raw,f.challenge,o),/CHALLENGE_REPLAY_OR_UNKNOWN/)});
test('same socket replay under new distinct session/challenge',t=>{const f=get(t),sock=h('socket'),raw=f.raw({SocketDigest:sock});f.receiver().accept(raw,f.challenge,f.sign(raw));const ch=f.receiver().challenge();f.advance(4000);const raw2=f.raw({SocketDigest:sock});assert.throws(()=>f.receiver().accept(raw2,ch,f.sign(raw2,ch)),/EVENT_REPLAY/);assert.equal(f.receiver().count(),1)});
test('same session replay under different socket and challenge',t=>{const f=get(t),id=c.randomUUID(),raw=f.raw({SessionId:id});f.receiver().accept(raw,f.challenge,f.sign(raw));const ch=f.receiver().challenge();f.advance(4000);const raw2=f.raw({SessionId:id});assert.throws(()=>f.receiver().accept(raw2,ch,f.sign(raw2,ch)),/EVENT_REPLAY/)});
test('failed verification leaves challenge usable',t=>{const f=get(t),raw=f.raw(),o=f.sign(raw);assert.throws(()=>f.receiver().accept(f.raw(),f.challenge,o),/OBSERVATION_CORRELATION/);f.receiver().accept(raw,f.challenge,o);assert.equal(f.receiver().count(),1)});
test('policy drift on reopening ledger rejected',t=>{const f=get(t);f.receiver().close();assert.throws(()=>m.openReceiver(f.dir,{...f.p,endpointDigest:h('new')},f.obs.publicKey,f.rec.privateKey,f.clock),/POLICY_DRIFT/)});
test('receipt tamper and expiry rejected',t=>{const f=get(t),raw=f.raw(),o=f.sign(raw),r=f.receiver().accept(raw,f.challenge,o);const copy=structuredClone(r);copy.payload.physicalAck=true;assert.throws(()=>m.verifyReceipt(copy,raw,f.challenge,o,f.p,f.obs.publicKey,f.rec.publicKey,f.clock()),/SIGNATURE/);f.advance(31000);assert.throws(()=>m.verifyReceipt(r,raw,f.challenge,o,f.p,f.obs.publicKey,f.rec.publicKey,f.clock()),/RECEIPT_SCOPE/)});
test('production/operational directory blocked',t=>{const f=get(t);assert.throws(()=>m.openReceiver(os.tmpdir(),f.p,f.obs.publicKey,f.rec.privateKey,f.clock),/QA_DIR/)});
test('operational admission unconditionally HOLD',()=>assert.throws(m.actualAdmission,/HOLD_REVIEWED_OBSERVER_POLICY_AND_RUNTIME_CUSTODY_REQUIRED/));
