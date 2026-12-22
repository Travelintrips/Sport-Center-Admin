const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),m=require('./qaX904BoundMigration.fixture.cjs');
let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(f,r)=>{a.throws(f,r);n++};
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-migration-fixture-'))),key=c.randomBytes(32);
try{
 let f=m.open(dir,key);f.init();const b=f.backup();reject(m.actualMigration,/HOLD/);
 for(let stop=0;stop<=m.roles.length;stop++){
  for(let i=0;i<stop;i++)ok(f.advance(b),i+1);
  f=m.open(dir,key);ok(f.status().stage,stop);ok(f.status().candidateComplete,stop===m.roles.length);ok(f.status().actualDeployment,false);ok(f.status().dispatchAuthorized,false);
  ok(f.rollback(b),0);ok(f.status().stage,0);
 }
 const bad={...b,tag:Buffer.from(b.tag)};bad.tag[0]^=1;reject(()=>f.advance(bad),/authenticate|Unsupported state/);ok(f.status().stage,0);
 f.advance(b);const p=path.join(dir,m.roles[2]+'.bin');fs.writeFileSync(p,'UNKNOWN_FIXTURE');reject(()=>f.rollback(b),/UNKNOWN_DRIFT/);ok(fs.readFileSync(p,'utf8'),'UNKNOWN_FIXTURE');
 console.log(JSON.stringify({result:'BOUND_MIGRATION_ROLLBACK_FIXTURE_PASS',passed:n,roles:m.roles.length,boundaries:m.roles.length+1,actualSourceChanged:0,actualDeployment:false,actualCommands:0,actualBackupRetained:false}));
}finally{fs.rmSync(dir,{recursive:true,force:true})}
