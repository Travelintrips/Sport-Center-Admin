// Source-only preparation. No physical executor, device network, operational DB or worker.
const c=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const {verifier,sha,project}=require('./qaConnectorEnrollment.cjs');
const {createRuntime,scope,flows}=require('./qaConnectorRuntime.cjs');
const {serial,candidate,pair,executor}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const plan=require('./qaSharedMutexPlan.json');
const roots=require('./QA-SIGNER-ROOTS-PUBLIC.json');
const ackRoot=require('./qaAckSignerReadiness.json');
const guard=(x,m)=>{if(!x)throw Error(m)};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const head='52c8573821b9b85ae11dd0fc6a16a7e71a7b5272',review=6459917405;
const domains=Object.freeze({consent:'SC-X904-QA-PHYSICAL-CONSENT-FIXTURE-V4',baseline:'SC-X904-QA-PHYSICAL-BASELINE-FIXTURE-V4',ack:'SC-X904-QA-PHYSICAL-ACK-FIXTURE-V4',readback:'SC-X904-QA-PHYSICAL-READBACK-FIXTURE-V4'});
const keyset={observer:roots.observer.publicDer,registry:roots.registry.publicDer};
const fp=k=>c.createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
const knownRoots=new Set([roots.observer.fingerprint,roots.registry.fingerprint,ackRoot.fingerprint]);
function classifyInventory(i){
 guard(Array.isArray(i.sources)&&i.sources.length===plan.candidatePaths.length,'INVENTORY');
 for(const p of plan.candidatePaths){const r=i.sources.filter(s=>s.entry.replaceAll('\\','/')===p.entry);guard(r.length===1&&r[0].sha256===p.hash&&r[0].astErrors===0,'SOURCE_DRIFT')}
 const missing=i.sources.filter(s=>s.primaryMutexReference!==true).map(s=>s.entry.replaceAll('\\','/'));
 // Source reference alone cannot prove lifetime or global callers.
 return {sourceIntegrity:true,knownSources:i.sources.length,missingPrimaryMutex:missing,scheduledTasks:i.scheduledTasks.length,completeCallerInventory:false,globalExclusive:false,deviceLockAcquired:false};
}
async function validatePreparation(w,now=Date.now(),historical=false){
 guard(w.scope==='PREPARATION_EVIDENCE_ONLY'&&w.review.pr===974&&w.review.head===head&&w.review.id===review&&w.review.ownerId===343134351,'PREP_REVIEW');
 const time=historical?Date.parse(w.resolution.verifiedAt):now;
 guard(Number.isFinite(time)&&time<=now&&Date.parse(w.review.submittedAt)<=time,'TIME');
 const p=verifier(keyset).proof(w.evidence,time,true);
 guard(p.pairDigest===pair&&p.proofDigest===w.resolution.proofDigest&&sha(w.readback)===w.resolution.readbackDigest,'BINDING');
 const svc=createRuntime({scope,target:project,workerMode:'disabled',physicalMode:'disabled',roots:keyset,evidence:w.evidence,enrollment:w.enrollment,readback:w.readback,now:()=>time});
 const alias={},rows=[];
 for(const [flow,kind] of Object.entries(flows)){
  const r=await svc.resolve({flow,kind,caseRef:'QA_RUNTIME_CASE:'+c.randomUUID()});
  guard(r.status===200&&r.body.physicalCommandsEnabled===false&&r.body.operationalPool===false,'RESOLVE');
  guard(!alias[kind]||alias[kind]===r.body.identityRef,'ALIAS_DRIFT');alias[kind]=r.body.identityRef;
  rows.push({flow,kind,resolverBound:true,plannedActions:['ACTIVATE_USER','SUSPEND_USER'],planDigest:sha({flow,kind,pairDigest:p.pairDigest,proofDigest:p.proofDigest,reviewHead:head,reviewId:review})});
 }
 guard(alias.PIN!==alias.VIS,'ALIAS_COLLISION');
 const inv=classifyInventory(w.inventory);
 return {result:historical?'HISTORICAL_PREPARATION_VERIFIED':'FRESH_PREPARATION_VERIFIED',rows,resolver:historical?'PASS_AT_RECORDED_TIME':'PASS',inventory:inv,physicalGate:'HOLD_EXCLUSIVITY_AND_CONSENT',actualDispatch:false,actualAck:false,physicalAcceptance:false};
}
// Only test keys, separate domains and synthetic state. No actual consent
// or execution authority can be minted/returned. Persistent exclusive slot.
function openFixtureConsent(dir,keys,clock=Date.now){
 guard(path.basename(dir).startsWith('sc-x904-consent-fixture-')&&fs.realpathSync(dir)===dir,'FIXTURE_DIRECTORY');
 const roles=['owner','executor','observer'];const f=roles.map(r=>{const k=keys[r];guard(k?.asymmetricKeyType==='ed25519'&&!knownRoots.has(fp(k)),'FIXTURE_KEYS');return fp(k)});
 guard(new Set(f).size===3,'INDEPENDENT_ROOTS');
 const d=new DatabaseSync(path.join(dir,'consent.sqlite'));d.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS gate(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active TEXT,hold INTEGER NOT NULL); INSERT OR IGNORE INTO gate VALUES(1,NULL,0); CREATE TABLE IF NOT EXISTS lease(id TEXT PRIMARY KEY,consent TEXT UNIQUE NOT NULL,command TEXT UNIQUE NOT NULL,caseid TEXT NOT NULL,action TEXT NOT NULL,binding TEXT NOT NULL,consent_digest TEXT NOT NULL,baseline_digest TEXT NOT NULL,state TEXT NOT NULL,ack TEXT,observation TEXT,UNIQUE(caseid,action));");
 const txn=fn=>{d.exec('BEGIN IMMEDIATE');try{const r=fn();d.exec('COMMIT');return r}catch(e){d.exec('ROLLBACK');throw e}};
 function signed(e,role,domain,fields){guard(exact(e,['payload','signature'])&&exact(e.payload,fields)&&typeof e.signature==='string'&&/^[a-zA-Z0-9_-]{86}$/.test(e.signature)&&c.verify(null,Buffer.from(domain+'\0'+canon(e.payload)),keys[role],Buffer.from(e.signature,'base64url')),'SIGNATURE');return e.payload}
 const common=['caseId','identityRef','flow','serial','sourceHash','pairDigest','candidate','action','before','after','commandId','leaseId'];
 const bind=l=>sha({caseId:l.caseId,identityRef:l.identityRef,flow:l.flow,serial:l.serial,pairDigest:l.pairDigest,candidate:l.candidate});
 const time=x=>Date.parse(x),fresh=(x,n,max)=>Number.isFinite(time(x))&&time(x)<=n&&n-time(x)<=max;
 function lease(e,b,n){
  const l=signed(e,'owner',domains.consent,[...common,'mode','purpose','consentId','reviewHead','reviewId','issuedAt','expiresAt','globalExclusive','qaOnly','noOperationalPool','dispatchAuthorized','baselineDigest']);
  guard(l.mode==='FIXTURE_ONLY'&&l.purpose==='SYNTHETIC_PER_ACTION_CONSENT'&&l.reviewHead===head&&l.reviewId===review&&l.dispatchAuthorized===false&&l.qaOnly===true&&l.noOperationalPool===true&&l.globalExclusive===true&&l.serial===serial&&l.sourceHash===executor&&l.pairDigest===pair&&l.candidate===candidate&&Object.hasOwn(flows,l.flow)&&hex(l.identityRef)&&[l.consentId,l.leaseId,l.commandId,l.caseId].every(uuid)&&new Set([l.consentId,l.leaseId,l.commandId,l.caseId]).size===4,'CONSENT_SCOPE');
  guard((l.action==='ACTIVATE_USER'&&l.before===2&&l.after===1)||(l.action==='SUSPEND_USER'&&l.before===1&&l.after===2),'ACTION');
  guard(fresh(l.issuedAt,n,30000)&&time(l.expiresAt)>n&&time(l.expiresAt)-time(l.issuedAt)<=30000,'CONSENT_WINDOW');
  const p=signed(b,'observer',domains.baseline,[...common,'mode','observedAt','group','complete','unique','count','nonTargetDigest','group2CannotUnlock']);
  for(const k of common)guard(p[k]===l[k],'BASELINE_BINDING');
  guard(l.baselineDigest===sha(b)&&p.mode==='FIXTURE_ONLY'&&fresh(p.observedAt,n,300000)&&time(p.observedAt)<=time(l.issuedAt)&&p.group===l.before&&p.complete===true&&p.unique===true&&p.count===112&&hex(p.nonTargetDigest)&&p.group2CannotUnlock===true,'BASELINE');
  return {l,p};
 }
 return {
  reserve(e,b){const {l}=lease(e,b,clock());return txn(()=>{const g=d.prepare('SELECT * FROM gate').get();guard(!g.active&&!g.hold,'EXCLUSIVE_HOLD');if(l.action==='SUSPEND_USER')guard(d.prepare("SELECT count(*) n FROM lease WHERE caseid=? AND binding=? AND action='ACTIVATE_USER' AND state='COMPLETE'").get(l.caseId,bind(l)).n===1,'ACTIVATION_REQUIRED');d.prepare("INSERT INTO lease VALUES(?,?,?,?,?,?,?,?,'RESERVED',NULL,NULL)").run(l.leaseId,l.consentId,l.commandId,l.caseId,l.action,bind(l),sha(e),sha(b));d.prepare('UPDATE gate SET active=?').run(l.leaseId);return {result:'FIXTURE_RESERVED',dispatchAuthorized:false}})},
  complete(e,b,a,o){return txn(()=>{const g=d.prepare('SELECT * FROM gate').get(),id=e?.payload?.leaseId;guard(g.active===id&&!g.hold,'LEASE_NOT_ACTIVE');try{
   const n=clock(),{l,p}=lease(e,b,n),r=d.prepare('SELECT * FROM lease WHERE id=?').get(id);
   guard(r.state==='RESERVED'&&r.consent===l.consentId&&r.command===l.commandId&&r.binding===bind(l)&&r.action===l.action&&r.consent_digest===sha(e)&&r.baseline_digest===sha(b),'RESERVATION_CORRELATION');
   const ap=signed(a,'executor',domains.ack,[...common,'mode','consentDigest','at','sdkSetSucceeded','readBackConfirmed','persistedState','result']);
   const op=signed(o,'observer',domains.readback,[...common,'mode','ackDigest','at','group','complete','unique','count','nonTargetDigest']);
   for(const k of common)guard(ap[k]===l[k]&&op[k]===l[k],'ACK_CORRELATION');
   guard(ap.mode==='FIXTURE_ONLY'&&op.mode==='FIXTURE_ONLY'&&ap.consentDigest===sha(e)&&op.ackDigest===sha(a)&&fresh(ap.at,n,30000)&&time(ap.at)>=time(l.issuedAt)&&time(ap.at)<time(l.expiresAt)&&fresh(op.at,n,300000)&&time(op.at)>=time(ap.at)&&ap.sdkSetSucceeded===true&&ap.readBackConfirmed===true&&ap.persistedState==='completed'&&ap.result==='SIMULATED_READBACK'&&op.group===l.after&&op.complete===true&&op.unique===true&&op.count===p.count&&op.nonTargetDigest===p.nonTargetDigest,'ACK_OR_READBACK');
   d.prepare("UPDATE lease SET state='COMPLETE',ack=?,observation=? WHERE id=?").run(sha(a),sha(o),id);d.prepare('UPDATE gate SET active=NULL').run();return {result:'FIXTURE_EVIDENCE_PASS',dispatchAuthorized:false,physicalAcceptance:false};
  }catch{d.prepare("UPDATE lease SET state='AMBIGUOUS' WHERE id=?").run(id);d.prepare('UPDATE gate SET hold=1').run();return {result:'FIXTURE_HOLD',dispatchAuthorized:false}}})},
  status(){return {gate:d.prepare('SELECT * FROM gate').get(),completed:d.prepare("SELECT count(*) n FROM lease WHERE state='COMPLETE'").get().n,actualCommands:0}},
  close(){d.close()}
 };
}
function actualDispatch(){throw Error('HOLD_NO_PHYSICAL_CONSENT_OR_GLOBAL_EXCLUSIVITY')}
module.exports={validatePreparation,classifyInventory,openFixtureConsent,domains,head,review,actualDispatch};
