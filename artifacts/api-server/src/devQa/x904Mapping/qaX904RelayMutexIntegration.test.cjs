// Windows-only fixture. Prior signed transport intent -> durable reservation ->
// shared named Local Windows mutex -> mock extracted legacy worker/executor.
// This is NOT the actual network transport on VMSC and cannot dispatch.
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process'),m=require('./qaX904RelayAuthority.fixture.cjs');
if(process.platform!=='win32')throw Error('WINDOWS_FIXTURE_ONLY');
if(process.argv[2]==='hold'){
 const name=process.argv[3];if(!/^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$/.test(name))throw Error('FIXTURE_ONLY');
 const script="$ErrorActionPreference='Stop';$m=[Threading.Mutex]::new($false,'"+name+"');try{if(-not $m.WaitOne(0)){throw 'BUSY'};[Console]::WriteLine('HELD');[Console]::In.ReadLine()|Out-Null;$m.ReleaseMutex()}finally{$m.Dispose()}";
 const p=cp.spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{stdio:['pipe','pipe','inherit'],windowsHide:true});p.stdout.pipe(process.stdout);process.stdin.pipe(p.stdin);p.on('exit',code=>process.exitCode=code);return;
}
const pairs=Object.fromEntries(Object.values(m.routes).map(k=>[k,c.generateKeyPairSync('ed25519')])),keys=Object.fromEntries(Object.entries(pairs).map(([k,v])=>[k,v.publicKey]));
let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(fn,re)=>{a.throws(fn,re);n++};
const dirs=[],mutex='Local\\SC_X904_QA_FIXTURE_'+c.randomBytes(16).toString('hex');
function ledger(){const d=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-relay-fixture-')));dirs.push(d);return {db:m.open(d,keys),dir:d}}
function envelope(route){return m.sign(m.request(route,Date.now()),pairs[m.routes[route]].privateKey)}
function bridge(ticket,route,mockAction='NO_IO',fault='NONE',name=mutex){
 const r=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'qaX904RelayMutexBridge.fixture.ps1')],{input:JSON.stringify({mode:'FIXTURE_ONLY',...ticket,route,mockAction,fault,mutex:name}),encoding:'utf8',timeout:12000,windowsHide:true});
 if(r.status!==0||r.error)throw Error('FIXTURE_BRIDGE_FAILURE');const v=JSON.parse(r.stdout.trim());
 a.equal(v.id,ticket.id);a.equal(v.fence,ticket.fence);a.equal(v.digest,ticket.digest);a.equal(v.route,route);a.equal(v.actualDispatch,false);a.equal(v.actualCommands,0);a.equal(v.actualDbWrites,0);return v;
}
function complete(db,t,r){return db.finish(t,r.outcome==='FIXTURE_COORDINATED'?'SYNTHETIC_COMPLETE':'SYNTHETIC_HOLD')}
function heldChild(){const p=cp.spawn(process.execPath,[__filename,'hold',mutex],{stdio:['pipe','pipe','inherit'],windowsHide:true});return new Promise((resolve,reject)=>{let s='';const timer=setTimeout(()=>{p.kill();reject(Error('HOLDER_TIMEOUT'))},7000);p.stdout.on('data',b=>{s+=b;if(s.includes('HELD')){clearTimeout(timer);resolve(p)}});p.on('exit',code=>{clearTimeout(timer);reject(Error('HOLDER_EXIT_'+code))})})}
(async()=>{
 let L=ledger(),db=L.db,holder;
 try{
 for(const route of Object.keys(m.routes)){
  const t=db.reserve(envelope(route));const group=['remote-mediated','user-command-executor'].includes(route),act=route==='remote-mediated'?'SUSPEND_USER':group?'ACTIVATE_USER':'NO_IO';
  const r=bridge(t,route,act);ok(r.outcome,'FIXTURE_COORDINATED');ok(r.mockBodyCount,1);
  ok(r.trace[0].startsWith('LOCK_ACQUIRED:'),true);ok(r.trace.at(-1).startsWith('LOCK_RELEASED:'),true);
  if(group){ok(r.claims,1);ok(r.mockWrites,1);ok(r.mockAck,'MOCK_ACK_SUCCESS');ok(r.ackAttempts,1);ok(r.completed,1);ok(r.mockDisconnected,true);ok(r.mockGroup,act==='ACTIVATE_USER'?1:2);ok(r.trace[1],'CLAIM_AFTER_LOCK:user-command-executor');ok(r.trace[2],'GROUP_IN_PROCESS:user-command-executor')}
  else{ok(r.claims,0);ok(r.mockWrites,0)}
  ok(complete(db,t,r),'FIXTURE_COMPLETE');
 }
 // Separate OS process owns the same fixture mutex; remote cannot claim.
 holder=await heldChild();const t=db.reserve(envelope('remote-mediated'));const busy=bridge(t,'remote-mediated','ACTIVATE_USER');
 ok(busy.outcome,'BUSY');ok(busy.claims,0);ok(busy.mockWrites,0);ok(busy.ackAttempts,0);ok(busy.mockBodyCount,0);
 ok(complete(db,t,busy),'HOLD_AMBIGUOUS');reject(()=>db.reserve(envelope('gateway-attendance')),/AMBIGUOUS_HOLD/);
 const ended=new Promise(r=>holder.once('exit',r));holder.stdin.end('\n');await ended;holder=null;
 db.close();db=m.open(L.dir,keys);reject(()=>db.reserve(envelope('qa')),/AMBIGUOUS_HOLD/);db.close();db=null;
 // Fault after synthetic write but before readback must never give completion.
 L=ledger();db=L.db;const t2=db.reserve(envelope('remote-mediated'));const fault=bridge(t2,'remote-mediated','ACTIVATE_USER','MOCK_POST_READ_FAIL');
 ok(fault.outcome,'HOLD');ok(fault.mockWrites,1);ok(fault.completed,0);ok(fault.ackAttempts,0);ok(fault.mockAck,'AMBIGUOUS_HOLD');ok(fault.mockDisconnected,true);ok(complete(db,t2,fault),'HOLD_AMBIGUOUS');reject(()=>db.reserve(envelope('qa')),/AMBIGUOUS_HOLD/);
 reject(()=>bridge(t2,'remote-mediated','ACTIVATE_USER','NONE','Global\\X904_VMSC_PRIMARY_SYNC'),/FIXTURE_BRIDGE_FAILURE/);reject(m.actualAdmission,/HOLD_ACTUAL/);
 console.log(JSON.stringify({result:'RELAY_MUTEX_EXISTING_EXECUTOR_FIXTURE_PASS',passed:n,physicalAcceptance:false,actualMutexAcquired:false,actualCommands:0,actualDbWrites:0}));
 }finally{if(holder){holder.stdin.end('\n');holder.kill()}db?.close();for(const d of dirs)fs.rmSync(d,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
