// Read-only structural source reconciliation: never emit file text, paths
// outside allowlisted role names, endpoint, credentials, or raw identifiers.
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process');
const roles=['x904-almano-prod-runner.ps1','x904-almano-prod-snapshot.mjs','x904-almano-prod-sync.mjs','x904-almano-runner.ps1','x904-almano-snapshot.mjs','x904-almano-sync.mjs','Run-X904-ProdAutoSync.ps1'];
const [mode,salt,ref]=process.argv.slice(2);
if(!/^[a-f0-9]{32}$/.test(salt)||!['repo','local'].includes(mode)||mode==='repo'&&!/^[a-f0-9]{40}$/.test(ref))throw Error('SCOPE');
const hash=b=>c.createHash('sha256').update(b).digest('hex');
const token=s=>c.createHmac('sha256',salt).update(s).digest('hex').slice(0,24);
function tags(s){
 if(/^\s*(?:#|\/\/|\/\*|\*)/.test(s))return ['comment'];
 const out=[];
 for(const [k,p] of Object.entries({
  sdk:/node-zklib|ZKLib|Connect_Net|readAttendance|GetUserGroup|GetUsers|GetAttendances|createSocket|disconnect/i,
  mutex:/mutex|WaitOne|ReleaseMutex|lock/i,
  write:/SetUserGroup|DisableDevice|EnableDevice|SetUserInfo|ClearGLog|RestartDevice|write|mutat/i,
  auth:/password|secret|token|credential|authorization|api.?key|dpapi/i,
  endpoint:/https?:|4370|device.?host|device.?ip|host|port|\.env/i,
  config:/config|process\.env|LOCALAPPDATA|Join-Path|ReadAllText|readFile/i,
  ingest:/ingest|attendance|snapshot|fetch\(|Invoke-RestMethod|http/i,
  process:/Start-Process|spawn|execFile|node\.exe|powershell|ssh|runner|task/i,
  control:/\bif\b|\belse\b|\btry\b|\bcatch\b|\bfinally\b|throw|return|exit/i
 }))if(p.test(s))out.push(k);
 return out.length?out:['other'];
}
function summarize(role,b){
 const raw=b.toString('utf8'),norm=raw.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\r/g,'\n'),lines=norm.split('\n').map(s=>s.replace(/[ \t]+$/,''));
 while(lines.length&&lines.at(-1)==='')lines.pop();
 return {role,bytes:b.length,sha256:hash(b),normalizedSha256:hash(lines.join('\n')),lineCount:lines.length,lines:lines.map(s=>({h:token(s),tags:tags(s)}))};
}
let root;
if(mode==='local'){if(process.platform!=='win32')throw Error('ALMANO_ONLY');root=path.join(process.env.LOCALAPPDATA,'GymCST','X904')}
const result=roles.map(role=>{
 let b;
 if(mode==='repo'){const filename=role==='Run-X904-ProdAutoSync.ps1'?'x904-almano-prod-autosync.ps1':role;const api='repos/Travelintrips/Sport-Center-Admin/contents/scripts/'+filename+'?ref='+ref;b=Buffer.from(cp.execFileSync('gh',['api',api,'--jq','.content'],{encoding:'utf8',maxBuffer:1048576}),'base64')}
 else{const p=path.join(root,role==='Run-X904-ProdAutoSync.ps1'?'tunnel':'probe',role);const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.size>1048576)throw Error('SOURCE_SCOPE');b=fs.readFileSync(p)}
 return summarize(role,b)
});
let sdk=[];
if(mode==='local'){for(const dir of ['probe','tunnel'])for(const d of fs.readdirSync(path.join(root,dir),{withFileTypes:true})){if(!d.isFile()||!/[.](ps1|mjs|js|cjs)$/i.test(d.name))continue;const p=path.join(root,dir,d.name),st=fs.lstatSync(p);if(st.size>1048576||st.isSymbolicLink())continue;const b=fs.readFileSync(p),s=b.toString('utf8');if(!/node-zklib|ZKLib|Connect_Net|readAttendance|GetUserGroup/i.test(s))continue;sdk.push({role:roles.includes(d.name)?d.name:'unregistered-source',sha256:hash(b),bytes:b.length,mutexIndicator:/\bMutex\b|WaitOne|ReleaseMutex/i.test(s),mutatorIndicator:/SetUserGroup|DisableDevice|EnableDevice|SetUserInfo|ClearGLog|RestartDevice/i.test(s),deviceSdk:true})}}
for(const row of result)console.log(JSON.stringify({mode,row}));console.log(JSON.stringify({mode,observedAt:new Date().toISOString(),sdk,rawSourceNotOutput:true,noDeviceIo:true}));
