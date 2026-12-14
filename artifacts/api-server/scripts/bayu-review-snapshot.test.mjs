import test from 'node:test';import assert from 'node:assert/strict';
import {bayuEvidenceFingerprint as fingerprint} from './bayu-review-snapshot.mjs';
const fixture=()=>({membershipId:80,
 payment46:{id:46,status:'confirmed',start:'2026-09-08',end:'2026-10-08',settlement:'settled'},
 payment51:{id:51,status:'confirmed',start:'2026-10-09',end:'2026-11-09',settlement:'unsettled'},
 payment75:{id:75,status:'confirmed',start:'2026-11-10',end:'2026-12-10',settlement:'settled'},
 originalJournal:{id:1128,status:'posted',gross:'300000',revenue:'270270.27',tax:'29729.73'},
 reversalCount:0,octoberClaimCount:1,
 novemberCandidate:{id:16,status:'unmatched',providerRef:'630648744192',amount:'300000'},
 pendingCount:0});
test('stable fingerprint independent of extraneous values',()=>{const a=fixture(),b=fixture();b.dangerousIgnoredKey='ignored';assert.match(fingerprint(a),/^[a-f0-9]{64}$/);assert.equal(fingerprint(a),fingerprint(b))});
test('reversal immediately invalidates the reviewed snapshot',()=>{const a=fixture(),b=fixture();b.reversalCount=1;assert.notEqual(fingerprint(a),fingerprint(b))});
test('changing October period invalidates approval',()=>{const a=fixture(),b=fixture();b.payment75.start='2026-10-09';assert.notEqual(fingerprint(a),fingerprint(b))});
test('claiming November payment invalidates approval',()=>{const a=fixture(),b=fixture();b.novemberCandidate.status='matched';assert.notEqual(fingerprint(a),fingerprint(b))});
test('wrong membership never hashes into a valid approval',()=>{const x=fixture();x.membershipId=81;assert.throws(()=>fingerprint(x),/SCOPE_MISMATCH/)});
test('missing mandatory financial evidence fails closed',()=>{const x=fixture();delete x.originalJournal;assert.throws(()=>fingerprint(x),/EVIDENCE_MISSING/)});
test('additional paid membership blocks prior reviewed snapshot',()=>{const a=fixture(),b=fixture();b.pendingCount=1;assert.notEqual(fingerprint(a),fingerprint(b))});
