import test from 'node:test';import assert from 'node:assert/strict';
import {buildBayuCorrectionPreview as preview} from './bayu-correction-preview.mjs';
const source=()=>({membershipId:80,payments:[
{id:46,status:'confirmed',start:'2026-09-08',end:'2026-10-08'},
{id:51,status:'confirmed',start:'2026-10-09',end:'2026-11-09'},
{id:75,status:'confirmed',start:'2026-11-10',end:'2026-12-10'}],
journal:{id:1128,status:'posted',gross:300000,revenue:270270.27,vat:29729.73},reversalCount:0});
test('preview yields a reviewable plan, never an executable release',()=>{const p=preview(source());assert.equal(p.type,'PROPOSAL_ONLY');assert.equal(p.executable,false);assert.equal(p.corrections.length,2);assert.equal(p.prodWritesAllowed,false);assert.equal(p.x904ChangesAllowed,false);assert.equal(p.ownerManualBooking.receiptCreationAllowed,false)});
test('compensating journal is balanced',()=>{const p=preview(source());const debit=p.correctiveJournal.lines.filter(x=>x.direction==='debit').reduce((s,x)=>s+x.amount,0);const credit=p.correctiveJournal.lines.filter(x=>x.direction==='credit').reduce((s,x)=>s+x.amount,0);assert.equal(debit,credit)});
test('changed payment 51 status blocks',()=>{const s=source();s.payments[1].status='cancelled';assert.throws(()=>preview(s),/STATE_CHANGED/)});
test('changed period 75 blocks',()=>{const s=source();s.payments[2].start='2026-10-09';assert.throws(()=>preview(s),/PERIOD_STATE_CHANGED/)});
test('replayed reversal blocks',()=>{const s=source();s.reversalCount=1;assert.throws(()=>preview(s),/ALREADY_REVERSED/)});
test('journal drift blocks',()=>{const s=source();s.journal.vat=30000;assert.throws(()=>preview(s),/JOURNAL_CHANGED/)});

test('owner creates November booking manually; correction cannot allocate the receipt',()=>{const p=preview(source());assert.deepEqual(p.corrections.map(c=>c.kind),['VOID_DUPLICATE_ENTITLEMENT','REMAP_PERIOD_ONLY']);assert.equal(p.ownerManualBooking.autoCreateAllowed,false);assert.equal(p.ownerManualBooking.ready,false);assert.equal(p.ownerManualBooking.paymentDate,'2026-11-02');assert.equal(p.ownerManualBooking.periodStart,'2026-11-10');assert.equal(p.ownerManualBooking.periodEnd,'2026-12-10');});
test('changed valid September period blocks',()=>{const s=source();s.payments[0].end='2026-10-09';assert.throws(()=>preview(s),/PERIOD_STATE_CHANGED/)});
