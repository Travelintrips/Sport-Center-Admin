// One-shot loopback runtime smoke; input from trusted host, not an external endpoint.
// Never writes DB or invokes a normal booking handler. No identity references logged.
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createQaMappingApp} from './x904QaMappingApp.mjs';
import runtime from './qaConnectorRuntime.cjs';
const {createRuntime,scope,flows}=runtime;
const args=JSON.parse(readFileSync(0,'utf8'));
const svc=createRuntime({...args,scope,workerMode:'disabled',physicalMode:'disabled'});
const token=randomBytes(32).toString('hex'),app=createQaMappingApp({service:svc,token});
let port;
try{
 port=await app.listen();
 const url='http://127.0.0.1:'+port+'/api/dev-qa/x904';
 const headers={authorization:'Bearer '+token,'content-type':'application/json'};
 const noauth=await fetch(url+'/status');assert.equal(noauth.status,401);
 const s=await fetch(url+'/status',{headers});assert.equal(s.status,200);assert.equal((await s.json()).code,'DEV_QA_RUNTIME_READY');
 const refs=new Map();let first;
 const output=[];
 for(const [flow,kind] of Object.entries(flows)){
  const input={flow,kind,caseRef:'QA_RUNTIME_CASE:'+randomUUID()};first??=input;
  const r=await fetch(url+'/resolve',{method:'POST',headers,body:JSON.stringify(input)}),b=await r.json();
  assert.equal(r.status,200);assert.equal(b.code,'DEV_QA_RUNTIME_MAPPING_RESOLVED');assert.equal(b.slot,'QA-X904-'+kind);assert.equal(b.caseRef,input.caseRef);
  assert.equal(b.physicalAcceptance,false);assert.equal(b.physicalCommandsEnabled,false);assert.equal(b.bookingWritesEnabled,false);assert.equal(b.workerEnabled,false);assert.equal(b.operationalPool,false);
  if(refs.has(kind))assert.equal(refs.get(kind),b.identityRef);refs.set(kind,b.identityRef);
  output.push({flow,kind,http:r.status,mapping:'PASS'});
 }
 assert.notEqual(refs.get('PIN'),refs.get('VIS'));
 const dup=await fetch(url+'/resolve',{method:'POST',headers,body:JSON.stringify(first)});assert.equal(dup.status,409);
 const bad=await fetch(url+'/resolve',{method:'POST',headers,body:JSON.stringify({...first,kind:'VIS'})});assert.equal(bad.status,400);
 const write=await fetch(url+'/booking',{method:'POST',headers,body:'{}'});assert.equal(write.status,404);
 console.log(JSON.stringify({result:'PASS',routes:output,auth:'PASS',replay:'PASS',invalidKind:'PASS',bookingMutationRouteAbsent:true,workerEnabled:false,deviceCommands:0,bookingWrites:0}));
}finally{if(port)await app.close()}
