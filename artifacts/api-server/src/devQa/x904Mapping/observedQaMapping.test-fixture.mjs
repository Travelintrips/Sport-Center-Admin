// Synthetic negative tests, not live identity or booking execution.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createObservedQaService} from './observedQaMapping.mjs';
const now=new Date().toISOString();
const slots=['QA-X904-PIN','QA-X904-VIS'];
const clean=()=>({local:{mtimeUtc:now,unchanged:true,deviceReadsInitiated:0,deviceCommands:0,count:2,complete:2,unique:2,group1:0,group2:2,slots:slots.map(slot=>({slot,matches:1,group2:1}))},registry:{observed_at:now,read_only:true,isolation:'repeatable read',fail_on_filtered_rls:true,whole_roster_match:true,fresh:true,n:2,user_count:2,complete_n:2,distinct_n:2,g1:0,g2:2,qa_slots:slots.map(slot=>({slot,snapshot_matches:1,group2_role0_enabled:true,lan_exact_current:true,registry_exact:1,registry_total:1,grants_history:0,member_mapping:0,membership_name:0,pending_commands:0,customer_accounts:0,booking_name_history:0,duplicate_uid_or_label:0,vis_reservation_history:0,operational_pool_conflicts:0}))},owner:{designatedBoth:true,dedicatedVisInCustody:true}});
const opts={scope:'DEV_QA_OBSERVED_READONLY',workerMode:'disabled',physicalMode:'disabled'};
const input={flow:'ADMIN_PIN',kind:'PIN',caseRef:'QA_MAPPING_CASE:'+randomUUID()};
let pass=0;
async function test(name,fn){await fn();pass++;console.log('PASS '+name)}
await test('reject PROD scope',()=>assert.throws(()=>createObservedQaService({...opts,scope:'PROD',evidence:clean()})));
await test('reject worker enabled',()=>assert.throws(()=>createObservedQaService({...opts,workerMode:'enabled',evidence:clean()})));
await test('reject physical mode',()=>assert.throws(()=>createObservedQaService({...opts,physicalMode:'enabled',evidence:clean()})));
for(const [label,mutate,expected] of [
 ['missing custody',e=>e.owner.dedicatedVisInCustody=false,'OWNER_CUSTODY_REQUIRED'],
 ['no independent roster match',e=>e.registry.whole_roster_match=false,'CORROBORATION_REQUIRED'],
 ['non-read-only registry',e=>e.registry.read_only=false,'CORROBORATION_REQUIRED'],
 ['stale local',e=>e.local.mtimeUtc=new Date(Date.now()-301000).toISOString(),'SNAPSHOT_STALE'],
 ['future registry',e=>e.registry.observed_at=new Date(Date.now()+60000).toISOString(),'SNAPSHOT_STALE'],
 ['partial roster',e=>e.registry.complete_n=1,'ROSTER_INCOMPLETE'],
 ['group mismatch',e=>e.local.slots[0].group2=0,'EXCLUSIVITY_OR_BASELINE_UNPROVEN'],
 ['customer conflict',e=>e.registry.qa_slots[0].customer_accounts=1,'EXCLUSIVITY_OR_BASELINE_UNPROVEN'],
 ['operational VIS collision',e=>e.registry.qa_slots[1].operational_pool_conflicts=1,'EXCLUSIVITY_OR_BASELINE_UNPROVEN'],
 ['pending command',e=>e.registry.qa_slots[0].pending_commands=1,'EXCLUSIVITY_OR_BASELINE_UNPROVEN'],
 ['nonunique registry',e=>e.registry.qa_slots[0].registry_total=2,'EXCLUSIVITY_OR_BASELINE_UNPROVEN']
])await test(label,async()=>{const e=clean();mutate(e);const s=createObservedQaService({...opts,evidence:e});const r=await s.resolve(input);assert.equal(r.status,409);assert.equal(r.body.code,expected);assert.equal(r.body.physicalCommandsEnabled,false)});
await test('caller cannot supply identity/approval',async()=>{const s=createObservedQaService({...opts,evidence:clean()});assert.equal((await s.resolve({...input,identityRef:'fake'})).status,400)});
await test('flow kind cross-over rejected',async()=>{const s=createObservedQaService({...opts,evidence:clean()});assert.equal((await s.resolve({...input,kind:'VIS'})).status,400)});
await test('mapping only, no device authority',async()=>{const s=createObservedQaService({...opts,evidence:clean()});const r=await s.resolve(input);assert.equal(r.status,200);assert.equal(r.body.bookingWritesEnabled,false);assert.equal(r.body.physicalCommandsEnabled,false);assert.equal(r.body.physicalAcceptance,false)});
console.log('OBSERVED_MAPPING_GUARDS=PASS '+pass+'/'+pass);
