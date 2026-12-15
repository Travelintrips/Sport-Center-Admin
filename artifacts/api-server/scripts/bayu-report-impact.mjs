// Read-only calculation for the two reviewed entries only.
// A balanced compensating journal is not proof of effective report parity.
const viewsRequired = Object.freeze({
  accounting_balance_sheet_v:'53e541e065647ed575ddcc9402f49c3a',
  accounting_profit_loss_v:'7cf80a6bf4b1480352112b287eb7de0b',
  accounting_trial_balance_v:'8959fe60c3ece70b90ab99b886ae7a83',
});
const accountSpec = [
  {accountId:49109,label:'PPN',validNet:-29730},
  {accountId:72354,label:'Pendapatan',validNet:-270270},
  {accountId:75590,label:'Clearing',validNet:300000},
];
const whole = x => /^(?:0|[1-9]\d*)(?:\.0+)?$/.test(String(x)) && Number.isSafeInteger(Number(x)) ? Number(x) : NaN;

export function buildBayuReportImpact(evidence) {
  const rows = Array.isArray(evidence?.lines) ? evidence.lines : [];
  const definitions = Array.isArray(evidence?.definitions) ? evidence.definitions : [];
  const knownViews = Object.entries(viewsRequired).every(([viewname,definitionHash]) =>
    definitions.filter(v => v.viewname===viewname).length===1 &&
    definitions.find(v=>v.viewname===viewname)?.definition_hash===definitionHash);
  // Compare account-specific values independently, never only grand totals.
  const exact = rows.length===6 && [33443,33462].every(entryId =>
    accountSpec.every(({accountId,validNet})=>{
      const selected=rows.filter(r=>r.entry_id===entryId&&r.account_id===accountId);
      const r=selected[0];
      return selected.length===1 && r.status==='posted' && r.is_reversed===false &&
        r.voided===false && whole(r.debit)===Math.max(validNet,0) &&
        whole(r.credit)===Math.max(-validNet,0);
    }));
  const accounts = exact ? accountSpec.map(({accountId,label,validNet})=>{
    const pair = rows.filter(r=>r.account_id===accountId);
    const valid=pair.find(r=>r.entry_id===33443);
    const duplicate=pair.find(r=>r.entry_id===33462);
    const net=r=>whole(r.debit)-whole(r.credit);
    const baseline=pair.reduce((n,r)=>n+net(r),0);
    const intended=baseline-net(duplicate);
    // Audited PROD views omit the original marked reversed/voided but keep
    // the separately posted offset. This is a hypothetical, not a write.
    const currentFilterAfterReversal=knownViews?net(valid)-net(duplicate):null;
    return {accountId,label,baselineNet:baseline,intendedNet:intended,
      currentFilterAfterReversalNet:currentFilterAfterReversal,
      difference:currentFilterAfterReversal===null?null:currentFilterAfterReversal-intended};
  }) : [];
  return {
    readOnly:true, scope:'ENTRIES_33443_33462_ONLY', actualRuntimeCertified:false,
    status:!exact?'SOURCE_DRIFT_OR_MISSING':!knownViews?'REPORT_DEFINITION_REVIEW_REQUIRED':'DOUBLE_OFFSET_RISK',
    sourceExact:exact, knownProductionViewDefinitions:knownViews, accounts,
    executable:false, reportParityRequired:true,
  };
}
