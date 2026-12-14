// A non-executing journal reversal planner; deliberately has no I/O.
export function calculateCompensatingEntries(original, previousReversals=0) {
  if (original?.id!==1128 || original.status!=='posted') throw Error('WRONG_POSTED_JOURNAL');
  if (previousReversals!==0) throw Error('REVERSAL_ALREADY_EXISTS');
  if (Number(original.debitAmount)!==300000 || Number(original.revenueAmount)!==270270.27 || Number(original.taxAmount)!==29729.73) throw Error('JOURNAL_SNAPSHOT_CHANGED');
  const lines=[
    {accountCode:'4-1017-CST',direction:'debit',amount:270270.27},
    {accountCode:'2-1020-CST',direction:'debit',amount:29729.73},
    {accountCode:'1-1024-CST',direction:'credit',amount:300000}
  ];
  const debits=lines.filter(x=>x.direction==='debit').reduce((n,x)=>n+x.amount,0);
  const credits=lines.filter(x=>x.direction==='credit').reduce((n,x)=>n+x.amount,0);
  if(Math.round((debits-credits)*100)!==0) throw Error('IMBALANCED_REVERSAL');
  return {originalJournalId:1128,lines,originalMustRemainUnchanged:true,writeEnabled:false};
}
