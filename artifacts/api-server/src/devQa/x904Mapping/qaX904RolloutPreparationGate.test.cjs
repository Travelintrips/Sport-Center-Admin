const a=require('node:assert/strict'),{evaluate,deployment,rollbackActual,witness}=require('./qaX904RolloutPreparationGate.cjs');
let passed=0;
const ok=evaluate();a.equal(ok.result,'SOURCE_ROLLOUT_PREPARATION_PASS');a.equal(ok.backupVerified,true);a.equal(ok.physicalExecutionAuthorized,false);a.equal(ok.actualDeploymentAuthorized,false);a.equal(ok.blockers.length,5);passed++;
for(const [part,key,value] of [
 ['review','head','0'.repeat(40)],['review','state','DISMISSED'],['review','id',1],
 ['backup','sourceFiles',10],['backup','taskDefinitions',4],['backup','rollbackBoundaries',4],['backup','passed',41],['backup','encryption','PLAINTEXT'],['backup','custodyProtected',false],['backup','actualDeployment',true],['backup','actualOSRollback',true],['backup','actualCommands',1],['backup','actualSourceModified',true],['backup','actualTaskModified',true],['backup','backupScope','FULL_DATABASE_BACKUP'],
 ['verify','backupHash','0'.repeat(64)],['verify','bytes',1],['verify','directoryProtected',false],['verify','unexpectedFileAce',1],['verify','unexpectedDirectoryAce',1],['verify','rehearsalRemaining',1],['verify','fixtureRemoved',false],['verify','verifiedAt','2099-01-01T00:00:00Z'],
 ['policy','sourceInventoryComplete',true],['policy','unregisteredHold',0],['policy','operationalEnforcement',true],['policy','customerImpactVerified',true],['policy','markerCustodyProvisioned',true],['policy','actualDeploymentAuthorized',true],['policy','physicalConsent',true],['policy','actualPhysicalAck',true],['policy','workerActivationAuthorized',true]
]){const w=structuredClone(witness);w[part][key]=value;a.throws(()=>evaluate(w));passed++}
const bad=structuredClone(witness);bad.verify.taskStates[0].name='unexpected';a.throws(()=>evaluate(bad),/TASK_READBACK/);passed++;
a.throws(deployment,/NO_DEPLOYMENT/);passed++;
a.throws(rollbackActual,/NO_OS_ROLLBACK/);passed++;
console.log(JSON.stringify({result:'SOURCE_ROLLOUT_SECURITY_GATE_PASS',passed,deploymentAuthorized:false,physicalAcceptance:false,actualCommands:0}));
