import test from 'node:test';import assert from 'node:assert/strict';
import {bayuEvidenceFingerprint as fingerprint} from './bayu-review-snapshot.mjs';
const fixture=()=>({membershipId:80,
 payment46:{id:46,status:'confirmed',start:'2026-09-08',end:'2026-10-08',settlement:'settled',canonicalPaymentId:530,canonicalBookingId:758,sourceBookingId:758,proofRef:'proof-46'},
 payment51:{id:51,status:'confirmed',start:'2026-10-09',end:'2026-11-09',settlement:'unsettled',canonicalPaymentId:540,canonicalBookingId:791,sourceBookingId:791,proofRef:'proof-51'},
 payment75:{id:75,status:'confirmed',start:'2026-11-10',end:'2026-12-10',settlement:'settled',canonicalPaymentId:731,canonicalBookingId:1347,sourceBookingId:1347,proofRef:'proof-75'},
 originalJournal:{id:1128,status:'posted',gross:'300000',revenue:'270270.27',tax:'29729.73',bookingId:791,paymentId:540,isReversal:false},
 originalJournalCount:1,reversalCount:0,octoberClaimCount:1,
 octoberBankClaim:{id:688,amount:'300000',matchedOrderId:1347},merchantSource:'PROD_CANONICAL',
 novemberCandidate:{id:16,status:'unmatched',providerRef:'630648744192',amount:'300000',issuerRrn:'',acquirer:'MANDIRI'},
 pendingCount:0,
 publicPosting:{
  publicPaymentCount:1,accountingPaymentCount:1,duplicateEntryCount:1,validEntryCount:1,
  duplicateLineCount:3,debit:'300000',credit:'300000',revenue:'270270',tax:'29730',clearing:'300000',
 }});
test('stable fingerprint independent of extraneous values',()=>{const a=fixture(),b=fixture();b.dangerousIgnoredKey='ignored';assert.match(fingerprint(a),/^[a-f0-9]{64}$/);assert.equal(fingerprint(a),fingerprint(b))});
test('reversal immediately invalidates the reviewed snapshot',()=>{const a=fixture(),b=fixture();b.reversalCount=1;assert.notEqual(fingerprint(a),fingerprint(b))});
test('changing October period invalidates approval',()=>{const a=fixture(),b=fixture();b.payment75.start='2026-10-09';assert.notEqual(fingerprint(a),fingerprint(b))});
test('claiming November payment invalidates approval',()=>{const a=fixture(),b=fixture();b.novemberCandidate.status='matched';assert.notEqual(fingerprint(a),fingerprint(b))});
test('wrong membership never hashes into a valid approval',()=>{const x=fixture();x.membershipId=81;assert.throws(()=>fingerprint(x),/SCOPE_MISMATCH/)});
test('missing mandatory financial evidence fails closed',()=>{const x=fixture();delete x.originalJournal;assert.throws(()=>fingerprint(x),/EVIDENCE_MISSING/)});
test('additional paid membership blocks prior reviewed snapshot',()=>{const a=fixture(),b=fixture();b.pendingCount=1;assert.notEqual(fingerprint(a),fingerprint(b))});

test('journal source booking ID change invalidates review hash',()=>{const a=fixture(),b=fixture();b.originalJournal.bookingId=999;assert.notEqual(fingerprint(a),fingerprint(b))});
test('journal source payment ID change invalidates review hash',()=>{const a=fixture(),b=fixture();b.originalJournal.paymentId=999;assert.notEqual(fingerprint(a),fingerprint(b))});
test('journal reversal flag change invalidates review hash',()=>{const a=fixture(),b=fixture();b.originalJournal.isReversal=true;assert.notEqual(fingerprint(a),fingerprint(b))});
test('journal exact-match count change invalidates review hash',()=>{const a=fixture(),b=fixture();b.originalJournalCount=0;assert.notEqual(fingerprint(a),fingerprint(b))});
test('merchant source changes between PROD and DEV invalidate review hash',()=>{const a=fixture(),b=fixture();b.merchantSource='DEV_SANDBOX';assert.notEqual(fingerprint(a),fingerprint(b))});
test('unrecognized merchant source fails closed',()=>{const b=fixture();b.merchantSource='ANON';assert.throws(()=>fingerprint(b),/MERCHANT_SOURCE_INVALID/)});
test('October bank claim ID change invalidates review hash',()=>{const a=fixture(),b=fixture();b.octoberBankClaim.id=816;assert.notEqual(fingerprint(a),fingerprint(b))});
test('November issuer RRN change invalidates review hash',()=>{const a=fixture(),b=fixture();b.novemberCandidate.issuerRrn='611021030026';assert.notEqual(fingerprint(a),fingerprint(b))});
test('canonical payment ID change invalidates review hash',()=>{const a=fixture(),b=fixture();b.payment51.canonicalPaymentId=777;assert.notEqual(fingerprint(a),fingerprint(b))});
test('proof object change invalidates review hash',()=>{const a=fixture(),b=fixture();b.payment51.proofRef='different-proof';assert.notEqual(fingerprint(a),fingerprint(b))});

test('missing reversal classification fails closed',()=>{const x=fixture();delete x.originalJournal.isReversal;assert.throws(()=>fingerprint(x),/INVALID_REVERSAL_FLAG/)});

test('posted BizPortal entry-level tax drift invalidates fingerprint',()=>{const a=fixture(),b=fixture();b.publicPosting.tax='29729.73';assert.notEqual(fingerprint(a),fingerprint(b))});
test('posted valid #46 shared journal change invalidates fingerprint',()=>{const a=fixture(),b=fixture();b.publicPosting.validEntryCount=0;assert.notEqual(fingerprint(a),fingerprint(b))});
test('posted duplicate entry count change invalidates fingerprint',()=>{const a=fixture(),b=fixture();b.publicPosting.duplicateEntryCount=0;assert.notEqual(fingerprint(a),fingerprint(b))});
