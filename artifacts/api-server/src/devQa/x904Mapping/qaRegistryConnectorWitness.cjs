// Connector-mediated witness, NOT a direct database-authenticated signature.
// Trusted orchestrator supplies actual authenticated connector result; OpenPGP
// protects low-entropy binding digest, but does not authenticate its sender.
const {createHash,createHmac,createPublicKey,verify,sign}=require('crypto');
const {readFileSync}=require('fs');
const {spawnSync}=require('child_process');
const canon=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canon).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
const hash=x=>createHash('sha256').update(x).digest('hex');
const fail=x=>{throw Error(x)};
const zero=['grant_history','member_mapping','pool_conflicts','custody_history','membership_name','pending_commands','customer_accounts','booking_name_history','duplicate_uid_or_label'];
const slots=['QA-X904-PIN','QA-X904-VIS'];
const fresh=(s,now)=>Number.isFinite(Date.parse(s))&&Date.parse(s)<=now&&now-Date.parse(s)<=300000;
function witness({observer:o,aggregate:a,challenge}, {observerPublic,registryPrivate,hmacKey,decrypt,now=Date.now()}){
 const p=o?.payload;
 const obs=createPublicKey({key:Buffer.from(observerPublic,'base64'),format:'der',type:'spki'});
 const reg=createPublicKey(registryPrivate);
 const fp=k=>hash(k.export({format:'der',type:'spki'}));
 if(!Buffer.isBuffer(hmacKey)||hmacKey.length!==32||!/^([a-f0-9]{64})$/.test(challenge)||fp(obs)===fp(reg)||obs.asymmetricKeyType!=='ed25519'||reg.asymmetricKeyType!=='ed25519')fail('ROOT_OR_CHALLENGE');
 if(!p||p.scope!=='DEV_QA_OBSERVER_ROSTER_ONLY'||p.serialGuard!=='TDBD234200545'||p.sourceScriptSha256!=='44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b'||o.fingerprint!==fp(obs)||!fresh(p.observedAt,now)||!fresh(p.evaluatedAt,now)||!verify(null,Buffer.from('SC-X904-QA-OBSERVER-SNAPSHOT-V1\0'+canon(p)),obs,Buffer.from(o.signature,'base64url'))||p.deviceReadsInitiated!==0||p.deviceCommands!==0||p.count!==p.complete||p.count!==p.unique||p.other!==0||p.group1+p.group2!==p.count||p.slots?.length!==2||!slots.every(k=>p.slots.filter(s=>s.slot===k&&s.matches===1&&s.group2Role0Enabled===1).length===1))fail('OBSERVER_REJECTED');
 if(!a||a.read_only!=='on'||a.isolation!=='repeatable read'||a.rls_guard!=='off'||!fresh(a.observed_at,now)||Math.abs(Date.parse(a.observed_at)-Date.parse(p.observedAt))>30000||a.roster_digest!==p.rosterDigest||a.user_count!==p.count||a.complete_count!==p.count||a.unique_count!==p.count||a.incomplete_count!==0||a.g1!==p.group1||a.g2!==p.group2||a.qa_slots?.length!==2)fail('REGISTRY_CORRELATION_REJECTED');
 const refs=slots.map(slot=>{
  const matches=a.qa_slots.filter(s=>s.slot===slot);
  if(matches.length!==1)fail('SLOT_DUPLICATE');
  const s=matches[0];
  if(s.group2_role0_enabled!==true||!['lan_matches','registry_exact','registry_total','snapshot_matches'].every(k=>s[k]===1)||!zero.every(k=>s[k]===0)||!/^([a-f0-9]{2}){100,4000}$/.test(s.encrypted_binding))fail('EXCLUSIVITY_REJECTED');
  const x=decrypt(s.encrypted_binding);
  if(x.slot!==slot||x.challenge!==challenge||x.rosterDigest!==a.roster_digest||!/^([a-f0-9]{64})$/.test(x.bindingDigest))fail('BINDING_REJECTED');
  return {slot,kind:slot.endsWith('PIN')?'PIN':'VIS',identityRef:'sha256:'+createHmac('sha256',hmacKey).update('SC-X904-QA-BINDING-V3\0'+x.bindingDigest).digest('hex'),group:2,role:0,enabled:true,conflicts:0};
 });
 if(refs[0].identityRef===refs[1].identityRef)fail('REF_COLLISION');
 const payload={scope:'DEV_QA_CONNECTOR_WITNESS_V1',provenance:'AUTHENTICATED_SUPABASE_CONNECTOR_FORWARDED_BY_ORCHESTRATOR',projectRef:'nzdweipzckfszczzqtuw',directDbAuthenticated:false,serial:p.serialGuard,candidate:'32d9f0174e288dcf7d01d454f1b5b31e846baf7e',observerDigest:hash(canon(o)),aggregateDigest:hash(canon(a)),challenge,observedAt:p.observedAt,registryObservedAt:a.observed_at,witnessedAt:new Date(now).toISOString(),rosterDigest:p.rosterDigest,complete:p.count,group1:p.group1,group2:p.group2,slots:refs,ownerReviewRequired:true,permanentMappingWritten:false};
 return {payload,signature:sign(null,Buffer.from('SC-X904-QA-CONNECTOR-WITNESS-V1\0'+canon(payload)),registryPrivate).toString('base64url'),fingerprint:fp(reg)};
}
module.exports={witness,canon};
if(require.main===module){
 try{
 const d='/var/lib/sc-x904-dev-qa';const input=JSON.parse(readFileSync(0,'utf8'));
 const result=witness(input,{observerPublic:'MCowBQYDK2VwAyEADg5vQG9ce0s/Rc5a+t6pbknQLhkARWptf6yPnX3F68U=',registryPrivate:readFileSync(d+'/registry-ed25519.pem'),hmacKey:readFileSync(d+'/registry-hmac.bin'),decrypt:hex=>{const r=spawnSync('gpg',['--homedir',d+'/envelope-gnupg','--batch','--decrypt'],{input:Buffer.from(hex,'hex'),maxBuffer:8192,timeout:5000});if(r.status!==0)fail('DECRYPT_REJECTED');try{return JSON.parse(r.stdout.toString('utf8'))}finally{r.stdout.fill(0)}}});
 console.log(JSON.stringify(result));
 }catch(e){console.error('WITNESS_STOPPED:', /^[A-Z_]+$/.test(e.message)?e.message:'REJECTED');process.exitCode=1}
}
