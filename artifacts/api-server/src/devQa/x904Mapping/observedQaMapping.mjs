// Read-only app seam: corroborated existing machine/registry metadata, not device authorization.
// No active database, credential, network transport, worker, payment or booking write.
// Evidence is supplied by an independently authorized host, NOT an HTTP request.
import { randomUUID } from 'node:crypto';
const SCOPE='DEV_QA_OBSERVED_READONLY';
const labels=['QA-X904-PIN','QA-X904-VIS'];
const flowKind=Object.freeze({ADMIN_PIN:'PIN',LAPANGAN_PIN:'PIN',MANDIRI_PIN:'PIN',ADMIN_VIS:'VIS',LAPANGAN_VIS:'VIS',MANDIRI_VIS:'VIS'});
const zero=['grants_history','member_mapping','membership_name','pending_commands','customer_accounts','booking_name_history','duplicate_uid_or_label','vis_reservation_history','operational_pool_conflicts'];
const deny=(code,status=409)=>({status,body:{code,physicalCommandsEnabled:false,physicalAcceptance:false,bookingWritesEnabled:false}});
const base={physicalCommandsEnabled:false,physicalAcceptance:false,bookingWritesEnabled:false};
const fresh=(time,now)=>Number.isFinite(time)&&time<=now&&now-time<=300000;
function gate(e,now){
 const {local,registry,owner}=e||{};
 if(!owner||owner.designatedBoth!==true||owner.dedicatedVisInCustody!==true)return 'OWNER_CUSTODY_REQUIRED';
 if(!local||!registry||registry.read_only!==true||registry.isolation!=='repeatable read'||registry.fail_on_filtered_rls!==true||registry.whole_roster_match!==true||local.unchanged!==true||local.deviceReadsInitiated!==0||local.deviceCommands!==0||registry.fresh!==true)return 'CORROBORATION_REQUIRED';
 if(!fresh(Date.parse(local.mtimeUtc),now)||!fresh(Date.parse(registry.observed_at),now))return 'SNAPSHOT_STALE';
 if(local.count<2||local.complete!==local.count||local.unique!==local.count||registry.n!==local.count||registry.user_count!==local.count||registry.complete_n!==local.count||registry.distinct_n!==local.count||local.group1+local.group2!==local.count||registry.g1!==local.group1||registry.g2!==local.group2)return 'ROSTER_INCOMPLETE';
 if(local.slots?.length!==2||registry.qa_slots?.length!==2)return 'PAIR_REQUIRED';
 for(const label of labels){
  const l=local.slots.filter(x=>x.slot===label);const r=registry.qa_slots.filter(x=>x.slot===label);
  if(l.length!==1||r.length!==1||l[0].matches!==1||l[0].group2!==1||r[0].snapshot_matches!==1||r[0].group2_role0_enabled!==true||r[0].lan_exact_current!==true||r[0].registry_exact!==1||r[0].registry_total!==1||!zero.every(k=>r[0][k]===0))return 'EXCLUSIVITY_OR_BASELINE_UNPROVEN';
 }
 return null;
}
// Only a trusted caller in an isolated process may supply evidence. The source
// cannot mount in the normal app, authorize a live booking or issue a device command.
// Opaque identity refs are ephemeral, never supplied to a command executor.
export function createObservedQaService({scope,workerMode,physicalMode,evidence}){
 if(scope!==SCOPE||workerMode!=='disabled'||physicalMode!=='disabled')throw new Error('ISOLATED_DEV_ONLY');
 const e=structuredClone(evidence);
 const refs=Object.fromEntries(labels.map(l=>[l,'QA_OBSERVED_ID:'+randomUUID()]));
 return Object.freeze({
  async status(){const code=gate(e,Date.now());return code?deny(code):{status:200,body:{code:'OBSERVED_QA_MAPPING_READY',count:2,scope:SCOPE,...base}};},
  async resolve(input){
   if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==3||!['flow','kind','caseRef'].every(k=>Object.hasOwn(input,k))||!Object.hasOwn(flowKind,input.flow)||flowKind[input.flow]!==input.kind||typeof input.caseRef!=='string'||!/^QA_MAPPING_CASE:[a-f0-9-]{36}$/.test(input.caseRef))return deny('INVALID_QA_MAPPING_CASE',400);
   const code=gate(e,Date.now());if(code)return deny(code);
   const slot='QA-X904-'+input.kind;return {status:200,body:{code:'OBSERVED_QA_MAPPING_RESOLVED',scope:SCOPE,slot,flow:input.flow,kind:input.kind,caseRef:input.caseRef,identityRef:refs[slot],...base}};
  }
 });
}
