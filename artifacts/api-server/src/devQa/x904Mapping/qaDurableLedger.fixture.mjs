import {spawnSync} from 'node:child_process';
import {generateKeyPairSync,randomUUID,createHash,sign} from 'node:crypto';
import assert from 'node:assert/strict';
import {createQaAttestationVerifier,message} from './qaDurableAttestation.mjs';
const cid=process.argv[2],db='x904_qa_durable_fixture';
assert.match(cid,/^[a-f0-9]{64}$/);
const cfg=JSON.parse(spawnSync('docker',['inspect',cid],{encoding:'utf8'}).stdout)[0];
assert.match(cfg.Name,/^\/sc-x904-qa-durable-fixture-/);assert.equal(cfg.HostConfig.NetworkMode,'none');assert.equal(cfg.HostConfig.ReadonlyRootfs,true);assert.equal(cfg.HostConfig.Privileged,false);assert.equal((cfg.HostConfig.Binds||[]).length,0);assert.equal(Object.keys(cfg.HostConfig.PortBindings||{}).length,0);assert.equal(cfg.Mounts.filter(x=>x.Type!=='tmpfs').length,0);
const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
function sql(role,q){const r=spawnSync('docker',['exec','-i',cid,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U',role,'-d',db],{encoding:'utf8',input:q+';\n',timeout:15000});return{code:r.status,out:r.stdout.trim(),err:r.stderr}}
function ok(role,q){const r=sql(role,q);assert.equal(r.code,0);return r.out}
function reject(role,q,marker){const r=sql(role,q);assert.notEqual(r.code,0);if(marker)assert.ok(r.err.includes(marker))}
const admin='postgres',ingest='sc_qa_x904_evidence',writer='sc_qa_x904_writer',auditor='sc_qa_x904_auditor';
const roles=['observer','registry','owner'];const pairs=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
const roots=Object.fromEntries(roles.map(r=>[r,pairs[r].publicKey.export({format:'pem',type:'spki'})]));
const opts={scope:'FIXTURE_ATTESTATION',roots,workerMode:'disabled',physicalMode:'disabled'};
const verifier=createQaAttestationVerifier(opts);
const hex=()=>createHash('sha256').update(randomUUID()).digest('hex');
const refs={PIN:'sha256:'+hex(),VIS:'sha256:'+hex()};
const payload=()=>{const t=new Date(Date.now()-2000).toISOString(),d=hex();return{scope:'FIXTURE_ATTESTATION',serial:'TDBD234200545',candidate:'32d9f0174e288dcf7d01d454f1b5b31e846baf7e',evidenceId:randomUUID(),observedAt:t,registryObservedAt:t,rosterDigest:d,registryDigest:d,rosterComplete:true,group1:26,group2:86,other:0,slots:['PIN','VIS'].map(kind=>({slot:'QA-X904-'+kind,kind,identityRef:refs[kind],group:2,role:0,enabled:true,uniqueRoster:true,customerLinks:0,memberLinks:0,bookingLinks:0,grantLinks:0,custodyLinks:0,poolConflicts:0,pendingCommands:0})),ownerDesignation:true,visCustody:true}};
const envelope=p=>({payload:p,signatures:Object.fromEntries(roles.map(r=>[r,sign(null,message(r,p),pairs[r].privateKey).toString('base64url')]))});
const publish=args=>'SELECT sc_x904_qa.publish_evidence('+args.map(quote).join(',')+')';
const admit=(c,e,f,k,b='QA_BOOKING:'+randomUUID(),p='QA_PAYMENT:'+randomUUID(),g='QA_GRANT:'+randomUUID())=>'SELECT sc_x904_qa.admit_case('+[c,e,f,k,b,p,g].map(quote).join(',')+')';
const status=()=>JSON.parse(ok(auditor,'SELECT sc_x904_qa.aggregate_status()'));
let pass=0,fail=0;
function test(name,f){try{f();pass++;console.log('PASS '+name)}catch(e){fail++;console.log('FAIL '+name+' ('+e.name+')')}}
test('all four QA roles dormant at installation',()=>assert.equal(ok(admin,"SELECT count(*) FROM pg_roles WHERE rolname LIKE 'sc_qa_x904_%' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls"),'4'));
test('two tables RLS FORCE and private schema',()=>assert.equal(ok(admin,"SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='sc_x904_qa' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity"),'2'));
test('no grants to common app roles',()=>assert.equal(ok(admin,"SELECT (NOT has_schema_privilege('anon','sc_x904_qa','USAGE') AND NOT has_schema_privilege('authenticated','sc_x904_qa','USAGE') AND NOT has_schema_privilege('service_role','sc_x904_qa','USAGE'))"),'t'));
ok(admin,'ALTER ROLE sc_qa_x904_evidence LOGIN; ALTER ROLE sc_qa_x904_writer LOGIN; ALTER ROLE sc_qa_x904_auditor LOGIN');
test('empty namespace',()=>assert.deepEqual(status(),{evidenceCount:0,caseCount:0,openCount:0,physicalCommandsEnabled:false,physicalAcceptance:false,operationalBookingWrites:false}));
test('actor cannot direct insert',()=>reject(writer,'INSERT INTO sc_x904_qa.booking_case(case_id) VALUES('+quote(randomUUID())+')','permission denied'));
test('auditor cannot read raw evidence',()=>reject(auditor,'SELECT * FROM sc_x904_qa.evidence','permission denied'));
test('evidence cannot read booking rows',()=>reject(ingest,'SELECT * FROM sc_x904_qa.booking_case','permission denied'));
test('writer cannot publish',()=>reject(writer,publish(verifier.verifyEnvelope(envelope(payload()))),'permission denied'));
test('verifier cannot create cases',()=>reject(ingest,admit(randomUUID(),randomUUID(),'ADMIN_PIN','PIN'),'permission denied'));
test('no evidence blocks booking',()=>reject(writer,admit(randomUUID(),randomUUID(),'ADMIN_PIN','PIN'),'FRESH_CURRENT_EVIDENCE_REQUIRED'));
test('no duplicate trust roots',()=>assert.throws(()=>createQaAttestationVerifier({...opts,roots:{observer:roots.observer,registry:roots.observer,owner:roots.owner}})));
test('wrong scope',()=>{const p=payload();p.scope='DEV_ATTESTATION';assert.throws(()=>verifier.verifyEnvelope(envelope(p)),/WRONG_SCOPE/)});
test('bad signature',()=>{const e=envelope(payload());e.signatures.registry=e.signatures.owner;assert.throws(()=>verifier.verifyEnvelope(e),/SIGNATURE_INVALID/)});
test('tampered evidence',()=>{const e=envelope(payload());e.payload.group1++;assert.throws(()=>verifier.verifyEnvelope(e),/SIGNATURE_INVALID/)});
test('missing owner custody',()=>{const p=payload();p.visCustody=false;assert.throws(()=>verifier.verifyEnvelope(envelope(p)),/ROSTER_OR_CUSTODY/)});
test('collision denied',()=>{const p=payload();p.slots[1].poolConflicts=1;assert.throws(()=>verifier.verifyEnvelope(envelope(p)),/EXCLUSIVITY/)});
test('group1 denied',()=>{const p=payload();p.slots[0].group=1;assert.throws(()=>verifier.verifyEnvelope(envelope(p)),/EXCLUSIVITY/)});
test('stale attestation denied',()=>{const p=payload();p.observedAt=new Date(Date.now()-301000).toISOString();assert.throws(()=>verifier.verifyEnvelope(envelope(p)),/STALE/)});
const p=payload(),args=verifier.verifyEnvelope(envelope(p));
test('scope mismatch in database',()=>{const a=[...args];a[6]='DEV_ATTESTATION';reject(ingest,publish(a),'SOURCE_SCOPE_MISMATCH')});
test('signed synthetic pair accepted',()=>assert.equal(ok(ingest,publish(args)),p.evidenceId));
test('same evidence replay rejected',()=>reject(ingest,publish(args),'NONMONOTONIC_EVIDENCE'));
test('rebind rejected',()=>{const a=[...args];a[0]=randomUUID();a[1]=new Date(Date.now()-500).toISOString();a[3]=hex();a[4]='sha256:'+hex();reject(ingest,publish(a),'IDENTITY_REBIND_PROHIBITED')});
test('stale DB evidence rejected',()=>{const a=[...args];a[0]=randomUUID();a[1]=new Date(Date.now()-301000).toISOString();a[3]=hex();reject(ingest,publish(a),'STALE_EVIDENCE')});
test('flow mismatch',()=>reject(writer,admit(randomUUID(),p.evidenceId,'ADMIN_VIS','PIN'),'FLOW_KIND_MISMATCH'));
test('unknown evidence rejected',()=>reject(writer,admit(randomUUID(),randomUUID(),'ADMIN_PIN','PIN'),'FRESH_CURRENT_EVIDENCE_REQUIRED'));
let prev={};
for(const f of ['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS']){
 const k=f.endsWith('PIN')?'PIN':'VIS',c=randomUUID(),b='QA_BOOKING:'+randomUUID();
 test(f+' durable admission',()=>{assert.equal(ok(writer,admit(c,p.evidenceId,f,k,b)),c);assert.equal(ok(admin,'SELECT count(*) FROM sc_x904_qa.booking_case WHERE case_id='+quote(c)+' AND kind='+quote(k)+' AND identity_ref='+quote(refs[k])),'1');assert.equal(status().openCount,1)});
 test(f+' same slot concurrent reservation rejected',()=>reject(writer,admit(randomUUID(),p.evidenceId,f,k),'qa_one_open_case_per_identity'));
 test(f+' close marker (not physical ACK)',()=>{assert.equal(ok(writer,'SELECT sc_x904_qa.close_case('+quote(c)+')'),'t');assert.equal(ok(writer,'SELECT sc_x904_qa.close_case('+quote(c)+')'),'f')});
 test(f+' durable duplicate booking rejected',()=>reject(writer,admit(randomUUID(),p.evidenceId,f,k,b),'booking_case_booking_ref_key'));
 prev[k]=c;
}
test('ledger survives independent connection',()=>assert.deepEqual(status(),{evidenceCount:1,caseCount:6,openCount:0,physicalCommandsEnabled:false,physicalAcceptance:false,operationalBookingWrites:false}));
test('original operational fixture sentinel unchanged',()=>assert.equal(ok(admin,'SELECT count(*) FROM sport_center.qa_sentinel'),'1'));
console.log('QA_DURABLE_LEDGER_RESULT='+(fail?'FAIL':'PASS')+' pass='+pass+' fail='+fail+' physical_commands=0 active_booking_writes=0');
process.exitCode=fail?1:0;
