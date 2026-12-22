// Source-bound synthetic remote admission. No real SDK, device, worker, SSH,
// network or operational mutex. Actual unregistered/changed routes remain HOLD.
const c=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const w=require('./qaX904AlmanoReconciliationWitness.json'),m=require('./qaX904RelayAuthority.fixture.cjs');
const head='a4afdee404c950229c2f58608e9ce6ba396704b7',review=6461183257,domain='SC-X904-ALMANO-SDK-FIXTURE-V1';
const guard=(v,e)=>{if(!v)throw Error(e)},hash=b=>c.createHash('sha256').update(b).digest('hex'),hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const fields=['mode','head','review','sourceId','sourceHash','intentId','operation','dispatchAuthorized'];
function evaluate(x=w){
 guard(x.scope==='SOURCE_ONLY_COMPARE_AND_SDK_FIXTURE'&&x.review.pr===984&&x.review.head===head&&x.review.id===review&&x.offlineHosts===2&&x.offlineHold===true&&x.actualExclusivity===false&&x.actualSourceReplaced===false&&x.deviceCommands===0&&x.workerActivation===false&&x.prodChanged===false,'WITNESS');
 const r=x.sourceReconciliation;guard(r.length===7&&new Set(r.map(z=>z.role)).size===7&&r.every(z=>hex(z.localHash)&&hex(z.repoHash)&&z.localHash!==z.repoHash&&z.commonLines+z.changedLocal===z.localLines&&z.commonLines+z.changedRepo===z.repoLines),'SOURCE_RECONCILIATION');
 guard(r.filter(z=>z.normalizedMatch&&z.changedLocal===0&&z.changedRepo===0).length===4&&r.filter(z=>!z.normalizedMatch&&z.changedLocal>0&&z.changedRepo>0).length===3,'SOURCE_DRIFT');
 guard(x.sdk.length===5&&new Set(x.sdk.map(z=>z.sha256)).size===5&&x.sdk.every(z=>hex(z.sha256)&&z.deviceSdk===true&&z.mutexIndicator===false&&z.mutatorIndicator===false)&&x.sdk.filter(z=>z.role==='unregistered-source').length===3,'SDK_INVENTORY');
 const slots=x.sdk.map((s,i)=>({id:'SDK-'+(i+1),digest:s.sha256,role:s.role,actualAdmission:false,disposition:s.role==='unregistered-source'?'UNREGISTERED_HOLD':'SOURCE_REVIEW_AND_MEDIATION_HOLD'}));
 for(const s of slots.filter(z=>z.role!=='unregistered-source'))guard(r.some(y=>y.role===s.role&&y.localHash===s.digest),'REGISTERED_SOURCE_BINDING');
 return {normalizedMatches:4,divergentPreserve:3,slots,actualExclusive:false,actualDeploymentReady:false};
}
const policy=evaluate(),slots=policy.slots;
function liveDigestCheck(){
 guard(process.platform==='win32','WINDOWS_FIXTURE_ONLY');const root=path.join(process.env.LOCALAPPDATA,'GymCST','X904');
 for(const r of w.sourceReconciliation){const p=path.join(root,r.role==='Run-X904-ProdAutoSync.ps1'?'tunnel':'probe',r.role),s=fs.lstatSync(p);guard(s.isFile()&&!s.isSymbolicLink()&&hash(fs.readFileSync(p))===r.localHash,'LIVE_SOURCE_DRIFT')}
 const found=[];for(const d of ['probe','tunnel'])for(const e of fs.readdirSync(path.join(root,d),{withFileTypes:true})){if(!e.isFile()||!/[.](ps1|mjs|js|cjs)$/i.test(e.name))continue;const p=path.join(root,d,e.name),s=fs.lstatSync(p);if(s.isSymbolicLink()||s.size>1048576)continue;const b=fs.readFileSync(p);if(/node-zklib|ZKLib|Connect_Net|readAttendance|GetUserGroup/i.test(b.toString('utf8')))found.push(hash(b))}
 guard(found.length===5&&slots.every(s=>found.filter(x=>x===s.digest).length===1),'LIVE_SDK_DRIFT');return {sources:7,sdk:5,actualCommands:0};
}
function bytes(p){guard(exact(p,fields),'SOURCE_SCHEMA');return Buffer.from(domain+'\0'+JSON.stringify(fields.map(k=>p[k])))}
function envelope(slot,intent,key,patch={}){const p={mode:'FIXTURE_ONLY',head,review,sourceId:slot.id,sourceHash:slot.digest,intentId:intent.payload.id,operation:'SYNTHETIC_NO_IO',dispatchAuthorized:false,...patch};return {payload:p,signature:c.sign(null,bytes(p),key).toString('base64url')}}
function create(db,keys){
 guard(exact(keys,slots.map(s=>s.id))&&Object.values(keys).every(k=>k.type==='public'&&k.asymmetricKeyType==='ed25519')&&new Set(Object.values(keys).map(k=>hash(k.export({format:'der',type:'spki'})))).size===5,'SOURCE_KEYS');
 const tickets=new WeakMap();
 return {reserve(source,relay){
  guard(exact(source,['payload','signature']),'SOURCE_ENVELOPE');const p=source.payload,b=bytes(p),s=slots.find(z=>z.id===p.sourceId);
  guard(s&&s.digest===p.sourceHash&&p.mode==='FIXTURE_ONLY'&&p.head===head&&p.review===review&&p.operation==='SYNTHETIC_NO_IO'&&p.dispatchAuthorized===false&&relay?.payload?.id===p.intentId&&relay?.payload?.route==='remote-mediated','SOURCE_SCOPE');
  guard(typeof source.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(source.signature)&&c.verify(null,b,keys[s.id],Buffer.from(source.signature,'base64url')),'SOURCE_SIGNATURE');
  const t=db.reserve(relay),cap=Object.freeze({sourceId:s.id,sourceHash:s.digest,id:t.id,fence:t.fence,digest:t.digest,actualDispatch:false});tickets.set(cap,t);return cap;
 },finish(cap,result){const t=tickets.get(cap);guard(t,'CAPABILITY_REQUIRED');tickets.delete(cap);return db.finish(t,result==='MOCK_LOCKED_NO_IO'?'SYNTHETIC_COMPLETE':'SYNTHETIC_HOLD')}};
}
function actualAdmission(){throw Error('HOLD_ACTUAL_ALMANO_SDK_UNMEDIATED_AND_OFFLINE')}
module.exports={evaluate,policy,liveDigestCheck,envelope,create,actualAdmission,witness:w};
