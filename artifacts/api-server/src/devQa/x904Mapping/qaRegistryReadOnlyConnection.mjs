// Direct existing role only; no role grant/reset, no external secret output.
// A trusted one-shot host supplies the existing URL from protected storage.
// No database connection happens at module import. No worker, device, or app imports.
const project='nzdweipzckfszczzqtuw', host='db.'+project+'.supabase.co', role='supabase_read_only_user';
const required=['gym_x904_access_snapshots','gym_x904_lan_users','x904_verified_nonmember_identities','gym_x904_member_mapping','gym_memberships','sport_memberships','sport_center_memberships','sport_customers','sport_bookings','x904_nonmember_daily_access','gym_vis_card_reservations','x904_user_commands'];
const fail=x=>{throw Error(x)};
const PREFLIGHT=`WITH req AS (SELECT unnest($1::text[]) AS tbl) SELECT session_user::text AS session_role,current_user::text AS effective_role,current_database() AS db,current_setting('transaction_read_only') AS readonly,(SELECT count(*) FROM req WHERE has_table_privilege(current_user,'sport_center.'||tbl,'SELECT'))::int AS readable,(SELECT count(*) FROM req WHERE has_table_privilege(current_user,'sport_center.'||tbl,'INSERT,UPDATE,DELETE,TRUNCATE'))::int AS writable,has_schema_privilege(current_user,'sport_center','CREATE') AS schema_create,has_schema_privilege(current_user,'sport_center','USAGE') AS schema_usage,(SELECT NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication FROM pg_roles WHERE rolname=current_user) AS restricted`;
export function createReadOnlyRegistryConnector({existingUrl,Client}){
 let u;try{u=new URL(existingUrl)}catch{fail('REGISTRY_URL_INVALID')}
 if(typeof Client!=='function'||!['postgresql:','postgres:'].includes(u.protocol)||u.hostname!==host||u.port&&u.port!=='5432'||u.pathname!=='/postgres'||decodeURIComponent(u.username)!==role||!u.password||u.hash||[...u.searchParams].some(([k,v])=>k!=='sslmode'||v!=='verify-full')||u.searchParams.getAll('sslmode').length>1)fail('REGISTRY_TARGET_OR_ROLE_NOT_PINNED');
 const password=decodeURIComponent(u.password);
 return async function open({projectRef,readOnly}){
  if(projectRef!==project||readOnly!==true)fail('REGISTRY_SCOPE_DENIED');
  const c=new Client({host,port:5432,database:'postgres',user:role,password,ssl:{rejectUnauthorized:true,servername:host},connectionTimeoutMillis:3000,application_name:'sc_x904_qa_readonly_signer',statement_timeout:10000,query_timeout:12000});
  let started=false,connected=false;
  try{
   await c.connect();connected=true;
   await c.query('BEGIN READ ONLY');started=true;
   await c.query("SET LOCAL statement_timeout='5s'");
   const r=await c.query(PREFLIGHT,[required]);
   const a=r?.rows?.length===1?r.rows[0]:null;
   if(!a||a.session_role!==role||a.effective_role!==role||a.db!=='postgres'||a.readonly!=='on'||a.readable!==required.length||a.writable!==0||a.schema_create!==false||a.schema_usage!==true||a.restricted!==true)fail('REGISTRY_ROLE_PREFLIGHT_DENIED');
   await c.query('ROLLBACK');started=false;
   return Object.freeze({projectRef:project,tlsTargetVerified:true,existingReadOnlyCredentialVerified:true,query:(q,p)=>c.query(q,p),release:()=>c.end()});
  }catch(e){if(started)try{await c.query('ROLLBACK')}catch{};if(connected)try{await c.end()}catch{};if(e instanceof Error&&e.message==='REGISTRY_ROLE_PREFLIGHT_DENIED')throw e;fail('REGISTRY_CONNECTION_BLOCKED')}
 };
}
