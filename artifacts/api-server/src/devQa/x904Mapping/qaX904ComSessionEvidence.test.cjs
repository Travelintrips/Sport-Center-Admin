'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),c=require('node:crypto');
const {fixtureVerifier,signFixture,actualAdmission,PIN,SCOPE}=require('./qaX904ComSessionEvidence.fixture.cjs');
const hash=x=>c.createHash('sha256').update(x).digest('hex');
const fake=()=>{
 const key1=c.generateKeyPairSync('ed25519'),key2=c.generateKeyPairSync('ed25519');
 const now=1000000, common={scope:SCOPE,sourceDigest:PIN,sessionId:c.randomUUID(),challenge:c.randomUUID(),processId:123,processStartMs:now-2000};
 const sdk={...common,architecture:'X64',inProcess:true,method:'GetSerialNumber',result:true,serialDigest:hash('QA-SERIAL'),serialOrigin:'SDK_READBACK_FIXTURE',connectMs:now-1000,serialMs:now-800,disconnectMs:now-500};
 const sock={socketId:hash('socket-1'),endpointDigest:hash('fixture endpoint'),transport:'TCP',state:'Established',ownerPid:123,ownerStartMs:common.processStartMs,creationMs:now-900};
 const native={...common,beforeMs:now-1100,afterMs:now-700,before:[],after:[sock]};
 const expected={serialDigest:sdk.serialDigest,endpointDigest:sock.endpointDigest,challenge:common.challenge};
 const keys={sdk:key1.publicKey,native:key2.publicKey};
 const make=()=>fixtureVerifier(keys,expected,()=>now);
 const envelopes=()=>[signFixture('sdk',sdk,key1.privateKey),signFixture('native',native,key2.privateKey)];
 return {key1,key2,sdk,native,sock,expected,keys,make,envelopes};
};
test('same COM invocation and native peer correlated, actual binding still HOLD',()=>{const f=fake();const v=f.make().accept(...f.envelopes());assert.equal(v.status,'COM_SESSION_FIXTURE_CORRELATION_PASS');assert.equal(v.actualBinding,'HOLD_ACTUAL_BINDING');assert.equal(v.actualMachineSerialSigned,false);assert.equal(v.actualPeerEndpointSigned,false);});
const cases=[
 ['config serial substitution',f=>f.sdk.serialOrigin='CONFIG','READBACK_PROVENANCE'],
 ['serial wrong',f=>f.sdk.serialDigest=hash('bad'),'READBACK_PROVENANCE'],
 ['serial read failed',f=>f.sdk.result=false,'READBACK_PROVENANCE'],
 ['wrong method',f=>f.sdk.method='fixture-other','READBACK_PROVENANCE'],
 ['COM out-of-process',f=>f.sdk.inProcess=false,'READBACK_PROVENANCE'],
 ['32-bit COM',f=>f.sdk.architecture='X86','READBACK_PROVENANCE'],
 ['source drift',f=>{f.sdk.sourceDigest=f.native.sourceDigest=hash('other source')},'SAME_PROCESS_SESSION'],
 ['wrong challenge',f=>f.native.challenge=c.randomUUID(),'SAME_PROCESS_SESSION'],
 ['different session',f=>f.native.sessionId=c.randomUUID(),'SAME_PROCESS_SESSION'],
 ['PID mismatch',f=>f.native.processId++,'SAME_PROCESS_SESSION'],
 ['process reuse',f=>f.native.processStartMs++,'SAME_PROCESS_SESSION'],
 ['fixture scope forged',f=>{f.sdk.scope=f.native.scope='PROD'},'SAME_PROCESS_SESSION'],
 ['connection already present',f=>f.native.before=[{...f.sock}],'PREEXISTING_SOCKET'],
 ['ambiguous sockets',f=>f.native.after.push({...f.sock,socketId:hash('other')}),'AMBIGUOUS_SOCKET'],
 ['missing socket',f=>f.native.after=[],'AMBIGUOUS_SOCKET'],
 ['socket from another PID',f=>f.sock.ownerPid++,'AMBIGUOUS_SOCKET'],
 ['socket from previous process',f=>f.sock.ownerStartMs--,'AMBIGUOUS_SOCKET'],
 ['wrong peer',f=>f.sock.endpointDigest=hash('wrong endpoint'),'NATIVE_PEER_CORRELATION'],
 ['socket created before connect',f=>f.sock.creationMs=f.sdk.connectMs-1,'NATIVE_PEER_CORRELATION'],
 ['socket created after serial',f=>f.sock.creationMs=f.sdk.serialMs+1,'NATIVE_PEER_CORRELATION'],
 ['socket ID seen before',f=>f.native.before=[{...f.sock,ownerPid:456}],'REUSED_SOCKET_ID'],
 ['capture after disconnect',f=>f.native.afterMs=f.sdk.disconnectMs,'SESSION_WINDOW'],
 ['stale process window',f=>{f.sdk.processStartMs=f.native.processStartMs=1;f.native.beforeMs=2},'SESSION_WINDOW'],
 ['future disconnect',f=>f.sdk.disconnectMs=2000000,'SESSION_WINDOW'],
 ['UDP',f=>f.sock.transport='UDP','NATIVE_SOCKET_SCHEMA'],
 ['not established',f=>f.sock.state='Closed','NATIVE_SOCKET_SCHEMA'],
 ['extra raw field',f=>f.sdk.rawIdentity='QA','WITNESS_SCHEMA']
];
for(const [name,change,err] of cases)test('reject '+name,()=>{const f=fake();change(f);assert.throws(()=>f.make().accept(...f.envelopes()),new RegExp(err));});
test('tampered signature cannot be accepted',()=>{const f=fake(),es=f.envelopes();es[0].payload.serialDigest=hash('other');assert.throws(()=>f.make().accept(...es),/WITNESS_SIGNATURE/);});
test('same witness key rejected',()=>{const f=fake();assert.throws(()=>fixtureVerifier({sdk:f.keys.sdk,native:f.keys.sdk},f.expected),/INDEPENDENT_WITNESSES/);});
test('challenge replay rejected',()=>{const f=fake(),v=f.make(),es=f.envelopes();v.accept(...es);assert.throws(()=>v.accept(...es),/CHALLENGE_CONSUMED/);});
test('live admission unconditionally fails closed',()=>assert.throws(actualAdmission,/HOLD_NO_ATTESTED_LIVE_COM_AND_NATIVE_PEER/));
test('witness keys pinned at verifier creation',()=>{const f=fake(),v=f.make();f.keys.sdk=f.key2.publicKey;const es=f.envelopes();es[0]=signFixture('sdk',f.sdk,f.key2.privateKey);assert.throws(()=>v.accept(...es),/WITNESS_SIGNATURE/);});
