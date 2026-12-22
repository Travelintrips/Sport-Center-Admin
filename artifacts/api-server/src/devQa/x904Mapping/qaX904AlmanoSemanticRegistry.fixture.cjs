// Synthetic semantic predicate models and unknown-SDK quarantine registration.
// No real registry, transport, SDK, physical command, worker, or deployment.
const c=require('node:crypto'),w=require('./qaX904AlmanoSemanticWitness.json'),prior=require('./qaX904AlmanoSdkGate.fixture.cjs');
const head='da5085476cf3ecaa1d2ef416081e6ba79cd122e3',review=6461588731,domain='SC-X904-ALMANO-UNKNOWN-REGISTRY-FIXTURE-V1';
const guard=(v,e)=>{if(!v)throw Error(e)},exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y)),hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function validate(x=w){
 guard(x.scope==='STATIC_SEMANTIC_AND_UNKNOWN_SDK_FIXTURE_ONLY'&&x.review.pr===985&&x.review.head===head&&x.review.id===review&&x.offlineHosts===2&&x.offlineHold===true&&x.actualSourceChanged===false&&x.actualRegistryChanged===false&&x.actualExclusivity===false&&x.physicalCommands===0&&x.workerActivation===false&&x.prodChanged===false,'WITNESS_SCOPE');
 guard(JSON.stringify(x.runner.localGuard)===JSON.stringify(['target'])&&JSON.stringify(x.runner.repoGuard)===JSON.stringify(['target','endpoint','serial'])&&hex(x.runner.localHash)&&hex(x.runner.repoHash)&&x.runner.localHash!==x.runner.repoHash,'RUNNER_GUARD');
 guard(x.sync.field==='stage'&&x.sync.changedLine===77&&x.sync.localLabelCategory==='INGEST'&&x.sync.repoLabelCategory==='INGEST'&&x.sync.staticAssignments===7&&x.sync.diagnosticReferences===1&&x.sync.controlPredicates===0,'DIAGNOSTIC_EVIDENCE');
 guard(x.autosync.ageUnit==='hours'&&x.autosync.localWindowHours===24&&x.autosync.repoWindowHours===1&&x.autosync.lowerInclusive===0&&x.autosync.upperExclusive===true,'FRESHNESS_EVIDENCE');
 guard(x.unknownSdk.length===3&&new Set(x.unknownSdk.map(s=>s.sha256)).size===3&&x.unknownSdk.every(s=>s.nodeSyntaxPass===true&&s.lowLevelCommandIndicator===true&&s.knownMethodIndicators.includes('executeCmd')&&s.actualExecution===false&&s.mutationIndicator===false),'SDK_STATIC_EVIDENCE');
 const slots=x.unknownSdk.map(s=>{const p=prior.policy.slots.find(y=>y.digest===s.sha256&&y.role==='unregistered-source');guard(p,'SDK_PIN');return {id:s.id,sourceId:p.id,sourceHash:s.sha256,classification:'LOW_LEVEL_COMMAND_UNVERIFIED',actualAdmission:false}});
 return {slots,actualRegistryReady:false,actualSemanticCutoverReady:false,actualExclusive:false};
}
const policy=validate();
// Project observed PowerShell guard to synthetic values only. No real serial,
// endpoint, config or credentials; comparison mirrors case-insensitive -ne.
const eq=(a,b)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
function runnerModel(cfg,variant){guard(['local','repo'].includes(variant),'VARIANT');return eq(cfg.target,'FIXTURE_PROD')&&(variant==='local'||eq(cfg.endpoint,'fixture-endpoint')&&eq(cfg.serial,'fixture-serial'))}
function freshnessModel(age,variant){guard(['local','repo'].includes(variant),'VARIANT');return typeof age==='number'&&Number.isFinite(age)&&age>=0&&age<(variant==='local'?24:1)}
function diagnosticModel(success,variant){guard(typeof success==='boolean'&&['local','repo'].includes(variant),'DIAGNOSTIC_SCOPE');return {success,syntheticStage:variant==='local'?'LOCAL_INGEST_LABEL':'REPO_INGEST_LABEL',actualAck:false}}
const fields=['mode','head','review','id','sourceId','sourceHash','classification','operation','actualAdmission','issuedAt','expiresAt'];
function bytes(p){guard(exact(p,fields),'REGISTRY_SCHEMA');return Buffer.from(domain+'\0'+JSON.stringify(fields.map(k=>p[k])))}
function signedRegistration(slot,key,now,patch={}){const p={mode:'FIXTURE_ONLY',head,review,id:slot.id,sourceId:slot.sourceId,sourceHash:slot.sourceHash,classification:slot.classification,operation:'SYNTHETIC_METADATA_ONLY',actualAdmission:false,issuedAt:now,expiresAt:now+30000,...patch};return {payload:p,signature:c.sign(null,bytes(p),key).toString('base64url')}}
function openRegistry(publicKey,gate,clock=Date.now){
 guard(publicKey.type==='public'&&publicKey.asymmetricKeyType==='ed25519','REGISTRY_KEY');const records=new Map();
 function verify(e){guard(exact(e,['payload','signature']),'REGISTRY_ENVELOPE');const p=e.payload,b=bytes(p),slot=policy.slots.find(s=>s.id===p.id),now=clock();
 guard(slot&&p.mode==='FIXTURE_ONLY'&&p.head===head&&p.review===review&&p.sourceId===slot.sourceId&&p.sourceHash===slot.sourceHash&&p.classification==='LOW_LEVEL_COMMAND_UNVERIFIED'&&p.operation==='SYNTHETIC_METADATA_ONLY'&&p.actualAdmission===false,'REGISTRY_SCOPE');
 guard(Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt)&&p.issuedAt<=now&&now<p.expiresAt&&p.expiresAt-p.issuedAt<=30000,'REGISTRY_FRESHNESS');
 guard(typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&c.verify(null,b,publicKey,Buffer.from(e.signature,'base64url')),'REGISTRY_SIGNATURE');return p}
 return {register(e){const p=verify(e);guard(!records.has(p.id),'REGISTRY_DUPLICATE');records.set(p.id,structuredClone(e));return {id:p.id,fixtureRegistered:true,actualAdmission:false}},
 reserve(id,op,source,relay){guard(op==='SYNTHETIC_METADATA_ONLY','LOW_LEVEL_OR_ACTUAL_DENIED');const e=records.get(id);guard(e,'REGISTRY_REQUIRED');const p=verify(e);guard(source?.payload?.sourceId===p.sourceId&&source?.payload?.sourceHash===p.sourceHash,'REGISTRY_SOURCE_CORRELATION');return gate.reserve(source,relay)},
 finish:(cap,result)=>gate.finish(cap,result),status:()=>({fixtureCount:records.size,actualRegistryWrites:0,actualDispatch:false})};
}
function actualAdmission(){throw Error('HOLD_LOW_LEVEL_SDK_AND_ACTUAL_BOUNDARY_UNPROVEN')}
module.exports={validate,policy,runnerModel,freshnessModel,diagnosticModel,signedRegistration,openRegistry,actualAdmission,witness:w};
