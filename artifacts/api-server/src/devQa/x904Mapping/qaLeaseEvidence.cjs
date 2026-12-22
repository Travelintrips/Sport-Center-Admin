// Standalone QA preparation. No physical dispatch/SDK/worker/network.
// Durable SQLite lease has FIXTURE_ONLY semantics; actual validator is read-only
// and cannot authorize execution or mint an ACK. No operational DB connection.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const {flows,serial,candidate,pair,executor,sha}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const actualRoot=require('./qaAckSignerReadiness.json');
const {verifyActualReadiness}=require('./qaExclusiveAdapter.cjs');
const observerDer='MCowBQYDK2VwAyEADg5vQG9ce0s/Rc5a+t6pbknQLhkARWptf6yPnX3F68U=';
const head='7095b55530c63656d6d619c61309a6b6becaf90a',review=6458346213;
const domain={fixtureLease:'SC-X904-QA-LEASE-LEDGER-FIXTURE-V2',fixtureAck:'SC-X904-QA-EXECUTOR-ACK-FIXTURE-V2',fixtureObservation:'SC-X904-QA-READBACK-FIXTURE-V2',actualAck:'SC-X904-QA-EXECUTOR-ACK-ACTUAL-V2',actualObservation:'SC-X904-QA-READBACK-ACTUAL-V2'};
const guard=(x,c)=>{if(!x)throw Error(c)};
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const fp=k=>crypto.createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
function validateLease(p,now,mode){
 guard(exact(p,['mode','runId','caseId','caseDigest','flow','kind','identityRef','serial','candidate','pairDigest','sourceHash','commandId','leaseId','action','before','after','issuedAt','expiresAt','prepReviewHead','prepReviewId','dispatchAuthorized']),'LEASE_SCHEMA');
 guard(p.mode===mode&&uuid(p.runId)&&uuid(p.caseId)&&uuid(p.commandId)&&uuid(p.leaseId)&&p.commandId!==p.leaseId&&hex(p.caseDigest)&&hex(p.identityRef)&&Object.hasOwn(flows,p.flow)&&p.kind===flows[p.flow]&&p.serial===serial&&p.candidate===candidate&&p.pairDigest===pair&&p.sourceHash===executor&&p.prepReviewHead===head&&p.prepReviewId===review&&p.dispatchAuthorized===false,'LEASE_SCOPE');
 guard((p.action==='ACTIVATE_USER'&&p.before===2&&p.after===1)||(p.action==='SUSPEND_USER'&&p.before===1&&p.after===2),'TRANSITION');
 const a=Date.parse(p.issuedAt),b=Date.parse(p.expiresAt);guard(Number.isFinite(a)&&Number.isFinite(b)&&a<=now&&b>now&&b-a<=30000,'LEASE_WINDOW');
 return {a,b};
}
function evidence(e,k,d,fields){
 guard(exact(e,['payload','signature'])&&exact(e.payload,fields)&&typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&crypto.verify(null,Buffer.from(d+'\0'+canon(e.payload)),k,Buffer.from(e.signature,'base64url')),'ACK_OR_OBSERVATION_SIGNATURE');
 return e.payload;
}
const common=['runId','caseId','caseDigest','serial','identityRef','commandId','leaseId'];
function check({lease:l,ack,observation,now,ackKey,observerKey,actual}){
 const mode=actual?'ACTUAL_EVIDENCE_ONLY':'FIXTURE_ONLY',t=validateLease(l,now,mode);
 guard(ackKey.asymmetricKeyType==='ed25519'&&observerKey.asymmetricKeyType==='ed25519'&&fp(ackKey)!==fp(observerKey),'INDEPENDENT_KEYS');
 const a=evidence(ack,ackKey,actual?domain.actualAck:domain.fixtureAck,[...common,'mode','action','before','after','sourceHash','sentAt','ackAt','sdkSetSucceeded','readBackConfirmed','targetOnly','dryRun','result','leaseDigest']);
 const o=evidence(observation,observerKey,actual?domain.actualObservation:domain.fixtureObservation,[...common,'mode','observedAt','ackDigest','group','complete','unique','count','role','enabled','nonTargetUnchanged','other']);
 for(const k of common)guard(a[k]===l[k]&&o[k]===l[k],'EVIDENCE_CORRELATION');
 const sent=Date.parse(a.sentAt),at=Date.parse(a.ackAt),obs=Date.parse(o.observedAt);
 guard(a.mode===mode&&o.mode===mode&&a.action===l.action&&a.before===l.before&&a.after===l.after&&a.sourceHash===executor&&a.leaseDigest===sha(l)&&a.sdkSetSucceeded===true&&a.readBackConfirmed===true&&a.targetOnly===true&&a.dryRun===false&&a.result===(actual?'DEVICE_READBACK':'SIMULATED_READBACK')&&[sent,at,obs].every(Number.isFinite)&&sent>=t.a&&at>=sent&&obs>=at&&obs<=now&&now-obs<=300000&&at<t.b&&obs-at<=300000,'ACK_TRANSITION');
 guard(o.ackDigest===sha(ack)&&o.group===l.after&&o.complete===true&&o.unique===true&&Number.isSafeInteger(o.count)&&o.count>=2&&o.role===0&&o.enabled===true&&o.nonTargetUnchanged===true&&o.other===0,'INDEPENDENT_READBACK');
 return {ackDigest:sha(ack),observationDigest:sha(observation),result:actual?'ACTUAL_SIGNATURE_CORRELATION_ONLY':'FIXTURE_ACK_VALIDATED',physicalAcceptance:false,executionAuthorized:false};
}
function validateActualEvidence({lease,ack,observation,now=Date.now()}){
 verifyActualReadiness(actualRoot);
 const ackKey=crypto.createPublicKey({key:Buffer.from(actualRoot.publicDer,'base64'),format:'der',type:'spki'});
 const observerKey=crypto.createPublicKey({key:Buffer.from(observerDer,'base64'),format:'der',type:'spki'});
 // Validating signatures is not a claim that the source execution authorization
 // existed; actual provenance and physical consent still require future review.
 return check({lease,ack,observation,now,ackKey,observerKey,actual:true});
}
function openFixtureLedger(dir,requestKey,clock=Date.now){
 guard(requestKey?.asymmetricKeyType==='ed25519'&&fp(requestKey)!==actualRoot.fingerprint&&requestKey.export({format:'der',type:'spki'}).toString('base64')!==observerDer,'FIXTURE_REQUEST_ROOT');
 guard(path.basename(dir).startsWith('sc-x904-lease-fixture-')&&fs.realpathSync(dir)===dir&&fs.statSync(dir).isDirectory(),'FIXTURE_DIRECTORY');
 const file=path.join(dir,'lease.sqlite');if(fs.existsSync(file))guard(!fs.lstatSync(file).isSymbolicLink(),'DB_PATH');
 const db=new DatabaseSync(file);db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;");
 db.exec(`CREATE TABLE IF NOT EXISTS gate(singleton INTEGER PRIMARY KEY CHECK(singleton=1),halt INTEGER NOT NULL CHECK(halt IN(0,1)),active TEXT);
 INSERT OR IGNORE INTO gate VALUES(1,0,NULL);
 CREATE TABLE IF NOT EXISTS lease(id TEXT PRIMARY KEY,command TEXT UNIQUE NOT NULL,case_id TEXT NOT NULL,action TEXT NOT NULL,scope TEXT NOT NULL CHECK(scope='FIXTURE_ONLY'),digest TEXT NOT NULL,binding TEXT NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('RESERVED','COMPLETE','AMBIGUOUS')),ack_digest TEXT,observation_digest TEXT, UNIQUE(case_id,action));
 CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY,lease_id TEXT NOT NULL REFERENCES lease(id),state TEXT NOT NULL,at INTEGER NOT NULL);
 CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'AUDIT_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'AUDIT_IMMUTABLE'); END;`);
 const txn=fn=>{db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}};
 const audit=(id,state)=>db.prepare('INSERT INTO audit(lease_id,state,at) VALUES(?,?,?)').run(id,state,clock());
 return {
  reserve(envelope){
   guard(exact(envelope,['payload','signature'])&&typeof envelope.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)&&crypto.verify(null,Buffer.from(domain.fixtureLease+'\0'+canon(envelope.payload)),requestKey,Buffer.from(envelope.signature,'base64url')),'LEASE_SIGNATURE');
   const l=envelope.payload,now=clock(),{b}=validateLease(l,now,'FIXTURE_ONLY');
   const binding=sha({runId:l.runId,caseId:l.caseId,caseDigest:l.caseDigest,identityRef:l.identityRef,flow:l.flow,kind:l.kind});return txn(()=>{
   const g=db.prepare('SELECT * FROM gate').get();guard(g.halt===0&&g.active===null,'EXCLUSIVE_HOLD');
   // Suspend only after prior activation for same case and fully accepted fixture evidence.
   if(l.action==='SUSPEND_USER')guard(db.prepare("SELECT count(*) n FROM lease WHERE case_id=? AND binding=? AND action='ACTIVATE_USER' AND state='COMPLETE'").get(l.caseId,binding).n===1,'ACTIVATION_NOT_COMPLETE');
   db.prepare("INSERT INTO lease VALUES(?,?,?,?,?,?,?,?,'RESERVED',NULL,NULL)").run(l.leaseId,l.commandId,l.caseId,l.action,'FIXTURE_ONLY',sha(l),binding,b);
   db.prepare('UPDATE gate SET active=? WHERE singleton=1').run(l.leaseId);audit(l.leaseId,'RESERVED');return {reserved:true,executionAuthorized:false};
  })},
  complete(l,a,o,keys){const now=clock();return txn(()=>{
   const g=db.prepare('SELECT * FROM gate').get(),r=db.prepare('SELECT * FROM lease WHERE id=?').get(l.leaseId);
   guard(g.halt===0&&g.active===l.leaseId&&r?.state==='RESERVED'&&r.digest===sha(l),'LEASE_NOT_ACTIVE');
   guard(fp(keys.ackKey)!==fp(requestKey)&&fp(keys.observerKey)!==fp(requestKey)&&fp(keys.ackKey)!==actualRoot.fingerprint&&keys.observerKey.export({format:'der',type:'spki'}).toString('base64')!==observerDer,'FIXTURE_ROOT_FORBIDDEN');
   let result;
   try{result=check({lease:l,ack:a,observation:o,now,...keys,actual:false})}
   catch(e){db.prepare("UPDATE lease SET state='AMBIGUOUS' WHERE id=?").run(l.leaseId);db.prepare('UPDATE gate SET halt=1 WHERE singleton=1').run();audit(l.leaseId,'AMBIGUOUS');return {result:'FIXTURE_HOLD',executionAuthorized:false}}
   db.prepare("UPDATE lease SET state='COMPLETE',ack_digest=?,observation_digest=? WHERE id=?").run(result.ackDigest,result.observationDigest,l.leaseId);db.prepare('UPDATE gate SET active=NULL WHERE singleton=1').run();audit(l.leaseId,'COMPLETE');return result;
  })},
  status(){return {gate:db.prepare('SELECT halt,active FROM gate').get(),leases:db.prepare('SELECT count(*) n FROM lease').get().n,complete:db.prepare("SELECT count(*) n FROM lease WHERE state='COMPLETE'").get().n,audit:db.prepare('SELECT count(*) n FROM audit').get().n,actualDispatch:false}},
  close(){db.close()}
 };
}
module.exports={validateActualEvidence,openFixtureLedger,domain,head,review};
