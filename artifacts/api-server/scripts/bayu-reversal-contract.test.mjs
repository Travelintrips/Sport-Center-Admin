import test from 'node:test';import assert from 'node:assert/strict';
import {calculateCompensatingEntries as f} from './bayu-reversal-contract.mjs';
const original=()=>({id:1128,status:'posted',debitAmount:300000,revenueAmount:270270.27,taxAmount:29729.73});
test('debit VAT and revenue, credit clearing without updating original',()=>{const r=f(original());assert.equal(r.lines.length,3);assert.equal(r.originalMustRemainUnchanged,true);assert.equal(r.writeEnabled,false)});
test('existing reversal is blocked',()=>assert.throws(()=>f(original(),1),/REVERSAL_ALREADY_EXISTS/));
test('misstated original is blocked',()=>{const a=original();a.taxAmount=30000;assert.throws(()=>f(a),/JOURNAL_SNAPSHOT_CHANGED/)});
test('wrong journal is blocked',()=>{const a=original();a.id=1553;assert.throws(()=>f(a),/WRONG_POSTED_JOURNAL/)});
