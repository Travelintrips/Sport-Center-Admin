import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("Admin Lapangan direct Gym booking: payment -> PIN/VIS -> X904 -> suspend", () => {
  const bookingRoute = readFileSync(join(process.cwd(), "src/routes/bookings.ts"), "utf8");
  const worker = readFileSync(join(process.cwd(), "src/services/x904NonmemberDailyAccessWorker.ts"), "utf8");
  const paymentGate = readFileSync(join(process.cwd(), "migrations/20261110_admin_booking_vis_payment_handover_gate.sql"), "utf8");
  const adminDetail = readFileSync(join(process.cwd(), "src/routes/waBookingsAdmin.ts"), "utf8");
  const adminUi = readFileSync(join(process.cwd(), "../sport-center/src/pages/admin/Bookings.tsx"), "utf8");

  test("direct admin VIS creates pending verification, ordinary verified PIN keeps its existing path", () => {
    expect(bookingRoute).toContain("verifiedX904Identity.identityType === 'card' ? 'pending' : 'verified'");
    expect(bookingRoute).toContain("'pending')`");
    expect(bookingRoute).toContain("x904_verified_nonmember_identities");
    expect(bookingRoute).toContain("gym_x904_member_mapping");
  });

  test("confirmed payment does not itself verify physical handover on admin VIS", () => {
    expect(paymentGate).toContain("b.source=''admin''");
    expect(paymentGate).toContain("identity_type=''card''");
    expect(paymentGate).toContain("THEN ''pending'' ELSE ''verified''");
    expect(paymentGate).toContain("ADMIN_VIS_PAYMENT_TRIGGER_DRIFT");
    expect(paymentGate).toContain("1bef278ae9e71a7322776edc0b7408e1");
    expect(paymentGate).toContain("c4520dc7d76f5082b5f33b74dce13edf");
    expect(paymentGate).not.toMatch(/GRANT ALL|DISABLE ROW LEVEL SECURITY|DROP POLICY/i);
  });

  test("only authenticated operator can explicitly attest card handover", () => {
    const begin = bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-admin-card-handover"');
    const end = bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-vis-reserve"', begin);
    expect(begin).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(begin);
    const section = bookingRoute.slice(begin, end);
    expect(section).toContain("authMiddleware");
    expect(section).toContain("isOperationalBookingRole(principal)");
    expect(section).toContain("req.body?.identityChecked !== true");
    expect(section).toContain("req.body?.physicalCardHandedOver !== true");
    expect(section).toContain("b.source='admin'");
    expect(section).toContain("row.booking_status !== \"confirmed\"");
    expect(section).toContain("row.payment_status !== \"confirmed\"");
    expect(section).toContain("Number(matchingPayments.rows[0]?.n) !== 1");
    expect(section).toContain("AND source='admin' FOR UPDATE");
    expect(section).toContain("ORDER BY id FOR UPDATE");
    expect(section).toContain("FOR UPDATE OF a,b,p");
    expect(section).toContain("row.expires_at");
    expect(section).toContain("row.activated_at != null");
    expect(section).toContain("s.observed_at>=now()-interval '5 minutes'");
    expect(section).toContain("u->>'group'='2'");
    expect(section).toContain("SET verification_state='verified'");
    expect(section).toContain("GYM_ADMIN_BOOKING_CARD_PHYSICAL_HANDOVER");
    expect(section).not.toContain("tx.insert(bookingsTable)");
    expect(section).not.toContain("tx.insert(paymentsTable)");
    expect(section).not.toContain("INSERT INTO sport_center.x904_user_commands");
  });

  test("worker only processes verified paid entitlements; admin cancellation never activates X904", () => {
    expect(worker).toContain("a.verification_state='verified'");
    expect(worker).toContain("a.payment_id IS NOT NULL");
    expect(worker).toContain("a.payment_status === \"confirmed\"");
    expect(worker).toContain('a.booking_source === "admin"');
    expect(worker).toMatch(/const bookingEligible = \["confirmed",\s*"completed"\]\.includes\(String\(a\.booking_status\)\)/);
    expect(worker).toContain('const adminPaymentEligible = a.booking_source !== "admin" ||');
    expect(worker).toContain('const commandType = shouldBeActive ? "ACTIVATE_USER" : "SUSPEND_USER"');
    expect(worker).toContain("readBackConfirmed");
    expect(worker).toContain("access_state='expired'");
    expect(worker).toContain("MAX_ATTEMPTS");
  });

  test("Admin Lapangan has one visible handover control and PIN/VIS payment/access state", () => {
    expect(adminDetail).toContain("adminGymAccess");
    expect(adminUi).toContain("handoverAdminGymVisMutation");
    expect(adminUi).toContain("/x904-admin-card-handover");
    expect(adminUi).toContain("physicalCardHandedOver: true, identityChecked: true");
    expect(adminUi).toContain("adminGymAccess.paymentStatus");
    expect(adminUi).toContain("adminGymAccess.accessState");
    expect(adminUi).toContain("Konfirmasi Penyerahan VIS");
    expect(adminUi).toContain("const refreshAdminVisAfterConflict = async");
    expect(adminUi.match(/await refreshAdminVisAfterConflict\(\)/g)).toHaveLength(3);
    expect(adminUi).not.toContain("Konfirmasi Pembayaran dan Buka Pintu");
  });

  test("direct Admin Lapangan VIS handover and return are tied to one physical card", () => {
    const handoverStart = bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-admin-card-handover"');
    const webStart = bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-vis-reserve"', handoverStart);
    const returnStart = bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-admin-card-return"');
    expect(handoverStart).toBeGreaterThan(-1);
    expect(webStart).toBeGreaterThan(handoverStart);
    expect(returnStart).toBeGreaterThan(webStart);
    const handover = bookingRoute.slice(handoverStart,webStart);
    const returned = bookingRoute.slice(returnStart);
    expect(handover).toContain("INSERT INTO sport_center.gym_vis_card_reservations");
    expect(handover).toContain("state IN ('reserved','collected')");
    expect(handover).toContain("ADMINVIS-HANDOVER-");
    expect(returned).toContain("req.body?.physicalCardReturned !== true");
    expect(returned).toContain("readBackConfirmed");
    expect(returned).toContain("machine_group2_not_confirmed");
    expect(returned).toContain("suspend_ack_missing");
    expect(returned).toContain("returned_at=now()");
    expect(returned).not.toContain("INSERT INTO sport_center.x904_user_commands");
    expect(adminUi).toContain("/x904-admin-card-return");
    expect(adminUi).toContain("Konfirmasi Pengembalian VIS");
  });

  test("VIS custody is checked before and inside the locked new booking transaction", () => {
    const custody = readFileSync(join(process.cwd(), "src/services/x904AdminVisCustody.ts"), "utf8");
    const checkout = readFileSync(join(process.cwd(), "../sport-center/src/pages/admin/CheckoutForm.tsx"), "utf8");
    expect(custody).toContain("r.state IN ('reserved','collected')");
    expect(custody).toContain("a.access_state IN ('pending','active','review_required')");
    expect(custody).toContain("s.observed_at<=now()");
    expect(custody).toContain("cmd.state IN ('queued','claimed')");
    expect(bookingRoute).toContain("if (card && !isHistoricalGymNonmember)");
    expect(bookingRoute).toMatch(/pg_advisory_xact_lock\(90400661\)[\s\S]{0,200}pg_advisory_xact_lock\(904212\)[\s\S]{0,200}adminVisAvailableCardsSql\(\)/);
    expect(bookingRoute).toContain("VIS_CARD_UNAVAILABLE");
    expect(checkout).toContain("/api/bookings/x904-admin-card/availability");
    expect(checkout).toContain(": availableVisCards).map");
  });

  test("only never-authorized direct-admin successor is excluded from old expired return blockers", () => {
    const custody = readFileSync(join(process.cwd(), "src/services/x904AdminVisCustody.ts"), "utf8");
    expect(custody).toContain("a.verification_state='pending'");
    expect(custody).toContain("a.activated_at IS NULL");
    expect(custody).toContain("next.source='admin'");
    expect(custody).toContain("next_r.state IN ('reserved','collected')");
    expect(custody).toContain("next_c.payload->>'accessId'=a.access_id::text");
    expect(bookingRoute).toContain('expiredActivated: row.access_state === "expired" && row.activated_at != null');
    expect(adminDetail).toContain("blocksAdminVisReturnSql");
    expect(bookingRoute).toContain("suspend_ack_missing");
  });

  test("paid VIS reassignment never recreates payment and binds handover to the reviewed grant revision", () => {
    const start=bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-admin-card-reassign"');
    const end=bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-admin-card-handover"',start);
    const section=bookingRoute.slice(start,end);
    expect(start).toBeGreaterThan(-1);
    expect(section).toContain("physicalCardNotHandedOver !== true");
    expect(section).toContain("a.xmin::text AS grant_revision");
    expect(section).toContain("adminVisAvailableCardsSql()");
    expect(section).toContain("GYM_ADMIN_BOOKING_VIS_REASSIGNED");
    expect(section).toContain("tx.insert(auditLogsTable)");
    expect(section).not.toContain("tx.insert(paymentsTable)");
    expect(section).not.toContain("tx.insert(bookingsTable)");
    expect(section).not.toContain("INSERT INTO sport_center.x904_user_commands");
    expect(bookingRoute.slice(end)).toContain("stale_card_review");
    expect(adminDetail).toContain("grantRevision: String(grant.grant_revision)");
    expect(adminUi).toContain("expectedGrantRevision: adminGymAccess.grantRevision");
    expect(adminUi).toContain("adminVisPhysicalReview !== adminVisReviewKey");
  });

  test("handover revalidates full payment, unique PIN, membership and device history", () => {
    const start=bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-admin-card-handover"');
    const end=bookingRoute.indexOf('router.post("/bookings/:bookingId/x904-vis-reserve"',start);
    const section=bookingRoute.slice(start,end);
    expect(section).toContain("Number(row.amount_due) <= 0");
    expect(section).toContain("mappedCard.deviceUid");
    expect(section).toContain("member_ownership_conflict");
    expect(section).toContain("access_state IN ('pending','active','review_required')");
    expect(section).toContain("grant_command_exists");
    expect(section).toContain("WHERE u->>'pin'=");
    expect(bookingRoute).toContain('throw new Error("VIS_RETURN_CONFLICT")');
  });

  test("admin paid PIN and VIS cannot activate from partial or duplicate confirmation", () => {
    expect(worker).toContain("adminPaymentEligible");
    expect(worker).toContain("confirmed_payment_count");
    expect(worker).toContain("Number(a.payment_amount) >= Number(a.amount_due)");
    expect(worker).toContain("Number(a.confirmed_payment_count) === 1");
  });

  test("WA approval cannot overwrite a changed booking and history shares its transaction", () => {
    const start = adminDetail.indexOf('router.post("/admin/wa-bookings/:orderNumber/approve"');
    const end = adminDetail.indexOf('router.post("/admin/wa-bookings/:orderNumber/reject"', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const section = adminDetail.slice(start, end);
    expect(section).toContain("const approved = await db.transaction");
    expect(section).toContain('eq(bookingsTable.status, "waiting_admin_approval")');
    expect(section).toContain("if (changed.length !== 1) return false");
    expect(section).toContain("await tx.insert(bookingHistoryTable)");
    expect(section.indexOf("if (!approved)")).toBeLessThan(section.indexOf("await createWaToken"));
  });

  test("paid public VIS retries only the transient reservation failure without repeating payment", () => {
    const payments = readFileSync(join(process.cwd(), "src/routes/payments.ts"), "utf8");
    const start = payments.indexOf("async function reserveVisitorCardAfterPaymentConfirmation(");
    const end = payments.indexOf("async function postPaymentAccountingProjection(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const section = payments.slice(start, end);
    expect(section).toContain('error.code !== "vis_reservation_failed"');
    expect(section.match(/reserveVisAfterAdminPaymentConfirmation\(reservationInput\)/g)).toHaveLength(2);
    expect(section).toContain("paymentId: Number(payment.id)");
    expect(section).not.toMatch(/(?:db|tx)\.(?:update|insert)\(paymentsTable\)/);
    expect(section).toContain('return { status: "needs_review", code }');
  });
});
