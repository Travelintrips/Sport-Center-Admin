// SOURCE ONLY: cross-process admission protocol for synthetic operations.
// No SDK, device socket, SSH, network server, production DB, or deployment entry.
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const head='5807242a9c369e6a4e42426835a34057fc9a826e',review=6460720484;
const domain='SC-X904-RELAY-AUTHORITY-FIXTURE-V1';
const routes=Object.freeze({
 'gateway-attendance':'VMSC_GATEWAY','heartbeat':'VMSC_HEARTBEAT',
 'prod-sync-chain':'VMSC_SYNC','snapshot-readonly':'VMSC_SNAPSHOT',
 'user-command-executor':'VMSC_EXECUTOR','qa':'VMSC_QA',
 'remote-mediated':'VPS_MEDIATOR'
});
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const guard=(v,m)=>{if(!v)throw Error(m)};
const hash=x=>c.createHash('sha256').update(x).digest('hex');
const fp=k=>hash(k.export({type:'spki',format:'der'}));
const fields=['mode','authority','head','review','route','principal','operation','id','issuedAt','expiresAt','dispatchAuthorized'];
function bytes(p){guard(exact(p,fields),'REQUEST_SCHEMA');return Buffer.from(domain+'\0'+JSON.stringify(fields.map(k=>p[k])))}
function sign(p,k){return {payload:p,signature:c.sign(null,bytes(p),k).toString('base64url')}}
function request(route,now,id=c.randomUUID()){return {mode:'FIXTURE_ONLY',authority:'VMSC_FIXTURE_AUTHORITY',head,review,route,principal:routes[route],operation:'SYNTHETIC_NO_IO',id,issuedAt:now,expiresAt:now+30000,dispatchAuthorized:false}}
function open(dir,keys,clock=Date.now){
 guard(typeof dir==='string'&&path.basename(dir).startsWith('sc-x904-relay-fixture-')&&fs.realpathSync(dir)===dir&&fs.statSync(dir).isDirectory(),'FIXTURE_DIR');
 guard(exact(keys,Object.values(routes))&&Object.values(keys).every(k=>k.type==='public'&&k.asymmetricKeyType==='ed25519')&&new Set(Object.values(keys).map(fp)).size===Object.keys(routes).length,'INDEPENDENT_ROUTE_KEYS');
 const keyset=hash(JSON.stringify(Object.values(routes).map(k=>[k,fp(keys[k])])));
 const file=path.join(dir,'authority.sqlite');for(const f of [file,file+'-wal',file+'-shm'])if(fs.existsSync(f))guard(fs.lstatSync(f).isFile()&&!fs.lstatSync(f).isSymbolicLink(),'FIXTURE_DB_PATH');
 const db=new DatabaseSync(file);
 db.exec("PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
 const txn=fn=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}};
 try{txn(()=>{
 db.exec("CREATE TABLE IF NOT EXISTS gate(id INTEGER PRIMARY KEY CHECK(id=1),keyset TEXT NOT NULL,fence INTEGER NOT NULL,active TEXT,halt INTEGER NOT NULL CHECK(halt IN(0,1))); CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY,route TEXT NOT NULL,digest TEXT NOT NULL,fence INTEGER UNIQUE NOT NULL,expiry INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('RESERVED','COMPLETED','AMBIGUOUS')));");
 db.prepare('INSERT OR IGNORE INTO gate VALUES(1,?,0,NULL,0)').run(keyset);
 guard(db.prepare('SELECT keyset FROM gate').get().keyset===keyset,'KEYSET_DRIFT');
 })}catch(e){db.close();throw e}
 const get=()=>db.prepare('SELECT fence,active,halt FROM gate').get();
 function validate(e){
  guard(exact(e,['payload','signature']),'ENVELOPE_SCHEMA');const p=e.payload,b=bytes(p),n=clock();
  guard(Object.hasOwn(routes,p.route)&&routes[p.route]===p.principal&&p.authority==='VMSC_FIXTURE_AUTHORITY'&&p.mode==='FIXTURE_ONLY'&&p.operation==='SYNTHETIC_NO_IO'&&p.head===head&&p.review===review&&p.dispatchAuthorized===false,'HOLD_BYPASS_OR_SCOPE');
  guard(typeof p.id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(p.id)&&Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt)&&p.issuedAt<=n&&n<p.expiresAt&&p.expiresAt-p.issuedAt<=30000,'FRESHNESS');
  guard(typeof e.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(e.signature)&&c.verify(null,b,keys[p.principal],Buffer.from(e.signature,'base64url')),'SIGNATURE');
  return {p,digest:hash(b)};
 }
 return {reserve(e){const {p,digest}=validate(e);return txn(()=>{
  const g=get();guard(!g.halt,'AMBIGUOUS_HOLD');guard(!g.active,'BUSY_OR_PRIOR_UNRECONCILED_HOLD');
  guard(clock()<p.expiresAt,'EXPIRED_AT_RESERVATION');guard(!db.prepare('SELECT id FROM intents WHERE id=?').get(p.id),'REPLAY');
  const fence=g.fence+1;guard(Number.isSafeInteger(fence),'FENCE_OVERFLOW');
  db.prepare("INSERT INTO intents VALUES(?,?,?,?,?,'RESERVED')").run(p.id,p.route,digest,fence,p.expiresAt);
  db.prepare('UPDATE gate SET active=?,fence=? WHERE id=1').run(p.id,fence);
  return {id:p.id,fence,digest,actualDispatch:false};
 })},
 // This accepts a synthetic result only: no real ACK or external callback.
 finish(ticket,result){return txn(()=>{
  guard(exact(ticket,['id','fence','digest','actualDispatch'])&&ticket.actualDispatch===false,'TICKET_SCHEMA');
  const g=get(),r=db.prepare('SELECT * FROM intents WHERE id=?').get(ticket.id);
  guard(!g.halt&&g.active===ticket.id&&g.fence===ticket.fence&&r?.state==='RESERVED'&&r.digest===ticket.digest,'FENCE_OR_TICKET');
  const ok=result==='SYNTHETIC_COMPLETE'&&clock()<r.expiry;
  db.prepare('UPDATE intents SET state=? WHERE id=?').run(ok?'COMPLETED':'AMBIGUOUS',ticket.id);
  db.prepare('UPDATE gate SET active=?,halt=? WHERE id=1').run(ok?null:ticket.id,ok?0:1);
  return ok?'FIXTURE_COMPLETE':'HOLD_AMBIGUOUS';
 })},status:()=>({...get(),count:db.prepare('SELECT count(*) n FROM intents').get().n,actualDispatch:false}),close:()=>db.close()};
}
function actualAdmission(){throw Error('HOLD_ACTUAL_NETWORK_BOUNDARY_AND_PHYSICAL_CONSENT_ABSENT')}
module.exports={routes,head,review,request,sign,open,actualAdmission};
