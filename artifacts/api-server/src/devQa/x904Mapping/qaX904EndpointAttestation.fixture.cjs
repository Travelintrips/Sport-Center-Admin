// DEV source-only endpoint-attestation contract. No real socket, SDK, signing
// key, actual observer, database or production entry point. Fixture keys only.
const c=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
const head='755aa23e0323413bb9b95cca79dc802814e587c1',review=6462336064;
const guard=(x,e)=>{if(!x)throw Error(e)},hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),id=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const exact=(x,k)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const sha=x=>c.createHash('sha256').update(x).digest('hex'),fp=k=>sha(k.export({type:'spki',format:'der'}));
const common=['mode','head','review','environment','host','challenge','endpointDigest','serialDigest','issuedAt','expiresAt','dispatchAuthorized'];
const cf=[...common,'role','configDigest'],of=[...common,'role','provenance','sessionId','sourceLogDigest','authenticated','readOnly','sendEnabled','deviceCommands','bookingWrites'];
const rf=['mode','head','review','environment','host','challenge','bindingDigest','configDigest','sourceLogDigest','sessionId','acceptedAt','expiresAt','actualBinding','physicalAck','dispatchAuthorized'];
function sign(domain,p,k,f){guard(exact(p,f),'SCHEMA');return {payload:p,signature:c.sign(null,Buffer.from(domain+'\0'+JSON.stringify(f.map(x=>p[x]))),k).toString('base64url')}}
function verify(domain,e,k,f){guard(exact(e,['payload','signature'])&&exact(e.payload,f),'SCHEMA');guard(typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&c.verify(null,Buffer.from(domain+'\0'+JSON.stringify(f.map(x=>e.payload[x]))),k,Buffer.from(e.signature,'base64url')),'SIGNATURE');return e.payload}
const scope=p=>p.mode==='FIXTURE_ONLY'&&p.head===head&&p.review===review&&p.environment==='DEV_FIXTURE'&&p.host==='VMSC_FIXTURE'&&p.dispatchAuthorized===false;
function base(ch,ep,serial,now){return {mode:'FIXTURE_ONLY',head,review,environment:'DEV_FIXTURE',host:'VMSC_FIXTURE',challenge:ch,endpointDigest:ep,serialDigest:serial,issuedAt:now,expiresAt:now+30000,dispatchAuthorized:false}}
function config(ch,ep,serial,now,k,patch={}){return sign('X904_CONFIG_ATTEST_V2',{...base(ch,ep,serial,now),role:'CONFIG_AUTHORITY',configDigest:sha('synthetic-config'),...patch},k,cf)}
function observe(ch,ep,serial,now,k,patch={}){return sign('X904_SOCKET_OBSERVATION_V2',{...base(ch,ep,serial,now),role:'DEVICE_OBSERVER',provenance:'AUTHENTICATED_EXISTING_SOCKET_FIXTURE',sessionId:c.randomUUID(),sourceLogDigest:sha('synthetic-observation-log'),authenticated:true,readOnly:true,sendEnabled:false,deviceCommands:0,bookingWrites:0,...patch},k,of)}
function open(dir,keys,expected,clock=Date.now){
 guard(fs.realpathSync(dir)===dir&&/^sc-x904-attestation-fixture-[A-Za-z0-9_-]+$/.test(path.basename(dir)),'FIXTURE_DIR');
 guard(exact(keys,['config','observer','receiver'])&&keys.config.type==='public'&&keys.observer.type==='public'&&keys.receiver.type==='private'&&Object.values(keys).every(k=>k.asymmetricKeyType==='ed25519')&&new Set([fp(keys.config),fp(keys.observer),fp(c.createPublicKey(keys.receiver))]).size===3,'INDEPENDENT_KEYS');
 guard(exact(expected,['endpointDigest','serialDigest'])&&hex(expected.endpointDigest)&&hex(expected.serialDigest),'EXPECTED_SCOPE');
 const file=path.join(dir,'attestation.sqlite');if(fs.existsSync(file))guard(fs.lstatSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink(),'DB_SCOPE');
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS binding_scope(id INTEGER PRIMARY KEY CHECK(id=1),digest TEXT NOT NULL); CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,created INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,log_digest TEXT UNIQUE NOT NULL);');
 const policy=sha(JSON.stringify([head,review,expected,fp(keys.config),fp(keys.observer),fp(c.createPublicKey(keys.receiver))]));db.prepare('INSERT OR IGNORE INTO binding_scope VALUES(1,?)').run(policy);if(db.prepare('SELECT digest FROM binding_scope').get().digest!==policy){db.close();throw Error('POLICY_DRIFT')}
 function challenge(){const ch=c.randomUUID();db.prepare('INSERT INTO challenges(id,created) VALUES(?,?)').run(ch,clock());return ch}
 function accept(ce,oe){
  const p=verify('X904_CONFIG_ATTEST_V2',ce,keys.config,cf),q=verify('X904_SOCKET_OBSERVATION_V2',oe,keys.observer,of),now=clock();
  guard(scope(p)&&scope(q)&&p.role==='CONFIG_AUTHORITY'&&q.role==='DEVICE_OBSERVER'&&id(p.challenge)&&p.challenge===q.challenge,'ATTEST_SCOPE');
  for(const x of [p,q]){guard(x.endpointDigest===expected.endpointDigest&&x.serialDigest===expected.serialDigest,'ENDPOINT_SERIAL_MISMATCH');guard(Number.isSafeInteger(x.issuedAt)&&Number.isSafeInteger(x.expiresAt)&&x.issuedAt<=now&&now<x.expiresAt&&x.expiresAt-x.issuedAt<=30000,'FRESHNESS')}
  guard(p.issuedAt<=q.issuedAt&&hex(p.configDigest)&&hex(q.sourceLogDigest)&&id(q.sessionId)&&q.provenance==='AUTHENTICATED_EXISTING_SOCKET_FIXTURE'&&q.authenticated===true&&q.readOnly===true&&q.sendEnabled===false&&q.deviceCommands===0&&q.bookingWrites===0,'OBSERVATION_PROVENANCE');
  db.exec('BEGIN IMMEDIATE');try{
   const row=db.prepare('SELECT created,used FROM challenges WHERE id=?').get(p.challenge);guard(row&&row.used===0,'CHALLENGE_REPLAY_OR_UNKNOWN');
   guard(row.created<=p.issuedAt&&now-row.created<=30000,'CHALLENGE_FRESHNESS');
   guard(!db.prepare('SELECT id FROM sessions WHERE id=? OR log_digest=?').get(q.sessionId,q.sourceLogDigest),'OBSERVATION_REPLAY');
   const receipt=sign('X904_RECEIVER_ATTEST_V2',{mode:'FIXTURE_ONLY',head,review,environment:'DEV_FIXTURE',host:'VMSC_FIXTURE',challenge:p.challenge,bindingDigest:sha(JSON.stringify([ce,oe])),configDigest:p.configDigest,sourceLogDigest:q.sourceLogDigest,sessionId:q.sessionId,acceptedAt:now,expiresAt:Math.min(p.expiresAt,q.expiresAt,now+30000),actualBinding:false,physicalAck:false,dispatchAuthorized:false},keys.receiver,rf);
   db.prepare('UPDATE challenges SET used=1 WHERE id=?').run(p.challenge);db.prepare('INSERT INTO sessions VALUES(?,?)').run(q.sessionId,q.sourceLogDigest);db.exec('COMMIT');return receipt;
  }catch(e){db.exec('ROLLBACK');throw e}
 }
 return {challenge,accept,status:()=>({used:db.prepare('SELECT count(*) n FROM challenges WHERE used=1').get().n,actualBinding:false,dispatchAuthorized:false}),close:()=>db.close()};
}
function verifyReceipt(e,k,ce,oe,now){const p=verify('X904_RECEIVER_ATTEST_V2',e,k,rf);guard(scope(p)&&p.challenge===ce.payload.challenge&&p.challenge===oe.payload.challenge&&p.bindingDigest===sha(JSON.stringify([ce,oe]))&&p.configDigest===ce.payload.configDigest&&p.sourceLogDigest===oe.payload.sourceLogDigest&&p.sessionId===oe.payload.sessionId&&p.actualBinding===false&&p.physicalAck===false&&Number.isSafeInteger(p.acceptedAt)&&Number.isSafeInteger(p.expiresAt)&&p.acceptedAt<=now&&now<p.expiresAt,'RECEIPT_CORRELATION');return p}
function actualAdmission(){throw Error('HOLD_ACTUAL_SOCKET_PROVENANCE_AND_SERVICE_NOT_DEPLOYED')}
module.exports={sha,config,observe,open,verifyReceipt,actualAdmission};
