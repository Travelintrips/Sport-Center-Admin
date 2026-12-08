import { Router } from "express";
import { randomUUID, timingSafeEqual, createHmac, createHash } from "node:crypto";
import { adminMiddleware } from "../lib/auth";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { getX904ReceiverState } from "./x904AdmsGate";
import { getX904NonmemberWorkerReadiness } from "../services/x904NonmemberDailyAccessWorker";

/** Volatile evidence only: never treat unauthenticated ADMS handshakes as machine proof. */
const router = Router();
const HEARTBEAT_TTL_MS = 300_000;
const equal = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const heartbeatEnabled = () => process.env.GYM_X904_CONNECTOR_HEARTBEAT_ENABLED === "true" &&
  (process.env.GYM_X904_EVENT_INGEST_KEY ?? "").length >= 32 &&
  (process.env.GYM_X904_DEVICE_SERIAL ?? "").length >= 3;

/** Trusted ALMANO connector attestation. Must be called only after a successful, authenticated,
 * read-only connection to X904. Do not send Comm Key, user data, or biometric templates.
 * A shared secret proves connector authorization, not independent hardware identity.
 */
router.post("/internal/gym-x904/connector-heartbeat", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!heartbeatEnabled()) return res.status(404).json({error:"Not found"});
  const key = req.headers["x-gym-ingress-key"];
  const serial = req.body?.serial;
  const connectorId = req.body?.connectorId === "VMSC" ? "VMSC" : "unattributed";
  const users = req.body?.users;
  const logs = req.body?.logs;
  if (typeof key !== "string" || typeof serial !== "string" ||
      !equal(key, process.env.GYM_X904_EVENT_INGEST_KEY ?? "") ||
      !equal(serial, process.env.GYM_X904_DEVICE_SERIAL ?? "")) {
    return res.status(403).json({error:"Unauthorized connector"});
  }
  if (!Number.isSafeInteger(users) || users < 0 || users > 100000 ||
      !Number.isSafeInteger(logs) || logs < 0 || logs > 1000000 ||
      req.body?.readAuthenticated !== true) {
    return res.status(400).json({error:"Invalid connector proof"});
  }
  try {
    const receipt = await db.execute(sql`INSERT INTO sport_center.gym_x904_connector_heartbeats
      (device_serial,connector_id,last_seen,reported_users,reported_logs,read_authenticated)
      VALUES (${serial},${connectorId},now(),${users},${logs},true)
      ON CONFLICT (device_serial) DO UPDATE SET
      connector_id=EXCLUDED.connector_id,last_seen=EXCLUDED.last_seen,
      reported_users=EXCLUDED.reported_users,reported_logs=EXCLUDED.reported_logs,
      read_authenticated=EXCLUDED.read_authenticated
      RETURNING last_seen::text AS last_seen`);
    return res.json({ok:true,acceptedAt:String(receipt.rows[0]?.last_seen)});
  } catch {
    return res.status(503).json({error:"Heartbeat persistence unavailable"});
  }
});

router.get("/admin/gym-x904/integration", adminMiddleware, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const receiverState = getX904ReceiverState();
  let eventStorageReady = false;
  let storedEventCount: number | null = null;
  let processedEventCount: number | null = null;
  let pendingEventCount: number | null = null;
  const lastAuthenticatedAt: string | null = receiverState.lastTrustedIngestAt ?? null;
  let processingLedgerReady = false;
  let lastStoredEventAt: string | null = null;
  let connectorProof: null | {at:string;users:number;logs:number;serial:string} = null;
  let lastDurableSyncAt: string | null = null;
  let accessSnapshotAt: string | null = null;
  let accessSnapshotFresh = false;
  try {
    const check = await db.execute(sql`SELECT to_regclass('sport_center.gym_x904_raw_events') IS NOT NULL AS ready`);
    eventStorageReady = check.rows[0]?.ready === true;
    if (eventStorageReady && (process.env.GYM_X904_DEVICE_SERIAL ?? "").length >= 4) {
      const summary = await db.execute(sql`SELECT count(*)::int AS total, max(received_at)::text AS latest FROM sport_center.gym_x904_raw_events WHERE device_serial = ${process.env.GYM_X904_DEVICE_SERIAL ?? ""}`);
      storedEventCount = Number(summary.rows[0]?.total ?? 0);
      lastStoredEventAt = summary.rows[0]?.latest ? String(summary.rows[0]?.latest) : null;
      // Ledger-backed metrics remain unavailable until a durable event writer exists.
      const ledger = await db.execute(sql`SELECT to_regclass('sport_center.gym_x904_processed_events') IS NOT NULL AS ready`);
      processingLedgerReady = ledger.rows[0]?.ready === true;
      if (processingLedgerReady) {
        const counts = await db.execute(sql`
          SELECT
            (SELECT count(*)::int FROM sport_center.gym_x904_processed_events p
             JOIN sport_center.gym_x904_raw_events r ON r.event_id = p.event_id
             WHERE r.device_serial = ${process.env.GYM_X904_DEVICE_SERIAL ?? ""}) AS processed,
            (SELECT count(*)::int FROM sport_center.gym_x904_raw_events r
             WHERE r.device_serial = ${process.env.GYM_X904_DEVICE_SERIAL ?? ""}
               AND NOT EXISTS (
                 SELECT 1 FROM sport_center.gym_x904_processed_events p
                 WHERE p.event_id = r.event_id
               )) AS pending`);
        processedEventCount = Number(counts.rows[0]?.processed ?? 0);
        pendingEventCount = Number(counts.rows[0]?.pending ?? 0);
      }
    }
  } catch { /* Fail closed on DB errors. */ }
  try {
    {
      const heartbeat = await db.execute(sql`SELECT device_serial, last_seen::text AS last_seen,
        reported_users, reported_logs FROM sport_center.gym_x904_connector_heartbeats
        WHERE device_serial=${process.env.GYM_X904_DEVICE_SERIAL || "TDBD234200545"}`);
      const row = heartbeat.rows[0];
      if (row) connectorProof={serial:String(row.device_serial),at:String(row.last_seen),
        users:Number(row.reported_users),logs:Number(row.reported_logs)};
    }
  } catch { /* fail closed if DB cannot be queried */ }
  try {
    const sync = await db.execute(sql`SELECT last_complete_at::text AS last_complete_at
      FROM sport_center.gym_x904_lan_state
      WHERE device_serial=${process.env.GYM_X904_DEVICE_SERIAL || "TDBD234200545"} LIMIT 1`);
    lastDurableSyncAt = sync.rows[0]?.last_complete_at ? String(sync.rows[0].last_complete_at) : null;
  } catch { /* Keep status unavailable rather than inventing a successful sync. */ }
  try {
    const snapshot = await db.execute(sql`SELECT observed_at::text AS observed_at,
      CASE WHEN jsonb_typeof(users)='array' THEN jsonb_array_length(users)=user_count AND user_count>0 ELSE false END AS complete,
      observed_at BETWEEN now()-interval '5 minutes' AND now() AS fresh
      FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial=${process.env.GYM_X904_DEVICE_SERIAL || "TDBD234200545"}
      ORDER BY snapshot_id DESC LIMIT 1`);
    const row = snapshot.rows[0];
    accessSnapshotAt = row?.observed_at ? String(row.observed_at) : null;
    accessSnapshotFresh = row?.complete === true && row?.fresh === true;
  } catch { /* Unknown is never fresh. */ }
  const recent = connectorProof !== null &&
    Number.isFinite(Date.parse(connectorProof.at)) &&
    Date.now() - Date.parse(connectorProof.at) >= 0 &&
    Date.now() - Date.parse(connectorProof.at) < HEARTBEAT_TTL_MS &&
    connectorProof.serial === (process.env.GYM_X904_DEVICE_SERIAL || "TDBD234200545");
  res.json({
    eventStorageReady,
    storedEventCount,
    stored_logs: storedEventCount,
    processed_events: processedEventCount,
    pending_events: pendingEventCount,
    last_authenticated_at: lastAuthenticatedAt,
    processingLedgerReady,
    lastStoredEventAt,
    device: "Solution X904",
    attendanceSource: "sport-center-manual",
    legacyGymService: "retired",
    receiver: receiverState.ready ? "diagnostic-ready" : "not-connected",
    hardware: recent ? "connector-attested" : receiverState.lastTrustedIngestAt && storedEventCount !== null && storedEventCount > 0 && lastStoredEventAt ? "trusted-adms-data-received" : storedEventCount !== null && storedEventCount > 0 ? "stored-adms-unverified" : "unverified",
    synchronizing: false,
    eventIngestConfigured: process.env.GYM_X904_ADMS_ATTLOG_INGEST_ENABLED === "true" &&
      (process.env.GYM_X904_DEVICE_SERIAL || "").length >= 4,
    connectorHeartbeatEnabled: true,
    trustedAdmsIngestAt: receiverState.lastTrustedIngestAt,
    eventReadEnabled: process.env.GYM_X904_LOG_READ_ENABLED === "true",
    doorControl: "device-local",
    connectionTestedAt: recent && connectorProof ? new Date(connectorProof.at).toISOString() : null,
    lastDurableSyncAt,
    accessSnapshotAt,
    accessSnapshotFresh,
    lastDeviceEventAt: receiverState.lastTrustedIngestAt,
    note: recent && connectorProof
      ? `Konektor tepercaya melaporkan pembacaan X904: ${connectorProof.users} pengguna dan ${connectorProof.logs} log. Ini bukan bukti sinkronisasi data ke database.`
      : receiverState.lastTrustedIngestAt && storedEventCount !== null && storedEventCount > 0 && lastStoredEventAt
        ? `Log ADMS terautentikasi sudah diterima dan ${storedEventCount} event tersimpan. Status online fisik belum dibuktikan.`
        : storedEventCount !== null && storedEventCount > 0
        ? `Ada ${storedEventCount} log ADMS tersimpan pada database, tetapi identitas perangkat belum terautentikasi. Tidak membuktikan mesin online.`
        : receiverState.ready
        ? "Receiver diagnostik aktif. Belum ada heartbeat konektor terautentikasi yang masih berlaku; absensi X904 belum diimpor."
        : "Receiver diagnostik belum siap. Data check-in yang tampil berasal dari SC.",
  });
});

// Only the last completed, authenticated device snapshot is eligible for active-user UI.
// Verification queue for existing nonmember candidates. This route does NOT
// enqueue commands or change machine access; the existing registry worker owns that.
router.get("/admin/gym-x904/nonmember-registry-review", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const actor = (req as any).user;
  if (!actor || !["owner","super_admin"].includes(actor.role))
    return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  try {
    const rows = await db.execute(sql`
      SELECT r.user_pin,r.device_uid,r.display_name,r.verification_state,
        u.display_name AS machine_name,u.device_uid AS machine_uid,
        (u.device_uid IS NOT NULL AND u.device_uid<>r.device_uid) AS uid_reassigned,
        (r.verification_state='verified' AND u.device_uid=r.device_uid AND u.device_role=0 AND
         upper(regexp_replace(trim(u.display_name),'[[:space:]]+',' ','g'))<>
         upper(regexp_replace(trim(r.display_name),'[[:space:]]+',' ','g'))) AS name_drift,
        (SELECT count(*)::int FROM sport_center.gym_x904_member_mapping m
         WHERE m.device_serial=r.device_serial AND m.user_pin=r.user_pin) AS mapping_count,
        (SELECT count(*)::int FROM sport_center.gym_x904_lan_users u
         WHERE u.device_serial=r.device_serial AND u.user_pin<>r.user_pin
           AND lower(trim(u.display_name))=lower(trim(CASE WHEN u.device_uid IS DISTINCT FROM r.device_uid THEN u.display_name ELSE r.display_name END))) AS duplicate_name_count,
        (SELECT count(*)::int FROM sport_center.sport_memberships m
         WHERE lower(trim(m.name))=lower(trim(CASE WHEN u.device_uid IS DISTINCT FROM r.device_uid THEN u.display_name ELSE r.display_name END))) AS membership_name_count,
        (SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access a
         WHERE a.device_serial=r.device_serial AND a.user_pin=r.user_pin
           AND a.access_state IN ('pending','active')) AS live_grants,
        (SELECT count(*)::int FROM sport_center.x904_user_commands c
         WHERE c.device_serial=r.device_serial AND c.user_pin=r.user_pin
           AND c.state IN ('queued','claimed')) AS pending_commands
      FROM sport_center.x904_verified_nonmember_identities r
      LEFT JOIN sport_center.gym_x904_lan_users u
        ON u.device_serial=r.device_serial AND u.user_pin=r.user_pin
      WHERE r.device_serial='TDBD234200545'
        AND (r.verification_state='review_required' OR
          (r.verification_state='verified' AND u.device_role=0 AND
           (u.device_uid<>r.device_uid OR
            upper(regexp_replace(trim(u.display_name),'[[:space:]]+',' ','g'))<>
            upper(regexp_replace(trim(r.display_name),'[[:space:]]+',' ','g')))))
        AND r.revoked_at IS NULL
      ORDER BY r.user_pin::integer LIMIT 150`);
    // A feature flag is NOT enough: the private function must actually exist
    // and be callable by the backend role. Missing provisioning => disabled.
    const provisioned=await db.execute(sql`SELECT
      COALESCE(has_function_privilege('sport_center_app',
        to_regprocedure('sport_center_internal.x904_reassign_verified_nonmember(bigint,text,integer,integer,text)'),
        'EXECUTE'),false) AS executable`);
    const reassignmentEnabled=process.env.GYM_X904_REUSED_PIN_REASSIGN_ENABLED==="true"
      && provisioned.rows[0]?.executable===true;
    return res.json({candidates:rows.rows,source:"verified-device-registry",
      requiresOperatorConfirmation:true,reassignmentEnabled});
  } catch {
    return res.status(503).json({error:"REGISTRY_REVIEW_UNAVAILABLE"});
  }
});

// Reused PIN: a previous person's verified registry MUST NOT be inherited.
// Owner explicitly attests that a newly enrolled UID/name belongs to an
// independently checked ordinary nonmember, already held in Group 2.
// This is registry-only; all booking/payment/activation guards stay unchanged.
router.post("/admin/gym-x904/nonmember-registry-review/reassign",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const actor=(req as any).user;
  if(!actor||!["owner","super_admin"].includes(actor.role))
    return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  // Fail closed until a DBA-reviewed, narrowly scoped database transition
  // is installed. Current sport_center_app UPDATE RLS is intentionally denied.
  // Enabling the button must NOT relax RLS for direct app-role UPDATEs.
  if(process.env.GYM_X904_REUSED_PIN_REASSIGN_ENABLED!=="true")
    return res.status(503).json({error:"REUSED_PIN_REASSIGN_NOT_PROVISIONED"});
  try {
    const privilege=await db.execute(sql`SELECT
      COALESCE(has_function_privilege('sport_center_app',
        to_regprocedure('sport_center_internal.x904_reassign_verified_nonmember(bigint,text,integer,integer,text)'),
        'EXECUTE'),false) AS executable`);
    if(privilege.rows[0]?.executable!==true)
      return res.status(503).json({error:"REUSED_PIN_REASSIGN_NOT_PROVISIONED"});
  } catch {
    return res.status(503).json({error:"REUSED_PIN_REASSIGN_NOT_PROVISIONED"});
  }
  const {pin,oldUid,newUid,newName,confirmPin,confirmedNewPerson,confirmedNonmember}=req.body??{};
  if(typeof pin!=="string"||!/^[0-9]{1,8}$/.test(pin)||confirmPin!==pin||
     !Number.isSafeInteger(oldUid)||oldUid<=0||!Number.isSafeInteger(newUid)||
     newUid<=0||oldUid===newUid||typeof newName!=="string"||
     !/^[A-Za-z0-9 ._-]{2,24}$/.test(newName)||
     confirmedNewPerson!==true||confirmedNonmember!==true)
    return res.status(400).json({error:"EXPLICIT_REENROLLMENT_IDENTITY_CONFIRMATION_REQUIRED"});
  if(["237","79","12","200","10","78","90","13","17","11","15"].includes(pin))
    return res.status(409).json({error:"PROTECTED_PIN"});
  try{
    const outcome=await db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
      const prior=await tx.execute(sql`SELECT device_uid,display_name,verification_state,verified_by,verified_at
        FROM sport_center.x904_verified_nonmember_identities
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}
          AND revoked_at IS NULL AND verification_state='verified'`);
      if(prior.rows.length!==1||Number(prior.rows[0].device_uid)!==oldUid)
        return "PREVIOUS_REGISTRY_CHANGED";
      const previous=prior.rows[0] as any;
      const inventory=await tx.execute(sql`SELECT device_uid,display_name,device_role
        FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}`);
      if(inventory.rows.length!==1||Number(inventory.rows[0].device_uid)!==newUid||
         Number(inventory.rows[0].device_role)!==0||
         String(inventory.rows[0].display_name).trim()!==newName)
        return "NEW_DEVICE_IDENTITY_MISMATCH";
      const snapshot=await tx.execute(sql`SELECT observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1`);
      if(snapshot.rows.length!==1)return "SNAPSHOT_UNAVAILABLE";
      const row=snapshot.rows[0] as any;
      const observedAt=new Date(String(row.observed_at)).getTime();
      if(!Number.isFinite(observedAt)||observedAt>Date.now()||
         Date.now()-observedAt>300000||!Array.isArray(row.users)||
         row.users.length!==Number(row.user_count))return "SNAPSHOT_STALE";
      const match=row.users.filter((u:any)=>String(u.pin)===pin);
      if(match.length!==1||String(match[0].name).trim()!==newName||
         Number(match[0].role)!==0||Number(match[0].group)!==2||
         match[0].enabled!==true)return "NEW_IDENTITY_NOT_SUSPENDED_IN_DEVICE";
      const conflict=await tx.execute(sql`SELECT
        (SELECT count(*)::int FROM sport_center.gym_x904_member_mapping m
          WHERE m.device_serial='TDBD234200545' AND m.user_pin=${pin}) AS members,
        (SELECT count(*)::int FROM sport_center.sport_memberships m
          WHERE lower(trim(m.name))=lower(trim(${newName}))) AS same_name_members,
        (SELECT count(*)::int FROM sport_center.gym_x904_lan_users u
          WHERE u.device_serial='TDBD234200545' AND u.user_pin<>${pin}
            AND lower(trim(u.display_name))=lower(trim(${newName}))) AS duplicate_names,
        (SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access a
          WHERE a.device_serial='TDBD234200545' AND a.user_pin=${pin}
            AND a.access_state IN ('pending','active','review_required')) AS grants,
        (SELECT count(*)::int FROM sport_center.x904_user_commands c
          WHERE c.device_serial='TDBD234200545' AND c.user_pin=${pin}
            AND c.state IN ('queued','claimed')) AS commands`);
      if(!conflict.rows.length||
         ["members","same_name_members","duplicate_names","grants","commands"]
         .some(k=>Number((conflict.rows[0] as any)[k])!==0))
        return "REASSIGNMENT_CONFLICT";
      // History is preserved in audit_logs; this UPDATE never copies old
      // booking IDs, payment IDs, verified_at, or prior approval provenance.
      // A private SECURITY DEFINER transition enforces equivalent checks
      // inside PostgreSQL while preserving the app role's denied UPDATE RLS.
      // If the vetted function is not installed, the transaction fails CLOSED.
      const updated=await tx.execute(sql`SELECT sport_center_internal.x904_reassign_verified_nonmember(
        ${Number(actor.userId)}::bigint,${pin}::text,${oldUid}::integer,
        ${newUid}::integer,${newName}::text) AS verified`);
      if(updated.rows.length!==1||updated.rows[0].verified!==true)
        return "PREVIOUS_REGISTRY_CHANGED";
      // Audit is created inside the privileged function, in the same
      // transaction as the registry update. Never duplicate it here.
      return "REASSIGNMENT_VERIFIED";
    });
    if(outcome!=="REASSIGNMENT_VERIFIED")return res.status(409).json({error:outcome});
    return res.json({ok:true,pin,newUid,state:"verified",machineCommandIssued:false,
      inheritedBooking:false,inheritedPayment:false});
  }catch{
    return res.status(503).json({error:"REGISTRY_REASSIGNMENT_UNAVAILABLE"});
  }
});

router.post("/admin/gym-x904/nonmember-registry-review/verify", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const actor = (req as any).user;
  if (!actor || !["owner","super_admin"].includes(actor.role))
    return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  const {pin,uid,confirmPin,confirmedNonmember,confirmName} = req.body ?? {};
  const rename = typeof confirmName === 'string' && confirmName.trim().length >= 2 && confirmName.trim().length <= 100;
  if (typeof pin!=="string" || !/^[0-9]{1,8}$/.test(pin) ||
      confirmPin!==pin || !Number.isSafeInteger(uid) || uid<=0 ||
      confirmedNonmember!==true)
    return res.status(400).json({error:"EXPLICIT_PIN_UID_NONMEMBER_CONFIRMATION_REQUIRED"});
  // Never treat existing VIS, operational or test PINs as legacy nonmembers.
  if (["237","79","12","200","10","78","90","13","17","11","15"].includes(pin))
    return res.status(409).json({error:"PROTECTED_PIN"});
  try {
    const outcome = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904212)`);
      const candidate = await tx.execute(sql`SELECT user_pin,device_uid,display_name,verification_state
        FROM sport_center.x904_verified_nonmember_identities
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}
          AND verification_state IN ('review_required','verified') AND revoked_at IS NULL FOR UPDATE`);
      if (candidate.rows.length!==1 || Number(candidate.rows[0].device_uid)!==uid)
        return "REGISTRY_CHANGED_OR_NOT_PENDING";
      const priorName=String(candidate.rows[0].display_name).trim();
      const priorState=String(candidate.rows[0].verification_state);
      if (rename && priorState!=="verified") return "RENAME_NOT_VERIFIED";
      if (!rename && priorState!=="review_required") return "REGISTRY_ALREADY_VERIFIED";
      const name=rename ? String(confirmName).trim() : priorName;
      if (!name || /^(VIS\s*0*[1-6]|KARTU\s*\d+|TEST\b)/i.test(name))return "SPECIAL_MACHINE_IDENTITY";
      if (rename && name.toLocaleUpperCase("id-ID")===priorName.toLocaleUpperCase("id-ID")) return "NAME_UNCHANGED";
      const inventory=await tx.execute(sql`SELECT device_uid,display_name,device_role
        FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}`);
      if (inventory.rows.length!==1 || Number(inventory.rows[0].device_uid)!==uid ||
          Number(inventory.rows[0].device_role)!==0 ||
          String(inventory.rows[0].display_name).trim().toLocaleUpperCase("id-ID")!==name.toLocaleUpperCase("id-ID"))
        return "INVENTORY_IDENTITY_MISMATCH";
      const snap=await tx.execute(sql`SELECT observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1`);
      if (snap.rows.length!==1)return "SNAPSHOT_UNAVAILABLE";
      const observed=new Date(String(snap.rows[0].observed_at));
      const users=Array.isArray(snap.rows[0].users)?snap.rows[0].users:[];
      if (!Number.isFinite(observed.getTime()) || observed.getTime()>Date.now() ||
          Date.now()-observed.getTime()>300000 || users.length!==Number(snap.rows[0].user_count))
        return "SNAPSHOT_STALE";
      const entries=users.filter((u:any)=>String(u.pin)===pin);
      if (entries.length!==1 || entries[0].enabled!==true || Number(entries[0].role)!==0 ||
          ![1,2].includes(Number(entries[0].group)) ||
          String(entries[0].name??"").trim().toLocaleUpperCase("id-ID")!==name.toLocaleUpperCase("id-ID"))
        return "SNAPSHOT_IDENTITY_MISMATCH";
      const conflicts=await tx.execute(sql`SELECT
        (SELECT count(*)::int FROM sport_center.gym_x904_member_mapping m
         WHERE m.device_serial='TDBD234200545' AND m.user_pin=${pin}) AS mapping_count,
        (SELECT count(*)::int FROM sport_center.sport_memberships m
         WHERE lower(trim(m.name))=lower(trim(${name}))) AS membership_name_count,
        (SELECT count(*)::int FROM sport_center.gym_x904_lan_users u
         WHERE u.device_serial='TDBD234200545' AND u.user_pin<>${pin}
           AND lower(trim(u.display_name))=lower(trim(${name}))) AS duplicate_name_count,
        (SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access a
         WHERE a.device_serial='TDBD234200545' AND a.user_pin=${pin}
           AND a.access_state IN ('pending','active')) AS live_grants,
        (SELECT count(*)::int FROM sport_center.x904_user_commands c
         WHERE c.device_serial='TDBD234200545' AND c.user_pin=${pin}
           AND c.state IN ('queued','claimed')) AS pending_commands`);
      const row=conflicts.rows[0] as any;
      if (!row || ["mapping_count","membership_name_count","duplicate_name_count","live_grants","pending_commands"]
          .some(k=>Number(row[k])!==0))return "CONFLICT_REQUIRES_MANUAL_RECONCILIATION";
      const changed=await tx.execute(sql`UPDATE sport_center.x904_verified_nonmember_identities
        SET display_name=${name},verification_state='verified',
            verified_by=CASE WHEN ${rename}::boolean THEN verified_by ELSE ${'admin:'+String(actor.userId)} END,
            verified_at=CASE WHEN ${rename}::boolean THEN verified_at ELSE now() END,updated_at=now()
        WHERE device_serial='TDBD234200545' AND user_pin=${pin}
          AND device_uid=${uid} AND verification_state=${priorState}
          AND display_name=${priorName} AND revoked_at IS NULL RETURNING user_pin`);
      if (changed.rows.length!==1) return 'REGISTRY_CHANGED_OR_NOT_PENDING';
      if (rename) await tx.execute(sql`INSERT INTO sport_center.audit_logs
        (user_id,user_name,user_role,action,entity,entity_id,"before","after")
        VALUES (${Number(actor.userId)},'X904 Owner Review','super_admin',
          'x904_registry_name_reconciled','x904_verified_nonmember_identities',${uid},
          ${JSON.stringify({pin,uid,displayName:priorName})}::jsonb,
          ${JSON.stringify({pin,uid,displayName:name,machineCommandIssued:false})}::jsonb)`);
      return rename ? 'NAME_RECONCILED' : 'VERIFIED';
    });
    if(outcome!=="VERIFIED" && outcome!=="NAME_RECONCILED")return res.status(409).json({error:outcome});
    return res.json({ok:true,pin,state:"verified",nameReconciled:outcome==="NAME_RECONCILED",commandEnqueued:false});
  } catch {
    return res.status(503).json({error:"REGISTRY_VERIFICATION_UNAVAILABLE"});
  }
});

router.get("/admin/gym-x904/users", adminMiddleware, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const result = await db.execute(sql`
      SELECT u.user_pin AS "userPin", u.device_uid AS "deviceUid",
             u.display_name AS "displayName", u.device_role AS "deviceRole"
      FROM sport_center.gym_x904_lan_users u
      JOIN sport_center.gym_x904_lan_state s
        ON s.device_serial = u.device_serial
       AND s.last_snapshot_id = u.last_seen_snapshot
      WHERE u.device_serial = 'TDBD234200545'
      ORDER BY u.user_pin
    `);
    return res.json({users: result.rows, count: result.rows.length, source: "completed-device-snapshot"});
  } catch {
    return res.status(503).json({error: "ACTIVE_USERS_UNAVAILABLE"});
  }
});

router.get("/admin/gym-x904/read-command", adminMiddleware, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const result = await db.execute(sql`SELECT command_id, command_type, state, created_at, completed_at, result, error_code
      FROM sport_center.gym_x904_read_commands
      WHERE device_serial='TDBD234200545' ORDER BY created_at DESC LIMIT 1`);
    res.json({ command: result.rows[0] ?? null });
  } catch { res.status(503).json({ error: "COMMAND_STATUS_UNAVAILABLE" }); }
});
router.post("/admin/gym-x904/read-command", adminMiddleware, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const result = await db.execute(sql`INSERT INTO sport_center.gym_x904_read_commands(command_type)
      VALUES ('GET_STATUS') ON CONFLICT (device_serial,command_type) WHERE state='queued' DO NOTHING
      RETURNING command_id,state`);
    if (!result.rows.length) { res.status(409).json({ error: "COMMAND_ALREADY_QUEUED" }); return; }
    res.status(202).json({ command: result.rows[0] });
  } catch { res.status(503).json({ error: "COMMAND_QUEUE_UNAVAILABLE" }); }
});

// Staged administrative user mutations. Fail-closed until VMSC write executor is independently tested.
router.post("/admin/gym-x904/user-command", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const actor = (req as any).user;
  if (!actor || !["owner", "super_admin"].includes(actor.role)) return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  if (process.env.GYM_X904_USER_WRITE_ENABLED !== "true") return res.status(503).json({error:"USER_WRITE_DISABLED"});
  const {commandType, userPin, expectedSerial, confirmPin, idempotencyKey, name, expectedUid, expectedName} = req.body ?? {};
  if (!["SUSPEND_USER","ACTIVATE_USER"].includes(commandType) && process.env.GYM_X904_NAME_EDIT_ALL_ENABLED!=="true" && process.env.GYM_X904_USER_WRITE_TEST_PIN && (userPin !== process.env.GYM_X904_USER_WRITE_TEST_PIN || expectedUid !== 335 || !["UPDATE_USER","DELETE_USER"].includes(commandType))) return res.status(403).json({error:"TEST_USER_ONLY"});
  if(!["SUSPEND_USER","ACTIVATE_USER"].includes(commandType) && process.env.GYM_X904_NAME_EDIT_ALL_ENABLED==="true" && commandType!=="UPDATE_USER" && !(commandType==="DELETE_USER" && process.env.GYM_X904_USER_DELETE_ENABLED==="true")) return res.status(403).json({error:"OPERATION_NOT_ENABLED"});
  // Separate explicit readiness gate; never infer manual group readiness from CUD flags.
  const isManualGroup=commandType==="SUSPEND_USER" || commandType==="ACTIVATE_USER";
  if(isManualGroup){
    if(process.env.GYM_X904_MANUAL_ACCESS_ENABLED!=="true")
      return res.status(503).json({error:"VMSC_GROUP_EXECUTOR_NOT_READY"});
    if(typeof userPin!=="string" || !/^[0-9]{1,8}$/.test(userPin) ||
       expectedSerial!=="TDBD234200545" || confirmPin!==userPin ||
       typeof idempotencyKey!=="string" || !/^[a-zA-Z0-9_-]{16,96}$/.test(idempotencyKey) ||
       !Number.isSafeInteger(expectedUid) || expectedUid<1 || expectedUid>=65535 ||
       typeof expectedName!=="string" || !/^[A-Za-z0-9 ._-]{1,24}$/.test(expectedName))
      return res.status(400).json({error:"INVALID_MANUAL_ACCESS_COMMAND"});
    // Fail closed by default: global manual control requires an explicit rollout flag.
    const testIdentity=userPin==="200" && expectedUid===337 && expectedName==="TEST SUSPEND X904" && process.env.GYM_X904_MANUAL_ACCESS_TEST_PIN==="200";
    if(!testIdentity && process.env.GYM_X904_MANUAL_ACCESS_ALL_ENABLED!=="true")
      return res.status(403).json({error:"MANUAL_ACCESS_ALL_DISABLED"});
    if(!testIdentity){
      try{
        const latest=await db.execute(sql`SELECT snapshot_id, observed_at, users FROM sport_center.gym_x904_access_snapshots
          WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1`);
        if(!latest.rows.length || Date.now()-new Date(latest.rows[0].observed_at as string).getTime()>300000 || Date.now()<new Date(latest.rows[0].observed_at as string).getTime())
          return res.status(409).json({error:"SNAPSHOT_STALE"});
        const match=(Array.isArray(latest.rows[0].users)?latest.rows[0].users:[]).find((x:any)=>String(x.pin)===userPin);
        if(!match || match.enabled!==true && match.enabled!==false || Number(match.role)!==0 ||
           String(match.name)!==expectedName || !((commandType==="SUSPEND_USER" && match.enabled===true && Number(match.group)===1) ||
             (commandType==="ACTIVATE_USER" && Number(match.group)===2)))
          return res.status(409).json({error:"MACHINE_ACCESS_STATE_MISMATCH"});
        const mapping=await db.execute(sql`SELECT device_uid, display_name, device_role FROM sport_center.gym_x904_lan_users
          WHERE device_serial='TDBD234200545' AND user_pin=${userPin} LIMIT 1`);
        if(mapping.rows.length!==1 || Number(mapping.rows[0].device_uid)!==expectedUid ||
           String(mapping.rows[0].display_name)!==expectedName || Number(mapping.rows[0].device_role)!==0)
          return res.status(409).json({error:"MACHINE_IDENTITY_MISMATCH"});
      }catch{return res.status(503).json({error:"MACHINE_SNAPSHOT_VALIDATION_UNAVAILABLE"});}
    }
    try{
      const active=await db.execute(sql`SELECT command_id,state FROM sport_center.x904_user_commands
        WHERE device_serial=${expectedSerial} AND user_pin=${userPin}
          AND state IN ('queued','claimed') LIMIT 1`);
      if(active.rows.length) return res.status(409).json({error:"USER_COMMAND_IN_PROGRESS"});
      // A PIN can be deleted and reassigned to a different physical user.
      // Keep the active-command lock by PIN above (protects the device), but
      // scope completed-command ACK/snapshot serialization to the CURRENT
      // attested UID and name. A former person's Group 2 ACK must not block
      // the new user's first Group 2 suspension indefinitely.
      // Missing UID/name provenance fails closed; only a positively different
      // verified enrollment may bypass the former identity's ACK.
      const previous=await db.execute(sql`SELECT command_id,command_type,state,completed_at,result,payload
        FROM sport_center.x904_user_commands
        WHERE device_serial=${expectedSerial} AND user_pin=${userPin}
          AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
          AND (
            payload->>'expectedUid' IS NULL OR
            payload->>'expectedName' IS NULL OR
            (payload->>'expectedUid'=${String(expectedUid)}
              AND payload->>'expectedName'=${expectedName})
          )
        ORDER BY created_at DESC LIMIT 1`);
      if(previous.rows.length){
        const last=previous.rows[0];
        if(last.state==="queued"||last.state==="claimed")
          return res.status(409).json({error:"USER_COMMAND_IN_PROGRESS",command_id:last.command_id});
        if(last.state==="completed"){
          const group=last.command_type==="SUSPEND_USER"?2:1;
          const snapshots=await db.execute(sql`SELECT observed_at,users FROM sport_center.gym_x904_access_snapshots
             WHERE device_serial=${expectedSerial} ORDER BY snapshot_id DESC LIMIT 1`);
          const snap=snapshots.rows[0];
          const observed=snap&&Array.isArray(snap.users)?snap.users.find((x:any)=>String(x.pin)===userPin):null;
          if(!snap||!last.completed_at||new Date(String(snap.observed_at)).getTime()<=new Date(String(last.completed_at)).getTime()||
             Number(observed?.group)!==group||(last.result as {readBackConfirmed?:boolean}|null)?.readBackConfirmed!==true)
            return res.status(409).json({error:"PREVIOUS_COMMAND_AWAITING_VERIFIED_SNAPSHOT",command_id:last.command_id});
        }
      }
      const queued=await db.transaction(async tx=>{
        let payload:any={expectedUid,expectedName};
        // Manual suspension of a verified paid nonmember entitlement means
        // "end this entitlement now", not merely move the shared device user
        // temporarily to Group 2. Otherwise the automatic worker would see the
        // still-live grant and immediately reactivate it after the manual ACK.
        if(commandType==="SUSPEND_USER"){
          const grants=await tx.execute(sql`SELECT a.access_id
            FROM sport_center.x904_nonmember_daily_access a
            JOIN sport_center.sport_payments p ON p.id=a.payment_id AND p.booking_id=a.booking_id
            WHERE a.device_serial=${expectedSerial} AND a.user_pin=${userPin}
              AND a.device_uid=${expectedUid} AND a.verified_name=${expectedName}
              AND a.verification_state='verified' AND a.access_state='active'
              AND a.activated_at IS NOT NULL AND p.status::text='confirmed'
            FOR UPDATE OF a`);
          if(grants.rows.length>1) throw new Error("AMBIGUOUS_ACTIVE_NONMEMBER_GRANT");
          if(grants.rows.length===1){
            const accessId=Number((grants.rows[0] as any).access_id);
            await tx.execute(sql`UPDATE sport_center.x904_nonmember_daily_access
              SET access_state='review_required'
              WHERE access_id=${accessId} AND access_state='active'`);
            payload={...payload,source:"MANUAL_NONMEMBER_ACCESS_CLOSE",accessId};
          }
        }
        const result=await tx.execute(sql`INSERT INTO sport_center.x904_user_commands
          (device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
          VALUES (${expectedSerial},${commandType},${userPin},
            ${JSON.stringify(payload)}::jsonb,${actor.userId},${idempotencyKey})
          ON CONFLICT (idempotency_key) DO NOTHING RETURNING command_id`);
        return result.rows;
      });
      if(!queued.length) return res.status(409).json({error:"DUPLICATE_COMMAND"});
      return res.status(202).json({command_id:queued[0].command_id,state:"queued"});
    }catch{return res.status(503).json({error:"MANUAL_ACCESS_QUEUE_UNAVAILABLE"});}
  }
  const isCreate=commandType==="CREATE_USER";
  const requiresExisting=commandType==="UPDATE_USER" || commandType==="DELETE_USER";
  const safeDisplay=(v:unknown)=>typeof v==="string" && /^[A-Za-z0-9 ._-]{2,24}$/.test(v);
  if (!(["CREATE_USER","UPDATE_USER","DELETE_USER"].includes(commandType)) ||
      typeof userPin !== "string" || !/^[0-9]{1,8}$/.test(userPin) ||
      expectedSerial !== "TDBD234200545" || confirmPin !== userPin ||
      typeof idempotencyKey !== "string" || !/^[a-zA-Z0-9_-]{16,96}$/.test(idempotencyKey) ||
      (commandType !== "DELETE_USER" && !safeDisplay(name)) ||
      (requiresExisting && (!Number.isSafeInteger(expectedUid) || expectedUid < 1 || expectedUid >= 65535 ||
        !safeDisplay(expectedName))) ||
      (isCreate && (expectedUid != null || expectedName != null))) {
    return res.status(400).json({error:"INVALID_USER_COMMAND"});
  }
  try {
    // A cancelled historical command must not block a new request. Reuse only
    // an active command for the same physical PIN and UID.
    if (commandType==="DELETE_USER") {
      const active=await db.execute(sql`SELECT command_id,state
        FROM sport_center.x904_user_commands
        WHERE device_serial=${expectedSerial} AND command_type='DELETE_USER'
          AND user_pin=${userPin} AND payload->>'expectedUid'=${String(expectedUid)}
          AND state IN ('queued','claimed')
        ORDER BY created_at ASC LIMIT 1`);
      if (active.rows.length) return res.status(202).json({
        command_id:active.rows[0].command_id,state:active.rows[0].state,reused:true
      });
    }
    const r=await db.execute(sql`INSERT INTO sport_center.x904_user_commands
      (device_serial, command_type, user_pin, payload, requested_by, idempotency_key)
      VALUES (${expectedSerial}, ${commandType}, ${userPin}, ${JSON.stringify({name:commandType==='DELETE_USER'?null:name.trim(),expectedUid:requiresExisting?expectedUid:null,expectedName:requiresExisting?expectedName:null})}::jsonb,
              ${actor.userId}, ${idempotencyKey})
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING command_id`);
    if (!r.rows.length) return res.status(409).json({error:"DUPLICATE_COMMAND"});
    return res.status(202).json({command_id:r.rows[0].command_id,state:"queued"});
  } catch { return res.status(503).json({error:"USER_COMMAND_QUEUE_UNAVAILABLE"}); }
});


// Browser-independent, fail-closed delete batch. Staged behind a separate readiness flag.
router.post("/admin/gym-x904/delete-batches",adminMiddleware,async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 const actor=(req as any).user;
 if(!actor||!["owner","super_admin"].includes(actor.role))return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
 if(process.env.GYM_X904_DURABLE_BULK_ENABLED!=="true"||process.env.GYM_X904_USER_WRITE_ENABLED!=="true"||process.env.GYM_X904_USER_DELETE_ENABLED!=="true")
   return res.status(503).json({error:"DURABLE_DELETE_NOT_READY"});
 const {targets,idempotencyKey,expectedSerial}=req.body??{};
 if(expectedSerial!=="TDBD234200545"||!Array.isArray(targets)||targets.length<1||targets.length>25||
    typeof idempotencyKey!=="string"||!/^[a-zA-Z0-9_-]{16,96}$/.test(idempotencyKey)||
    !targets.every((t:unknown)=>{if(!t||typeof t!=="object")return false;const x=t as Record<string,unknown>;
      return typeof x.userPin==="string"&&/^[0-9]{1,8}$/.test(x.userPin)&&
        Number.isSafeInteger(x.expectedUid)&&Number(x.expectedUid)>0&&Number(x.expectedUid)<65535&&
        typeof x.expectedName==="string"&&/^[A-Za-z0-9 ._-]{0,24}$/.test(x.expectedName);})||
    new Set(targets.map((t:{userPin:string})=>t.userPin)).size!==targets.length)
   return res.status(400).json({error:"INVALID_BATCH_TARGETS"});
 const batchId=randomUUID();
 try{
  // Idempotent replay after a browser timeout: return the original job only when
  // the authenticated owner and exact ordered PIN/UID/name list match.
  const existing=await db.execute(sql`SELECT b.batch_id AS "batchId",
    COALESCE(jsonb_agg(jsonb_build_object('userPin',q.user_pin,
      'expectedUid',(q.payload->>'expectedUid')::integer,
      'expectedName',q.payload->>'expectedName') ORDER BY q.batch_order)
      FILTER (WHERE q.command_id IS NOT NULL),'[]'::jsonb) AS targets
    FROM sport_center.x904_delete_batches b
    LEFT JOIN sport_center.x904_user_commands q ON q.batch_id=b.batch_id
    WHERE b.idempotency_key=${idempotencyKey}
      AND b.requested_by=${actor.userId} AND b.device_serial='TDBD234200545'
    GROUP BY b.batch_id`);
  if(existing.rows.length){
    const prior=existing.rows[0] as {batchId:string;targets:unknown};
    if(!Array.isArray(prior.targets) ||
       JSON.stringify(prior.targets.map((t:any)=>({userPin:t.userPin,expectedUid:t.expectedUid,expectedName:t.expectedName})))!==JSON.stringify(targets))
      return res.status(409).json({error:"IDEMPOTENCY_KEY_TARGET_MISMATCH"});
    return res.status(200).json({batchId:prior.batchId,state:"accepted",count:targets.length,replayed:true});
  }
  const result=await db.execute(sql`
   WITH supplied AS (
    SELECT value->>'userPin' AS pin,(value->>'expectedUid')::integer AS uid,
      value->>'expectedName' AS display_name,ord::integer AS sequence
    FROM jsonb_array_elements(${JSON.stringify(targets)}::jsonb) WITH ORDINALITY AS t(value,ord)
   ), verified AS (
    SELECT s.* FROM supplied s JOIN sport_center.gym_x904_lan_users u
     ON u.device_serial='TDBD234200545' AND u.user_pin=s.pin AND u.device_uid=s.uid
       AND u.display_name=s.display_name AND u.device_role=0
     JOIN sport_center.gym_x904_lan_state active_snapshot
       ON active_snapshot.device_serial=u.device_serial
       AND u.last_seen_snapshot=active_snapshot.last_snapshot_id
    WHERE NOT EXISTS (SELECT 1 FROM sport_center.x904_user_commands q
      WHERE q.device_serial='TDBD234200545' AND q.user_pin=s.pin AND q.state IN ('queued','claimed'))
   ), batch AS (
    INSERT INTO sport_center.x904_delete_batches(batch_id,device_serial,requested_by,idempotency_key)
    SELECT ${batchId}::uuid,'TDBD234200545',${actor.userId},${idempotencyKey}
    WHERE (SELECT count(*) FROM verified)=${targets.length}
    RETURNING batch_id
   ), commands AS (
    INSERT INTO sport_center.x904_user_commands
     (device_serial,command_type,user_pin,payload,requested_by,idempotency_key,batch_id,batch_order)
    SELECT 'TDBD234200545','DELETE_USER',v.pin,
     jsonb_build_object('name',NULL,'expectedUid',v.uid,'expectedName',v.display_name),
     ${actor.userId},(${batchId}::text||':'||v.sequence::text),b.batch_id,v.sequence
    FROM verified v CROSS JOIN batch b ORDER BY v.sequence RETURNING command_id
   )
   SELECT (SELECT batch_id FROM batch) AS batch_id,(SELECT count(*) FROM commands) AS command_count`);
  const row=result.rows[0] as {batch_id?:string;command_count?:number|string}|undefined;
  if(!row?.batch_id||Number(row.command_count)!==targets.length)
    return res.status(409).json({error:"TARGET_CHANGED_OR_PENDING_COMMAND"});
  return res.status(202).json({batchId:row.batch_id,state:"queued",count:targets.length});
 }catch(error){
  // A database failure is not the same as an idempotency conflict. Preserve
  // the DB diagnostic server-side without exposing SQL, names or PINs to clients.
  const code=typeof (error as {code?:unknown})?.code==="string" ? (error as {code:string}).code : "UNKNOWN";
  console.error("[X904_BATCH_DELETE_INSERT_FAILED]", {dbCode:code});
  return res.status(503).json({error:"BATCH_QUEUE_UNAVAILABLE"});
 }
});

router.get("/admin/gym-x904/delete-batches",adminMiddleware,async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 const actor=(req as any).user;
 if(!actor||!["owner","super_admin"].includes(actor.role))return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
 try{
  const batches=await db.execute(sql`SELECT batch_id AS "batchId",created_at AS "createdAt"
    FROM sport_center.x904_delete_batches
    WHERE requested_by=${actor.userId} AND device_serial='TDBD234200545'
    ORDER BY created_at DESC LIMIT 5`);
  const ids=batches.rows.map((r:any)=>r.batchId);
  if(!ids.length)return res.json({batches:[]});
  const commands=await db.execute(sql`SELECT batch_id AS "batchId",user_pin AS "userPin",
    payload->>'expectedName' AS "name",payload->>'expectedUid' AS "uid",
    batch_order AS "order",
    CASE WHEN state='claimed' AND leased_until<=now() THEN 'needs_review' ELSE state END AS state,result
    FROM sport_center.x904_user_commands
    WHERE batch_id IN (SELECT batch_id FROM sport_center.x904_delete_batches
      WHERE requested_by=${actor.userId} AND device_serial='TDBD234200545'
      ORDER BY created_at DESC LIMIT 5)
    ORDER BY batch_id,batch_order`);
  return res.json({batches:batches.rows.map((b:any)=>({
    ...b,commands:commands.rows.filter((c:any)=>c.batchId===b.batchId)
  }))});
 }catch{return res.status(503).json({error:"BATCH_HISTORY_UNAVAILABLE"});}
});

router.get("/admin/gym-x904/delete-batches/:batchId",adminMiddleware,async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 const actor=(req as any).user;
 if(!actor||!["owner","super_admin"].includes(actor.role))return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
 const batchId=String(req.params.batchId??"");
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId))
   return res.status(400).json({error:"INVALID_BATCH_ID"});
 try{
  const r=await db.execute(sql`SELECT q.user_pin AS "userPin",q.payload->>'expectedName' AS "name",
    q.payload->>'expectedUid' AS "uid",q.batch_order AS "order",
    CASE WHEN q.state='claimed' AND q.leased_until<=now() THEN 'needs_review' ELSE q.state END AS state,
    q.created_at AS "createdAt",
    q.completed_at AS "completedAt",q.result
    FROM sport_center.x904_delete_batches b
    JOIN sport_center.x904_user_commands q ON q.batch_id=b.batch_id
    WHERE b.batch_id=${batchId}::uuid AND b.requested_by=${actor.userId}
    ORDER BY q.batch_order`);
  if(!r.rows.length)return res.status(404).json({error:"BATCH_NOT_FOUND"});
  const commands=r.rows as Array<{state:string}>;
  const state=commands.every(x=>x.state==="completed")?"completed":
    commands.some(x=>x.state==="failed"||x.state==="cancelled"||x.state==="needs_review")?"stopped":
    commands.some(x=>x.state==="claimed")?"processing":"queued";
  return res.json({batchId,state,commands});
 }catch{return res.status(503).json({error:"BATCH_STATUS_UNAVAILABLE"});}
});

// Membership badge evidence: a completed automatic SUSPEND_USER is insufficient
// without a newer physical SDK snapshot confirming the correct UID in group 2.
// Never infer machine suspension from membership expiry or an old ACK.
router.get("/admin/gym-x904/confirmed-auto-suspensions", adminMiddleware, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const result = await db.execute(sql`
      WITH latest AS (
        SELECT DISTINCT ON ((payload->>'membershipId')::integer)
          (payload->>'membershipId')::integer AS membership_id,
          command_id, user_pin, command_type, state, completed_at,
          result, payload
        FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545'
          AND payload->>'source'='AUTO_MEMBERSHIP_PAYMENT'
          AND payload->>'membershipId' ~ '^[0-9]+$'
          AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
        ORDER BY (payload->>'membershipId')::integer, created_at DESC
      ), latest_snapshot AS (
        SELECT observed_at, users FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545'
        ORDER BY snapshot_id DESC LIMIT 1
      )
      SELECT c.membership_id,c.command_id,c.user_pin,c.completed_at
      FROM latest c CROSS JOIN latest_snapshot s
      JOIN sport_center.x904_automatic_entitlement_events e
        ON e.event_id::text=c.payload->>'eventId' AND e.membership_id=c.membership_id
      JOIN sport_center.gym_x904_member_mapping mp
        ON mp.membership_id=c.membership_id AND mp.user_pin=c.user_pin
        AND mp.status='verified' AND mp.device_serial='TDBD234200545'
      WHERE c.command_type='SUSPEND_USER' AND c.state='completed'
        AND c.result->>'readBackConfirmed'='true'
        AND e.state='processed' AND e.result->>'status'='readback_confirmed'
        AND s.observed_at > c.completed_at
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.users) u
          WHERE u->>'pin'=c.user_pin AND u->>'name'=c.payload->>'expectedName'
            AND u->>'role'='0' AND u->>'group'='2'
            AND u->>'enabled'='true'
        )
    `);
    res.json({ confirmed: result.rows });
  } catch (error) {
    console.error("[x904-auto] badge-evidence-query-failed",
      error instanceof Error ? error.message.slice(0,240) : "unknown");
    res.status(503).json({ error: "X904_SUSPEND_EVIDENCE_UNAVAILABLE" });
  }
});

// Expose feature readiness without exposing connector credentials or permitting writes.
router.get("/admin/gym-x904/user-command/capabilities",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const role=(req as any).user?.role;
  const allowed=role==="owner" || role==="super_admin";
  const nonmemberWorkerReadiness=allowed?getX904NonmemberWorkerReadiness():null;
  // Read-only Owner diagnostic. This reports CONFIGURATION ONLY, never
  // represents a running scheduler or a physical Group 2 read-back.
  const newUserGates=[
    ["NEW_USER_AUTOMATION_OFF",process.env.GYM_X904_NEW_USER_DEFAULT_SUSPEND_ENABLED==="true"],
    ["NONMEMBER_WORKER_OFF",process.env.GYM_X904_NONMEMBER_ACCESS_ENABLED==="true"],
    ["GROUP_WORKER_OFF",process.env.GYM_X904_MANUAL_ACCESS_ENABLED==="true"],
    ["DEVICE_WRITE_GATE_OFF",process.env.GYM_X904_USER_WRITE_ENABLED==="true"],
    ["AUTOMATION_ACTOR_MISSING",/^[1-9][0-9]*$/.test(process.env.GYM_X904_AUTOMATIC_REQUESTED_BY??"")],
  ] as const;
  const baselineText=process.env.GYM_X904_NEW_USER_BASELINE_AT??"";
  const baselineAt=Date.parse(baselineText);
  const baselineValid=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(baselineText) &&
    Number.isFinite(baselineAt) && baselineAt<=Date.now();
  const newUserReasons:string[]=newUserGates.filter(([,on])=>!on).map(([code])=>code);
  if(!baselineValid)newUserReasons.push("ENROLLMENT_BASELINE_INVALID_OR_FUTURE");
  const newUserSuspendConfiguration=allowed?{
    configured:newUserReasons.length===0,
    reasons:newUserReasons,
    verifiedDeviceReadback:false,
    note:"Configuration only; device ACK and fresh Group 2 snapshot required for PASS",
  }:null;
  if(nonmemberWorkerReadiness){
    // Catch the real recurring failure: physically collected, paid VIS has no
    // activation command after the normal 60s worker cadence plus margin.
    // Read-only; no activation, payment, audit mutation or fake machine ACK.
    try {
      const health=await db.execute(sql`WITH latest AS (
        SELECT observed_at,user_count,users FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1
      ) SELECT EXISTS(SELECT 1 FROM latest WHERE observed_at BETWEEN now()-interval '5 minutes' AND now()
        AND CASE WHEN jsonb_typeof(users)='array' THEN jsonb_array_length(users)=user_count AND user_count>0 ELSE false END) AS fresh,
        (SELECT count(*)::int FROM sport_center.x904_nonmember_daily_access a
          WHERE a.device_serial='TDBD234200545' AND a.verification_state='verified'
          AND a.activated_at IS NOT NULL AND a.access_state IN ('active','pending','review_required')
          AND LEAST(a.expires_at,a.activated_at+interval '12 hours',
            ((a.activated_at AT TIME ZONE 'Asia/Jakarta')::date+time '23:00') AT TIME ZONE 'Asia/Jakarta')
            < now()-interval '5 minutes') AS overdue_suspend`);
      if(health.rows[0]?.fresh!==true) nonmemberWorkerReadiness.reasons.push("X904_ACCESS_SNAPSHOT_STALE_OR_INCOMPLETE");
      if(Number(health.rows[0]?.overdue_suspend??0)>0) nonmemberWorkerReadiness.reasons.push("X904_PAID_ACCESS_SUSPEND_OVERDUE");
      if(nonmemberWorkerReadiness.reasons.length) nonmemberWorkerReadiness.readyForVis002Processing=false;
      const overdue=await db.execute(sql`SELECT count(*)::int AS count
        FROM sport_center.x904_nonmember_daily_access a
        JOIN sport_center.sport_bookings b ON b.id=a.booking_id
        JOIN sport_center.sport_payments p ON p.id=a.payment_id AND p.booking_id=a.booking_id
        JOIN sport_center.gym_vis_card_reservations r ON r.booking_id=a.booking_id
        WHERE a.device_serial='TDBD234200545' AND a.identity_type='card'
          AND a.verification_state='verified' AND a.access_state='pending'
          AND a.activated_at IS NULL AND p.status::text='confirmed'
          AND b.status::text IN ('confirmed','completed')
          AND b.booking_date=(now() AT TIME ZONE 'Asia/Jakarta')::date::text
          AND r.state='collected' AND r.collected_at <= now()-interval '90 seconds'
          AND (now() AT TIME ZONE 'Asia/Jakarta')::time >= time '06:00'
          AND (now() AT TIME ZONE 'Asia/Jakarta')::time < time '23:00'
          AND NOT EXISTS (SELECT 1 FROM sport_center.x904_user_commands c
            WHERE c.device_serial=a.device_serial AND c.user_pin=a.user_pin
              AND c.command_type='ACTIVATE_USER'
              AND c.payload->>'accessId'=a.access_id::text)`);
      if(Number(overdue.rows[0]?.count??0)>0){
        nonmemberWorkerReadiness.reasons.push("COLLECTED_PAID_VIS_STALLED_WITHOUT_ACTIVATE_COMMAND");
        nonmemberWorkerReadiness.readyForVis002Processing=false;
      }
      const staleAck=await db.execute(sql`SELECT count(DISTINCT a.access_id)::int AS count
        FROM sport_center.x904_nonmember_daily_access a
        JOIN sport_center.x904_user_commands c
          ON c.device_serial=a.device_serial AND c.user_pin=a.user_pin
          AND c.payload->>'accessId'=a.access_id::text
          AND c.command_type='ACTIVATE_USER' AND c.state='completed'
          AND c.result->>'readBackConfirmed'='true'
          AND c.result->>'afterGroup'='1'
          AND c.result->>'deviceUid'=a.device_uid::text
        JOIN LATERAL (
          SELECT observed_at,users FROM sport_center.gym_x904_access_snapshots
          WHERE device_serial=a.device_serial
          ORDER BY observed_at DESC,snapshot_id DESC LIMIT 1
        ) s ON true
        WHERE a.device_serial='TDBD234200545'
          AND a.verification_state='verified' AND a.access_state='pending'
          AND a.activated_at IS NULL AND c.completed_at < now()-interval '2 minutes'
          AND s.observed_at>c.completed_at
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.users) u
            WHERE u->>'pin'=a.user_pin AND u->>'group'='1'
              AND u->>'enabled'='true' AND u->>'role'='0')`);
      if(Number(staleAck.rows[0]?.count??0)>0){
        nonmemberWorkerReadiness.reasons.push("X904_GROUP1_ACK_VERIFIED_BUT_GRANT_STILL_PENDING");
        nonmemberWorkerReadiness.readyForVis002Processing=false;
      }
    } catch {
      nonmemberWorkerReadiness.reasons.push("WORKER_PENDING_GRANT_DIAGNOSTIC_UNAVAILABLE");
      nonmemberWorkerReadiness.readyForVis002Processing=false;
    }
  }
  return res.json({allowed,nonmemberWorkerReadiness,newUserSuspendConfiguration,enabled:allowed && process.env.GYM_X904_USER_WRITE_ENABLED==="true",
    deviceSerial:"TDBD234200545",manualAccessEnabled:allowed && process.env.GYM_X904_MANUAL_ACCESS_ENABLED==="true" && process.env.GYM_X904_USER_WRITE_ENABLED==="true",manualAccessReason:process.env.GYM_X904_MANUAL_ACCESS_ENABLED==="true" ? null : "VMSC_GROUP_EXECUTOR_NOT_READY",manualAccessAllEnabled:allowed && process.env.GYM_X904_MANUAL_ACCESS_ALL_ENABLED==="true" && process.env.GYM_X904_MANUAL_ACCESS_ENABLED==="true" && process.env.GYM_X904_USER_WRITE_ENABLED==="true",durableBulkEnabled:allowed && process.env.GYM_X904_DURABLE_BULK_ENABLED==="true" && process.env.GYM_X904_USER_WRITE_ENABLED==="true" && process.env.GYM_X904_USER_DELETE_ENABLED==="true",operations:(allowed && process.env.GYM_X904_MANUAL_ACCESS_ENABLED==="true" && process.env.GYM_X904_USER_WRITE_ENABLED==="true" ? ["SUSPEND_USER","ACTIVATE_USER"] : []).concat(process.env.GYM_X904_NAME_EDIT_ALL_ENABLED==="true" ? (process.env.GYM_X904_USER_DELETE_ENABLED==="true" ? ["UPDATE_USER","DELETE_USER"] : ["UPDATE_USER"]) : process.env.GYM_X904_USER_WRITE_TEST_PIN ? ["UPDATE_USER","DELETE_USER"] : ["CREATE_USER","UPDATE_USER","DELETE_USER"]),testPin:process.env.GYM_X904_USER_WRITE_TEST_PIN||null});
});

// Read-only census from authenticated VMSC SDK; never infer state from old command ACK.
router.get("/admin/gym-x904/live-access-status",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const actor=(req as any).user;
  if(!actor||!["owner","super_admin"].includes(actor.role))
    return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  try{
    const snapshots=await db.execute(sql`SELECT snapshot_id,observed_at,user_count,users
      FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial='TDBD234200545'
      ORDER BY observed_at DESC,snapshot_id DESC LIMIT 1`);
    const lan=await db.execute(sql`SELECT user_pin,device_uid,display_name,device_role
      FROM sport_center.gym_x904_lan_users WHERE device_serial='TDBD234200545'`);
    if(!snapshots.rows.length)
      return res.json({source:"device_sdk_snapshot",available:false,machineCount:null,appCount:lan.rows.length,observedAt:null,users:[]});
    const snap=snapshots.rows[0];
    const raw=Array.isArray(snap.users)?snap.users:[];
    const appByPin=new Map(lan.rows.map(x=>[String(x.user_pin),x]));
    const machinePins=new Set(raw.map((x:any)=>String(x.pin)));
    const users=raw.map((x:any)=>{
      const pin=String(x.pin);
      const app=appByPin.get(pin);
      const matches=!!app && String(app.display_name)===String(x.name) &&
        Number(app.device_role)===Number(x.role);
      return {user_pin:pin,display_name:String(x.name),device_group:Number(x.group),
        enabled:x.enabled===true,device_role:Number(x.role),
        device_uid:matches?Number(app!.device_uid):null,
        identityMatched:matches};
    });
    return res.json({source:"device_sdk_snapshot",available:true,observedAt:snap.observed_at,
      machineCount:Number(snap.user_count),appCount:lan.rows.length,
      missingInMachine:lan.rows.filter(x=>!machinePins.has(String(x.user_pin))).length,
      unmatchedIdentity:users.filter((x:any)=>!x.identityMatched).length,users});
  }catch{
    return res.status(503).json({error:"LIVE_ACCESS_SNAPSHOT_UNAVAILABLE"});
  }
});

// Last confirmed group mutation, not a live device snapshot. Unknown until a verified ACK exists.
router.get("/admin/gym-x904/manual-access-status",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const actor=(req as any).user;
  if(!actor||!["owner","super_admin"].includes(actor.role)) return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  try{
    const r=await db.execute(sql`SELECT DISTINCT ON (user_pin) user_pin,command_type,completed_at,
      (result->>'deviceUid')::integer AS device_uid,
      (result->>'afterGroup')::integer AS device_group
      FROM sport_center.x904_user_commands
      WHERE device_serial='TDBD234200545' AND state='completed'
        AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
        AND result->>'readBackConfirmed'='true'
      ORDER BY user_pin,completed_at DESC`);
    return res.json({source:"last_verified_command_ack",users:r.rows});
  }catch{return res.status(503).json({error:"MANUAL_ACCESS_STATUS_UNAVAILABLE"});}
});

// VMSC claims and receipts use scoped database SECURITY DEFINER functions.
// No public HTTP path can claim or complete a machine mutation.
// Authoritative per-PIN outstanding state, shared by authorized owners across sessions.
// ACK alone is insufficient: only a subsequent SDK snapshot at the expected group releases the UI lock.
router.get("/admin/gym-x904/manual-access-pending",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const actor=(req as any).user;
  if(!actor||!["owner","super_admin"].includes(actor.role))return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  try{
    const data=await db.execute(sql`WITH recent AS (
      SELECT DISTINCT ON (user_pin) command_id,user_pin,command_type,state,created_at,completed_at,result
      FROM sport_center.x904_user_commands
      WHERE device_serial='TDBD234200545' AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
        AND created_at>now()-interval '7 days'
      ORDER BY user_pin,created_at DESC
    ), snap AS (
      SELECT observed_at,users FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1
    ) SELECT r.command_id,r.user_pin,r.command_type,r.state,r.created_at,r.completed_at,
      r.result->>'readBackConfirmed' AS readback,
      r.result->>'afterGroup' AS after_group,
      snap.observed_at AS snapshot_at,
      (SELECT u->>'group' FROM jsonb_array_elements(snap.users) u WHERE u->>'pin'=r.user_pin LIMIT 1) AS snapshot_group
    FROM recent r CROSS JOIN snap`);
    const commands=data.rows.map((r:any)=>{
      const expected=r.command_type==="SUSPEND_USER"?2:1;
      const verified=r.state==="completed" && r.readback==="true" && Number(r.after_group)===expected &&
        Number(r.snapshot_group)===expected && r.completed_at &&
        new Date(r.snapshot_at).getTime()>new Date(r.completed_at).getTime();
      return {command_id:r.command_id,user_pin:r.user_pin,command_type:r.command_type,
        state:r.state,created_at:r.created_at,completed_at:r.completed_at,
        snapshot_at:r.snapshot_at,snapshot_group:r.snapshot_group,
        verified:!!verified,blocked:!verified && !["failed","cancelled"].includes(r.state)};
    });
    return res.json({commands});
  }catch{return res.status(503).json({error:"MANUAL_ACCESS_PENDING_UNAVAILABLE"});}
});

router.get("/admin/gym-x904/user-command-recent",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const actor=(req as any).user;
  if(!actor||!["owner","super_admin"].includes(actor.role))return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  try{
    const rows=await db.execute(sql`SELECT command_id,user_pin,command_type,state,created_at,completed_at
      FROM sport_center.x904_user_commands WHERE requested_by=${actor.userId}
        AND device_serial='TDBD234200545'
        AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
        AND created_at>now()-interval '20 minutes'
      ORDER BY created_at DESC LIMIT 1`);
    return res.json({command:rows.rows[0]??null});
  }catch{return res.status(503).json({error:"MANUAL_ACCESS_STATUS_UNAVAILABLE"});}
});

router.get("/admin/gym-x904/user-command/:commandId",adminMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const actor=(req as any).user;
  if(!actor||!["owner","super_admin"].includes(actor.role)) return res.status(403).json({error:"OWNER_OR_SUPER_ADMIN_REQUIRED"});
  const commandId=String(req.params.commandId ?? "");
  if(!/^[0-9a-f-]{36}$/i.test(commandId)) return res.status(400).json({error:"INVALID_COMMAND_ID"});
  try {
    const r=await db.execute(sql`SELECT command_id,command_type,user_pin,state,created_at,
      completed_at,result FROM sport_center.x904_user_commands
      WHERE command_id=${commandId}::uuid AND requested_by=${actor.userId}
        AND device_serial='TDBD234200545'`);
    if(!r.rows.length) return res.status(404).json({error:"COMMAND_NOT_FOUND"});
    return res.json({command:r.rows[0]});
  } catch {return res.status(503).json({error:"COMMAND_STATUS_UNAVAILABLE"});}
});

router.get("/internal/gym-x904/diagnostics/command/:commandId", async (req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const secret=process.env.X904_OC_DIAGNOSTICS_HMAC_SECRET ?? "";
  if(process.env.X904_OC_DIAGNOSTICS_ENABLED!=="true" || secret.length<48)
    return res.status(404).json({error:"DIAGNOSTICS_DISABLED"});
  const timestamp=String(req.header("x-x904-timestamp")??"");
  const nonce=String(req.header("x-x904-nonce")??"");
  const signature=String(req.header("x-x904-signature")??"");
  const commandId=String(req.params.commandId??"");
  if(!/^[0-9a-f-]{36}$/i.test(commandId) || !/^\d{13}$/.test(timestamp) ||
     !/^[a-zA-Z0-9_-]{16,96}$/.test(nonce) || !/^[a-f0-9]{64}$/i.test(signature))
    return res.status(400).json({error:"INVALID_DIAGNOSTIC_REQUEST"});
  if(Math.abs(Date.now()-Number(timestamp))>60_000)
    return res.status(401).json({error:"DIAGNOSTIC_TIMESTAMP_EXPIRED"});
  const msg=["GET","/internal/gym-x904/diagnostics/command/"+commandId,timestamp,nonce].join("\n");
  const expected=createHmac("sha256",secret).update(msg).digest("hex");
  if(!timingSafeEqual(Buffer.from(expected,"hex"),Buffer.from(signature,"hex")))
    return res.status(401).json({error:"DIAGNOSTIC_AUTH_FAILED"});
  const nonceHash=createHash("sha256").update(nonce).digest("hex");
  const requestId=randomUUID();
  try{
    const audit=await db.execute(sql`INSERT INTO sport_center.x904_diagnostic_audit
      (request_id,nonce_hash,command_id,action,result)
      VALUES (${requestId}::uuid,${nonceHash},${commandId}::uuid,'command_status','accepted')
      ON CONFLICT (nonce_hash) DO NOTHING RETURNING request_id`);
    if(!audit.rows.length)return res.status(409).json({error:"DIAGNOSTIC_REPLAY"});
    const rows=await db.execute(sql`SELECT command_id,command_type,user_pin,state,created_at,
      completed_at,result->>'errorCode' AS error_code,
      result->>'readBackConfirmed' AS readback_confirmed,
      result->>'beforeGroup' AS before_group,result->>'afterGroup' AS after_group
      FROM sport_center.x904_user_commands
      WHERE command_id=${commandId}::uuid AND device_serial='TDBD234200545'
      AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')`);
    if(!rows.rows.length)return res.status(404).json({error:"COMMAND_NOT_FOUND",requestId});
    const cmd=rows.rows[0];
    const snap=await db.execute(sql`SELECT snapshot_id,observed_at,
       (SELECT jsonb_build_object('group',u->>'group','enabled',u->>'enabled','role',u->>'role')
        FROM jsonb_array_elements(users) u WHERE u->>'pin'=${String(cmd.user_pin)} LIMIT 1) AS observed
       FROM sport_center.gym_x904_access_snapshots
       WHERE device_serial='TDBD234200545'
       ORDER BY snapshot_id DESC LIMIT 1`);
    return res.json({requestId,source:"x904_read_only_diagnostic",command:cmd,snapshot:snap.rows[0]??null});
  }catch{return res.status(503).json({error:"DIAGNOSTIC_AUDIT_OR_QUERY_UNAVAILABLE"});}
});


/**
 * Nonfinancial owner-approved payment simulation for X904 PIN 200 only.
 * This intentionally does NOT insert membership payments, bookings, invoices,
 * bank mutations, BizPortal events or Google Sheets rows.
 * Enqueueing the physical command requires fresh authenticated SDK evidence.
 */
router.post("/admin/gym-x904/pin200-payment-test", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const actor=(req as any).user;
  if(!actor || !["owner","super_admin"].includes(actor.role) ||
     !Number.isSafeInteger(Number(actor.userId)) || Number(actor.userId)<=0)
    return res.status(403).json({error:"AUTHORIZED_ADMIN_REQUIRED"});
  if(process.env.GYM_X904_PIN200_NONFINANCIAL_TEST_ENABLED!=="true" ||
     process.env.GYM_X904_USER_WRITE_ENABLED!=="true" ||
     process.env.GYM_X904_MANUAL_ACCESS_ENABLED!=="true" ||
     process.env.GYM_X904_MANUAL_ACCESS_TEST_PIN!=="200")
    return res.status(503).json({error:"NONFINANCIAL_TEST_DISABLED"});
  const {testReference,commandType,confirmPin,simulationAccepted}=req.body??{};
  if(typeof testReference!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(testReference) ||
     !["SUSPEND_USER","ACTIVATE_USER"].includes(commandType) ||
     confirmPin!=="200" || simulationAccepted!==true ||
     req.body?.amount!==undefined || req.body?.membershipId!==undefined)
    return res.status(400).json({error:"INVALID_NONFINANCIAL_TEST_APPROVAL"});
  const key="pin200-nonfinancial-"+createHash("sha256").update(testReference.toLowerCase()+":"+commandType).digest("hex").slice(0,48);
  try{
    const response=await db.transaction(async tx=>{
      // Serialize approvals for this physical user; avoid racing another approval.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904200)`);
      const prior=await tx.execute(sql`SELECT command_id,state FROM sport_center.x904_user_commands
        WHERE idempotency_key=${key} LIMIT 1`);
      if(prior.rows.length)return {kind:"duplicate",command:prior.rows[0]};
      const pending=await tx.execute(sql`SELECT command_id FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin='200'
          AND state IN ('queued','claimed') LIMIT 1`);
      if(pending.rows.length)return {kind:"held",reason:"PIN200_COMMAND_IN_PROGRESS"};
      const identity=await tx.execute(sql`SELECT device_uid,display_name,device_role
        FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin='200'`);
      if(identity.rows.length!==1 || Number(identity.rows[0].device_uid)!==337 ||
         String(identity.rows[0].display_name)!=="TEST SUSPEND X904" ||
         Number(identity.rows[0].device_role)!==0)
        return {kind:"held",reason:"PIN200_IDENTITY_UNVERIFIED"};
      const snapshots=await tx.execute(sql`SELECT snapshot_id,observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545'
        ORDER BY snapshot_id DESC LIMIT 1`);
      const snap=snapshots.rows[0];
      if(!snap)return {kind:"held",reason:"SNAPSHOT_MISSING"};
      const age=Date.now()-new Date(String(snap.observed_at)).getTime();
      const users=Array.isArray(snap.users)?snap.users:[];
      const matched=users.filter((u:any)=>String(u.pin)==="200" &&
        String(u.name)==="TEST SUSPEND X904" && Number(u.role)===0);
      if(age<0 || age>300000 || users.length!==Number(snap.user_count) ||
         matched.length!==1 || matched[0].enabled!==true ||
         !((commandType==="SUSPEND_USER" && Number(matched[0].group)===1) ||
           (commandType==="ACTIVATE_USER" && Number(matched[0].group)===2)))
        return {kind:"held",reason:"FRESH_SNAPSHOT_OR_STATE_REQUIRED"};
      const last=await tx.execute(sql`SELECT state,completed_at,result
        FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin='200'
          AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
        ORDER BY created_at DESC LIMIT 1`);
      if(last.rows.length){
        const previous=last.rows[0];
        if(previous.state!=="completed" ||
           (previous.result as any)?.readBackConfirmed!==true ||
           !previous.completed_at ||
           new Date(String(snap.observed_at)).getTime()<=new Date(String(previous.completed_at)).getTime())
          return {kind:"held",reason:"PREVIOUS_COMMAND_NEEDS_VERIFIED_READBACK"};
      }
      const payload=JSON.stringify({expectedUid:337,expectedName:"TEST SUSPEND X904",
        source:"NONFINANCIAL_ADMIN_PAYMENT_SIMULATION",testReference,
        noMembershipPayment:true,noAccountingProjection:true});
      const inserted=await tx.execute(sql`INSERT INTO sport_center.x904_user_commands
        (device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
        VALUES ('TDBD234200545',${commandType},'200',${payload}::jsonb,
          ${Number(actor.userId)},${key})
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING command_id`);
      if(!inserted.rows.length)return {kind:"duplicate",command:null};
      return {kind:"queued",command:inserted.rows[0]};
    });
    if(response.kind==="held")return res.status(409).json({error:response.reason});
    return res.status(response.kind==="queued"?202:200).json({
      state:response.kind,command:response.command,
      financialTransaction:false,pin:"200",deviceUid:337});
  }catch(reqError){
    req.log.error({err:reqError},"[x904] isolated nonfinancial approval failed");
    return res.status(503).json({error:"PIN200_TEST_QUEUE_UNAVAILABLE"});
  }
});

/** Isolated VIS006 physical command test; never inserts payment or booking records. */
router.post("/admin/gym-x904/vis006-nonfinancial-test", adminMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const actor=(req as any).user;
  if(!actor || !["owner","super_admin"].includes(actor.role) ||
     !Number.isSafeInteger(Number(actor.userId)) || Number(actor.userId)<=0)
    return res.status(403).json({error:"AUTHORIZED_ADMIN_REQUIRED"});
  if(process.env.GYM_X904_VIS006_NONFINANCIAL_TEST_ENABLED!=="true" ||
     process.env.GYM_X904_USER_WRITE_ENABLED!=="true" ||
     process.env.GYM_X904_MANUAL_ACCESS_ENABLED!=="true" ||
     process.env.GYM_X904_NONMEMBER_ONLY_PIN!=="15")
    return res.status(503).json({error:"NONFINANCIAL_TEST_DISABLED"});
  const {testReference,commandType,confirmPin,simulationAccepted}=req.body??{};
  if(typeof testReference!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(testReference) ||
     !["SUSPEND_USER","ACTIVATE_USER"].includes(commandType) ||
     confirmPin!=="15" || simulationAccepted!==true ||
     req.body?.amount!==undefined || req.body?.membershipId!==undefined || req.body?.paymentId!==undefined)
    return res.status(400).json({error:"INVALID_NONFINANCIAL_TEST_APPROVAL"});
  const key="vis006-nonfinancial-"+createHash("sha256").update(testReference.toLowerCase()+":"+commandType).digest("hex").slice(0,48);
  try{
    const response=await db.transaction(async tx=>{
      // Serialize approvals for this physical user; avoid racing another approval.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(904215)`);
      const prior=await tx.execute(sql`SELECT command_id,state FROM sport_center.x904_user_commands
        WHERE idempotency_key=${key} LIMIT 1`);
      if(prior.rows.length)return {kind:"duplicate",command:prior.rows[0]};
      const pending=await tx.execute(sql`SELECT command_id FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin='15'
          AND state IN ('queued','claimed') LIMIT 1`);
      if(pending.rows.length)return {kind:"held",reason:"VIS006_COMMAND_IN_PROGRESS"};
      const identity=await tx.execute(sql`SELECT device_uid,display_name,device_role
        FROM sport_center.gym_x904_lan_users
        WHERE device_serial='TDBD234200545' AND user_pin='15'`);
      if(identity.rows.length!==1 || Number(identity.rows[0].device_uid)!==15 ||
         String(identity.rows[0].display_name)!=="VIS 006" ||
         Number(identity.rows[0].device_role)!==0)
        return {kind:"held",reason:"VIS006_IDENTITY_UNVERIFIED"};
      const snapshots=await tx.execute(sql`SELECT snapshot_id,observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545'
        ORDER BY snapshot_id DESC LIMIT 1`);
      const snap=snapshots.rows[0];
      if(!snap)return {kind:"held",reason:"SNAPSHOT_MISSING"};
      const age=Date.now()-new Date(String(snap.observed_at)).getTime();
      const users=Array.isArray(snap.users)?snap.users:[];
      const matched=users.filter((u:any)=>String(u.pin)==="15" &&
        String(u.name)==="VIS 006" && Number(u.role)===0);
      if(age<0 || age>300000 || users.length!==Number(snap.user_count) ||
         matched.length!==1 || matched[0].enabled!==true ||
         !((commandType==="SUSPEND_USER" && Number(matched[0].group)===1) ||
           (commandType==="ACTIVATE_USER" && Number(matched[0].group)===2)))
        return {kind:"held",reason:"FRESH_SNAPSHOT_OR_STATE_REQUIRED"};
      const last=await tx.execute(sql`SELECT state,completed_at,result
        FROM sport_center.x904_user_commands
        WHERE device_serial='TDBD234200545' AND user_pin='15'
          AND command_type IN ('SUSPEND_USER','ACTIVATE_USER')
        ORDER BY created_at DESC LIMIT 1`);
      if(last.rows.length){
        const previous=last.rows[0];
        if(previous.state!=="completed" ||
           (previous.result as any)?.readBackConfirmed!==true ||
           !previous.completed_at ||
           new Date(String(snap.observed_at)).getTime()<=new Date(String(previous.completed_at)).getTime())
          return {kind:"held",reason:"PREVIOUS_COMMAND_NEEDS_VERIFIED_READBACK"};
      }
      const payload=JSON.stringify({expectedUid:15,expectedName:"VIS 006",
        source:"NONFINANCIAL_VIS006_PHYSICAL_TEST",testReference,
        noMembershipPayment:true,noAccountingProjection:true});
      const inserted=await tx.execute(sql`INSERT INTO sport_center.x904_user_commands
        (device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
        VALUES ('TDBD234200545',${commandType},'15',${payload}::jsonb,
          ${Number(actor.userId)},${key})
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING command_id`);
      if(!inserted.rows.length)return {kind:"duplicate",command:null};
      return {kind:"queued",command:inserted.rows[0]};
    });
    if(response.kind==="held")return res.status(409).json({error:response.reason});
    return res.status(response.kind==="queued"?202:200).json({
      state:response.kind,command:response.command,
      financialTransaction:false,pin:"15",deviceUid:15});
  }catch(reqError){
    req.log.error({err:reqError},"[x904] isolated nonfinancial approval failed");
    return res.status(503).json({error:"VIS006_TEST_QUEUE_UNAVAILABLE"});
  }
});

export default router;
