import {createHash} from 'node:crypto';
import {canonicalBayuAccountingDraftEvidence} from './bayu-accounting-draft.mjs';
import {canonicalBayuPeriodEvidence} from './bayu-period-evidence.mjs';
// Canonical, non-PII financial evidence digest for independent reviewer/Owner gating.
// Only stable, explicitly named fields enter the digest. Untrusted extra keys ignored.
export function bayuEvidenceFingerprint(rows) {
  const required=['membershipId','payment46','payment51','payment75','originalJournal','originalJournalCount','reversalCount','octoberClaimCount','octoberBankClaim','merchantSource','novemberCandidate','pendingCount','publicPosting','currentMembership','historyRows','reportEvidence','periodEvidence','accountingDraftEvidence'];
  for (const key of required) if (!(key in rows)) throw new Error('BAYU_EVIDENCE_MISSING_'+key);
  const integer=(x,name)=>{if(!Number.isSafeInteger(Number(x)) || Number(x)<0) throw new Error('BAYU_BAD_'+name);return Number(x)};
  const payment=(x,id)=>({
    id:integer(x?.id,'paymentId'),status:String(x?.status??''),
    start:String(x?.start??''),end:String(x?.end??''),
    settlement:String(x?.settlement??''),
    canonicalPaymentId:integer(x?.canonicalPaymentId,'canonicalPaymentId'),
    canonicalBookingId:integer(x?.canonicalBookingId,'canonicalBookingId'),
    sourceBookingId:integer(x?.sourceBookingId,'sourceBookingId'),
    proofRef:String(x?.proofRef??'')
  });
  if(typeof rows.originalJournal?.isReversal !== 'boolean') throw Error('BAYU_INVALID_REVERSAL_FLAG');
  const actualRow=(row,keys)=>{
    const result={};
    for(const key of keys)result[key]=row?.[key]??null;
    return result;
  };
  const canonical={
    case:'SC-BAYU-80-20261214-v9',
    membershipId:integer(rows.membershipId,'membershipId'),
    currentMembership:actualRow(rows.currentMembership,['id','start','end','status']),
    // Include all current payment rows, not only the correction targets. A
    // later valid renewal or an actual booking-date drift invalidates review.
    historyRows:rows.historyRows.map(row=>actualRow(row,[
      'id','period_start','period_end','status','payment_date','payment_proof_url',
      'canonical_payment_id','canonical_booking_id','source_booking_id',
      'settlement_status','canonical_status','paid_at','booking_date'
    ])).sort((a,b)=>Number(a.id)-Number(b.id)||Number(a.canonical_payment_id)-Number(b.canonical_payment_id)),
    periodEvidence:canonicalBayuPeriodEvidence(rows.periodEvidence),
    accountingDraftEvidence:canonicalBayuAccountingDraftEvidence(rows.accountingDraftEvidence),
    reportEvidence:{
      lines:rows.reportEvidence.lines.map(row=>actualRow(row,['line_id','entry_id','account_id','debit','credit','status','is_reversed','voided']))
        .sort((a,b)=>Number(a.entry_id)-Number(b.entry_id)||Number(a.line_id)-Number(b.line_id)),
      definitions:rows.reportEvidence.definitions.map(row=>actualRow(row,['viewname','definition_hash']))
        .sort((a,b)=>String(a.viewname).localeCompare(String(b.viewname))),
    },
    payments:[payment(rows.payment46,46),payment(rows.payment51,51),payment(rows.payment75,75)],
    journal:{id:integer(rows.originalJournal?.id,'journalId'),status:String(rows.originalJournal?.status??''),
      gross:String(rows.originalJournal?.gross??''),revenue:String(rows.originalJournal?.revenue??''),tax:String(rows.originalJournal?.tax??''),
      bookingId:integer(rows.originalJournal?.bookingId,'journalBookingId'),
      paymentId:integer(rows.originalJournal?.paymentId,'journalPaymentId'),
      isReversal:rows.originalJournal?.isReversal===true},
    originalJournalCount:integer(rows.originalJournalCount,'journalCount'),
    reversalCount:integer(rows.reversalCount,'reversalCount'),
    octoberClaimCount:integer(rows.octoberClaimCount,'octoberClaimCount'),
    octoberBankClaim:{id:integer(rows.octoberBankClaim?.id,'octoberBankClaimId'),
      amount:String(rows.octoberBankClaim?.amount??''),
      matchedOrderId:integer(rows.octoberBankClaim?.matchedOrderId,'octoberBankOrderId')},
    merchantSource:String(rows.merchantSource??''),
    novemberCandidate:{id:integer(rows.novemberCandidate?.id,'candidateId'),status:String(rows.novemberCandidate?.status??''),
      providerRef:String(rows.novemberCandidate?.providerRef??''),amount:String(rows.novemberCandidate?.amount??''),
      issuerRrn:String(rows.novemberCandidate?.issuerRrn??''),
      acquirer:String(rows.novemberCandidate?.acquirer??'')},
    pendingCount:integer(rows.pendingCount,'pendingCount'),
    publicPosting:{
      publicPaymentCount:integer(rows.publicPosting?.publicPaymentCount,'publicPaymentCount'),
      accountingPaymentCount:integer(rows.publicPosting?.accountingPaymentCount,'accountingPaymentCount'),
      duplicateEntryCount:integer(rows.publicPosting?.duplicateEntryCount,'duplicateEntryCount'),
      validEntryCount:integer(rows.publicPosting?.validEntryCount,'validEntryCount'),
      duplicateLineCount:integer(rows.publicPosting?.duplicateLineCount,'duplicateLineCount'),
      debit:String(rows.publicPosting?.debit??''),credit:String(rows.publicPosting?.credit??''),
      revenue:String(rows.publicPosting?.revenue??''),tax:String(rows.publicPosting?.tax??''),
      clearing:String(rows.publicPosting?.clearing??''),
      accountingPaymentId:11628,duplicateEntryId:33462,validEntryId:33443,sharedJournalId:8194,
      publicPaymentActual:actualRow(rows.publicPosting?.publicPaymentActual,
        ['id','paymentNumber','postingStatus','accountingPaymentId','amount']),
      accountingPaymentActual:actualRow(rows.publicPosting?.accountingPaymentActual,
        ['id','status','entryId','journalId','amount','voidEntryId']),
      duplicateEntryActual:actualRow(rows.publicPosting?.duplicateEntryActual,
        ['id','status','journalId','sourceId','debit','credit','isVoided','isReversed']),
      validEntryActual:actualRow(rows.publicPosting?.validEntryActual,
        ['id','status','journalId','sourceId','debit','credit','isVoided','isReversed']),
    },
  };
  for(const [index,p] of canonical.payments.entries()) if(p.id!==[46,51,75][index])throw Error('BAYU_UNEXPECTED_PAYMENT_ID');
  if(!['PROD_CANONICAL','DEV_SANDBOX','UNAVAILABLE'].includes(canonical.merchantSource))
    throw Error('BAYU_MERCHANT_SOURCE_INVALID');
  if(canonical.membershipId!==80 || canonical.journal.id!==1128 || canonical.novemberCandidate.id!==16)
    throw Error('BAYU_EVIDENCE_SCOPE_MISMATCH');
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
