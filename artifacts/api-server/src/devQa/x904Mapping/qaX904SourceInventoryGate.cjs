// Source-only inventory policy. No runtime process/OS enforcement; all
// unregistered paths HOLD. Hashes identify source paths without raw QA/PIN labels.
const c=require('node:crypto'),plan=require('./qaSharedMutexPlan.json');
const witness=require('./qaX904SourceInventoryWitness.json');
const hash=x=>c.createHash('sha256').update(x).digest('hex');
const win=x=>x.replaceAll('/','\\');
const children=[
 ['gateway.js','3d475cf8f0e2e44b8b6e12ed80325724f5361214bfad6124b6497b285e2b5665','gateway-attendance'],
 ['migration/x904-vmsc-heartbeat.mjs','44217b49636a20f4e1d6ffb4125e532bf465096004fdc8b8d62516f047935b9a','heartbeat'],
 ['migration/x904-almano-prod-sync.mjs','8153fd65b4daa33d02ce7608dd3636b7da63326b289c44aded98a2fa1a13ca55','prod-sync-chain'],
 ['migration/x904-vmsc-user-command-executor.mjs','1c8381200a01e510465609fbafdf6318e11f19b36ae4eab40e396d09d785706e','user-command-executor'],
 ['migration/x904-vmsc-group-uid-attestor.mjs','63c8b9621645a8fda6721f73654de496fce88cad8b233fe2777662003d76e573','user-command-executor']
];
const registered=new Map(plan.candidatePaths.map(p=>[hash(win(p.entry)),{sha:p.hash,route:p.id}]));
const child=new Map(children.map(([p,sha,route])=>[hash(win(p)),{sha,route}]));
const guard=(x,m)=>{if(!x)throw Error(m)};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function classify(pathDigest,sourceHash,parentRoute=null){
 guard(hex(pathDigest)&&hex(sourceHash),'DIGEST');
 const a=registered.get(pathDigest),b=child.get(pathDigest);
 if(a)return a.sha!==sourceHash?'HOLD_SOURCE_DRIFT':a.route==='group-executor'?'HOLD_STANDALONE_GROUP':'SOURCE_CANDIDATE_ONLY';
 if(b)return b.sha===sourceHash&&b.route===parentRoute?'SOURCE_CHILD_CANDIDATE_ONLY':'HOLD_CHILD_BYPASS_OR_DRIFT';
 return 'HOLD_UNREGISTERED_SOURCE';
}
function validateInventory(x=witness){
 guard(x.scanScope==='FIVE_EXPLICIT_SOURCE_DIRECTORIES_NONRECURSIVE'&&x.globalInventoryComplete===false&&Array.isArray(x.candidates)&&x.count===x.candidates.length,'INVENTORY_SCOPE');
 const seen=new Set();let r=0,b=0,u=0;
 for(const v of x.candidates){
  guard(hex(v.pathDigest)&&hex(v.sha)&&!seen.has(v.pathDigest),'INVENTORY_DUPLICATE_OR_SCHEMA');seen.add(v.pathDigest);
  const a=registered.get(v.pathDigest),k=child.get(v.pathDigest);
  if(a){guard(a.sha===v.sha&&v.registered===true&&!v.approvedChild,'ENTRY_DRIFT');r++}
  else if(k){guard(k.sha===v.sha&&v.approvedChild===true&&!v.registered,'CHILD_DRIFT');b++}
  else{guard(v.registered===false&&v.approvedChild===false&&classify(v.pathDigest,v.sha)==='HOLD_UNREGISTERED_SOURCE','UNREGISTERED');u++}
 }
 guard(r===x.registered&&b===x.approvedChild&&u===x.unregistered&&r===4&&b===5&&u===56,'INVENTORY_COUNTS');
 return {result:'SOURCE_POLICY_PASS',registeredEntryCandidates:registered.size,registeredChildCandidates:child.size,markerScanCount:x.count,unregisteredHold:u,globalInventoryComplete:false,operationalEnforcement:false,physicalExclusivity:false,actualDispatch:false};
}
module.exports={classify,validateInventory,registered,child,witness};
