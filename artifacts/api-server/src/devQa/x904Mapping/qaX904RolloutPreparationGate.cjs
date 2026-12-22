// Review/evidence-only validator. No apply or rollback functions for actual
// OS, device, DB, scheduler, worker, network, filesystem or deployment.
const witness=require('./qaX904BackupRollbackWitness.json');
const {validateInventory}=require('./qaX904SourceInventoryGate.cjs');
const {sha}=require('./qaConnectorEnrollment.cjs');
const expectedHead='618ab4d4c9957803193d8743780349f0f8cfd868',expectedReview=6460221777;
const expectedNames=new Set(['SportCenter-X904-DEV-Receipt-Observer','SportCenter-X904-Gateway','SportCenter-X904-Prod-Sync-VMSC','SportCenter-X904-User-Command-Worker','SportCenter-X904-VMSC-Heartbeat']);
const guard=(x,e)=>{if(!x)throw Error(e)};
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function evaluate(w=witness,now=Date.now()){
 guard(exact(w,['scope','review','backup','verify','policy'])&&w.scope==='SOURCE_ROLLBACK_PREPARATION_ONLY','SCOPE');
 const {review:r,backup:b,verify:v,policy:p}=w;
 guard(exact(r,['pr','head','id','ownerId','state','submittedAt'])&&r.pr===976&&r.head===expectedHead&&r.id===expectedReview&&r.ownerId===343134351&&r.state==='APPROVED'&&Number.isFinite(Date.parse(r.submittedAt))&&Date.parse(r.submittedAt)<=now,'OWNER_REVIEW');
 guard(exact(b,['result','reviewHead','reviewId','backupDirectory','cipherSha256','cipherBytes','sourceFiles','taskDefinitions','candidateFiles','rollbackBoundaries','passed','encryption','custodyProtected','actualSourceModified','actualTaskModified','actualCommands','actualDeployment','actualOSRollback','backupScope','workerObserved'])&&b.result==='ACTUAL_SOURCE_BACKUP_AND_DISPOSABLE_ROLLBACK_PASS'&&b.reviewHead===r.head&&b.reviewId===r.id&&/^backup-source-976-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}$/.test(b.backupDirectory)&&hex(b.cipherSha256)&&Number.isSafeInteger(b.cipherBytes)&&b.cipherBytes>0&&b.sourceFiles===11&&b.taskDefinitions===5&&b.candidateFiles===6&&b.rollbackBoundaries===5&&b.passed===42&&b.encryption==='DPAPI_CURRENT_USER'&&b.custodyProtected===true&&b.backupScope==='SOURCE_TASK_DEFINITIONS_ONLY'&&['Ready','Running'].includes(b.workerObserved),'BACKUP_EVIDENCE');
 guard(b.actualSourceModified===false&&b.actualTaskModified===false&&b.actualCommands===0&&b.actualDeployment===false&&b.actualOSRollback===false,'ACTUAL_MUTATION');
 guard(exact(v,['verifiedAt','backupDirectory','backupHash','bytes','matchMetadata','directoryProtected','unexpectedDirectoryAce','unexpectedFileAce','rehearsalRemaining','fixtureRemoved','taskStates','actualDeployment'])&&Number.isFinite(Date.parse(v.verifiedAt))&&Date.parse(v.verifiedAt)>=Date.parse(r.submittedAt)&&Date.parse(v.verifiedAt)<=now&&v.backupDirectory===b.backupDirectory&&v.backupHash===b.cipherSha256&&v.bytes===b.cipherBytes&&v.matchMetadata===true&&v.directoryProtected===true&&v.unexpectedDirectoryAce===0&&v.unexpectedFileAce===0&&v.rehearsalRemaining===0&&v.fixtureRemoved===true&&v.actualDeployment===false,'BACKUP_READBACK');
 guard(Array.isArray(v.taskStates)&&v.taskStates.length===5&&new Set(v.taskStates.map(t=>t.name)).size===5&&v.taskStates.every(t=>exact(t,['name','state'])&&expectedNames.has(t.name)&&['Ready','Running'].includes(t.state)),'TASK_READBACK');
 const inv=validateInventory();
 guard(exact(p,['sourceInventoryComplete','unregisteredHold','operationalEnforcement','customerImpactVerified','markerCustodyProvisioned','actualDeploymentAuthorized','physicalConsent','actualPhysicalAck','workerActivationAuthorized'])&&p.unregisteredHold===inv.unregisteredHold&&Object.entries(p).every(([k,x])=>k==='unregisteredHold'||x===false),'UNSUPPORTED_LIVE_CLAIM');
 return Object.freeze({result:'SOURCE_ROLLOUT_PREPARATION_PASS',backupVerified:true,rollbackFixtureVerified:true,securityEvidenceVerified:true,sourceFiles:b.sourceFiles,taskDefinitions:b.taskDefinitions,unregisteredHold:p.unregisteredHold,evidenceDigest:sha(w),evidenceAt:v.verifiedAt,historicalEvidenceOnly:true,actualDeploymentAuthorized:false,actualOSRollbackAuthorized:false,physicalExecutionAuthorized:false,physicalAcceptance:false,blockers:['GLOBAL_CALLER_ENFORCEMENT_UNPROVEN','MARKER_CUSTODY_NOT_PROVISIONED','CUSTOMER_IMPACT_UNPROVEN','ACTUAL_CUTOVER_AND_ROLLBACK_NOT_AUTHORIZED','PHYSICAL_CONSENT_ABSENT']});
}
function deployment(){throw Error('SOURCE_ONLY_NO_DEPLOYMENT')}
function rollbackActual(){throw Error('SOURCE_ONLY_NO_OS_ROLLBACK')}
module.exports={evaluate,deployment,rollbackActual,witness};
