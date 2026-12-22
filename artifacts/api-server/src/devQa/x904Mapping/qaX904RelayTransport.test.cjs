const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),cp=require('node:child_process'),http=require('node:http'),m=require('./qaX904RelayAuthority.fixture.cjs');
if(Object.keys(os.networkInterfaces()).join()!=='lo')throw Error('LOOPBACK_NAMESPACE_REQUIRED');
let n=0;const ok=(v,w)=>{a.equal(v,w);n++},HOST='127.0.0.1';
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-relay-fixture-'))),pairs=Object.fromEntries(Object.values(m.routes).map(k=>[k,c.generateKeyPairSync('ed25519')])),keys=Object.fromEntries(Object.entries(pairs).map(([k,v])=>[k,v.publicKey.export({format:'pem',type:'spki'})])),hop=c.randomBytes(32).toString('hex');
const children=[];
function child(cfg){const p=cp.fork(path.join(__dirname,'qaX904RelayTransport.fixture.cjs'),[],{stdio:['ignore','ignore','inherit','ipc']});children.push(p);const ready=event(p,'ready');p.send(cfg);return [p,ready]}
function event(p,name,id){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{p.off('message',handler);reject(Error('EVENT_TIMEOUT_'+name))},3000);function handler(x){if((x.event===name&&(!id||x.id===id))||x.event==='fatal'){clearTimeout(timer);p.off('message',handler);x.event===name?resolve(x):reject(Error('CHILD_FATAL'))}}p.on('message',handler)})}
function send(port,value,opt={}){
 const body=typeof value==='string'?value:JSON.stringify(value);
 let req;const result=new Promise((resolve,reject)=>{req=http.request({host:HOST,port,path:opt.path??'/fixture/intent',method:opt.method??'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),...opt.headers},timeout:2500},r=>{let s='';r.on('data',x=>s+=x);r.on('end',()=>{try{const t=JSON.parse(s);a.equal(t.actualDispatch,false);resolve(t.result)}catch(e){reject(e)}})});req.on('error',reject);req.on('timeout',()=>req.destroy());req.end(body)});return {result,abort:()=>req.destroy()}
}
function make(route,patch={},principal){const p={...m.request(route,Date.now()),...patch};return m.sign(p,pairs[principal??m.routes[route]].privateKey)}
(async()=>{
 const cfg={role:'authority',dir,keys,hop},[authority,ar]=child(cfg),ports=await ar,[relay,rr]=child({role:'relay',port:ports.remote,hop}),rp=(await rr).relay;
 const local=r=>send(ports.local,make(r)).result,remote=e=>send(rp,e).result;
 for(const r of Object.keys(m.routes).filter(r=>r!=='remote-mediated'))ok(await local(r),'FIXTURE_COMPLETE');
 const e=make('remote-mediated');ok(await remote(e),'FIXTURE_COMPLETE');ok(await remote(e),'HOLD_REPLAY');
 ok(await send(ports.local,make('remote-mediated')).result,'HOLD_BYPASS');
 ok(await send(ports.remote,make('remote-mediated')).result,'HOLD_AUTH');
 ok(await send(ports.remote,make('remote-mediated'),{headers:{'x-fixture-relay-token':'0'.repeat(64)}}).result,'HOLD_AUTH');
 ok(await remote(make('qa')),'HOLD_BYPASS');ok(await remote(make('remote-mediated',{},'VMSC_QA')),'HOLD_AUTH');
 ok(await remote(make('remote-mediated',{expiresAt:Date.now()-1})),'HOLD_FRESHNESS');
 ok(await remote(make('remote-mediated',{operation:'DEVICE_COMMAND'})),'HOLD_BYPASS');
 ok(await remote(make('remote-mediated',{dispatchAuthorized:true})),'HOLD_BYPASS');
 ok(await remote('raw-device-bytes'),'HOLD_SCHEMA');ok(await remote('x'.repeat(4097)),'HOLD_TRANSPORT');
 ok(await remote({...make('remote-mediated'),target:'external'}),'HOLD_SCHEMA');
 ok(await send(rp,make('remote-mediated'),{path:'/other'}).result,'HOLD_TRANSPORT');
 ok(await send(rp,make('remote-mediated'),{method:'PUT'}).result,'HOLD_TRANSPORT');
 ok(await send(rp,make('remote-mediated'),{headers:{'x-fixture-relay-token':hop}}).result,'HOLD_BYPASS');
 const one=make('remote-mediated'),wait=event(authority,'reserved',one.payload.id),first=send(rp,one);first.result.catch(()=>{});const w=await wait;ok(w.route,'remote-mediated');
 ok(await local('gateway-attendance'),'HOLD_BUSY');ok(await first.result,'FIXTURE_COMPLETE');
 const two=make('qa'),wait2=event(authority,'reserved',two.payload.id),second=send(ports.local,two);second.result.catch(()=>{});await wait2;ok(await remote(make('remote-mediated')),'HOLD_BUSY');ok(await second.result,'FIXTURE_COMPLETE');
 const three=make('remote-mediated'),wait3=event(authority,'reserved',three.payload.id),third=send(rp,three);third.result.catch(()=>{});await wait3;const f=event(authority,'finished',three.payload.id);third.abort();ok((await f).result,'HOLD_AMBIGUOUS');ok(await local('heartbeat'),'HOLD_BUSY');
 const st=event(authority,'status');authority.send('status');const s=await st;ok(s.halt,1);ok(s.actualDispatch,false);ok(s.count,10);
 // Restart the authority while leaving its durable fixture DB intact.
 const ended=new Promise(r=>authority.once('exit',r));authority.send('stop');await ended;
 const [reopened,re]=child(cfg),p2=await re;ok(await send(p2.local,make('qa')).result,'HOLD_BUSY');
 ok(await remote(make('remote-mediated')),'HOLD_UPSTREAM');
 const st2=event(reopened,'status');reopened.send('status');ok((await st2).halt,1);
 console.log(JSON.stringify({result:'ISOLATED_RELAY_TRANSPORT_PASS',passed:n,processes:3,actualExclusivity:false,actualCommands:0,actualDeployment:false}));
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{for(const p of children)if(p.exitCode===null&&p.signalCode===null){const done=new Promise(r=>p.once('exit',r));p.kill();await done}fs.rmSync(dir,{recursive:true,force:true})});
