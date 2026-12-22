// Disposable business-route adapter. It cannot authorize a production booking.
// Actual QA enrollment is only used as read-only slot-selection evidence.
// DB callbacks MUST target the named disposable database, never hosted DEV.
const {flows,scope:runtimeScope}=require('./qaConnectorRuntime.cjs');
const scope='DISPOSABLE_QA_RUNTIME_BUSINESS';
const casePattern=/^QA_RUNTIME_CASE:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const aliasPattern=/^QA_RUNTIME_ID:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const flags=Object.freeze({physicalCommandsEnabled:false,physicalAcceptance:false,operationalBookingWrites:false});
const deny=(code,status=409)=>({status,code,...flags});
function createBridge({scope:mode,target,workerMode,physicalMode,selector,guardDatabase,reserveCase,fixtureCheckout,finalizeCase}){
 if(mode!==scope||target!=='pin700_pipeline_isolated'||workerMode!=='disabled'||physicalMode!=='disabled'||!selector||typeof selector.resolve!=='function'||![guardDatabase,reserveCase,fixtureCheckout,finalizeCase].every(f=>typeof f==='function'))throw Error('DISPOSABLE_ONLY');
 return Object.freeze({async checkout(input){
  if(!exact(input,['flow','kind','caseRef'])||!Object.hasOwn(flows,input.flow)||flows[input.flow]!==input.kind||typeof input.caseRef!=='string'||!casePattern.test(input.caseRef))return deny('INVALID_QA_CASE',400);
  const x=structuredClone(input);
  try{
   if(await guardDatabase()!==true)return deny('DATABASE_GUARD');
   const r=await selector.resolve(x),m=r?.body;
   if(r?.status!==200||!m||m.code!=='DEV_QA_RUNTIME_MAPPING_RESOLVED'||m.scope!==runtimeScope||m.flow!==x.flow||m.kind!==x.kind||m.slot!=='QA-X904-'+x.kind||m.caseRef!==x.caseRef||!aliasPattern.test(m.identityRef)||m.physicalCommandsEnabled!==false||m.physicalAcceptance!==false||m.bookingWritesEnabled!==false||m.workerEnabled!==false||m.operationalPool!==false)return deny('MAPPING_REJECTED');
   const record=Object.freeze({...x,slot:m.slot,opaqueRef:m.identityRef});
   // Reserve durably BEFORE checkout. A failed/ambiguous checkout stays reserved;
   // never automatically repeat a potentially committed HTTP booking.
   if(await reserveCase(record)!==true)return deny('CASE_ALREADY_RESERVED');
   const id=await fixtureCheckout(Object.freeze({...x,slot:m.slot}));
   if(!Number.isSafeInteger(id)||id<=0)return deny('CHECKOUT_OUTCOME_UNKNOWN',503);
   if(await finalizeCase({...record,bookingId:id})!==true)return deny('CHECKOUT_OUTCOME_UNKNOWN',503);
   return {status:201,code:'DISPOSABLE_BOOKING_CORRELATED',bookingId:id,flow:x.flow,kind:x.kind,slot:m.slot,caseRef:x.caseRef,...flags};
  }catch{return deny('CHECKOUT_OUTCOME_UNKNOWN',503)}
 }});
}
module.exports={createBridge,scope};
