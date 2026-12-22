// Separate bounded hosted QA service; never a normal customer booking endpoint.
// Real registry identity is resolved only via read-only connector runtime: the
// ledger stores ephemeral aliases and synthetic receipts, not real PIN/UID/card.
const {createServer}=require('node:http'),{timingSafeEqual}=require('node:crypto');
const {flows,scope:runtimeScope}=require('./qaConnectorRuntime.cjs');
const scope='HOSTED_QA_LOCAL_ONLY';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const flags=Object.freeze({physicalCommandsEnabled:false,physicalAcceptance:false,operationalBookingWrites:false,realMoney:false,workerEnabled:false});
const deny=(code,status=409)=>({status,body:{code,...flags}});
const exact=(o,ks)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k));
function createService({scope:mode,target,workerMode,physicalMode,selector,proof,openSession}){
 if(mode!==scope||target!=='x904_qa_hosted'||workerMode!=='disabled'||physicalMode!=='disabled'||!selector||typeof selector.resolve!=='function'||!hex(proof?.pairDigest)||!hex(proof?.proofDigest)||typeof openSession!=='function')throw Error('HOSTED_QA_ONLY');
 const stamp=Object.freeze({...proof});
 async function transact(write,fn){
  let s,started=false,committing=false,committed=false;
  try{
   s=await openSession();await s.query(write?'BEGIN':'BEGIN READ ONLY');started=true;
   await s.query("SET LOCAL statement_timeout='5s'");await s.query("SET LOCAL lock_timeout='1s'");
   const r=(await s.query("SELECT current_database() AS db,session_user AS session,current_user AS actor,host(inet_server_addr()) AS addr,inet_server_port() AS port,current_setting('transaction_read_only') AS ro,to_regnamespace('sport_center') IS NULL AS isolated")).rows;
   if(r.length!==1||r[0].db!=='x904_qa_hosted'||r[0].session!=='sc_hosted_qa_actor'||r[0].actor!==r[0].session||r[0].addr!=='127.0.0.1'||r[0].port!==55446||r[0].ro!==(write?'off':'on')||r[0].isolated!==true)throw Error('DB_GUARD');
   const value=await fn(s);
   committing=true;await s.query('COMMIT');committed=true;return value;
  }catch(e){if(started&&!committed)try{await s.query('ROLLBACK')}catch{};throw Error(committing&&!committed?'COMMIT_UNKNOWN_READBACK_REQUIRED':'QA_DB_REJECTED')}
  finally{if(s)try{await s.release()}catch{}}
 }
 return Object.freeze({
  async checkout(input){
   if(!exact(input,['flow','kind','caseRef'])||!Object.hasOwn(flows,input.flow)||flows[input.flow]!==input.kind||typeof input.caseRef!=='string'||!input.caseRef.startsWith('QA_RUNTIME_CASE:')||!uuid.test(input.caseRef.slice(16)))return deny('INVALID_CASE',400);
   const x=structuredClone(input);
   try{
    const m=(await selector.resolve(x));const v=m?.body;
    if(m?.status!==200||v?.scope!==runtimeScope||v.code!=='DEV_QA_RUNTIME_MAPPING_RESOLVED'||v.flow!==x.flow||v.kind!==x.kind||v.caseRef!==x.caseRef||v.slot!=='QA-X904-'+x.kind||typeof v.identityRef!=='string'||!v.identityRef.startsWith('QA_RUNTIME_ID:')||!uuid.test(v.identityRef.slice(14))||v.workerEnabled!==false||v.physicalCommandsEnabled!==false||v.physicalAcceptance!==false||v.bookingWritesEnabled!==false||v.operationalPool!==false)return deny('MAPPING_REJECTED');
    const id=x.caseRef.slice(16);
    const mapped=await transact(true,async(s)=>{const r=await s.query("SELECT sc_x904_hosted_qa.record_case($1::uuid,$2::text,$3::text,$4::uuid,$5::text,$6::text) AS id",[id,x.flow,x.kind,v.identityRef.slice(14),stamp.pairDigest,stamp.proofDigest]);if(r.rows.length!==1||r.rows[0].id!==id)throw Error('RECORD_MISMATCH');return id});
    return {status:201,body:{code:'HOSTED_QA_SYNTHETIC_BOOKING_RECORDED',flow:x.flow,kind:x.kind,caseRef:x.caseRef,bookingRef:'QA_BOOKING:'+mapped,paymentRef:'QA_PAYMENT:'+mapped,grantRef:'QA_GRANT:'+mapped,paymentStatus:'QA_SYNTHETIC_CONFIRMED',grantStatus:'QA_PENDING_NO_ACCESS',...flags}};
   }catch(e){return deny(e.message==='COMMIT_UNKNOWN_READBACK_REQUIRED'?e.message:'QA_CHECKOUT_REJECTED',409)}
  },
  async status(){try{const v=await transact(false,async(s)=>{const r=await s.query('SELECT sc_x904_hosted_qa.status() AS value');if(r.rows.length!==1)throw Error('STATUS');return r.rows[0].value});if(!exact(v,['bookings','payments','grantMarkers','flows','physicalCommands','realMoney'])||!['bookings','payments','grantMarkers'].every(k=>Number.isSafeInteger(v[k])&&v[k]>=0&&v[k]<=6)||v.bookings!==v.payments||v.bookings!==v.grantMarkers||!Array.isArray(v.flows)||v.flows.length!==v.bookings||new Set(v.flows).size!==v.flows.length||!v.flows.every(f=>Object.hasOwn(flows,f))||v.physicalCommands!==0||v.realMoney!==false)throw Error('STATUS');return {status:200,body:{code:'HOSTED_QA_STATUS',...v,...flags}}}catch{return deny('QA_STATUS_REJECTED',503)}}
 });
}
function createApp({service,token}){
 if(!service||typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw Error('EPHEMERAL_AUTH_REQUIRED');
 const exp=Buffer.from('Bearer '+token);
 const write=(res,r)=>{res.writeHead(r.status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(r.body))};
 const server=createServer(async(req,res)=>{try{
  if(req.socket.remoteAddress!=='127.0.0.1')return write(res,deny('LOOPBACK_ONLY',403));
  const h=Buffer.from(req.headers.authorization||'');if(h.length!==exp.length||!timingSafeEqual(h,exp))return write(res,deny('UNAUTHORIZED',401));
  if(req.method==='GET'&&req.url==='/api/dev-qa/hosted/status')return write(res,await service.status());
  if(req.method!=='POST'||req.url!=='/api/dev-qa/hosted/checkout')return write(res,deny('NOT_FOUND',404));
  if(req.headers['content-type']!=='application/json')return write(res,deny('JSON_REQUIRED',415));
  let n=0,parts=[];for await(const x of req){n+=x.length;if(n>1024)return write(res,deny('BODY_TOO_LARGE',413));parts.push(x)}
  let body;try{body=JSON.parse(Buffer.concat(parts).toString('utf8'))}catch{return write(res,deny('INVALID_JSON',400))}
  return write(res,await service.checkout(body));
 }catch{if(!res.headersSent)write(res,deny('QA_SERVICE_UNAVAILABLE',503));else res.end()}});
 return Object.freeze({listen:()=>new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',()=>ok(server.address().port))}),close:()=>new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()))});
}
module.exports={createService,createApp,scope};
