// Actual loopback HTTP + PostgreSQL fixture; network namespace must be lo only.
const assert=require('assert/strict'),{randomUUID,randomBytes}=require('crypto'),{networkInterfaces}=require('os');
const {createService,createApp,scope}=require('./qaHostedBookingService.cjs'),{flows,scope:runtimeScope}=require('./qaConnectorRuntime.cjs');
if(process.env.QA_HOSTED_DISPOSABLE!=='1'||Object.keys(networkInterfaces()).join()!=='lo'||process.env.DATABASE_URL||process.env.PGHOST)throw Error('ISOLATED_NETWORK_REQUIRED');
const {Client}=require('/opt/sc-bayu-remediation-dev-20261214/artifacts/api-server/node_modules/pg');
const openSession=async()=>{const c=new Client({host:'127.0.0.1',port:55446,user:'sc_hosted_qa_actor',database:'x904_qa_hosted',connectionTimeoutMillis:1500});await c.connect();return {query:(q,p)=>c.query(q,p),release:()=>c.end()}};
const aliases={PIN:randomUUID(),VIS:randomUUID()};
const selector={resolve:async x=>({status:200,body:{code:'DEV_QA_RUNTIME_MAPPING_RESOLVED',scope:runtimeScope,...x,slot:'QA-X904-'+x.kind,identityRef:'QA_RUNTIME_ID:'+aliases[x.kind],workerEnabled:false,physicalCommandsEnabled:false,physicalAcceptance:false,bookingWritesEnabled:false,operationalPool:false}})};
const base={scope,target:'x904_qa_hosted',workerMode:'disabled',physicalMode:'disabled',selector,proof:{pairDigest:'a'.repeat(64),proofDigest:'b'.repeat(64)},openSession};
(async()=>{
 let n=0;for(const x of [{scope:'DEV'},{target:'postgres'},{workerMode:'enabled'},{physicalMode:'enabled'}]){assert.throws(()=>createService({...base,...x}));n++}
 const service=createService(base),token=randomBytes(32).toString('hex'),app=createApp({service,token});
 let port;
 try{
 port=await app.listen();const url='http://127.0.0.1:'+port+'/api/dev-qa/hosted',headers={authorization:'Bearer '+token,'content-type':'application/json'};
 const post=x=>fetch(url+'/checkout',{method:'POST',headers,body:JSON.stringify(x)});
 const bad=await fetch(url+'/status');assert.equal(bad.status,401);n++;
 assert.equal((await fetch(url+'/booking',{method:'POST',headers,body:'{}'})).status,404);n++;
 let a=await (await fetch(url+'/status',{headers})).json();assert.equal(a.bookings,0);n++;
 let first;
 for(const [flow,kind] of Object.entries(flows)){
  const input={flow,kind,caseRef:'QA_RUNTIME_CASE:'+randomUUID()};first??=input;
  const r=await post(input),b=await r.json();assert.equal(r.status,201);assert.equal(b.flow,flow);assert.equal(b.kind,kind);assert.equal(b.paymentStatus,'QA_SYNTHETIC_CONFIRMED');assert.equal(b.grantStatus,'QA_PENDING_NO_ACCESS');for(const k of ['realMoney','workerEnabled','physicalAcceptance','physicalCommandsEnabled','operationalBookingWrites'])assert.equal(b[k],false);n++;
  console.log('HOSTED_QA_FIXTURE_PASS '+flow);
 }
 assert.equal((await post(first)).status,409);n++;
 assert.equal((await post({...first,caseRef:'QA_RUNTIME_CASE:'+randomUUID()})).status,409);n++;
 assert.equal((await post({...first,kind:'VIS'})).status,400);n++;
 a=await (await fetch(url+'/status',{headers})).json();assert.equal(a.bookings,6);assert.equal(a.payments,6);assert.equal(a.grantMarkers,6);assert.equal(a.physicalCommands,0);assert.equal(a.realMoney,false);n++;
 const s=await openSession();try{await assert.rejects(s.query('SELECT * FROM sc_x904_hosted_qa.booking'),/permission denied/);n++;await assert.rejects(s.query('CREATE SCHEMA operational_bypass'),/permission denied/);n++}finally{await s.release()}
 console.log('HOSTED_QA_HTTP_PG '+n+'/'+n+' PASS');
 }finally{if(port)await app.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
