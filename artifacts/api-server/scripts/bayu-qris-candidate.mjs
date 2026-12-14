// Matching assistance only. Provider and issuer references differ; this never authorizes posting.
export function findUniqueQrisCandidate(issuer,merchantRows){
  const matches=merchantRows.filter(x=>x.merchant==='TRAVELIN BANDARA SOETTA' && x.amount===issuer.amount && Math.abs(Date.parse(x.at)-Date.parse(issuer.at))<=30000);
  if(matches.length!==1)return {status:matches.length?'AMBIGUOUS':'NOT_FOUND',candidates:matches.map(x=>x.id),autoConfirm:false};
  const row=matches[0];
  if(row.matchStatus!=='unmatched')return {status:'ALREADY_CLAIMED',candidates:[row.id],autoConfirm:false};
  return {status:'CANDIDATE_REQUIRES_ACQUIRER_CONFIRMATION',candidates:[row.id],secondsApart:Math.abs(Date.parse(row.at)-Date.parse(issuer.at))/1000,autoConfirm:false};
}
