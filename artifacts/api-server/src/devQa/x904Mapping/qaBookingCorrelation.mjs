// Isolated booking test seam. Never imports normal routes, active DB or device transport.
// The observed mapping is a read-only identity correlation, NOT live booking permission.
export function createQaBookingCorrelation({scope,selector,fixtureCheckout,fixtureRecord,workerMode,physicalMode}){
 if(scope!=='DISPOSABLE_QA_BOOKING_FIXTURE'||workerMode!=='disabled'||physicalMode!=='disabled'||!selector||typeof fixtureCheckout!=='function'||typeof fixtureRecord!=='function')throw new Error('DISPOSABLE_QA_BOOKING_ONLY');
 const consumed=new Set();
 return Object.freeze({
 async checkout(input){
 const r=await selector.resolve(input);
 if(r.status!==200||r.body.code!=='OBSERVED_QA_MAPPING_RESOLVED'||r.body.scope!=='DEV_QA_OBSERVED_READONLY'||r.body.physicalCommandsEnabled!==false||r.body.bookingWritesEnabled!==false||r.body.physicalAcceptance!==false)return {status:409,code:'QA_MAPPING_BLOCKED'};
 const m=r.body;
 if(m.flow!==input.flow||m.kind!==input.kind||m.caseRef!==input.caseRef||m.slot!=='QA-X904-'+input.kind||!/^QA_OBSERVED_ID:[a-f0-9-]{36}$/.test(m.identityRef))return {status:409,code:'QA_CORRELATION_MISMATCH'};
 if(consumed.has(m.caseRef))return {status:409,code:'QA_CASE_ALREADY_USED'};
 consumed.add(m.caseRef);
 // These callbacks are supplied only by the disposable acceptance harness;
 // real identity values are never passed to booking route or command queue.
 const id=await fixtureCheckout({flow:m.flow,kind:m.kind,slot:m.slot,caseRef:m.caseRef});
 if(!Number.isSafeInteger(id)||id<=0)throw new Error('FIXTURE_BOOKING_ID_INVALID');
 await fixtureRecord({bookingId:id,flow:m.flow,kind:m.kind,slot:m.slot,caseRef:m.caseRef,identityRef:m.identityRef});
 return {status:201,bookingId:id,slot:m.slot,caseRef:m.caseRef,physicalCommandsEnabled:false,physicalAcceptance:false};
 }
 });
}
