import test from 'node:test';import assert from 'node:assert/strict';
import {accountingDraftFixture} from './bayu-accounting-draft.fixture.mjs';
import {bayuEvidenceFingerprint as fingerprint} from './bayu-review-snapshot.mjs';
const periodFixture=()=>({
 months:['2026-09','2026-10','2026-11','2026-12'].map(period=>({period,financial_period_closed:0,public_locked:0,financial_closing_closed:0,sc_locked:0,bank_closing_candidates:0})),
 sourceEntries:[33443,33462].map(id=>({id,date:'2026-09-08',company_id:1,branch_id:null,division_id:null,source_module:null})),
 scSource:{id:1128,date:'2026-09-08',company_id:1,status:'posted'},
});
const fixture=()=>({membershipId:80,periodEvidence:periodFixture(),accountingDraftEvidence:accountingDraftFixture(),
 reportEvidence:{lines:[{line_id:1,entry_id:33443,account_id:49109,debit:"0",credit:"29730",status:"posted",is_reversed:false,voided:false}],definitions:[{viewname:"accounting_trial_balance_v",definition_hash:"qa-hash"}]},
 currentMembership:{id:80,start:'2026-12-11',end:'2027-01-11',status:'active'},
 historyRows:[{id:138,period_start:'2026-12-11',period_end:'2027-01-11',status:'confirmed',payment_date:'2026-12-15',canonical_payment_id:926,canonical_booking_id:1890},
 {id:75,period_start:'2026-11-10',period_end:'2026-12-10',payment_date:null,booking_date:'2026-10-05',settlement_status:'settled'}],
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
  publicPaymentActual:{id:205515,paymentNumber:'SCPAY-SC-540',postingStatus:'posted',accountingPaymentId:11628,amount:'300000'},
  accountingPaymentActual:{id:11628,status:'posted',entryId:33462,journalId:8194,amount:'300000',voidEntryId:null},
  duplicateEntryActual:{id:33462,status:'posted',journalId:8194,sourceId:540,debit:'300000',credit:'300000',isVoided:false,isReversed:false},
  validEntryActual:{id:33443,status:'posted',journalId:8194,sourceId:530,debit:'300000',credit:'300000',isVoided:false,isReversed:false},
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

test('two distinct invalid posted public amounts have distinct v9 fingerprints',()=>{
 const a=fixture(),b=fixture();
 a.publicPosting.publicPaymentCount=0;b.publicPosting.publicPaymentCount=0;
 a.publicPosting.publicPaymentActual.amount='300001';
 b.publicPosting.publicPaymentActual.amount='300002';
 assert.notEqual(fingerprint(a),fingerprint(b));
});
test('different invalid public status strings change v9 fingerprint despite same failed count',()=>{
 const a=fixture(),b=fixture();
 a.publicPosting.duplicateEntryCount=0;b.publicPosting.duplicateEntryCount=0;
 a.publicPosting.duplicateEntryActual.status='voided';
 b.publicPosting.duplicateEntryActual.status='pending';
 assert.notEqual(fingerprint(a),fingerprint(b));
});
test('valid companion entry actual reversal flag changes v9 review hash',()=>{
 const a=fixture(),b=fixture();b.publicPosting.validEntryActual.isReversed=true;
 assert.notEqual(fingerprint(a),fingerprint(b));
});

test('latest valid renewal and current member period are bound to v9',()=>{
 const a=fixture(),b=fixture();b.historyRows[0].period_end='2027-01-12';assert.notEqual(fingerprint(a),fingerprint(b));
 const c=fixture();c.currentMembership.status='expired';assert.notEqual(fingerprint(a),fingerprint(c));
});
test('legacy NULL date and actual October booking date are bound to v9',()=>{
 const a=fixture(),b=fixture();b.historyRows[1].payment_date='2026-10-05';assert.notEqual(fingerprint(a),fingerprint(b));
 const c=fixture();c.historyRows[1].booking_date='2026-10-09';assert.notEqual(fingerprint(a),fingerprint(c));
});

test('actual report definition and valid-payment line are bound to the review digest',()=>{
 const a=fixture(),b=fixture();b.reportEvidence.definitions[0].definition_hash='changed';assert.notEqual(fingerprint(a),fingerprint(b));
 const c=fixture();c.reportEvidence.lines[0].credit='29729';assert.notEqual(fingerprint(a),fingerprint(c));
});

test('period closure and actual original journal date changes invalidate review digest',()=>{
 const a=fixture(),b=fixture();b.periodEvidence.months[0].financial_closing_closed=1;assert.notEqual(fingerprint(a),fingerprint(b));
 const c=fixture();c.periodEvidence.sourceEntries[1].date='2026-10-08';assert.notEqual(fingerprint(a),fingerprint(c));
});

test('missing nullable grouping field is distinct from genuine SQL NULL',()=>{const a=fixture(),b=fixture();delete b.periodEvidence.sourceEntries[1].source_module;assert.notEqual(fingerprint(a),fingerprint(b));});

test('tax report status, exact source line identity and rounding drift change digest',()=>{
 const a=fixture(),b=fixture();b.accountingDraftEvidence.publicTax[1].is_reported=true;assert.notEqual(fingerprint(a),fingerprint(b));
 const c=fixture();c.accountingDraftEvidence.internalLines[2].amount='29730.00';assert.notEqual(fingerprint(a),fingerprint(c));
 const d=fixture();d.accountingDraftEvidence.publicLines[0].line_id=999;assert.notEqual(fingerprint(a),fingerprint(d));
});
