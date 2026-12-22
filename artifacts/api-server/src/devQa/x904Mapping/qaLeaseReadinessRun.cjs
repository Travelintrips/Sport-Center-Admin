// Actual QA preparation evidence only. One private local SQLite store, no SDK,
// no worker, no active DB, no command lease. No execution method exists.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto'),assert=require('node:assert/strict'),{networkInterfaces}=require('node:os');
const {verifyActualReadiness}=require('./qaExclusiveAdapter.cjs'),root=require('./qaAckSignerReadiness.json');
const {head,review}=require('./qaLeaseEvidence.cjs'),{executor,pair,serial}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
function run(input,dir,now=Date.now()){
 const {reviewReadback:r,hostMetadata:h}=input,age=x=>now-Date.parse(x);
 assert.equal(r.repository,'Travelintrips/Sport-Center-Admin');assert.equal(r.pr,967);assert.equal(r.head,head);assert.equal(r.open,true);assert.equal(r.merged,false);assert.equal(r.reviewsComplete,true);assert.ok(age(r.fetchedAt)>=0&&age(r.fetchedAt)<=30000);
 const human=r.reviews.filter(x=>x.authorId===343134351&&x.authorLogin==='bizportal'&&x.authorType==='User'&&['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(x.state)).sort((a,b)=>Date.parse(b.submittedAt)-Date.parse(a.submittedAt)||b.id-a.id);
 assert.equal(human[0]?.id,review);assert.equal(human[0]?.state,'APPROVED');assert.equal(human[0]?.commitId,head);assert.ok(age(human[0]?.submittedAt)>=0);
 assert.ok(age(h.observedAt)>=0&&age(h.observedAt)<=300000);assert.equal(h.executorHash,executor);assert.equal(h.rootProtected,true);assert.equal(h.sealedKeyExists,true);
 const pop=verifyActualReadiness(root);assert.equal(pop.ackIssued,false);
 assert.equal(Object.keys(networkInterfaces()).join(),'lo');
 assert.equal(path.basename(dir),'sc-x904-qa-lease-readiness-20261222');assert.equal(fs.existsSync(dir),false);
 fs.mkdirSync(dir,{mode:0o700});
 const dbfile=path.join(dir,'readiness.sqlite'),id=randomUUID(),db=new DatabaseSync(dbfile);
 db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000");
 db.exec(`CREATE TABLE prep(singleton INTEGER PRIMARY KEY CHECK(singleton=1),purpose TEXT CHECK(purpose='PREPARATION_ONLY'),serial TEXT NOT NULL,pair_digest TEXT NOT NULL,source_hash TEXT NOT NULL,root_fp TEXT NOT NULL,review_id INTEGER NOT NULL,review_head TEXT NOT NULL,worker_observed TEXT NOT NULL,dispatch_authorized INTEGER CHECK(dispatch_authorized=0),occupied TEXT);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,lease_ref TEXT NOT NULL,action TEXT CHECK(action IN ('RESERVE_PREPARATION','RELEASE_PREPARATION')),created_at TEXT NOT NULL);
 CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'IMMUTABLE'); END;
 CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'IMMUTABLE'); END;`);
 db.prepare("INSERT INTO prep VALUES(1,'PREPARATION_ONLY',?,?,?,?,?,?,?,0,NULL)").run(serial,pair,executor,pop.fingerprint,review,head,h.workerState);
 const reserve=(d,x)=>{d.exec('BEGIN IMMEDIATE');try{const r=d.prepare('UPDATE prep SET occupied=? WHERE singleton=1 AND occupied IS NULL AND dispatch_authorized=0').run(x);if(r.changes!==1){d.exec('ROLLBACK');return false}d.prepare("INSERT INTO events(lease_ref,action,created_at) VALUES(?,'RESERVE_PREPARATION',?)").run(x,new Date().toISOString());d.exec('COMMIT');return true}catch(e){d.exec('ROLLBACK');throw e}};
 assert.equal(reserve(db,id),true);
 const contender=new DatabaseSync(dbfile);try{assert.equal(reserve(contender,randomUUID()),false)}finally{contender.close()}
 db.close();const reopened=new DatabaseSync(dbfile);
 try{assert.equal(reopened.prepare('SELECT occupied FROM prep').get().occupied,id);
 reopened.exec('BEGIN IMMEDIATE');
 assert.equal(reopened.prepare('UPDATE prep SET occupied=NULL WHERE singleton=1 AND occupied=? AND dispatch_authorized=0').run(id).changes,1);
 reopened.prepare("INSERT INTO events(lease_ref,action,created_at) VALUES(?,'RELEASE_PREPARATION',?)").run(id,new Date().toISOString());reopened.exec('COMMIT');
 assert.throws(()=>reopened.prepare('UPDATE events SET action=action').run());
 const g=reopened.prepare('SELECT purpose,dispatch_authorized,occupied,worker_observed FROM prep').get();assert.equal(g.dispatch_authorized,0);assert.equal(g.occupied,null);assert.equal(reopened.prepare('SELECT count(*) n FROM events').get().n,2);
 return {result:'ACTUAL_PREPARATION_LEASE_PASS',reviewId:review,rootFingerprint:pop.fingerprint,exclusiveCompetingLeaseRejected:true,reopenPersistence:true,auditEvents:2,leaseReleased:true,dispatchAuthorized:false,actualCommands:0,actualAck:0,operationalWorkerObserved:g.worker_observed,physicalAcceptance:false};
 }finally{reopened.close()}
}
if(require.main===module){try{console.log(JSON.stringify(run(JSON.parse(fs.readFileSync(0,'utf8')),process.argv[2])))}catch(e){console.error('PREPARATION_LEASE_HOLD',e.code||e.name);process.exitCode=1}}
module.exports={run};
