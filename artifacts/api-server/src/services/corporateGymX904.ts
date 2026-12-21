import {db} from "@workspace/db";
import {sql} from "drizzle-orm";
import {createHash} from "node:crypto";
import type {IssueTx} from "./corporateGymInvoiceIssuance";
import {businessConflict} from "./corporateGymInvoiceIssuance";
import {resolveCorporateCreditEligibility} from "./corporateGymCreditPolicy";
import {addDays} from "./corporateGymDraftPolicy";
import {isX904AutoSuspendExempt} from "./x904NonmemberAccessPolicy";
const SERIAL="TDBD234200545";
type Row=Record<string,unknown>;
const positive=(v:unknown)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<=0)businessConflict("ID corporate tidak valid");return n;};
const exact=async(tx:IssueTx,q:Parameters<IssueTx["execute"]>[0],error:string)=>{const r=await tx.execute(q);if(r.rows.length!==1)businessConflict(error);return r.rows[0]!;};
/** Do not open a physical claim path until the existing VMSC claim-time
 * gate independently rechecks corporate authorization, including expiry.
 * The existing isolated test DB is the sole command producer for this phase. */
export function corporateX904QueueEnabled(){
 return process.env.NODE_ENV==="test" && process.env.APP_ENV==="development" &&
   process.env.GYM_CORPORATE_X904_COMMANDS_ENABLED==="true" &&
   process.env.CORPORATE_GYM_ISOLATED_PG==="postgresql://postgres:isolated@127.0.0.1:55473/corporate_gym_isolated" &&
   process.env.SUPABASE_DATABASE_URL_DEV==="postgresql://sc_booking_dev_writer:isolated@127.0.0.1:55473/corporate_gym_isolated" &&
   !process.env.SUPABASE_DATABASE_URL;
}
async function today(tx:IssueTx){return String((await exact(tx,sql`SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day`,"Tanggal WIB tidak tersedia")).day);}
const safeName=(x:unknown)=>typeof x==="string"&&/^[A-Za-z0-9 ._-]{1,24}$/.test(x);
const norm=(x:unknown)=>String(x??"").trim().replace(/\s+/g," ").toUpperCase();
export type Identity={membershipId:number|null;enrollmentId?:number;pin:string;uid:number;name:string;group:number;enabled:boolean;snapshotAt:string};
async function verifiedIdentity(tx:IssueTx,membershipId:number,employeeName:unknown):Promise<Identity>{
 const row=await exact(tx,sql`SELECT m.name,mp.user_pin,u.device_uid,u.display_name,u.device_role
 FROM sport_center.sport_memberships m JOIN sport_center.gym_x904_member_mapping mp ON mp.membership_id=m.id AND mp.status='verified'
 JOIN sport_center.gym_x904_lan_users u ON u.device_serial=mp.device_serial AND u.user_pin=mp.user_pin
 WHERE m.id=${membershipId} AND mp.device_serial=${SERIAL}`,"Mapping membership X904 belum unik dan terverifikasi");
 const pin=String(row.user_pin),uid=positive(row.device_uid),name=String(row.display_name);
 if(!/^[0-9]{1,8}$/.test(pin)||Number(pin)<=0||uid>=65535||!safeName(name)||norm(name)!==norm(row.name)||
   norm(name)!==norm(employeeName)||Number(row.device_role)!==0||isX904AutoSuspendExempt(pin,0)||
   ["78","90","13","17","11","15","700"].includes(pin))businessConflict("Identitas corporate harus user biasa yang cocok, bukan VIS/admin/exempt");
 const ownership=await exact(tx,sql`SELECT count(*)::int n FROM sport_center.gym_x904_member_mapping
 WHERE device_serial=${SERIAL} AND user_pin=${pin} AND status='verified'`,"Mapping PIN belum valid");
 if(Number(ownership.n)!==1)businessConflict("PIN tidak unik pada mapping membership");
 // Never take over an ordinary member with an unpaid/pending or current paid
 // regular period; no fake payments will be created for corporate.
 const day=await today(tx);
 const regular=await tx.execute(sql`SELECT 1 FROM sport_center.sport_membership_payments WHERE membership_id=${membershipId}
  AND (status IN('pending_payment','waiting_confirmation') OR (status='confirmed' AND period_end::text>=${day})) LIMIT 1`);
 if(regular.rows.length)businessConflict("Membership reguler masih memiliki hak atau tagihan; review diperlukan");
 return {membershipId,pin,uid,name,...await accessSnapshot(tx,pin,name)};
}
async function accessSnapshot(tx:IssueTx,pin:string,name:string){
 const snapshot=await exact(tx,sql`SELECT observed_at::text,user_count,users,EXTRACT(EPOCH FROM (now()-observed_at))::text AS age
 FROM sport_center.gym_x904_access_snapshots WHERE device_serial=${SERIAL} ORDER BY snapshot_id DESC LIMIT 1`,"Snapshot akses X904 tidak tersedia");
 const age=Number(snapshot.age),users=Array.isArray(snapshot.users)?snapshot.users:[],matches=users.filter((u:any)=>String(u.pin)===pin);
 if(!Number.isFinite(age)||age<0||age>300||users.length!==Number(snapshot.user_count)||matches.length!==1)businessConflict("Snapshot akses X904 tidak lengkap atau kedaluwarsa");
 const user=matches[0] as any;
 if(user.name!==name||Number(user.role)!==0||![1,2].includes(Number(user.group))||typeof user.enabled!=="boolean")businessConflict("Identitas/group pada snapshot berbeda");
 return {group:Number(user.group),enabled:user.enabled,snapshotAt:String(snapshot.observed_at)};
}
async function insertAssignment(tx:IssueTx,rosterId:number,i:Identity,actor:number){
 await tx.execute(sql`INSERT INTO sport_center.corporate_gym_device_assignments(roster_id,membership_id,device_serial,user_pin,device_uid,device_name,registered_by,new_enrollment_id)
 VALUES(${rosterId},${i.membershipId},${SERIAL},${i.pin},${i.uid},${i.name},${actor},${i.enrollmentId??null})`);
}

async function noExistingMemberOrVisitor(tx:IssueTx,pin:string){
 const conflicts=await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_member_mapping WHERE device_serial=${SERIAL} AND user_pin=${pin}
 UNION ALL SELECT 1 FROM sport_center.x904_verified_nonmember_identities WHERE device_serial=${SERIAL} AND user_pin=${pin} AND verification_state='verified' AND revoked_at IS NULL`);
 if(conflicts.rows.length)businessConflict("PIN sudah dimiliki member reguler atau identitas nonmember");
}
/** Existing CREATE_USER contract, only on the exact disposable QA database. */
export async function queueCorporateNewEnrollment(tx:IssueTx,contractId:number,target:{rosterId:number|null;replacementId:number|null},pin:string,actor:number){
 if(!corporateX904QueueEnabled())businessConflict("Enrollment command corporate hanya untuk pengujian terisolasi");
 if(!/^[1-9][0-9]{2}$/.test(pin)||pin==="700")businessConflict("PIN 3 digit unik diperlukan");
 if((target.rosterId===null)===(target.replacementId===null))businessConflict("Target enrollment tidak valid");
 const existing=await tx.execute(sql`SELECT id,command_id,user_pin FROM sport_center.corporate_gym_new_enrollments WHERE contract_id=${contractId}
 AND (roster_id=${target.rosterId} OR replacement_id=${target.replacementId})`);
 if(existing.rows.length){if(existing.rows[0]?.user_pin!==pin)businessConflict("PIN enrollment sudah terkunci");return {enrollmentId:existing.rows[0]?.id,commandId:existing.rows[0]?.command_id,registered:false,reused:true};}
 const row=target.rosterId!==null?await exact(tx,sql`SELECT r.employee_name AS name FROM sport_center.corporate_gym_roster_drafts r
 JOIN sport_center.corporate_gym_credit_approvals a ON a.contract_id=r.contract_id
 WHERE r.contract_id=${contractId} AND r.id=${target.rosterId} AND r.replaced_at IS NULL AND r.membership_id IS NULL`,"Roster belum disetujui atau sudah memiliki membership"):
 await exact(tx,sql`SELECT r.new_employee_name AS name FROM sport_center.corporate_gym_replacement_requests r
 WHERE r.contract_id=${contractId} AND r.id=${target.replacementId} AND r.new_membership_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_replacement_completions c WHERE c.replacement_id=r.id)`,"Calon pengganti tidak valid");
 const name=String(row.name);
 if(!safeName(name)||name.length<2||isX904AutoSuspendExempt(pin,0))businessConflict("Nama perangkat harus cocok dengan roster dan 2–24 karakter aman");
 // Same lock, inventory and collision rules as /memberships/admin-x904-create-user.
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('X904_GYM_NEW_USER_3_DIGIT'))`);
 const snapshot=await exact(tx,sql`SELECT last_snapshot_id,user_count FROM sport_center.gym_x904_lan_state WHERE device_serial=${SERIAL}
 AND last_complete_at<=now() AND last_complete_at>=now()-interval '15 minutes'`,"Inventaris mesin belum segar");
 if(!snapshot.last_snapshot_id)businessConflict("Snapshot belum lengkap");
 const count=await exact(tx,sql`SELECT count(*)::int n FROM sport_center.gym_x904_lan_users WHERE device_serial=${SERIAL}
 AND last_seen_snapshot=${snapshot.last_snapshot_id}`,"Inventaris gagal dibaca");
 if(Number(count.n)<1||Number(count.n)!==Number(snapshot.user_count))businessConflict("Snapshot roster tidak lengkap");
 const occupied=await tx.execute(sql`SELECT 1 FROM sport_center.gym_x904_lan_users WHERE device_serial=${SERIAL} AND user_pin=${pin}
 UNION ALL SELECT 1 FROM sport_center.x904_user_commands WHERE device_serial=${SERIAL} AND user_pin=${pin} AND command_type='CREATE_USER'
 UNION ALL SELECT 1 FROM sport_center.corporate_gym_new_enrollments WHERE device_serial=${SERIAL} AND user_pin=${pin}
 UNION ALL SELECT 1 FROM sport_center.corporate_gym_device_assignments WHERE device_serial=${SERIAL} AND user_pin=${pin}`);
 if(occupied.rows.length)businessConflict("PIN sudah digunakan atau dipesan");
 await noExistingMemberOrVisitor(tx,pin);
 const outstanding=await tx.execute(sql`SELECT 1 FROM sport_center.x904_user_commands WHERE device_serial=${SERIAL} AND state IN('queued','claimed') LIMIT 1`);
 if(outstanding.rows.length)businessConflict("Perintah X904 lain masih menunggu ACK");
 const key="cg-create-"+createHash("sha256").update(JSON.stringify([contractId,target,pin,name])).digest("hex").slice(0,48);
 const q=await exact(tx,sql`INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
 VALUES(${SERIAL},'CREATE_USER',${pin},${JSON.stringify({name,source:"gym_admin_new_member",corporateContractId:contractId,corporateRosterId:target.rosterId,corporateReplacementId:target.replacementId})}::jsonb,${actor},${key})
 RETURNING command_id`,"Antrean CREATE_USER gagal");
 const commandId=String(q.command_id);
 const e=await exact(tx,sql`INSERT INTO sport_center.corporate_gym_new_enrollments(contract_id,roster_id,replacement_id,device_serial,user_pin,expected_name,command_id,requested_by)
 VALUES(${contractId},${target.rosterId},${target.replacementId},${SERIAL},${pin},${name},${commandId}::uuid,${actor}) RETURNING id`,"Enrollment gagal disimpan");
 return {enrollmentId:positive(e.id),commandId,registered:false,status:"awaiting_create_ack",reused:false};
}
async function verifiedNewEnrollment(tx:IssueTx,enrollmentId:number,employeeName:unknown,denyFirst:boolean):Promise<Identity>{
 const e=await exact(tx,sql`SELECT e.*,q.state,q.result,q.completed_at,q.command_type,q.payload,q.user_pin AS command_pin
 FROM sport_center.corporate_gym_new_enrollments e JOIN sport_center.x904_user_commands q ON q.command_id=e.command_id WHERE e.id=${enrollmentId}`,"Enrollment belum tersedia");
 const name=String(e.expected_name),pin=String(e.user_pin),r=e.result as Record<string,unknown>|null,payload=e.payload as Record<string,unknown>|null;
 if(name!==employeeName||e.command_pin!==pin||e.command_type!=="CREATE_USER"||payload?.source!=="gym_admin_new_member"||payload?.name!==name||
   Number(payload?.corporateContractId)!==Number(e.contract_id)||payload?.corporateRosterId!==e.roster_id||payload?.corporateReplacementId!==e.replacement_id||
   e.state!=="completed"||r?.readBackConfirmed!==true||Number(r.beforeCount)<1||Number(r.afterCount)!==Number(r.beforeCount)+1||!e.completed_at)
   businessConflict("ACK CREATE_USER deny-first belum terverifikasi");
 const uid=positive(r?.deviceUid);
 if(uid>=65535)businessConflict("UID enrollment tidak valid");
 const dev=await exact(tx,sql`SELECT device_uid,display_name,device_role FROM sport_center.gym_x904_lan_users WHERE device_serial=${SERIAL} AND user_pin=${pin}`,"User baru belum ada pada inventaris");
 if(Number(dev.device_uid)!==uid||dev.display_name!==name||Number(dev.device_role)!==0)businessConflict("UID, nama atau role enrollment tidak cocok");
 await noExistingMemberOrVisitor(tx,pin);
 const a=await accessSnapshot(tx,pin,name);
 if(Date.parse(a.snapshotAt)<=Date.parse(String(e.completed_at))||(denyFirst&&(a.group!==2||a.enabled!==false)))
   businessConflict("Snapshot baru setelah ACK harus membuktikan Group 2 dan akun disabled");
 return {membershipId:null,enrollmentId,pin,uid,name,...a};
}
export async function confirmCorporateNewEnrollment(tx:IssueTx,contractId:number,enrollmentId:number,actor:number){
 const e=await exact(tx,sql`SELECT roster_id,replacement_id,expected_name FROM sport_center.corporate_gym_new_enrollments WHERE id=${enrollmentId} AND contract_id=${contractId}`,"Enrollment kontrak tidak ditemukan");
 if(e.roster_id!=null){
  const found=await tx.execute(sql`SELECT roster_id FROM sport_center.corporate_gym_device_assignments WHERE new_enrollment_id=${enrollmentId}`);
  if(found.rows.length)return {rosterId:found.rows[0]?.roster_id,registered:true,reused:true,status:"registered_held"};
 }
 const i=await verifiedNewEnrollment(tx,enrollmentId,e.expected_name,true);
 if(e.roster_id!=null){
  const r=await exact(tx,sql`SELECT id FROM sport_center.corporate_gym_roster_drafts WHERE id=${positive(e.roster_id)} AND contract_id=${contractId} AND replaced_at IS NULL AND membership_id IS NULL`,"Roster sudah berubah");
  await insertAssignment(tx,positive(r.id),i,actor);
  return {rosterId:positive(r.id),registered:true,reused:false,status:"registered_held_group_2",accountEnabled:false};
 }
 return {replacementId:positive(e.replacement_id),registered:true,status:"replacement_candidate_held_group_2",accountEnabled:false};
}

export async function registerCorporateMappedEmployee(tx:IssueTx,contractId:number,rosterId:number,actor:number){
 const r=await exact(tx,sql`SELECT r.membership_id,r.employee_name FROM sport_center.corporate_gym_roster_drafts r
 JOIN sport_center.corporate_gym_credit_approvals a ON a.contract_id=r.contract_id WHERE r.contract_id=${contractId} AND r.id=${rosterId}
 AND r.replaced_at IS NULL`,"Roster aktif dan kontrak disetujui diperlukan");
 const existing=await tx.execute(sql`SELECT roster_id FROM sport_center.corporate_gym_device_assignments WHERE roster_id=${rosterId}`);
 if(existing.rows.length)return {rosterId,status:"registered",reused:true};
 if(r.membership_id==null)businessConflict("Daftarkan identitas melalui enrollment X904 existing dan tautkan membership terverifikasi terlebih dahulu");
 const i=await verifiedIdentity(tx,positive(r.membership_id),r.employee_name);
 if(i.group!==2)businessConflict("Registrasi corporate harus berawal dari Group 2; jangan mengambil akses yang masih aktif");
 await insertAssignment(tx,rosterId,i,actor);
 return {rosterId,status:"registered",accessStatus:"held_group_2",accountEnabled:i.enabled,reused:false};
}
export async function contractEligibility(tx:IssueTx,contractId:number,day:string){
 const c=await exact(tx,sql`SELECT c.start_date::text,c.end_date::text,c.company_id,a.grace_days,a.contract_id
 FROM sport_center.corporate_gym_contract_drafts c JOIN sport_center.corporate_gym_credit_approvals a ON a.contract_id=c.id
 WHERE c.id=${contractId}`,"Persetujuan kredit tidak tersedia");
 const grace=Number(c.grace_days);
 const f=await tx.execute(sql`SELECT f.period_start::text,f.period_end::text,b.due_on::text,i.remaining_amount::text,i.invoice_status::text,i.pph_amount::text,
 p.public_entry_id,CASE WHEN sport_center.cg_finance_posted_invoice(b.invoice_id,p.public_entry_id) THEN 'posted' ELSE NULL END AS ar_status,s.finance_request_id AS settlement_id,b.invoice_id,w.amount::text AS pph_allocated
 FROM sport_center.corporate_gym_finance_requests f
 JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id
 JOIN sport_center.company_invoices i ON i.id=b.invoice_id
 JOIN sport_center.corporate_gym_invoice_postings p ON p.finance_request_id=f.id
 LEFT JOIN LATERAL (SELECT finance_request_id FROM sport_center.corporate_gym_settlements WHERE finance_request_id=f.id GROUP BY finance_request_id HAVING sum(settled_amount)=i.net_amount) s ON true
 LEFT JOIN sport_center.corporate_gym_withholding_allocations w ON w.finance_request_id=f.id
 WHERE f.contract_id=${contractId} ORDER BY f.period_start`);
 const pastDue=f.rows.some(x=>Number(x.remaining_amount)>0&&day>addDays(String(x.due_on),grace));
 if(day<String(c.start_date)||day>String(c.end_date)||pastDue)return "suspend" as const;
 const current=f.rows.filter(x=>String(x.period_start)<=day&&String(x.period_end)>=day);
 if(current.length!==1)return current.length===0?"suspend":"review_required";
 const x=current[0]!;
 const company=await exact(tx,sql`SELECT account_status,allow_monthly_billing FROM sport_center.users WHERE id=${Number(c.company_id)} AND account_type='company'`,"Corporate account tidak ditemukan");
 if(company.account_status!=="active")return "suspend" as const;
 if(Number(x.remaining_amount)>0&&company.allow_monthly_billing!==true)return "suspend" as const;
 return resolveCorporateCreditEligibility({today:day,contractStart:String(c.start_date),contractEnd:String(c.end_date),
    periodStart:String(x.period_start),periodEnd:String(x.period_end),dueDate:String(x.due_on),graceDays:grace,
    approved:true,rosterCurrent:true,identityVerified:true,invoiceIssued:!!x.invoice_id,arPosted:x.ar_status==="posted",
    invoiceVoided:x.invoice_status==="cancelled"||x.invoice_status==="voided",
    remainingAmount:Number(x.remaining_amount),settlementVerified:x.settlement_id!=null&&x.invoice_status==="paid"&&(Number(x.pph_amount)===0||Number(x.pph_allocated)===Number(x.pph_amount))});
}
async function assignedIdentity(tx:IssueTx,contractId:number,rosterId:number){
 const row=await exact(tx,sql`SELECT a.*,r.employee_name,r.replaced_at FROM sport_center.corporate_gym_device_assignments a
  JOIN sport_center.corporate_gym_roster_drafts r ON r.id=a.roster_id WHERE r.id=${rosterId} AND r.contract_id=${contractId}`,"Karyawan belum terdaftar pada mapping corporate");
 const i=row.membership_id==null?await verifiedNewEnrollment(tx,positive(row.new_enrollment_id),row.employee_name,false):await verifiedIdentity(tx,positive(row.membership_id),row.employee_name);
 if(i.pin!==row.user_pin||i.uid!==Number(row.device_uid)||i.name!==row.device_name)businessConflict("Identitas terdaftar berubah; review diperlukan");
 return {row,i};
}
export function confirmedCorporateAck(command:Row,i:Identity,target:number){
 const r=command.result as Record<string,unknown>|null;
 const complete=Date.parse(String(command.completed_at??""));
 const observed=Date.parse(i.snapshotAt);
 return command.state==="completed"&&!!r&&r.readBackConfirmed===true&&Number(r.deviceUid)===i.uid&&
   Number(r.afterGroup)===target&&Number(r.beforeCount)>0&&Number(r.afterCount)===Number(r.beforeCount)&&
   Number.isFinite(complete)&&Number.isFinite(observed)&&observed>complete&&i.group===target&&
   (target===2||i.enabled===true);
}
export async function queueCorporateAccess(tx:IssueTx,contractId:number,rosterId:number,actor:number){
 if(!corporateX904QueueEnabled())businessConflict("Command corporate hanya tersedia dalam QA terisolasi; gate eksekusi belum dirilis");
 await tx.execute(sql`SELECT pg_advisory_xact_lock(904201)`);
 const {row,i}=await assignedIdentity(tx,contractId,rosterId);
 const day=await today(tx);
 const replace=await tx.execute(sql`SELECT r.id FROM sport_center.corporate_gym_replacement_requests r
  WHERE r.contract_id=${contractId} AND r.old_roster_id=${rosterId} AND r.desired_effective_date<=${day}::date
  AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_replacement_completions x WHERE x.replacement_id=r.id)`);
 const replacementId=replace.rows.length===1?positive(replace.rows[0]?.id):null;
 const eligibility=await contractEligibility(tx,contractId,day);
 const target= row.replaced_at!=null||replacementId!=null||eligibility==="suspend" ? 2 :
   eligibility==="eligible_paid"||eligibility==="eligible_top"?1:null;
 if(target===null)return {rosterId,status:"review_required",eligibility};
 if(target===1&&!i.enabled)return {rosterId,status:"review_required",eligibility,reason:"ACCOUNT_DISABLED_NEEDS_EXISTING_ENROLLMENT_ENABLE_ACK"};
 const newest=await tx.execute(sql`SELECT a.id AS action_id,q.command_id FROM sport_center.corporate_gym_access_actions a
 JOIN sport_center.x904_user_commands q ON q.command_id=a.command_id WHERE a.roster_id=${rosterId} ORDER BY a.id DESC LIMIT 1`);
 const latestCommandId=newest.rows[0]?.command_id??null;
 const readLast=()=>tx.execute(sql`SELECT a.id AS action_id,a.target_group,a.replacement_id,q.command_id,q.command_type,q.state,q.completed_at,q.result,q.payload
 FROM sport_center.corporate_gym_access_actions a JOIN sport_center.x904_user_commands q ON q.command_id=a.command_id
 WHERE a.roster_id=${rosterId} AND NOT (q.state='cancelled' AND COALESCE(q.result->>'errorCode','')='CG_ENTITLEMENT_CHANGED_BEFORE_CLAIM' AND q.attempts=0)
 ORDER BY a.id DESC LIMIT 1`);
 let last=(await readLast()).rows[0];
 if(last?.state==="queued"&&Number(last.target_group)!==target){
   const cancelled=await exact(tx,sql`SELECT sport_center.cg_cancel_stale_queued(${String(last.command_id)}::uuid,${actor}) AS cancelled`,"Kelayakan command tidak dapat diperiksa ulang");
   if(cancelled.cancelled===true)last=(await readLast()).rows[0];
 }
 if(last){
   if(last.state==="queued"||last.state==="claimed")return {rosterId,status:"awaiting_ack",commandId:last.command_id,targetGroup:last.target_group};
   if(!confirmedCorporateAck(last,i,Number(last.target_group))){
     // No blind retry of an ambiguous machine result or stale group.
     // A previous group's readback can be independently checked against
     // the current observed group before planning the next command.
     return {rosterId,status:"review_required",reason:"PREVIOUS_COMMAND_ACK_OR_SNAPSHOT_REQUIRED",commandId:last.command_id};
   }
   if(Number(last.target_group)===target && (replacementId===null||Number(last.replacement_id)===replacementId))
     return {rosterId,status:"ack_confirmed",commandId:last.command_id,targetGroup:target,eligibility};
 }
 const pending=await tx.execute(sql`SELECT command_id FROM sport_center.x904_user_commands WHERE device_serial=${SERIAL}
  AND (user_pin=${i.pin} OR payload->>'source'='CORPORATE_GYM_CONTRACT') AND state IN('queued','claimed') LIMIT 1`);
 if(pending.rows.length)return {rosterId,status:"awaiting_existing_command"};
 const previous=await tx.execute(sql`SELECT state,completed_at,result FROM sport_center.x904_user_commands
  WHERE device_serial=${SERIAL} AND user_pin=${i.pin} AND command_type IN('SUSPEND_USER','ACTIVATE_USER') AND NOT (state='cancelled' AND COALESCE(result->>'errorCode','')='CG_ENTITLEMENT_CHANGED_BEFORE_CLAIM' AND attempts=0) ORDER BY created_at DESC LIMIT 1`);
 if(previous.rows.length){
   const p=previous.rows[0]!;const result=p.result as Record<string,unknown>|null;
   if(p.state!=="completed"||result?.readBackConfirmed!==true||Number(result.deviceUid)!==i.uid||
      Date.parse(i.snapshotAt)<=Date.parse(String(p.completed_at)))return {rosterId,status:"review_required",reason:"PREVIOUS_DEVICE_COMMAND_UNVERIFIED"};
 }
 const key="cg-"+createHash("sha256").update(JSON.stringify([rosterId,target,day,latestCommandId,replacementId])).digest("hex").slice(0,48);
 const command=await exact(tx,sql`INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
 VALUES(${SERIAL},${target===1?"ACTIVATE_USER":"SUSPEND_USER"},${i.pin},${JSON.stringify({expectedUid:i.uid,expectedName:i.name,
 source:"CORPORATE_GYM_CONTRACT",contractId,rosterId,replacementId,eligibilityDate:day})}::jsonb,${actor},${key}) RETURNING command_id`,"Antrean X904 gagal");
 const commandId=String(command.command_id);
 await tx.execute(sql`INSERT INTO sport_center.corporate_gym_access_actions(roster_id,command_id,action_key,target_group,replacement_id,actor_id)
 VALUES(${rosterId},${commandId}::uuid,${key},${target},${replacementId},${actor})`);
 return {rosterId,status:"awaiting_ack",commandId,targetGroup:target,eligibility};
}
export async function verifyReplacementSuspension(tx:IssueTx,contractId:number,replacementId:number){
 const r=await exact(tx,sql`SELECT old_roster_id,new_employee_code,new_employee_name,new_membership_id,desired_effective_date::text
 FROM sport_center.corporate_gym_replacement_requests WHERE contract_id=${contractId} AND id=${replacementId}`,"Permintaan penggantian tidak ditemukan");
 if(String(r.desired_effective_date)>await today(tx))businessConflict("Tanggal efektif penggantian belum tiba");
 const oldRosterId=positive(r.old_roster_id),{row,i}=await assignedIdentity(tx,contractId,oldRosterId);
 if(row.replaced_at!=null)businessConflict("Roster lama sudah diganti");
 const action=await exact(tx,sql`SELECT a.id,q.state,q.result,q.completed_at FROM sport_center.corporate_gym_access_actions a
 JOIN sport_center.x904_user_commands q ON q.command_id=a.command_id WHERE a.roster_id=${oldRosterId} AND a.replacement_id=${replacementId}
 AND a.target_group=2 ORDER BY a.id DESC LIMIT 1`,"ACK penonaktifan karyawan lama belum ada");
 if(!confirmedCorporateAck(action,i,2))businessConflict("ACK Group 2 karyawan lama dan snapshot baru wajib cocok");
 const incoming=r.new_membership_id==null?await verifiedNewEnrollment(tx,positive((await exact(tx,sql`SELECT id FROM sport_center.corporate_gym_new_enrollments WHERE replacement_id=${replacementId}`,"Enrollment calon pengganti belum tersedia")).id),r.new_employee_name,true):await verifiedIdentity(tx,positive(r.new_membership_id),r.new_employee_name);
 if(incoming.group!==2||incoming.pin===i.pin||incoming.uid===i.uid)businessConflict("Pengganti wajib identitas baru yang masih Group 2");
 return {oldRosterId,actionId:positive(action.id),employeeCode:String(r.new_employee_code),employeeName:String(r.new_employee_name),incoming};
}
export async function registerReplacementAssignment(tx:IssueTx,newRosterId:number,i:Identity,actor:number){return insertAssignment(tx,newRosterId,i,actor);}
/** Bounded cycle uses the existing durable command contract, never starts a
 * physical worker. Production activation stays fail closed pending claim gate. */
export async function processCorporateGymAccessCycle(actor:number,store:Pick<typeof db,"execute"|"transaction">=db){
 if(!corporateX904QueueEnabled())return [];
 const rows=await store.execute(sql`SELECT r.contract_id,r.id FROM sport_center.corporate_gym_device_assignments a
 JOIN sport_center.corporate_gym_roster_drafts r ON r.id=a.roster_id WHERE r.replaced_at IS NULL ORDER BY r.id LIMIT 100`);
 const results:unknown[]=[];
 for(const r of rows.rows){
   try { results.push(await store.transaction(async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(904203,${positive(r.contract_id)})`);
     return queueCorporateAccess(tx,positive(r.contract_id),positive(r.id),actor);
   })); } catch {results.push({rosterId:r.id,status:"review_required"});}
 }
 return results;
}
