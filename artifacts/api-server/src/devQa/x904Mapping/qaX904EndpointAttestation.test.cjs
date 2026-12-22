const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),t=require('./qaX904EndpointAttestation.fixture.cjs');
let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(f,r)=>{a.throws(f,r);n++},gen=()=>c.generateKeyPairSync('ed25519');
const cfg=gen(),obs=gen(),rec=gen(),keys={config:cfg.publicKey,observer:obs.publicKey,receiver:rec.privateKey},ep=t.sha('FIXTURE_ENDPOINT'),serial=t.sha('FIXTURE_SERIAL'),expected={endpointDigest:ep,serialDigest:serial};
let now=Date.now(),db;const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-attestation-fixture-')));
function pair(ch,cp={},op={},ck=cfg.privateKey,okey=obs.privateKey){return [t.config(ch,ep,serial,now,ck,cp),t.observe(ch,ep,serial,now,okey,{sourceLogDigest:t.sha(c.randomUUID()),...op})]}
try{
 reject(t.actualAdmission,/HOLD/);reject(()=>t.open(dir,{...keys,observer:cfg.publicKey},expected),/INDEPENDENT_KEYS/);
 db=t.open(dir,keys,expected,()=>now);
 for(const patch of [{endpointDigest:'0'.repeat(64)},{serialDigest:'0'.repeat(64)}]){const ch=db.challenge();reject(()=>db.accept(...pair(ch,{},patch)),/ENDPOINT_SERIAL_MISMATCH/)}
 for(const patch of [{provenance:'CONFIG_ONLY'},{provenance:'ATTENDANCE_ONLY'},{authenticated:false},{readOnly:false},{sendEnabled:true},{deviceCommands:1},{bookingWrites:1},{sourceLogDigest:'not-a-digest'}]){const ch=db.challenge();reject(()=>db.accept(...pair(ch,{},patch)),/OBSERVATION_PROVENANCE/)}
 for(const patch of [{mode:'ACTUAL'},{environment:'PROD'},{host:'OTHER'},{challenge:c.randomUUID()},{dispatchAuthorized:true}]){const ch=db.challenge();reject(()=>db.accept(...pair(ch,{},patch)),/ATTEST_SCOPE/)}
 {const ch=db.challenge();reject(()=>db.accept(...pair(ch,{}, {},obs.privateKey)),/SIGNATURE/);reject(()=>db.accept(...pair(ch,{}, {},cfg.privateKey,cfg.privateKey)),/SIGNATURE/)}
 {const ch=db.challenge(),p=pair(ch);now+=30000;reject(()=>db.accept(...p),/FRESHNESS/);now-=30000}
 reject(()=>db.accept(...pair(c.randomUUID())),/CHALLENGE_REPLAY_OR_UNKNOWN/);
 {const ch=db.challenge();reject(()=>db.accept(...pair(ch,{issuedAt:now+1})),/FRESHNESS/)}
 ok(db.status().used,0);const ch=db.challenge(),p=pair(ch),r=db.accept(...p),z=t.verifyReceipt(r,rec.publicKey,...p,now);
 ok(z.actualBinding,false);ok(z.physicalAck,false);ok(z.dispatchAuthorized,false);ok(db.status().used,1);
 reject(()=>db.accept(...p),/CHALLENGE_REPLAY/);reject(()=>t.verifyReceipt(r,obs.publicKey,...p,now),/SIGNATURE/);reject(()=>t.verifyReceipt(r,rec.publicKey,...pair(db.challenge()),now),/CORRELATION/);
 reject(()=>t.verifyReceipt(r,rec.publicKey,...p,now+30000),/CORRELATION/);
 db.close();db=t.open(dir,keys,expected,()=>now);reject(()=>db.accept(...p),/CHALLENGE_REPLAY/);
 const ch2=db.challenge();reject(()=>db.accept(...pair(ch2,{}, {sessionId:p[1].payload.sessionId})),/OBSERVATION_REPLAY/);reject(()=>db.accept(...pair(ch2,{}, {sourceLogDigest:p[1].payload.sourceLogDigest})),/OBSERVATION_REPLAY/);
 ok(db.status().used,1);db.close();db=null;reject(()=>t.open(dir,keys,{...expected,serialDigest:'0'.repeat(64)}),/POLICY_DRIFT/);
 console.log(JSON.stringify({result:'ENDPOINT_ATTESTATION_FIXTURE_PASS',passed:n,actualBinding:false,physicalAck:false,deviceCommands:0}));
}finally{db?.close();fs.rmSync(dir,{recursive:true,force:true})}
