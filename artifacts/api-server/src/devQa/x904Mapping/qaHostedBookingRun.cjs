// One-shot actual hosted QA acceptance runner. No public ingress, worker,
// actual payment, normal route imports or device SDK. Stop listener after smoke.
const {readFileSync}=require('node:fs'),{randomBytes,randomUUID}=require('node:crypto'),assert=require('node:assert/strict'),{networkInterfaces}=require('node:os');
const {verifier,sha,project}=require('./qaConnectorEnrollment.cjs');
const {createRuntime,scope:runtimeScope,flows}=require('./qaConnectorRuntime.cjs');
const {createService,createApp,scope}=require('./qaHostedBookingService.cjs');
const roots={observer:'MCowBQYDK2VwAyEADg5vQG9ce0s/Rc5a+t6pbknQLhkARWptf6yPnX3F68U=',registry:'MCowBQYDK2VwAyEAIhEe4m4xQ5jSYEa9rW5MAv5sOoU5JqK/EjVZDOs3xCY='};
const approvedPair='8fecfd79ece5be721c89285a798f0fa45a8fac8635e82362f4b7507dff266f65';
const approvedEnrollment='03129a544f9ba65272c4f886709feff984c28e32e3ae39b57c1278c3053cf7e2';
function checkConsent(m,r,now=Date.now()){
 const keys=['purpose','project','candidate','pairDigest','enrollmentApprovalDigest','database','network','flowCount','workerMode','physicalMode','realMoney','keepLedger','createdAt','expiresAt'];
 const exact=(a,b)=>a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).length===b.length&&b.every(k=>Object.hasOwn(a,k));
 if(!exact(m,keys)||m.purpose!=='ONE_TIME_HOSTED_QA_SYNTHETIC_ACCEPTANCE_ONLY'||m.project!==project||m.candidate!=='32d9f0174e288dcf7d01d454f1b5b31e846baf7e'||m.pairDigest!==approvedPair||m.enrollmentApprovalDigest!==approvedEnrollment||m.database!=='x904_qa_hosted'||m.network!=='NONE_LOOPBACK_ONLY'||m.flowCount!==6||m.workerMode!=='disabled'||m.physicalMode!=='disabled'||m.realMoney!==false||m.keepLedger!==true)throw Error('HOSTED_MANIFEST_INVALID');
 const created=Date.parse(m.createdAt),expires=Date.parse(m.expiresAt),fetched=Date.parse(r?.fetchedAt);
 if(!Number.isFinite(created)||!Number.isFinite(expires)||created>now||expires<=now||expires-created>86400000||!Number.isFinite(fetched)||fetched>now||now-fetched>30000||r.repository!=='Travelintrips/Sport-Center-Admin'||!Number.isSafeInteger(r.pr)||r.pr<=964||!/^[a-f0-9]{40}$/.test(r.head)||r.open!==true||r.merged!==false||r.manifestDigest!==sha(m)||r.reviewsComplete!==true||!Array.isArray(r.reviews))throw Error('HOSTED_REVIEW_INVALID');
 const human=r.reviews.filter(x=>x.authorId===343134351&&x.authorLogin==='bizportal'&&x.authorType==='User'&&['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(x.state));
 if(human.some(x=>!Number.isSafeInteger(x.id)||!Number.isFinite(Date.parse(x.submittedAt))))throw Error('HOSTED_REVIEW_INVALID');
 human.sort((a,b)=>Date.parse(b.submittedAt)-Date.parse(a.submittedAt)||b.id-a.id);
 const a=human[0];if(!a||a.state!=='APPROVED'||a.commitId!==r.head||Date.parse(a.submittedAt)<created||Date.parse(a.submittedAt)>fetched)throw Error('HOSTED_OWNER_APPROVAL_REQUIRED');
 return {reviewId:a.id,pr:r.pr,head:r.head,manifestDigest:sha(m)};
}
async function run({input,openSession,clock=()=>Date.now()}){
 const {manifest,review,evidence,enrollment,readback}=input;
 const consent=checkConsent(manifest,review,clock());
 const v=verifier(roots),p=v.proof(evidence,clock(),true);
 if(p.pairDigest!==approvedPair||enrollment.approvalDigest!==approvedEnrollment)throw Error('HOSTED_PAIR_DRIFT');
 const selector=createRuntime({scope:runtimeScope,target:project,workerMode:'disabled',physicalMode:'disabled',roots,evidence,enrollment,readback,now:clock});
 const service=createService({scope,target:'x904_qa_hosted',workerMode:'disabled',physicalMode:'disabled',selector,proof:{pairDigest:p.pairDigest,proofDigest:p.proofDigest},openSession});
 const token=randomBytes(32).toString('hex'),app=createApp({service,token});let port;
 try{
  port=await app.listen();const url='http://127.0.0.1:'+port+'/api/dev-qa/hosted',headers={authorization:'Bearer '+token,'content-type':'application/json'};
  const s=await fetch(url+'/status',{headers});assert.equal(s.status,200);const base=await s.json();assert.equal(base.bookings,0);assert.equal(base.payments,0);assert.equal(base.grantMarkers,0);
  assert.equal((await fetch(url+'/status')).status,401);
  const results=[];let first;
  for(const [flow,kind] of Object.entries(flows)){
   // No action after consent/fresh proof expires. Server rechecks freshness at mapping.
   checkConsent(manifest,review,clock());
   const x={flow,kind,caseRef:'QA_RUNTIME_CASE:'+randomUUID()};first??=x;
   const r=await fetch(url+'/checkout',{method:'POST',headers,body:JSON.stringify(x)}),b=await r.json();
   if(r.status!==201||b.code!=='HOSTED_QA_SYNTHETIC_BOOKING_RECORDED'||b.flow!==flow||b.kind!==kind||b.paymentStatus!=='QA_SYNTHETIC_CONFIRMED'||b.grantStatus!=='QA_PENDING_NO_ACCESS'||b.workerEnabled!==false||b.realMoney!==false||b.physicalCommandsEnabled!==false||b.physicalAcceptance!==false)throw Error('HOSTED_CASE_FAILED_'+flow);
   results.push({flow,status:r.status,booking:'QA_SYNTHETIC_CONFIRMED',payment:b.paymentStatus,grant:b.grantStatus});
  }
  const dup=await fetch(url+'/checkout',{method:'POST',headers,body:JSON.stringify(first)});assert.equal(dup.status,409);
  const final=await (await fetch(url+'/status',{headers})).json();assert.equal(final.bookings,6);assert.equal(final.payments,6);assert.equal(final.grantMarkers,6);assert.equal(final.physicalCommands,0);assert.equal(final.realMoney,false);
  return {outcome:'HOSTED_QA_ACCEPTANCE_PASS',consent,proofDigest:p.proofDigest,observedAt:p.observedAt,results,bookings:6,payments:6,grantMarkers:6,physicalCommands:0,realMoney:false};
 }finally{if(port)await app.close()}
}
module.exports={checkConsent,run};
if(require.main===module){
 if(process.env.QA_HOSTED_ACTUAL!=='1'||process.env.DATABASE_URL||process.env.PGHOST||Object.keys(networkInterfaces()).join()!=='lo')throw Error('HOSTED_QA_ISOLATION_REQUIRED');
 const input=JSON.parse(readFileSync(0,'utf8'));
 const {Client}=require('/opt/sc-bayu-remediation-dev-20261214/artifacts/api-server/node_modules/pg');
 const openSession=async()=>{const c=new Client({host:'127.0.0.1',port:55446,user:'sc_hosted_qa_actor',database:'x904_qa_hosted',connectionTimeoutMillis:1500});await c.connect();return {query:(q,p)=>c.query(q,p),release:()=>c.end()}};
 run({input,openSession}).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error('HOSTED_QA_STOPPED',/^[A-Z0-9_]+$/.test(e.message)?e.message:'REJECTED');process.exitCode=1});
}
