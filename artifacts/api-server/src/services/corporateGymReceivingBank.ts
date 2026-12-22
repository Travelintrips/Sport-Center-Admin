export function corporateReceivingBankMatches(configured:unknown, candidate:unknown):boolean {
 const valid=(v:unknown):number|null=>{
  if(typeof v!=="string"&&typeof v!=="number")return null;
  if(!/^[1-9]\d*$/.test(String(v)))return null;
  const id=Number(v);return Number.isSafeInteger(id)?id:null;
 };
 const expected=valid(configured);return expected!==null&&expected===valid(candidate);
}
