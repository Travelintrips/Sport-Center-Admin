// Isolated DEV QA application seam. No imports of normal app/router, DB singleton,
// payment providers, worker, device SDK, network clients or operational VIS pool.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
export const SCOPE = 'DEV_QA_ISOLATED_FIXTURE';
const kinds = Object.freeze({ADMIN_PIN:'PIN',LAPANGAN_PIN:'PIN',MANDIRI_PIN:'PIN',ADMIN_VIS:'VIS',LAPANGAN_VIS:'VIS',MANDIRI_VIS:'VIS'});
const casePattern = /^QA_FIXTURE_BOOKING:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const identityPattern = /^QA_FIXTURE_ID:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const blocked=(code,status=409)=>({status,body:{code,physicalCommandsEnabled:false,physicalAcceptance:false}});
const resolved=(x)=>({status:200,body:{code:'FIXTURE_MAPPING_RESOLVED',scope:SCOPE,flow:x.flow,kind:x.kind,slot:x.slot,caseRef:x.caseRef,identityRef:x.identityRef,physicalCommandsEnabled:false,physicalAcceptance:false}});
const dbCodes = ['WAITING_MANUAL_SYNC','SNAPSHOT_STALE','FLOW_KIND_CASE_MISMATCH','QA_SCOPE_REQUIRED'];
// Query only the separate mapping schema's restricted SECURITY DEFINER functions.
// Caller supplies an isolated selector connection; do not use the app DB singleton.
export function createMappingSelector(query) {
 if(typeof query!=='function') throw new Error('ISOLATED_SELECTOR_REQUIRED');
 async function call(sql,args){
   const r=await query(sql,args);
   if(!r||!Array.isArray(r.rows)||r.rows.length!==1)throw new Error('INVALID_SELECTOR_RESPONSE');
   return r.rows[0].value;
 }
 return Object.freeze({
   status:()=>call('SELECT qa_mapping_fixture.status() AS value',[]),
   resolve:(flow,kind,caseRef)=>call('SELECT qa_mapping_fixture.resolve($1,$2,$3,$4) AS value',[SCOPE,flow,kind,caseRef])
 });
}
// Service boundary used by isolated booking intake. Only synthetic case refs are
// accepted; actual identity binding and normal booking creation remain disabled.
export function createQaMappingService({scope,selector,workerMode,physicalMode}) {
 if(scope!==SCOPE||workerMode!=='disabled'||physicalMode!=='disabled'||!selector||typeof selector.status!=='function'||typeof selector.resolve!=='function')throw new Error('ISOLATED_DEV_ONLY');
 return Object.freeze({
   async status(){
     try{
       const s=await selector.status();
       if(!exact(s,['waiting','fixtureReady','physicalCommandsEnabled'])||!Number.isInteger(s.waiting)||!Number.isInteger(s.fixtureReady)||s.waiting<0||s.fixtureReady<0||s.waiting+s.fixtureReady!==2||s.physicalCommandsEnabled!==false)return blocked('INVALID_SELECTOR_RESPONSE',503);
       return {status:200,body:{code:s.waiting?'WAITING_MANUAL_SYNC':'FIXTURE_READY',waiting:s.waiting,fixtureReady:s.fixtureReady,liveMapping:'WAITING_MANUAL_SYNC',physicalCommandsEnabled:false,physicalAcceptance:false}};
     }catch{return blocked('SELECTOR_UNAVAILABLE',503)}
   },
   async resolve(input){
     if(!exact(input,['flow','kind','caseRef'])||typeof input.flow!=='string'||!Object.hasOwn(kinds,input.flow)||input.kind!==kinds[input.flow]||typeof input.caseRef!=='string'||!casePattern.test(input.caseRef))return blocked('FLOW_KIND_CASE_MISMATCH',400);
     try{
       const v=await selector.resolve(input.flow,input.kind,input.caseRef);
       if(!exact(v,['scope','flow','kind','slot','identityRef','caseRef','physicalCommandsEnabled','operationalPool'])||v.scope!==SCOPE||v.flow!==input.flow||v.kind!==input.kind||v.caseRef!==input.caseRef||v.slot!=='QA-X904-'+input.kind||typeof v.identityRef!=='string'||!identityPattern.test(v.identityRef)||v.physicalCommandsEnabled!==false||v.operationalPool!==false)return blocked('INVALID_SELECTOR_RESPONSE',503);
       return resolved(v);
     }catch(e){const code=dbCodes.find(c=>e?.message===c);return code?blocked(code):blocked('SELECTOR_UNAVAILABLE',503)}
   }
 });
}
// An isolated loopback HTTP application for testing the application/service boundary.
// It has no start-on-import behavior, no normal booking/data endpoints, and no
// binding command, checkout, payment, reserve, activation, or device endpoint.
export function createQaMappingApp({service,token}){
 if(!service||typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw new Error('EPHEMERAL_AUTH_REQUIRED');
 const expected=Buffer.from('Bearer '+token);
 const write=(res,result)=>{res.writeHead(result.status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(result.body));};
 const server=createServer(async(req,res)=>{
   try{
     if(req.socket.remoteAddress!=='127.0.0.1'&&req.socket.remoteAddress!=='::1')return write(res,blocked('LOOPBACK_ONLY',403));
     const auth=Buffer.from(req.headers.authorization||'');
     if(auth.length!==expected.length||!timingSafeEqual(auth,expected))return write(res,blocked('UNAUTHORIZED',401));
     if(req.method==='GET'&&req.url==='/api/dev-qa/x904/status')return write(res,await service.status());
     if(req.method!=='POST'||req.url!=='/api/dev-qa/x904/resolve')return write(res,blocked('NOT_FOUND',404));
     if(req.headers['content-type']!=='application/json')return write(res,blocked('JSON_REQUIRED',415));
     let bytes=0,parts=[];
     for await(const chunk of req){bytes+=chunk.length;if(bytes>2048){write(res,blocked('BODY_TOO_LARGE',413));return;}parts.push(chunk);}
     let input;try{input=JSON.parse(Buffer.concat(parts).toString('utf8'))}catch{return write(res,blocked('INVALID_JSON',400))}
     return write(res,await service.resolve(input));
   }catch{if(!res.headersSent)write(res,blocked('APPLICATION_UNAVAILABLE',503));else res.end()}
 });
 return Object.freeze({listen:()=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port))}),close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))});
}
