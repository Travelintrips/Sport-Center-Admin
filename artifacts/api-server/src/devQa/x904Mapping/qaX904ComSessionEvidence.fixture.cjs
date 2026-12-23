// SOURCE-ONLY fixture verifier. No live SDK, OS query, endpoint I/O, or device key.
// Separate SDK and native witnesses supply synthetic records; neither is a machine signature.
'use strict';
const crypto = require('node:crypto');
const PIN='44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b';
const SCOPE='DEV_COM_SESSION_FIXTURE_ONLY';
const HOLD='HOLD_ACTUAL_BINDING';
const hex=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const int=v=>Number.isSafeInteger(v)&&v>=0;
const fail=(b,code)=>{if(!b)throw new Error(code);};
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const keyId=k=>crypto.createHash('sha256').update(k.export({type:'spki',format:'der'})).digest('hex');
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const common=['scope','sourceDigest','sessionId','challenge','processId','processStartMs'];
const sdkFields=[...common,'architecture','inProcess','method','result','serialDigest','serialOrigin','connectMs','serialMs','disconnectMs'];
const nativeFields=[...common,'beforeMs','afterMs','before','after'];
const socketFields=['socketId','endpointDigest','transport','state','ownerPid','ownerStartMs','creationMs'];
function socketTuple(s){
  fail(exact(s,socketFields)&&hex(s.socketId)&&hex(s.endpointDigest)&&int(s.ownerPid)&&int(s.ownerStartMs)&&int(s.creationMs)&&s.transport==='TCP'&&s.state==='Established','NATIVE_SOCKET_SCHEMA');
  return socketFields.map(k=>s[k]);
}
function bytes(role,p){
  const keys=role==='sdk'?sdkFields:nativeFields;
  fail(exact(p,keys),'WITNESS_SCHEMA');
  const canonical=keys.map(k=>k==='before'||k==='after'?(fail(Array.isArray(p[k])&&p[k].length<=32,'SOCKET_LIMIT'),p[k].map(socketTuple)):p[k]);
  return Buffer.from('SC_X904_COM_FIXTURE_V1\0'+role+'\0'+JSON.stringify(canonical));
}
function verify(role,e,key){
  fail(exact(e,['payload','signature'])&&typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature),'WITNESS_ENVELOPE');
  fail(crypto.verify(null,bytes(role,e.payload),key,Buffer.from(e.signature,'base64url')),'WITNESS_SIGNATURE');
  return e.payload;
}
function fixtureVerifier(keys,expected,clock=Date.now){
  fail(exact(keys,['sdk','native'])&&keys.sdk.type==='public'&&keys.native.type==='public'&&keys.sdk.asymmetricKeyType==='ed25519'&&keys.native.asymmetricKeyType==='ed25519'&&keyId(keys.sdk)!==keyId(keys.native),'INDEPENDENT_WITNESSES');
  fail(exact(expected,['serialDigest','endpointDigest','challenge'])&&hex(expected.serialDigest)&&hex(expected.endpointDigest)&&uuid(expected.challenge),'EXPECTED_SCOPE');
  // Defensive copies; one challenge per instance. Actual durable replay protection not implemented here.
  const e=Object.freeze({...expected});const pinnedKeys=Object.freeze({...keys});let consumed=false;
  return Object.freeze({accept(sdkEnvelope,nativeEnvelope){
    fail(!consumed,'CHALLENGE_CONSUMED');
    const a=verify('sdk',sdkEnvelope,pinnedKeys.sdk),b=verify('native',nativeEnvelope,pinnedKeys.native);
    const now=clock();
    fail(common.every(k=>a[k]===b[k])&&a.scope===SCOPE&&a.sourceDigest===PIN&&uuid(a.sessionId)&&a.challenge===e.challenge&&int(a.processId)&&a.processId>0&&int(a.processStartMs),'SAME_PROCESS_SESSION');
    fail(a.architecture==='X64'&&a.inProcess===true&&a.method==='GetSerialNumber'&&a.result===true&&a.serialOrigin==='SDK_READBACK_FIXTURE'&&a.serialDigest===e.serialDigest,'READBACK_PROVENANCE');
    fail([now,a.connectMs,a.serialMs,a.disconnectMs,b.beforeMs,b.afterMs].every(int)&&a.processStartMs<=b.beforeMs&&b.beforeMs<=a.connectMs&&a.connectMs<=a.serialMs&&a.serialMs<=b.afterMs&&b.afterMs<a.disconnectMs&&a.disconnectMs<=now&&now-b.beforeMs<=30000,'SESSION_WINDOW');
    const target=s=>s.ownerPid===a.processId&&s.ownerStartMs===a.processStartMs;
    // Fail-closed when an established process socket already exists, or several appear.
    fail(b.before.every(s=>!target(s)),'PREEXISTING_SOCKET');
    const after=b.after.filter(target);
    fail(after.length===1,'AMBIGUOUS_SOCKET');
    const sock=after[0];
    fail(sock.endpointDigest===e.endpointDigest&&sock.creationMs>=a.connectMs&&sock.creationMs<=a.serialMs&&sock.creationMs<=b.afterMs,'NATIVE_PEER_CORRELATION');
    fail(!b.before.some(s=>s.socketId===sock.socketId),'REUSED_SOCKET_ID');
    consumed=true;
    return Object.freeze({status:'COM_SESSION_FIXTURE_CORRELATION_PASS',scope:SCOPE,serialDigest:a.serialDigest,endpointDigest:sock.endpointDigest,sessionDigest:sha(JSON.stringify([a.sessionId,a.challenge,sock.socketId])),actualMachineSerialSigned:false,actualPeerEndpointSigned:false,actualBinding:HOLD});
  }});
}
// Test helper uses ephemeral test keys only, never a runtime device key.
function signFixture(role,payload,key){return {payload,signature:crypto.sign(null,bytes(role,payload),key).toString('base64url')};}
function actualAdmission(){throw new Error('HOLD_NO_ATTESTED_LIVE_COM_AND_NATIVE_PEER');}
module.exports={fixtureVerifier,signFixture,actualAdmission,PIN,SCOPE};
