import { jest, beforeAll, beforeEach, expect, test } from "@jest/globals";
import express from "express";
import request from "supertest";
import { PgDialect, pgSchema, integer, text } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// Read-only HTTP contract. The selected rows and account records are fixtures;
// the real query conditions, response mapping and session middleware are used.
process.env.SESSION_SECRET = "membership-history-unit-test-only";
const sc = pgSchema("sport_center");
const membershipPaymentsTable = sc.table("sport_membership_payments",{id:integer("id"),membershipId:integer("membership_id")});
const gymMembershipsTable = sc.table("sport_memberships",{id:integer("id"),name:text("name")});
const bookingsTable = sc.table("sport_bookings",{
  id:integer("id"),membershipId:integer("membership_id"),membershipPaymentId:integer("membership_payment_id"),
  facilityId:integer("facility_id"),orderNumber:text("order_number"),customerName:text("customer_name"),
  bookingDate:text("booking_date"),status:text("status"),
});
const paymentsTable = sc.table("sport_payments",{
  id:integer("id"),bookingId:integer("booking_id"),sourceMembershipPaymentId:integer("source_membership_payment_id"),
  status:text("status"),paidAt:text("paid_at"),settlementStatus:text("settlement_status"),
});
const facilitiesTable = sc.table("sport_facilities",{id:integer("id"),name:text("name")});
const usersTable = sc.table("users",{id:integer("id"),role:text("role"),accountStatus:text("account_status")});
const dialect = new PgDialect();
const conditions: string[] = [];
let historyReads = 0;
let accountRole = "admin";
const rows: any[] = [];
const join = (_table:unknown,condition: SQL) => { conditions.push(dialect.sqlToQuery(condition).sql); return chain; };
const chain = {
  from: (_table:unknown) => chain,
  innerJoin: join,
  leftJoin: join,
  where: (condition:SQL) => { conditions.push(dialect.sqlToQuery(condition).sql); return chain; },
  limit: async () => [{role:accountRole,status:"active"}],
  orderBy: async () => { historyReads++; return rows; },
};
jest.unstable_mockModule("@workspace/db", () => ({
  db:{select:()=>chain},usersTable,gymMembershipsTable,membershipPaymentsTable,paymentsTable,bookingsTable,facilitiesTable,
  publicMembershipsTable:{},gymCheckinsTable:{},bookingHistoryTable:{},
}));
jest.unstable_mockModule("../../lib/bizportalSync",()=>({syncMembershipToBizportal:jest.fn(),syncBookingToBizportal:jest.fn(),pushMembershipPaymentAsBankMutation:jest.fn()}));
jest.unstable_mockModule("../../lib/rekapPemakaian",()=>({sendRekapPemakaianToAdmin:jest.fn()}));
jest.unstable_mockModule("../../lib/notifications",()=>({notifyMembershipPaymentProofUploaded:jest.fn()}));
jest.unstable_mockModule("../../lib/gymMembershipWaReport",()=>({notifyGymMembershipWa:jest.fn()}));
jest.unstable_mockModule("../../lib/appUrl",()=>({getBaseUrl:jest.fn()}));
jest.unstable_mockModule("../../lib/orderNumber",()=>({generateBookingOrderNumber:jest.fn()}));
jest.unstable_mockModule("../../lib/supabaseStorage",()=>({downloadFromStorageUrl:jest.fn()}));
jest.unstable_mockModule("../../lib/storage",()=>({uploadFile:jest.fn(),BUCKETS:{}}));
jest.unstable_mockModule("../../services/x904AutomationDecision",()=>({x904PaymentConfirmedEventKey:jest.fn()}));
let app:ReturnType<typeof express>;
let createToken:typeof import("../../lib/auth").createToken;
beforeAll(async()=>{
  ({createToken}=await import("../../lib/auth.js"));
  const {default:router}=await import("../memberships.js");
  app=express();
  app.use((req:any,_res,next)=>{req.log={error:()=>{}};next()});
  app.use("/api",router);
});
beforeEach(()=>{rows.length=0;conditions.length=0;historyReads=0;accountRole="admin"});
const payment = (id:number,status="confirmed") => ({
  id,membershipId:80,periodStart:"2026-11-10",periodEnd:"2026-12-10",months:1,amount:"300000.00",status,
  paymentDate:null,paymentMethod:"qris",paymentProofUrl:"qa-proof",
  confirmedAt:"2026-10-05T09:11:38.000Z",
});
const link = {
  memberName:"MEMBER QA FULL NAME",bookingId:1347,orderNumber:"QA-1300",bookingCustomerName:"qa old",
  bookingDate:"2026-10-05",bookingStatus:"confirmed",facilityName:"Gym / Fitness Center",
  canonicalPaymentId:731,canonicalPaymentStatus:"confirmed",canonicalPaidAt:"2026-10-05T09:11:38.000Z",settlementStatus:"settled",
};
const path="/api/memberships/80/payments";
const admin=()=> "Bearer "+createToken(1,"admin");
test("requires the existing admin authentication before history reads",async()=>{
  expect((await request(app).get(path)).status).toBe(401);
  accountRole="customer";
  expect((await request(app).get(path).set("Authorization","Bearer "+createToken(2,"customer"))).status).toBe(403);
  expect(historyReads).toBe(0);
});
test("preserves history and returns exact booking/canonical identity and separate dates",async()=>{
  rows.push({payment:payment(75),...link});
  const r=await request(app).get(path).set("Authorization",admin());
  expect(r.status).toBe(200);
  expect(r.body).toEqual([{...payment(75),amount:300000,...link,bookingLinkStatus:"linked",canonicalLinkStatus:"linked"}]);
  expect(historyReads).toBe(1);
  expect(conditions).toContainEqual(expect.stringContaining('"sport_center"."sport_bookings"."membership_payment_id" = "sport_center"."sport_membership_payments"."id"'));
  expect(conditions).toContainEqual(expect.stringContaining('"sport_center"."sport_bookings"."membership_id" = "sport_center"."sport_membership_payments"."membership_id"'));
  expect(conditions).toContainEqual(expect.stringContaining('"sport_center"."sport_payments"."source_membership_payment_id" = "sport_center"."sport_membership_payments"."id"'));
  expect(conditions).toContainEqual(expect.stringContaining('"sport_center"."sport_payments"."booking_id" = "sport_center"."sport_bookings"."id"'));
});
test("missing booking remains visible and never receives invented identifiers",async()=>{
  rows.push({payment:payment(75),memberName:"MEMBER QA FULL NAME",bookingId:null,canonicalPaymentId:null});
  const r=await request(app).get(path).set("Authorization",admin());
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject([{id:75,bookingLinkStatus:"missing",orderNumber:null,canonicalLinkStatus:"unavailable",canonicalPaymentId:null,settlementStatus:null}]);
});
test("ambiguous booking and canonical links return one row per payment without guessing",async()=>{
  rows.push({payment:payment(76),...link},{payment:payment(76),...link,bookingId:999,orderNumber:"QA-OTHER",canonicalPaymentId:999},
    {payment:payment(75,"cancelled"),...link},{payment:payment(75,"cancelled"),...link,canonicalPaymentId:998});
  const r=await request(app).get(path).set("Authorization",admin());
  expect(r.status).toBe(200);
  expect(r.body).toHaveLength(2);
  expect(r.body[0]).toMatchObject({id:76,bookingLinkStatus:"ambiguous",bookingId:null,orderNumber:null,canonicalPaymentId:null});
  expect(r.body[1]).toMatchObject({id:75,status:"cancelled",bookingLinkStatus:"linked",orderNumber:"QA-1300",canonicalLinkStatus:"ambiguous",canonicalPaymentId:null,settlementStatus:null});
});
