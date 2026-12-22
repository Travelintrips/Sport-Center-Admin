const a=require('node:assert/strict'),m=require('./qaX904AlmanoMigrationGate.cjs');let n=0;
const r=m.evaluate();a.equal(r.actualExclusive,false);a.equal(r.actualMigrationReady,false);a.equal(r.actualRollbackReady,false);a.equal(r.dispatchAuthorized,false);a.equal(r.blockers.length,7);n++;
for(const [path,v] of [
 ['review.state','DISMISSED'],['review.head','0'.repeat(40)],['actualExclusivity',true],['actualConsumerInventoryComplete',true],['actualCustomerContinuityProven',true],['workerActivation',true],['prodChanged',true],['deviceCommands',1],['networkProbes',1],
 ['almano.forwardCount',0],['almano.tasks.0.state','Disabled'],['almano.source.sha256','0'.repeat(64)],['vps.listenerCount',0],['vps.completeConsumerInventory',true],['vmscTarget.matchingTargetCount',0],['vmscTarget.noDevicePoll',false],['devices.offline',0],['historicalSource.historicalSourceOnly',false],['rollback.passed',46],['rollback.boundaries',3],['rollback.retainedBackup',true],['rollback.actualTasksChanged',1],['rollback.temporaryCleanup',false]
]){
 const x=structuredClone(m.witness),ks=path.split('.'),last=ks.pop();let cur=x;for(const k of ks)cur=cur[k];cur[last]=v;a.throws(()=>m.evaluate(x));n++;
}
a.throws(m.actualMigration,/HOLD/);n++;
console.log(JSON.stringify({result:'ALMANO_METADATA_GATE_PASS',passed:n,actualExclusive:false,actualMigrationReady:false,actualCommands:0}));
