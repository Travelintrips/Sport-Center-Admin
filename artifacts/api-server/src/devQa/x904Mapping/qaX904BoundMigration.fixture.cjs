// Disposable synthetic migration planner. No operational path or executor.
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto');
const hash=b=>c.createHash('sha256').update(b).digest('hex'),guard=(v,e)=>{if(!v)throw Error(e)};
const roles=['runner','sync-diagnostic','autosync','transport-boundary','endpoint-serial-binding'];
const orig=Object.fromEntries(roles.map(k=>[k,Buffer.from('INERT_ORIGINAL_FIXTURE|'+k)]));
const next=Object.fromEntries(roles.map(k=>[k,Buffer.from('INERT_CANDIDATE_FIXTURE|'+k)]));
const expected=Object.fromEntries(roles.map(k=>[k,[hash(orig[k]),hash(next[k])]]));
function actualMigration(){throw Error('HOLD_DEPLOYMENT_AND_ACTUAL_BACKUP_NOT_AUTHORIZED')}
function open(dir,backupKey){
 guard(fs.realpathSync(dir)===dir&&/^sc-x904-migration-fixture-[A-Za-z0-9_-]+$/.test(path.basename(dir))&&backupKey.length===32,'FIXTURE_SCOPE');
 const file=k=>path.join(dir,k+'.bin'),read=k=>{const p=file(k);guard(fs.lstatSync(p).isFile()&&!fs.lstatSync(p).isSymbolicLink(),'FILE_SCOPE');return fs.readFileSync(p)};
 function write(k,b){const p=file(k),stage=p+'.stage';guard(!fs.existsSync(stage),'STAGE_EXISTS');fs.writeFileSync(stage,b,{flag:'wx',mode:0o600});fs.renameSync(stage,p)}
 function init(){for(const k of roles){fs.writeFileSync(file(k),orig[k],{flag:'wx',mode:0o600})}}
 function classify(){const states=roles.map(k=>expected[k].indexOf(hash(read(k))));guard(states.every(x=>x>=0),'UNKNOWN_DRIFT');const count=states.filter(x=>x===1).length;guard(states.every((x,i)=>x===(i<count?1:0)),'NON_PREFIX_DRIFT');return count}
 function backup(){guard(classify()===0,'BACKUP_ORIGIN_ONLY');const iv=c.randomBytes(12),enc=c.createCipheriv('aes-256-gcm',backupKey,iv);enc.setAAD(Buffer.from('QA-MIGRATION-FIXTURE|85508ce4'));const b=Buffer.concat([enc.update(JSON.stringify(Object.fromEntries(roles.map(k=>[k,read(k).toString('base64')])))),enc.final()]);return {iv,b,tag:enc.getAuthTag()}}
 function unseal(sealed){const dec=c.createDecipheriv('aes-256-gcm',backupKey,sealed.iv);dec.setAAD(Buffer.from('QA-MIGRATION-FIXTURE|85508ce4'));dec.setAuthTag(sealed.tag);const body=JSON.parse(Buffer.concat([dec.update(sealed.b),dec.final()]));guard(Object.keys(body).length===roles.length&&roles.every(k=>hash(Buffer.from(body[k],'base64'))===expected[k][0]),'BACKUP_HASH');return body}
 function advance(sealed){unseal(sealed);const i=classify();guard(i<roles.length,'ALREADY_STAGED');write(roles[i],next[roles[i]]);guard(classify()===i+1,'STAGE_READBACK');return i+1}
 function rollback(sealed){const body=unseal(sealed),i=classify();for(let j=i-1;j>=0;j--){const k=roles[j];write(k,Buffer.from(body[k],'base64'));guard(classify()===j,'ROLLBACK_READBACK')}return classify()}
 function status(){return {stage:classify(),candidateComplete:classify()===roles.length,actualMigrationReady:false,actualDeployment:false,dispatchAuthorized:false}}
 return {init,backup,advance,rollback,status};
}
module.exports={open,roles,actualMigration};
