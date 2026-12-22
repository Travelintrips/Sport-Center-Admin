// Read-only static semantic projection for exact divergent source lines.
// No source execution, no SDK/network/device access. No raw literal/endpoint,
// credential, identity or source text is printed.
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process');
const plan={
  "x904-almano-prod-runner.ps1": {
    "local": [
      6,
      7,
      8,
      28,
      29,
      30,
      33,
      36,
      41,
      42,
      43,
      44
    ],
    "repo": [
      6,
      7,
      8,
      28,
      29,
      30,
      33,
      34,
      35,
      36,
      37,
      40,
      45,
      46,
      47,
      48
    ],
    "localHash": "a5c4b20ca327b4cc632de393406f98a598d29226c06ec33e2e75ea575bd89d46",
    "repoHash": "0465f5b1b3be862e1515a99681bb6f80051011da800e6485d98789c9cc636199"
  },
  "x904-almano-prod-sync.mjs": {
    "local": [
      77
    ],
    "repo": [
      77
    ],
    "localHash": "65a7171d48b3c5a3e28cc46aa8cb025a788d68a866f77840bd05c5c3dfe0a152",
    "repoHash": "e22fa98207b0d0ea48ab70ad5a3d5d1bacd27fc4fc3e783111cb0d938853e072"
  },
  "Run-X904-ProdAutoSync.ps1": {
    "local": [
      71
    ],
    "repo": [
      71
    ],
    "localHash": "151c8a1fbc8d701e4e1c492072b05a2ca17939a28daff4f5770fa17639d2196b",
    "repoHash": "c95bfd179c83a0c2c40a37ecf42aba4923ca94ae7f1b87813d082df998089928"
  }
};
const [mode,ref]=process.argv.slice(2);
if(!['local','repo'].includes(mode)||mode==='repo'&&!/^[a-f0-9]{40}$/.test(ref)||mode==='local'&&process.platform!=='win32')throw Error('MODE');
const hash=b=>c.createHash('sha256').update(b).digest('hex');
const words=new Set(('param switch string bool int if else elseif try catch finally throw return exit true false null env process node node.exe powershell powershell.exe config cfg mode sync prod dev runner snapshot ingest token password key secret endpoint deviceHost deviceIp host port data body payload headers response result status method json contentType count logs users readAttendance getAttendance getUsers attendance console log error readFileSync existsSync readFile writeFile fetch await async const let var function require import from new join path resolve Set-Location Join-Path Test-Path Get-Content ConvertFrom-Json ConvertTo-Json Write-Output Write-Host Write-Warning Invoke-RestMethod Start-Process Start-Sleep Get-Item Get-ChildItem Get-Date Get-ScheduledTask Get-Process Out-Null Remove-Item Push-Location Pop-Location LASTEXITCODE ErrorActionPreference ScriptRoot PSScriptRoot MyInvocation LOCALAPPDATA Duration Value Count ToString Trim Split Replace Contains StartsWith IsNullOrWhiteSpace protected ConfigPath cfgPath IngestUrl IngestToken ApiUrl ApiKey DeviceHost DevicePort DevicePassword DeviceKey Mode Sync ProdSync RunnerPath NodePath ProbePath Root LogPath Mutex WaitOne ReleaseMutex addSeconds AddMinutes addMinutes TotalSeconds DateTime UtcNow Now elapsed interval delay timeout maxRetries lastRun NextRun lastSuccess post GetUserGroup SetUserGroup disconnect').split(' ').map(x=>x.toLowerCase()));
function shape(line){
 const tokens=line.match(/"(?:`.|[^"\\]|\\.)*"|'(?:''|[^'])*'|`(?:\\.|[^`])*`|\$?[A-Za-z_][\w.:\-]*|\d+|[^\s]/g)||[];
 const output=tokens.map(t=>{
 if(/^["'`]/.test(t)){const x=t.slice(1,-1);if(/^(?:Sync|DEV|PROD|POST|GET|application\/json|true|false|Stop|SilentlyContinue)$/i.test(x))return 'ENUM:'+x.toUpperCase();if(/\bhttps?:\/\//i.test(x))return '<URI>';if(/\.(?:ps1|mjs|js|json|env|exe)\b|[\\/]/.test(x))return '<PATH>';if(/\$\{|\$[A-Za-z_]/.test(x))return '<INTERPOLATED_STRING>';return '<STRING>'}
 if(/^\d+$/.test(t))return '<NUM>';
 if(/^\$?[A-Za-z_]/.test(t)){const q=t.replace(/^\$/,'');if(words.has(q.toLowerCase()))return (t.startsWith('$')?'$':'')+q;if(/^env:/i.test(q))return '<ENV_VAR>';if(/^(?:[A-Za-z][\w]*\.)+(?:log|error|warn|fetch|write|read|exit|push|map|length|join|resolve|parse|stringify|status|trim|split|statusCode|count)$/i.test(q))return '<OBJECT>.'+q.split('.').at(-1);return '<ID>'}
 return t;
 });
 return output.join(' ').slice(0,300)
}
function details(role,line,s){
 // Variable/property names only, never value text. Restrict to static lexical
 // identifiers; literal numbers returned ONLY for the schedule predicate.
 const names=[...new Set((s.match(/\$[A-Za-z_][A-Za-z0-9_]*(?:[.][A-Za-z_][A-Za-z0-9_]*)*/g)||[]).map(x=>x.slice(1)).filter(x=>x.length<=64))];
 const operators=s.match(/-(?:c?eq|c?ne|and|or|not|match|notmatch|like|notlike|gt|ge|lt|le)\b/gi)||[];
 const lhs=role.endsWith('.mjs')?s.match(/^\s*([A-Za-z_][A-Za-z0-9_.]*)\s*=/)?.[1]:null;
 const schedule=role==='Run-X904-ProdAutoSync.ps1'&&line===71&&names.includes('fresh')&&names.includes('age');
 return {names,operators,lhs:lhs&&lhs.length<64?lhs:null,stageMarker:lhs==='stage'&&/^\s*stage\s*=\s*['"][a-zA-Z_-]{1,40}['"]\s*;?\s*$/.test(s)?{literalIsSimpleLabel:true,semanticLabelCategory:/ingest/i.test(s)?'INGEST':/send/i.test(s)?'SEND':/sync/i.test(s)?'SYNC':'OTHER'}:null,scheduleNumbers:schedule?(s.match(/\b\d+\b/g)||[]).map(Number):[],scopeLiteral:/['"]PROD['"]/i.test(s),uriLiteral:/['"]https?:\/\//i.test(s),labelLiteral:lhs&&/source|origin|channel/i.test(lhs)?{almano:/ALMANO/i.test(s),prod:/PROD/i.test(s),vmsc:/VMSC/i.test(s),dev:/\bDEV\b/i.test(s)}:null};
}
function classify(s){const q=s.toLowerCase();return {empty:s.trim()==='',comment:/^\s*(?:#|\/\/)/.test(s),assign:/=/.test(s),conditional:/\bif\b|\belse\b|\?/i.test(s),auth:/token|password|credential|secret|key|authorization/i.test(s),env:/\$env:|process\.env/i.test(s),io:/get-content|readfile|writefile|join-path|test-path/i.test(s),endpoint:/https?:|host|port|url|endpoint/i.test(s),invoke:/\bnode\b|start-process|&\s|fetch\(|invoke-restmethod/i.test(s),log:/console\.(?:log|error)|write-(?:host|output|warning)|\blog\b/i.test(s),scheduler:/sleep|interval|delay|mutex|retry|elapsed|timeout|seconds|minutes/i.test(s),sdk:/zklib|connect_net|readattendance|disconnect|getusergroup|setusergroup/i.test(s)}}
const root=mode==='local'?path.join(process.env.LOCALAPPDATA,'GymCST','X904'):null;
for(const [role,p] of Object.entries(plan)){
 let b;if(mode==='repo'){const f=role==='Run-X904-ProdAutoSync.ps1'?'x904-almano-prod-autosync.ps1':role;b=Buffer.from(cp.execFileSync('gh',['api','repos/Travelintrips/Sport-Center-Admin/contents/scripts/'+f+'?ref='+ref,'--jq','.content'],{encoding:'utf8'}),'base64')}else{const f=path.join(root,role==='Run-X904-ProdAutoSync.ps1'?'tunnel':'probe',role);const s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.size>1048576)throw Error('SOURCE_SCOPE');b=fs.readFileSync(f)}
 if(hash(b)!==p[mode+'Hash'])throw Error('SOURCE_HASH_DRIFT');
 const lines=b.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n');
 const context=[];
 if(role==='x904-almano-prod-sync.mjs'){for(let i=0;i<lines.length;i++){const l=lines[i];if(/\bstage\b/.test(l))context.push({line:i+1,assignment:/\bstage\s*=/.test(l),controlPredicate:/\b(?:if|switch|while|for)\s*\([^)]*\bstage\b/.test(l),errorDiagnostic:/error|catch|console|message/i.test(l),shape:shape(l)})}}
 if(role==='Run-X904-ProdAutoSync.ps1'){for(let i=0;i<lines.length;i++){const l=lines[i];if(/\$(?:age|fresh)\b/.test(l))context.push({line:i+1,ageAssignment:/\$age\s*=/.test(l),unit:/TotalSeconds/i.test(l)?'seconds':/TotalMinutes/i.test(l)?'minutes':'not-explicit',freshUsed:/\bfresh\b/.test(l),shape:shape(l)})}}
 console.log(JSON.stringify({mode,role,sha256:hash(b),context,rows:p[mode].map(i=>({line:i,shape:shape(lines[i-1]),indicators:classify(lines[i-1]),details:details(role,i,lines[i-1])})),rawSourceNotOutput:true,noDeviceIo:true}));
}
