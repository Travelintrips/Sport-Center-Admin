// Metadata-only readiness evaluator. No operational transport, task, backup,
// actual configuration mutation, device call, or deployment implementation.
const w=require('./qaX904AlmanoInventoryWitness.json');
const guard=(v,m)=>{if(!v)throw Error(m)};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function evaluate(x=w){
 guard(x.scope==='PASSIVE_INVENTORY_SOURCE_ONLY_NO_OPERATIONAL_CHANGE'&&x.review?.pr===982&&x.review.head==='c82566a205bed1cea182f7604026a35f2af1692d'&&x.review.id===6461004104&&x.review.ownerId===343134351&&x.review.state==='APPROVED','REVIEW_SCOPE');
 guard(x.actualExclusivity===false&&x.actualCustomerContinuityProven===false&&x.actualConsumerInventoryComplete===false&&x.deviceCommands===0&&x.workerActivation===false&&x.prodChanged===false&&x.networkProbes===0,'ACTUAL_CLAIM_FORBIDDEN');
 const a=x.almano,v=x.vps,t=x.vmscTarget,r=x.rollback;
 guard(a.sshReverseProcesses===1&&a.forwardCount===1&&a.devicePortIndicator===true&&a.tasks.length===2&&a.tasks.find(z=>z.role==='relay')?.state==='Running'&&a.tasks.find(z=>z.role==='autosync')?.state==='Disabled'&&a.tasks.every(z=>hex(z.definitionHash))&&a.source.sha256==='f038f71ac0c47975f80b194c467f1f588bc4039d33eb40dd76cc93e304c16cf2'&&a.source.astErrors===0,'ALMANO_EVIDENCE');
 guard(v.listenerCount===1&&v.listenerSshd===true&&v.bindLoopback===true&&v.completeConsumerInventory===false&&Number.isSafeInteger(v.matchedServiceCount)&&v.matchedServiceCount===4,'VPS_EVIDENCE');
 guard(t.matchingTargetCount===1&&t.endpointCandidates===1&&t.targetNotOutput===true&&t.noDevicePoll===true&&t.noNetworkProbe===true,'VMSC_TARGET');
 guard(x.devices.offline===2&&x.devices.offlineNotVerified===true,'HOST_INVENTORY');
 guard(x.historicalSource.historicalSourceOnly===true&&x.historicalSource.rawContentsNotOutput===true&&x.historicalSource.files.some(f=>f.file==='docs/x904-almano-prod-autosync.md'&&hex(f.sha256)&&['prod_scope','ssh_or_tunnel','relay_task_name','sync_task_name'].every(k=>f.indicators.includes(k))),'HISTORICAL_PROD_DEPENDENCY');
 guard(r.result==='ALMANO_SOURCE_TASK_ROLLBACK_FIXTURE_PASS'&&r.passed===47&&r.boundaries===4&&r.encryptedInMemory===true&&r.retainedBackup===false&&r.temporaryCleanup===true&&r.actualTasksChanged===0&&r.actualSourceChanged===0&&r.actualDeviceCommands===0&&r.actualDeployment===false,'ROLLBACK_EVIDENCE');
 return {result:'PASSIVE_INVENTORY_AND_REHEARSAL_EVIDENCE_PASS',actualExclusive:false,actualMigrationReady:false,actualRollbackReady:false,actualPhysicalAcceptance:false,dispatchAuthorized:false,blockers:['RAW_RELAY_TARGET_MATCH','COMPLETE_CONSUMER_INVENTORY_UNPROVEN','TWO_OFFLINE_HOSTS','HISTORICAL_PROD_DEPENDENCY','CUSTOMER_CONTINUITY_UNPROVEN','NO_RETAINED_CURRENT_ALMANO_BACKUP','NO_OPERATIONAL_MIGRATION_CONSENT']};
}
function actualMigration(){throw Error('HOLD_ACTUAL_MIGRATION_NOT_AUTHORIZED_OR_ENFORCED')}
module.exports={evaluate,actualMigration,witness:w};
