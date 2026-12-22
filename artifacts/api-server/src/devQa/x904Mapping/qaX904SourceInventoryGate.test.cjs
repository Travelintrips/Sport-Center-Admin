const a=require('node:assert/strict'),{classify,validateInventory,registered,child,witness}=require('./qaX904SourceInventoryGate.cjs');let passed=0;
const r=validateInventory();a.equal(r.unregisteredHold,56);a.equal(r.operationalEnforcement,false);passed++;
for(const [k,v] of registered){a.equal(classify(k,v.sha),v.route==='group-executor'?'HOLD_STANDALONE_GROUP':'SOURCE_CANDIDATE_ONLY');a.equal(classify(k,'0'.repeat(64)),'HOLD_SOURCE_DRIFT');passed++}
for(const [k,v] of child){a.equal(classify(k,v.sha,v.route),'SOURCE_CHILD_CANDIDATE_ONLY');a.equal(classify(k,v.sha),'HOLD_CHILD_BYPASS_OR_DRIFT');a.equal(classify(k,'0'.repeat(64),v.route),'HOLD_CHILD_BYPASS_OR_DRIFT');passed++}
for(const v of witness.candidates.filter(x=>!x.registered&&!x.approvedChild)){a.equal(classify(v.pathDigest,v.sha),'HOLD_UNREGISTERED_SOURCE');passed++}
const drift=structuredClone(witness);drift.candidates.find(x=>x.approvedChild).sha='0'.repeat(64);a.throws(()=>validateInventory(drift),/CHILD_DRIFT/);passed++;
const dup=structuredClone(witness);dup.candidates.push(dup.candidates[0]);dup.count++;a.throws(()=>validateInventory(dup),/DUPLICATE/);passed++;
a.equal(classify('a'.repeat(64),'b'.repeat(64)),'HOLD_UNREGISTERED_SOURCE');passed++;
console.log(JSON.stringify({result:'SOURCE_INVENTORY_POLICY_PASS',passed,unregisteredHold:56,actualDispatch:false,physicalExclusivity:false}));
