// Static inspection only. No module import from connector sources, no SDK,
// network, credentials, raw user/log payload, filenames or actual command.
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process');
if(process.platform!=='win32')throw Error('ALMANO_ONLY');
const pins=['cc8845f07fa480840fbf49fe77157a186d3920b207b9ec4f39c69d2cc42a1add','8e277ace7b7a9116125904fc71ecb0292d4f9c4e843260226ff2cf4561e06f29','6079e32dae8b41fa2a1f301c6923cb96bc5b3e6ae4f39266bc4087f7e1a9b610'];
const hash=b=>c.createHash('sha256').update(b).digest('hex'),root=path.join(process.env.LOCALAPPDATA,'GymCST','X904'),out=[];
const known=['createSocket','connect','disconnect','getUsers','getAttendances','getInfo','getTime','getUserGroup','getRealTimeLogs','readAttendance','executeCmd','executeCmdFree','sendCommand','setUserGroup','setUser','setTime','disableDevice','enableDevice','restartDevice','clearAttendanceLog','deleteUser','getSerialNumber','getFirmware','getPlatform','getVersion','getAttendanceSize','getUserCount','getSocket','readWithBuffer'];
for(const d of ['probe','tunnel'])for(const e of fs.readdirSync(path.join(root,d),{withFileTypes:true})){
 if(!e.isFile()||!/[.](mjs|js|cjs)$/i.test(e.name))continue;
 const file=path.join(root,d,e.name),st=fs.lstatSync(file);if(st.isSymbolicLink()||st.size>1048576)continue;const b=fs.readFileSync(file),digest=hash(b);if(!pins.includes(digest))continue;
 const s=b.toString('utf8'),methods=[...new Set(known.filter(k=>new RegExp('\\.\\s*'+k+'\\s*\\(','i').test(s)))];
 // Collect names of the SDK receiver declared by a known constructor only.
 const variables=[...s.matchAll(/(?:const|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*new\s+(?:ZKLib|ZKLIB|Zklib|ZkLib|zklib)\b/gi)].map(m=>m[1]);
 const calls=[];for(const v of variables)for(const m of s.matchAll(new RegExp('\\b'+v+'\\.\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\(','g')))if(!calls.includes(m[1]))calls.push(m[1]);
 // node --check parses source only; it must not import/evaluate the script.
 const check=cp.spawnSync(process.execPath,['--check',file],{encoding:'utf8',timeout:6000,windowsHide:true});
 out.push({id:'UNKNOWN-'+(pins.indexOf(digest)+1),sha256:digest,extension:path.extname(file),bytes:b.length,nodeSyntaxPass:check.status===0,knownMethodIndicators:methods,receiverDetected:variables.length>0,receiverCallCount:calls.length,unclassifiedReceiverCalls:calls.filter(k=>!known.includes(k)).length,tryFinally:/\bfinally\b/.test(s),disconnectIndicator:/\bdisconnect\s*\(/i.test(s),directSocketIndicator:/node:net|require\(['"]net|createConnection|new\s+(?:net\.)?Socket/i.test(s),lowLevelCommandIndicator:/executeCmd|sendCommand|CMD_[A-Z_]+/i.test(s),mutationIndicator:/setUserGroup|disableDevice|enableDevice|setUserInfo|clearGLog|restartDevice|deleteUser|setUser\s*\(/i.test(s),dataOutputIndicator:/console\.log|JSON\.stringify|writeFile/i.test(s),argvInput:/process\.argv/.test(s),networkSendIndicator:/fetch\(|https?\.request|axios|XMLHttpRequest/i.test(s),actualExecution:false});
}
if(out.length!==3||new Set(out.map(x=>x.sha256)).size!==3)throw Error('UNKNOWN_SDK_INVENTORY_DRIFT');
const ageFile=path.join(root,'tunnel','Run-X904-ProdAutoSync.ps1'),ageBytes=fs.readFileSync(ageFile),age=ageBytes.toString('utf8').split(/\r?\n/)[69];
if(hash(ageBytes)!=='151c8a1fbc8d701e4e1c492072b05a2ca17939a28daff4f5770fa17639d2196b')throw Error('AUTOSYNC_DRIFT');
console.log(JSON.stringify({observedAt:new Date().toISOString(),sources:out,ageUnit:/TotalHours/i.test(age)?'hours':/TotalMinutes/i.test(age)?'minutes':/TotalSeconds/i.test(age)?'seconds':/TotalDays/i.test(age)?'days':'unknown',rawNotOutput:true,noDeviceIo:true}));
