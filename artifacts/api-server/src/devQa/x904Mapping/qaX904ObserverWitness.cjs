// DEV-only offline witness candidate. No SDK, network, booking DB, dispatch or
// hardware attestation. Key custody, OS token and ACL enforcement are external
// deployment prerequisites, NOT claims made by this module.
'use strict';
const c = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { TextDecoder } = require('node:util');
const SCOPE = 'X904_DEV_OBSERVER_WITNESS_V1';
const CAPTURE = 'UNSIGNED_SDK_READBACK_WITH_OS_TCP_WITNESS';
const HOLD = 'HOLD_ACTUAL_BINDING';
const MAX_EVENT_AGE = 60000, CHALLENGE_TTL = 300000, MAX_SIGN_AGE = 30000;
const FILETIME_EPOCH = 116444736000000000n, TICKS = 10000n;
const requireThat = (condition, error) => { if (!condition) throw Error(error); };
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const guid = x => typeof x === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x) && x !== '00000000-0000-0000-0000-000000000000';
const millis = x => Number.isSafeInteger(x) && x >= 0;
const hash = x => c.createHash('sha256').update(x).digest('hex');
const exact = (o, k) => o && Object.getPrototypeOf(o) === Object.prototype && Object.keys(o).length === k.length && k.every(x => Object.hasOwn(o,x));
const pub = k => k.type === 'private' ? c.createPublicKey(k) : k;
const fp = k => hash(pub(k).export({type:'spki',format:'der'}));
const key = (k,type) => k instanceof c.KeyObject && k.type === type && k.asymmetricKeyType === 'ed25519';
const FIELDS = ['SessionId','SourceDigest','SerialDigest','EndpointDigest','SocketDigest','Pid','ProcessStartFileTime','BeforeFileTime','AfterFileTime','SocketCreatedFileTime','ProofClass','ActualBinding','ActualMachineSerialSigned','ActualPeerEndpointSigned','DeviceConnectionsInitiated','DeviceCommandsIssued'];
// Flat schema only: reject duplicate keys, escaped/ambiguous strings, arrays,
// floats and exponent notation. Preserve 64-bit Windows FILETIME exactly.
function parseEvent(raw) {
  requireThat(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= 4096,'EVENT_SIZE');
  const s = new TextDecoder('utf-8',{fatal:true}).decode(raw);
  let pos=0; const out=Object.create(null);
  const read = re => { re.lastIndex=pos; const m=re.exec(s); requireThat(m,'EVENT_JSON'); pos=re.lastIndex; return m; };
  read(/\s*\{\s*/y);
  while (true) {
    const k=read(/"([A-Za-z]+)"\s*:\s*/y)[1];
    requireThat(FIELDS.includes(k) && !Object.hasOwn(out,k),'EVENT_FIELD');
    const val=read(/(?:"([A-Za-z0-9_-]+)"|(true|false)|(0|[1-9][0-9]*))\s*/y);
    out[k]=val[1]!==undefined?val[1]:val[2]!==undefined?val[2]==='true':BigInt(val[3]);
    if (s[pos]==='}') {pos++;break;}
    read(/,\s*/y);
  }
  read(/\s*/y); requireThat(pos===s.length && FIELDS.every(k=>Object.hasOwn(out,k)),'EVENT_SCHEMA');
  return out;
}
function policy(p) {
  requireThat(exact(p,['scope','host','hookHead','sourceDigest','serialDigest','endpointDigest','observerKeyId','receiverKeyId']) &&
    p.scope===SCOPE && p.host==='VMSC' && p.hookHead==='42eeaa2f29ddf1081be21f9eab4f6b5e364750fe' &&
    p.sourceDigest==='eea36c7c5a68244bfbe338e2274e3fd81226a31c35d33ce52a6e807838e15e53' &&
    ['sourceDigest','serialDigest','endpointDigest','observerKeyId','receiverKeyId'].every(x=>hex(p[x])) &&
    p.observerKeyId!==p.receiverKeyId,'POLICY');
  return hash(JSON.stringify([p.scope,p.host,p.hookHead,p.sourceDigest,p.serialDigest,p.endpointDigest,p.observerKeyId,p.receiverKeyId]));
}
function validateEvent(raw,p,now,challengeIssued) {
  policy(p); requireThat(millis(now)&&millis(challengeIssued)&&challengeIssued<=now,'CLOCK');
  const e=parseEvent(raw);
  requireThat(guid(e.SessionId)&&hex(e.SocketDigest)&&e.SourceDigest===p.sourceDigest&&e.SerialDigest===p.serialDigest&&e.EndpointDigest===p.endpointDigest,'EVENT_IDENTITY');
  requireThat(e.ProofClass===CAPTURE&&e.ActualBinding===HOLD&&e.ActualMachineSerialSigned===false&&e.ActualPeerEndpointSigned===false&&e.DeviceConnectionsInitiated===0n&&e.DeviceCommandsIssued===0n,'EVENT_SCOPE');
  const a=e.ProcessStartFileTime,b=e.BeforeFileTime,d=e.AfterFileTime,t=e.SocketCreatedFileTime;
  requireThat([a,b,d,t,e.Pid].every(v=>typeof v==='bigint') && e.Pid>0n&&e.Pid<=2147483647n&&a>=FILETIME_EPOCH&&a<=b&&b<=t&&t<=d&&d-b<=300000000n,'EVENT_TIME_ORDER');
  // Exact comparison in 100ns ticks. The receiver's challenge must precede
  // the observed session; an old unsigned log cannot be signed as fresh.
  const tick = n=>FILETIME_EPOCH+BigInt(n)*TICKS;
  requireThat(b>=tick(challengeIssued)&&d<=tick(now)&&d>=tick(Math.max(0,now-MAX_EVENT_AGE)),'EVENT_FRESHNESS');
  return Object.freeze({sessionId:e.SessionId,eventDigest:hash(raw),socketDigest:e.SocketDigest,afterFileTime:d.toString()});
}
const CF=['scope','policyDigest','challenge','issuedAt','expiresAt'];
const OF=['scope','policyDigest','challenge','eventDigest','sessionId','socketDigest','afterFileTime','signedAt'];
const RF=['scope','policyDigest','challenge','eventDigest','sessionId','socketDigest','observerEnvelopeDigest','acceptedAt','expiresAt','status','actualBinding','hardwareSignature','physicalAck','dispatchAuthorized'];
const bytes=(tag,p,fields)=>{requireThat(exact(p,fields),'ENVELOPE_SCHEMA');return Buffer.from(tag+'\0'+JSON.stringify(fields.map(k=>p[k])));};
const sign=(tag,p,fields,k)=>({payload:p,signature:c.sign(null,bytes(tag,p,fields),k).toString('base64url')});
function verify(tag,e,fields,k) {
  requireThat(exact(e,['payload','signature']) && typeof e.signature==='string' && /^[A-Za-z0-9_-]{86}$/.test(e.signature),'ENVELOPE');
  requireThat(c.verify(null,bytes(tag,e.payload,fields),k,Buffer.from(e.signature,'base64url')),'SIGNATURE');
  return e.payload;
}
function verifyChallenge(e,p,receiverPublic,now) {
  const x=verify('X904_CHALLENGE_V1',e,CF,receiverPublic);
  requireThat(x.scope===SCOPE&&x.policyDigest===policy(p)&&guid(x.challenge)&&millis(x.issuedAt)&&millis(x.expiresAt)&&x.expiresAt-x.issuedAt===CHALLENGE_TTL&&x.issuedAt<=now&&now<x.expiresAt,'CHALLENGE_SCOPE_OR_TIME');
  return x;
}
// Caller must be the reviewed observer service using a protected, independent
// key. This function does not establish that identity or trust a key from input.
function signObservation(raw,challenge,p,observerPrivate,receiverPublic,now=Date.now()) {
  requireThat(key(observerPrivate,'private')&&key(receiverPublic,'public')&&fp(observerPrivate)===p.observerKeyId&&fp(receiverPublic)===p.receiverKeyId,'KEY_PIN');
  const ch=verifyChallenge(challenge,p,receiverPublic,now);
  const event=validateEvent(raw,p,now,ch.issuedAt);
  return sign('X904_OBSERVER_V1',{scope:SCOPE,policyDigest:policy(p),challenge:ch.challenge,...event,signedAt:now},OF,observerPrivate);
}
function openReceiver(dir,p,observerPublic,receiverPrivate,clock=Date.now) {
  p=Object.freeze({...p});const pd=policy(p);
  requireThat(key(observerPublic,'public')&&key(receiverPrivate,'private')&&fp(observerPublic)===p.observerKeyId&&fp(receiverPrivate)===p.receiverKeyId,'KEY_PIN');
  // Standalone disposable QA directory only; a reviewed Windows service/ACL
  // and receiver deployment must separately establish a durable trusted root.
  requireThat(fs.realpathSync(dir)===dir&&/^sc-x904-observer-dev-qa-[A-Za-z0-9_-]+$/.test(path.basename(dir)),'QA_DIR');
  const file=path.join(dir,'witness.sqlite');
  if(fs.existsSync(file))requireThat(fs.lstatSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink(),'DB_SCOPE');
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS scope(id INTEGER PRIMARY KEY CHECK(id=1),digest TEXT NOT NULL); CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,issued INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS observations(session TEXT PRIMARY KEY,event TEXT UNIQUE NOT NULL,socket TEXT UNIQUE NOT NULL,challenge TEXT UNIQUE NOT NULL,receipt TEXT NOT NULL);');
    db.prepare('INSERT OR IGNORE INTO scope VALUES(1,?)').run(pd);
    requireThat(db.prepare('SELECT digest FROM scope WHERE id=1').get().digest===pd,'POLICY_DRIFT');
  }catch(e){db.close();throw e;}
  return Object.freeze({
    challenge(){
      const now=clock();requireThat(millis(now),'CLOCK');const ch=c.randomUUID();
      const envelope=sign('X904_CHALLENGE_V1',{scope:SCOPE,policyDigest:pd,challenge:ch,issuedAt:now,expiresAt:now+CHALLENGE_TTL},CF,receiverPrivate);
      db.prepare('INSERT INTO challenges(id,issued) VALUES(?,?)').run(ch,now);return envelope;
    },
    accept(raw,challenge,observation){
      const now=clock();const ch=verifyChallenge(challenge,p,pub(receiverPrivate),now);
      const o=verify('X904_OBSERVER_V1',observation,OF,observerPublic);
      requireThat(o.scope===SCOPE&&o.policyDigest===pd&&o.challenge===ch.challenge&&millis(o.signedAt)&&ch.issuedAt<=o.signedAt&&o.signedAt<=now&&now-o.signedAt<=MAX_SIGN_AGE,'OBSERVATION_SCOPE_OR_TIME');
      const e=validateEvent(raw,p,o.signedAt,ch.issuedAt);
      requireThat(Object.keys(e).every(k=>o[k]===e[k]),'OBSERVATION_CORRELATION');
      db.exec('BEGIN IMMEDIATE');try{
        const row=db.prepare('SELECT issued,used FROM challenges WHERE id=?').get(ch.challenge);
        requireThat(row&&row.issued===ch.issuedAt&&row.used===0,'CHALLENGE_REPLAY_OR_UNKNOWN');
        requireThat(!db.prepare('SELECT session FROM observations WHERE session=? OR event=? OR socket=?').get(e.sessionId,e.eventDigest,e.socketDigest),'EVENT_REPLAY');
        const receipt=sign('X904_RECEIVER_V1',{scope:SCOPE,policyDigest:pd,challenge:ch.challenge,eventDigest:e.eventDigest,sessionId:e.sessionId,socketDigest:e.socketDigest,observerEnvelopeDigest:hash(bytes('X904_OBSERVER_V1',o,OF).toString('base64')+'|'+observation.signature),acceptedAt:now,expiresAt:Math.min(ch.expiresAt,now+MAX_SIGN_AGE),status:'DEV_OBSERVER_WITNESS_ACCEPTED',actualBinding:HOLD,hardwareSignature:false,physicalAck:false,dispatchAuthorized:false},RF,receiverPrivate);
        db.prepare('INSERT INTO observations VALUES(?,?,?,?,?)').run(e.sessionId,e.eventDigest,e.socketDigest,ch.challenge,JSON.stringify(receipt));
        requireThat(db.prepare('UPDATE challenges SET used=1 WHERE id=? AND used=0').run(ch.challenge).changes===1,'CHALLENGE_CONSUME');
        db.exec('COMMIT');return receipt;
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    count:()=>db.prepare('SELECT count(*) AS n FROM observations').get().n,
    close:()=>db.close()
  });
}
function verifyReceipt(receipt,raw,challenge,observation,p,observerPublic,receiverPublic,now=Date.now()){
  requireThat(key(observerPublic,'public')&&key(receiverPublic,'public')&&fp(observerPublic)===p.observerKeyId&&fp(receiverPublic)===p.receiverKeyId,'KEY_PIN');
  const r=verify('X904_RECEIVER_V1',receipt,RF,receiverPublic);
  const ch=verifyChallenge(challenge,p,receiverPublic,now);
  const o=verify('X904_OBSERVER_V1',observation,OF,observerPublic);
  const e=validateEvent(raw,p,o.signedAt,ch.issuedAt);
  requireThat(o.scope===SCOPE&&o.policyDigest===policy(p)&&o.challenge===ch.challenge&&Object.keys(e).every(k=>o[k]===e[k])&&r.scope===SCOPE&&r.policyDigest===policy(p)&&r.challenge===ch.challenge&&r.eventDigest===e.eventDigest&&r.sessionId===e.sessionId&&r.socketDigest===e.socketDigest&&r.observerEnvelopeDigest===hash(bytes('X904_OBSERVER_V1',o,OF).toString('base64')+'|'+observation.signature)&&millis(r.acceptedAt)&&millis(r.expiresAt)&&o.signedAt<=r.acceptedAt&&r.acceptedAt-o.signedAt<=MAX_SIGN_AGE&&r.acceptedAt<=now&&now<r.expiresAt&&r.expiresAt===Math.min(ch.expiresAt,r.acceptedAt+MAX_SIGN_AGE)&&r.status==='DEV_OBSERVER_WITNESS_ACCEPTED'&&r.actualBinding===HOLD&&r.hardwareSignature===false&&r.physicalAck===false&&r.dispatchAuthorized===false,'RECEIPT_SCOPE');
  return r;
}
function actualAdmission(){throw Error('HOLD_REVIEWED_OBSERVER_POLICY_AND_RUNTIME_CUSTODY_REQUIRED');}
module.exports={SCOPE,parseEvent,validateEvent,signObservation,openReceiver,verifyReceipt,actualAdmission,fp,hash};
