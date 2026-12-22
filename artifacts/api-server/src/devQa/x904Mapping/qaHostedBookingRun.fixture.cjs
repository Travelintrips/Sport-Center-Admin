const assert=require('node:assert/strict');
const {checkConsent}=require('./qaHostedBookingRun.cjs');
const {sha,project}=require('./qaConnectorEnrollment.cjs');
const now=Date.parse('2026-12-22T10:30:00Z'), iso=x=>new Date(x).toISOString();
const m={purpose:'ONE_TIME_HOSTED_QA_SYNTHETIC_ACCEPTANCE_ONLY',project,candidate:'32d9f0174e288dcf7d01d454f1b5b31e846baf7e',pairDigest:'8fecfd79ece5be721c89285a798f0fa45a8fac8635e82362f4b7507dff266f65',enrollmentApprovalDigest:'03129a544f9ba65272c4f886709feff984c28e32e3ae39b57c1278c3053cf7e2',database:'x904_qa_hosted',network:'NONE_LOOPBACK_ONLY',flowCount:6,workerMode:'disabled',physicalMode:'disabled',realMoney:false,keepLedger:true,createdAt:iso(now-3600000),expiresAt:iso(now+3600000)};
const r={repository:'Travelintrips/Sport-Center-Admin',pr:999,head:'a'.repeat(40),open:true,merged:false,manifestDigest:sha(m),reviewsComplete:true,fetchedAt:iso(now-1000),reviews:[{authorId:343134351,authorLogin:'bizportal',authorType:'User',id:123,state:'APPROVED',commitId:'a'.repeat(40),submittedAt:iso(now-2000)}]};
let passed=0;
assert.equal(checkConsent(m,r,now).reviewId,123);passed++;
for(const change of [
(m,r)=>{m.realMoney=true},(m,r)=>{m.physicalMode='enabled'},(m,r)=>{m.workerMode='enabled'},
(m,r)=>{m.database='postgres'},(m,r)=>{r.manifestDigest='b'.repeat(64)},(m,r)=>{r.fetchedAt=iso(now-31000)},
(m,r)=>{r.reviews[0].commitId='b'.repeat(40)},(m,r)=>{r.reviews[0].authorType='Bot'},(m,r)=>{r.reviews[0].authorId=1},
(m,r)=>{r.reviews.push({...r.reviews[0],id:124,state:'DISMISSED',submittedAt:iso(now-1500)})},
(m,r)=>{r.reviewsComplete=false},(m,r)=>{m.expiresAt=iso(now-1)}
]){const a=structuredClone(m),b=structuredClone(r);change(a,b);assert.throws(()=>checkConsent(a,b,now));passed++}
console.log('HOSTED_CONSENT_FIXTURE_PASS '+passed+'/'+passed);
