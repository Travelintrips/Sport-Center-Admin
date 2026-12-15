// Only the dedicated DEV login is accepted; never reuse the ordinary booking
// or existing release-approval credentials. No connection can target PROD.
function normalizeCaseDevDsn(raw:string,login:"sc_bayu_otp_login_dev"|"sc_bayu_review_login_dev"):string {
  const denied=()=>new Error("BAYU_DELEGATION_DATABASE_SCOPE_DENIED");
  if(!raw||/[\u0000-\u001f\u007f]/.test(raw))throw denied();
  let uri:URL,user:string,password:string;
  try{uri=new URL(raw);user=decodeURIComponent(uri.username);password=decodeURIComponent(uri.password)}
  catch{throw denied()}
  const ref="xssrfshdrtdfupgqwfdw";
  const host="aws-1-ap-southeast-2.pooler.supabase.com";
  if(!["postgres:","postgresql:"].includes(uri.protocol)||uri.pathname!=="/postgres"||uri.port!=="5432"||
    !password||/[\u0000-\u001f\u007f]/.test(password)||uri.hash)throw denied();
  const params=[...uri.searchParams.entries()];
  if(params.length>1||(params.length===1&&(params[0][0]!=="sslmode"||params[0][1]!=="require")))throw denied();
  const direct=uri.hostname==="db."+ref+".supabase.co"&&user===login;
  const pooled=uri.hostname===host&&user===login+"."+ref;
  if(!direct&&!pooled)throw denied();
  uri.hostname=host;uri.username=login+"."+ref;uri.search="";
  return uri.toString();
}

export const normalizeBayuDelegationDevDsn=(raw:string)=>normalizeCaseDevDsn(raw,"sc_bayu_otp_login_dev");
export const normalizeBayuReviewDevDsn=(raw:string)=>normalizeCaseDevDsn(raw,"sc_bayu_review_login_dev");
