// Isolated Windows fixture: no SDK imports, sockets, real mutex, or device IO.
const c=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const g=require('./qaX904AlmanoSdkGate.fixture.cjs'),reg=require('./qaX904AlmanoSemanticRegistry.fixture.cjs'),relay=require('./qaX904RelayAuthority.fixture.cjs');
const head='a90e014b1dc26f9f482529aadc1311426e25387f',review=6461809357,domain='SC-X904-VMSC-METHOD-FIXTURE-V1';
const guard=(x,e)=>{if(!x)throw Error(e)},exact=(x,k)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y)),hash=x=>c.createHash('sha256').update(x).digest('hex');
const fields=['mode','head','review','sourceId','sourceHash','intentId','method','args','dispatchAuthorized'];
const slots=g.policy.slots;
function bytes(p){guard(exact(p,fields),'METHOD_SCHEMA');return Buffer.from(domain+'\0'+JSON.stringify(fields.map(k=>p[k])))}
function sign(slot,r,key,patch={}){const p={mode:'FIXTURE_ONLY',head,review,sourceId:slot.id,sourceHash:slot.digest,intentId:r.payload.id,method:'GET_SYNTHETIC_METADATA',args:{},dispatchAuthorized:false,...patch};return {payload:p,signature:c.sign(null,bytes(p),key).toString('base64url')}}
const pins={"qaX904AlmanoSdkMutex.fixture.ps1": "2b74402ace059901596238ccbd2df0252483d82830444e7d417acc3ad7ff00ce", "qaSharedMutexWindowsCoordinator.fixture.ps1": "1548e32d22f753d22517c6310a2ca173161b82fea9e4859cc3f3ba87241d1484"};
function actualAdmission(){throw Error('HOLD_ACTUAL_SDK_BOUNDARY_UNPROVEN')}
function open({dir,sourceKeys,methodKeys,registryKey,relayKeys,mutex,clock=Date.now}){
 guard(process.platform==='win32'&&/^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$/.test(mutex),'VMSC_WINDOWS_FIXTURE_SCOPE');
 guard(exact(methodKeys,slots.map(s=>s.id)),'METHOD_KEYS');
 const all=[...Object.values(sourceKeys),...Object.values(methodKeys),...Object.values(relayKeys),registryKey];
 guard(all.every(k=>k?.type==='public'&&k.asymmetricKeyType==='ed25519')&&new Set(all.map(k=>hash(k.export({type:'spki',format:'der'})))).size===all.length,'INDEPENDENT_KEYS');
 function bridgeCheck(){for(const [name,digest] of Object.entries(pins)){const p=path.join(__dirname,name);guard(fs.lstatSync(p).isFile()&&!fs.lstatSync(p).isSymbolicLink()&&hash(fs.readFileSync(p))===digest,'BRIDGE_DRIFT')}}
 bridgeCheck();const db=relay.open(dir,relayKeys,clock),gate=g.create(db,sourceKeys),registry=reg.openRegistry(registryKey,gate,clock);
 function validate(e,s,r){
  guard(exact(e,['payload','signature']),'METHOD_ENVELOPE');const p=e.payload,b=bytes(p),slot=slots.find(z=>z.id===p.sourceId);
  guard(slot&&p.mode==='FIXTURE_ONLY'&&p.head===head&&p.review===review&&p.sourceHash===slot.digest&&p.dispatchAuthorized===false&&p.method==='GET_SYNTHETIC_METADATA'&&exact(p.args,[]),'METHOD_DENIED');
  guard(p.sourceId===s?.payload?.sourceId&&p.sourceHash===s?.payload?.sourceHash&&p.intentId===s?.payload?.intentId&&p.intentId===r?.payload?.id,'METHOD_CORRELATION');
  guard(typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&c.verify(null,b,methodKeys[slot.id],Buffer.from(e.signature,'base64url')),'METHOD_SIGNATURE');return slot;
 }
 function bridge(t){
  bridgeCheck();const x=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'qaX904AlmanoSdkMutex.fixture.ps1')],{input:JSON.stringify({...t,mutex}),encoding:'utf8',timeout:10000,windowsHide:true});
  guard(x.status===0&&!x.error,'BRIDGE_FAILED');const r=JSON.parse(x.stdout.trim());
  guard(['sourceId','sourceHash','id','fence','digest'].every(k=>r[k]===t[k])&&r.actualCommands===0&&r.actualDispatch===false,'BRIDGE_CORRELATION');
  guard(r.result==='MOCK_LOCKED_NO_IO'&&r.bodyCount===1&&JSON.stringify(r.trace)===JSON.stringify(['LOCK_ACQUIRED:qa','LOCK_RELEASED:qa']),'BRIDGE_NO_COMPLETE');return r;
 }
 return Object.freeze({register:e=>registry.register(e),status:()=>({...db.status(),...registry.status()}),close:()=>db.close(),call(e,s,r){
  const slot=validate(e,s,r),unknown=reg.policy.slots.find(z=>z.sourceId===slot.id);
  const t=unknown?registry.reserve(unknown.id,'SYNTHETIC_METADATA_ONLY',s,r):gate.reserve(s,r);
  let result='MOCK_AMBIGUOUS';try{bridge(t);result='MOCK_LOCKED_NO_IO'}catch{}
  const state=gate.finish(t,result);
  return Object.freeze({sourceId:slot.id,state,metadataOnly:true,actualDispatch:false,physicalAck:false});
 }});
}
module.exports={open,sign,actualAdmission,head,review};
