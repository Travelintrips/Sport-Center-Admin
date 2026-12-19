import { sql } from "drizzle-orm";

// Only current machine-confirmed, unowned cards may be selected for new bookings.
// The same query is repeated under the VIS + X904 advisory locks before insertion.
export function adminVisAvailableCardsSql() {
  return sql`WITH cards(code,pin,uid) AS (
      VALUES ('VIS001','78',338),('VIS002','90',339),('VIS003','13',13),
             ('VIS004','17',17),('VIS005','11',11),('VIS006','15',15)
    ), latest AS (
      SELECT observed_at,user_count,users FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1
    )
    SELECT c.code,min(u.display_name) AS machine_name FROM cards c
    JOIN sport_center.gym_x904_lan_users u
      ON u.device_serial='TDBD234200545' AND u.user_pin=c.pin
      AND u.device_uid=c.uid AND u.device_role=0
      AND regexp_replace(upper(u.display_name),'[[:space:]]+','','g')=c.code
    CROSS JOIN latest s
    WHERE s.observed_at<=now() AND s.observed_at>=now()-interval '5 minutes'
      AND jsonb_typeof(s.users)='array' AND jsonb_array_length(s.users)=s.user_count
      AND (SELECT count(*) FROM jsonb_array_elements(s.users) su WHERE su->>'pin'=c.pin)=1
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.users) su
        WHERE su->>'pin'=c.pin AND su->>'group'='2' AND su->>'role'='0'
          AND su->>'enabled'='true'
          AND regexp_replace(upper(coalesce(su->>'name','')),'[[:space:]]+','','g')=c.code)
      AND NOT EXISTS (SELECT 1 FROM sport_center.gym_vis_card_reservations r
        WHERE r.device_serial='TDBD234200545' AND (r.card_code=c.code OR r.user_pin=c.pin)
          AND r.state IN ('reserved','collected'))
      AND NOT EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access a
        WHERE a.device_serial='TDBD234200545' AND a.user_pin=c.pin
          AND a.access_state IN ('pending','active','review_required'))
      AND NOT EXISTS (SELECT 1 FROM sport_center.gym_x904_member_mapping m
        WHERE m.device_serial='TDBD234200545' AND m.user_pin=c.pin)
      AND NOT EXISTS (SELECT 1 FROM sport_center.x904_user_commands cmd
        WHERE cmd.device_serial='TDBD234200545' AND cmd.user_pin=c.pin
          AND cmd.state IN ('queued','claimed'))
    GROUP BY c.code HAVING count(*)=1
    ORDER BY c.code`;
}

// Alias a is a competing grant, not the old reservation's grant.
// A newer direct-admin pending/unverified card grant cannot activate the
// machine and has never acquired custody. It must NOT prevent recording
// the old physical return after old grant expiry + exact suspend ACK.
// Never ignore a verified, activated, commanded, mismatched or collected grant.
// Keep the newer grant intact: it still blocks allocation to a third booking.
export function blocksAdminVisReturnSql(old: {
  bookingId: number; cardCode: string; deviceUid: number; expiredActivated: boolean;
}) {
  return sql`NOT COALESCE((
    ${old.expiredActivated} AND a.booking_id<>${old.bookingId}
    AND a.access_state='pending' AND a.verification_state='pending'
    AND a.identity_type='card' AND a.identity_label=${old.cardCode}
    AND a.device_uid=${old.deviceUid} AND a.activated_at IS NULL
    AND EXISTS (SELECT 1 FROM sport_center.sport_bookings next
      WHERE next.id=a.booking_id AND next.source='admin')
    AND NOT EXISTS (SELECT 1 FROM sport_center.gym_vis_card_reservations next_r
      WHERE next_r.booking_id=a.booking_id AND next_r.state IN ('reserved','collected'))
    AND NOT EXISTS (SELECT 1 FROM sport_center.x904_user_commands next_c
      WHERE next_c.device_serial=a.device_serial AND next_c.payload->>'accessId'=a.access_id::text)
  ), false)`;
}
