// SOURCE-ONLY fixture evaluator. No device SDK, worker, database, or network.
// No actual signer roots are enrolled. Never returns a physical PASS.
const {createHash,createPublicKey,verify}=require('node:crypto');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const sha=x=>createHash('sha256').update(canon(x)).digest('hex');
const flows=Object.freeze({ADMIN_PIN:'PIN',LAPANGAN_PIN:'PIN',MANDIRI_PIN:'PIN',ADMIN_VIS:'VIS',LAPANGAN_VIS:'VIS',MANDIRI_VIS:'VIS'});
const serial='TDBD234200545',candidate='32d9f0174e288dcf7d01d454f1b5b31e846baf7e',pair='8fecfd79ece5be721c89285a798f0fa45a8fac8635e82362f4b7507dff266f65';
const executor='5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const requireGate=(x,c)=>{if(!x)throw Error(c)};
function evaluateFixture({mode,roots,manifest,records,now}){
 requireGate(mode==='FIXTURE_ONLY'&&Number.isFinite(now),'FIXTURE_ONLY');
 requireGate(exact(roots,['ledger','executor','observer','attendance','custody']), 'ROOTS');
 const keys=Object.fromEntries(Object.entries(roots).map(([r,p])=>[r,createPublicKey({key:Buffer.from(p,'base64'),format:'der',type:'spki'})]));
 requireGate(Object.values(keys).every(k=>k.asymmetricKeyType==='ed25519')&&new Set(Object.values(keys).map(k=>k.export({format:'der',type:'spki'}).toString('base64'))).size===5,'ROOTS_NOT_INDEPENDENT');
 function read(e,role,domain,fields){
  requireGate(exact(e,['payload','signature'])&&exact(e.payload,fields)&&typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&verify(null,Buffer.from(domain+'\0'+canon(e.payload)),keys[role],Buffer.from(e.signature,'base64url')),'SIGNATURE_OR_SCHEMA');
  return e.payload;
 }
 const t=x=>{const v=Date.parse(x);requireGate(Number.isFinite(v)&&v<=now,'TIME');return v};
 const m=read(manifest,'ledger','QA_PHYSICAL_MANIFEST_FIXTURE_V1',['mode','serial','candidate','pairDigest','executorHash','runId','createdAt','expiresAt','cases','workerMode','operationalWrites','realMoney','qaOnly']);
 requireGate(m.mode==='FIXTURE_ONLY'&&m.serial===serial&&m.candidate===candidate&&m.pairDigest===pair&&m.executorHash===executor&&uuid(m.runId)&&m.workerMode==='NO_QA_WORKER'&&m.operationalWrites===false&&m.realMoney===false&&m.qaOnly===true,'MANIFEST');
 const start=t(m.createdAt),end=Date.parse(m.expiresAt);requireGate(Number.isFinite(end)&&end>now&&end-start<=3600000&&Array.isArray(m.cases)&&m.cases.length===6&&Array.isArray(records)&&records.length===6,'MANIFEST_WINDOW');
 const used=new Set(),unique=(id)=>{requireGate(uuid(id)&&!used.has(id),'DUPLICATE_OR_INVALID_ID');used.add(id)};
 const identities={};let previous=start;
 for(let i=0;i<6;i++){
  const c=m.cases[i],r=records[i];
  requireGate(exact(c,['flow','kind','caseId','bookingDigest','paymentDigest','grantDigest','identityRef'])&&c.flow===Object.keys(flows)[i]&&c.kind===flows[c.flow]&&[c.bookingDigest,c.paymentDigest,c.grantDigest,c.identityRef].every(hex)&&exact(r,['activation','group1','checkIn','endCase','suspend','group2','custody']), 'CASE');
  unique(c.caseId); if(identities[c.kind])requireGate(identities[c.kind]===c.identityRef,'IDENTITY_DRIFT');else identities[c.kind]=c.identityRef;
  const caseDigest=sha(c);
  function base(p){requireGate(p.runId===m.runId&&p.serial===serial&&p.caseDigest===caseDigest&&p.identityRef===c.identityRef,'CORRELATION')}
  function ack(e,action,before,after,earliest){
   const p=read(e,'executor','QA_PHYSICAL_ACK_FIXTURE_V1',['runId','serial','caseDigest','identityRef','action','commandId','leaseId','sentAt','ackAt','before','after','readBackConfirmed','sdkSetSucceeded','dryRun','sourceHash','result','targetOnly']);
   base(p);unique(p.commandId);unique(p.leaseId);const sent=t(p.sentAt),ackAt=t(p.ackAt);
   requireGate(p.action===action&&p.before===before&&p.after===after&&sent>=earliest&&ackAt>=sent&&ackAt-sent<=60000&&p.readBackConfirmed===true&&p.sdkSetSucceeded===true&&p.dryRun===false&&p.sourceHash===executor&&p.result==='DEVICE_READBACK'&&p.targetOnly===true,'ACK');
   return {p,at:ackAt,digest:sha(e)};
  }
  function group(e,a,g){
   const p=read(e,'observer','QA_PHYSICAL_GROUP_FIXTURE_V1',['runId','serial','caseDigest','identityRef','observedAt','ackDigest','group','complete','unique','count','role','enabled','nonTargetUnchanged','other']);
   base(p);const at=t(p.observedAt);
   requireGate(p.ackDigest===a.digest&&at>=a.at&&at-a.at<=300000&&p.group===g&&p.complete===true&&p.unique===true&&Number.isSafeInteger(p.count)&&p.count>=2&&p.role===0&&p.enabled===true&&p.nonTargetUnchanged===true&&p.other===0,'GROUP_READBACK');
   return at;
  }
  const a=ack(r.activation,'ACTIVATE_USER',2,1,previous),g1=group(r.group1,a,1);
  const scan=read(r.checkIn,'attendance','QA_PHYSICAL_ATTENDANCE_FIXTURE_V1',['runId','serial','caseDigest','identityRef','eventId','observedAt','activationAckDigest','actualDeviceEvent','accepted']);
  base(scan);unique(scan.eventId);const scanTime=t(scan.observedAt);
  requireGate(scan.activationAckDigest===a.digest&&scanTime>=g1&&scanTime-g1<=300000&&scan.actualDeviceEvent===true&&scan.accepted===true,'CHECKIN');
  const stop=read(r.endCase,'ledger','QA_PHYSICAL_CASE_END_FIXTURE_V1',['runId','serial','caseDigest','identityRef','eventId','observedAt','reason','syntheticCaseOnly','checkInDigest']);
  base(stop);unique(stop.eventId);const stopTime=t(stop.observedAt);
  requireGate(stopTime>=scanTime&&['CANCELLED','EXPIRED'].includes(stop.reason)&&stop.syntheticCaseOnly===true&&stop.checkInDigest===sha(r.checkIn),'END_CASE');
  const s=ack(r.suspend,'SUSPEND_USER',1,2,stopTime),g2=group(r.group2,s,2);
  if(c.kind==='VIS'){
   const v=read(r.custody,'custody','QA_PHYSICAL_CUSTODY_FIXTURE_V1',['runId','serial','caseDigest','identityRef','handoverAt','returnAt','qaCustodian','operationalPool','suspendAckDigest']);
   base(v);const h=t(v.handoverAt),ret=t(v.returnAt);
   requireGate(h>=previous&&h<=scanTime&&ret>=g2&&v.qaCustodian===true&&v.operationalPool===false&&v.suspendAckDigest===s.digest,'VIS_CUSTODY');previous=ret;
  }else{requireGate(r.custody===null,'PIN_CUSTODY');previous=g2}
 }
 requireGate(identities.PIN!==identities.VIS,'IDENTITY_COLLISION');
 return Object.freeze({result:'FIXTURE_CONTRACT_PASS',flows:6,activationEvidence:6,suspendEvidence:6,physicalAcceptance:false,executionAuthorized:false,deviceCommands:0});
}
module.exports={evaluateFixture,sha,flows,serial,candidate,pair,executor};
