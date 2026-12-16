import test from 'node:test';import assert from 'node:assert/strict';import {findUniqueQrisCandidate as f} from './bayu-qris-candidate.mjs';
const issuer={at:'2026-11-02T00:35:11Z',amount:300000};const merchant={id:16,at:'2026-11-02T00:35:22Z',amount:300000,merchant:'TRAVELIN BANDARA SOETTA',matchStatus:'unmatched'};
test('11-second candidate remains subject to acquirer verification',()=>{const r=f(issuer,[merchant]);assert.equal(r.secondsApart,11);assert.equal(r.candidates[0],16);assert.equal(r.autoConfirm,false)});
test('multiple plausible transactions fail closed',()=>assert.equal(f(issuer,[merchant,{...merchant,id:99}]).status,'AMBIGUOUS'));
test('another claimed transaction cannot be reused',()=>assert.equal(f(issuer,[{...merchant,matchStatus:'matched'}]).status,'ALREADY_CLAIMED'));
test('wrong amount fails closed',()=>assert.equal(f({...issuer,amount:299999},[merchant]).status,'NOT_FOUND'));
test('out-of-window merchant fails closed',()=>assert.equal(f(issuer,[{...merchant,at:'2026-11-02T00:45:22Z'}]).status,'NOT_FOUND'));
