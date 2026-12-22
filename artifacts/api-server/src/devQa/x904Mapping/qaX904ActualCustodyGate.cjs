// Source-only evidence gate. Never authorizes deployment or device access.
const witness=require('./qaX904ActualCustodyWitness.json');
const guard=(x,e)=>{if(!x)throw Error(e)},hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function evaluate(w=witness){
 const r=w.review,v=w.vmsc,receipt=w.receipt,b=v.backup,p=w.pipeFixture,a=w.almanoBackup;
 guard(w.scope==='ACTUAL_PASSIVE_METADATA_AND_ISOLATED_BACKUP_ONLY'&&r.pr===989&&r.head==='4f0eda840b8af392a8a6c84648a205b61c328d4a'&&r.id===6462116666&&r.ownerId===343134351&&r.state==='APPROVED','REVIEW_SCOPE');
 guard(w.actualBinding===false&&w.actualGlobalExclusivity===false&&w.actualDeployment===false&&w.actualDeviceCommands===0&&w.workerActivation===false&&w.prodChanged===false&&w.offlineHosts===2,'ACTUAL_CLAIMS');
 guard(receipt.serialMatches===true&&receipt.environment==='DEV'&&receipt.authenticated===true&&receipt.readOnly===true&&receipt.sendEnabled===false&&receipt.containsPersonalData===false&&receipt.commands===0&&receipt.dbWrites===0&&receipt.signedBodyDigestPresent===true&&hex(receipt.eventSha256),'RECEIPT_HISTORY');
 guard(receipt.ageAtAcceptanceSeconds>=0&&receipt.ageAtAcceptanceSeconds<=900&&receipt.ageAtEvaluationSeconds>=receipt.ageAtAcceptanceSeconds&&receipt.endpointFieldPresent===false,'RECEIPT_SCOPE');
 guard(v.configFields===3&&v.configEndpointValid===true&&v.configuredSerialMatches===true&&v.endpointNotDisclosed===true&&v.actualPipeServiceInstalled===false,'CONFIG_SCOPE');
 guard(v.tasks.length===5&&new Set(v.tasks.map(x=>x.role)).size===5&&v.tasks.every(x=>['SYSTEM','VMSC_ADMIN'].includes(x.identity))&&v.tasks.find(x=>x.role==='worker')?.state==='Running','TASK_WITNESS');
 guard(v.acls.length===5&&v.acls.find(x=>x.role==='gateway-root')?.unexpectedWriteAce===2&&v.acls.find(x=>x.role==='gateway-config')?.unexpectedWriteAce===1,'ACL_DRIFT_OR_GAP');
 guard(v.relay.status==='HOLD_STALE'&&v.relay.deviceReads===0&&v.relay.commands===0&&v.relay.bookingWrites===0,'RELAY_SCOPE');
 guard(hex(b.hash)&&b.sourceTotal===11&&b.sourceMatches===11&&b.sourceAclMatches===11&&b.taskTotal===5&&b.taskMatches===5&&b.protectedDirectory===true&&b.unexpectedWriteAce===0&&b.unexpectedReadAce===0,'VMSC_BACKUP');
 guard(p.passed===9&&p.actualWindowsDaclReadBack===true&&p.localPeerSidVerified===true&&p.networkDenyAce===true&&p.remoteAttemptPerformed===false&&p.dedicatedServiceInstalled===false,'PIPE_FIXTURE');
 guard(hex(a.cipherSha256)&&a.passed===38&&a.sourceFiles===4&&a.taskDefinitions===2&&a.restoreCopiesVerified===6&&a.backupRetained===true&&a.custodyProtected===true&&a.encryption==='DPAPI_CURRENT_USER'&&a.actualSourceChanged===0&&a.actualTaskChanged===0&&a.actualOperationalRollback===false,'ALMANO_BACKUP');
 return {configurationMetadata:'PASS',historicalReceipt:'PASS',sourceBackupVmsc:'PASS',sourceBackupAlmano:'PASS',pipeAclFixture:'PASS',actualBinding:'HOLD',actualAcl:'HOLD',actualServiceIdentity:'HOLD',actualDeployment:'HOLD',actualGlobalExclusivity:false,dispatchAuthorized:false,blockers:['STALE_RECEIPT','RECEIPT_HAS_NO_ENDPOINT','GATEWAY_ACL_UNEXPECTED_WRITE_ACE','DEDICATED_SERVICE_NOT_INSTALLED','REMOTE_TRANSPORT_NOT_VERIFIED','TWO_OFFLINE_HOSTS']};
}
function actualAdmission(){throw Error('HOLD_ACTUAL_CUSTODY_AND_PHYSICAL_CONSENT_ABSENT')}
module.exports={evaluate,actualAdmission,witness};
