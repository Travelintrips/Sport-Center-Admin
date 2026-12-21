import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createQaMappingApp, createMappingSelector, createQaMappingService, SCOPE } from './x904QaMappingApp.mjs';
const cid=process.argv[2];assert.match(cid,/^[a-f0-9]{64}$/);
const cfg=JSON.parse(spawnSync('docker',['inspect',cid],{encoding:'utf8'}).stdout)[0];
assert.match(cfg.Name,/^\/sc-x904-qa-app-fixture-/);assert.equal(cfg.HostConfig.NetworkMode,'none');assert.equal(cfg.HostConfig.ReadonlyRootfs,true);assert.equal(cfg.HostConfig.Privileged,false);assert.equal((cfg.HostConfig.Binds||[]).length,0);assert.equal(Object.keys(cfg.HostConfig.PortBindings||{}).length,0);assert.equal(cfg.Mounts.filter(x=>x.Type!=='tmpfs').length,0);
const db='x904_qa_mapping_fixture', verifier='qa_mapping_verifier_fixture', selectorRole='qa_mapping_selector_fixture';
const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
function exec(role,q){
 const r=spawnSync('docker',['exec','-i',cid,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U',role,'-d',db],{encoding:'utf8',input:q+';\n',timeout:15000});
 if(r.status!==0){const code=['WAITING_MANUAL_SYNC','SNAPSHOT_STALE','FLOW_KIND_CASE_MISMATCH','QA_SCOPE_REQUIRED'].find(x=>r.stderr?.includes('ERROR:  '+x));throw new Error(code||'PSQL_ERROR');}
 return r.stdout.trim();
}
let nQueries=0;
const query=async(sql,args)=>{
 nQueries++;
 // Adapter for disposable psql only; application uses positional parameters.
 assert.ok(['SELECT qa_mapping_fixture.status() AS value','SELECT qa_mapping_fixture.resolve($1,$2,$3,$4) AS value'].includes(sql));
 return {rows:[{value:JSON.parse(exec(selectorRole,sql.replace(/\$(\d+)/g,(_,i)=>quote(args[Number(i)-1]))))}]};
};
const selector=createMappingSelector(query);
const opts={scope:SCOPE,selector,workerMode:'disabled',physicalMode:'disabled'};
const service=createQaMappingService(opts);
const token=randomBytes(32).toString('hex'),app=createQaMappingApp({service,token});
let pass=0,fail=0;const flows=['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS'];
const reqCase=flow=>({flow,kind:flow.endsWith('VIS')?'VIS':'PIN',caseRef:'QA_FIXTURE_BOOKING:'+randomUUID()});
let port;
async function test(label,fn){try{await fn();pass++;console.log('PASS '+label)}catch(e){fail++;console.log('FAIL '+label+' ('+e.name+')')}}
async function request(path,body,auth=token,headers={},method=body===undefined?'GET':'POST'){
 const r=await fetch('http://127.0.0.1:'+port+path,{method,headers:{authorization:'Bearer '+auth,...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};
}
const statusPath='/api/dev-qa/x904/status',resolvePath='/api/dev-qa/x904/resolve';
function expect(r,status,code){assert.equal(r.status,status);assert.equal(r.body.code,code);assert.equal(r.body.physicalCommandsEnabled,false);assert.equal(r.body.physicalAcceptance,false);assert.equal(r.cache,'no-store')}
try{
 port=await app.listen();
 await test('reject PROD app construction',()=>assert.throws(()=>createQaMappingService({...opts,scope:'PROD'})));
 await test('reject enabled worker',()=>assert.throws(()=>createQaMappingService({...opts,workerMode:'enabled'})));
 await test('reject physical transport',()=>assert.throws(()=>createQaMappingService({...opts,physicalMode:'enabled'})));
 await test('reject missing auth token',()=>assert.throws(()=>createQaMappingApp({service,token:''})));
 await test('unauthorized status no DB call',async()=>{let n=nQueries;expect(await request(statusPath,undefined,'wrong'),401,'UNAUTHORIZED');assert.equal(nQueries,n)});
 await test('pending status from real isolated selector role',async()=>{const r=await request(statusPath);expect(r,200,'WAITING_MANUAL_SYNC');assert.equal(r.body.waiting,2)});
 for(const flow of flows)await test(flow+' application rejects before enrollment',async()=>expect(await request(resolvePath,reqCase(flow)),409,'WAITING_MANUAL_SYNC'));
 await test('invalid kind blocked before DB',async()=>{let n=nQueries;expect(await request(resolvePath,{...reqCase('ADMIN_VIS'),kind:'PIN'}),400,'FLOW_KIND_CASE_MISMATCH');assert.equal(nQueries,n)});
 await test('extra identity input rejected',async()=>expect(await request(resolvePath,{...reqCase('ADMIN_PIN'),identityRef:'invalid'}),400,'FLOW_KIND_CASE_MISMATCH'));
 await test('PROD scope injection blocked',async()=>expect(await request(resolvePath,{...reqCase('ADMIN_PIN'),scope:'PROD'}),400,'FLOW_KIND_CASE_MISMATCH'));
 await test('real case ref rejected',async()=>expect(await request(resolvePath,{...reqCase('ADMIN_PIN'),caseRef:'NOT_FIXTURE'}),400,'FLOW_KIND_CASE_MISMATCH'));
 await test('unknown flow rejected',async()=>expect(await request(resolvePath,reqCase('UNKNOWN')),400,'FLOW_KIND_CASE_MISMATCH'));
 await test('malformed JSON rejected',async()=>expect(await request(resolvePath,'{'),400,'INVALID_JSON'));
 await test('nonJSON rejected',async()=>expect(await request(resolvePath,'abc',token,{'content-type':'text/plain'}),415,'JSON_REQUIRED'));
 await test('normal booking endpoint not mounted',async()=>expect(await request('/api/bookings',reqCase('ADMIN_PIN')),404,'NOT_FOUND'));
 await test('no bind endpoint',async()=>expect(await request('/api/dev-qa/x904/bind',{}),404,'NOT_FOUND'));
 await test('no command endpoint',async()=>expect(await request('/api/dev-qa/x904/command',{}),404,'NOT_FOUND'));
 const observedAt=new Date(Date.now()-2000).toISOString(),rosterDigest=createHash('sha256').update(randomUUID()).digest('hex');
 const pair=['PIN','VIS'].map(kind=>({slot:'QA-X904-'+kind,kind,serial:'TDBD234200545',identityRef:'QA_FIXTURE_ID:'+randomUUID(),rosterDigest,observedAt,role:0,group:2,enabled:true,firstSeenAfterBaseline:true,ownerDesignation:true,exclusive:true,uniqueRosterMatch:true,custodyAttested:true,operationalPool:false,source:'SYNTHETIC_MANUAL_SYNC_FIXTURE',manualAtMachine:true}));
 // Synthetic attestation only, inserted through pre-existing restricted verifier function.
 assert.equal(exec(verifier,'SELECT qa_mapping_fixture.bind_pair('+quote(JSON.stringify(pair))+'::jsonb)'),'t');
 await test('fixture ready but live mapping remains pending',async()=>{const r=await request(statusPath);expect(r,200,'FIXTURE_READY');assert.equal(r.body.fixtureReady,2);assert.equal(r.body.liveMapping,'WAITING_MANUAL_SYNC')});
 for(const flow of flows)await test(flow+' API maps correct dedicated synthetic identity',async()=>{const input=reqCase(flow),r=await request(resolvePath,input);expect(r,200,'FIXTURE_MAPPING_RESOLVED');assert.equal(r.body.identityRef,pair.find(x=>x.kind===input.kind).identityRef);assert.equal(r.body.slot,'QA-X904-'+input.kind);assert.equal(r.body.caseRef,input.caseRef)});
 await test('unauthorized resolution after binding',async()=>expect(await request(resolvePath,reqCase('ADMIN_VIS'),'wrong'),401,'UNAUTHORIZED'));
 await test('confused-deputy response rejected',async()=>{const s=createQaMappingService({...opts,selector:{status:selector.status,resolve:async()=>({scope:'PROD'})}});assert.equal((await s.resolve(reqCase('ADMIN_PIN'))).status,503)});
 await test('DB failure sanitized',async()=>{const s=createQaMappingService({...opts,selector:{status:selector.status,resolve:async()=>{throw new Error('private diagnostic')}}});assert.deepEqual((await s.resolve(reqCase('ADMIN_PIN'))).body,{code:'SELECTOR_UNAVAILABLE',physicalCommandsEnabled:false,physicalAcceptance:false})});
 exec('postgres',"UPDATE qa_mapping_fixture.slot SET observed_at=clock_timestamp()-interval '6 minutes'");
 for(const flow of flows)await test(flow+' application rejects stale evidence',async()=>expect(await request(resolvePath,reqCase(flow)),409,'SNAPSHOT_STALE'));
 await test('no original booking/payment rows changed and no VIS reservation',()=>assert.equal(exec('postgres','SELECT (SELECT count(*) FROM sport_center.sport_bookings)=1 AND (SELECT count(*) FROM sport_center.sport_payments)=1 AND (SELECT count(*) FROM sport_center.gym_vis_card_reservations)=0'),'t'));
}finally{if(port)await app.close();}
console.log('QA_APP_RESULT='+ (fail?'FAIL':'PASS')+' pass='+pass+' fail='+fail+' live_mapping=WAITING_MANUAL_SYNC real_booking_writes=0 physical_commands=0 worker_activations=0');
process.exitCode=fail?1:0;
