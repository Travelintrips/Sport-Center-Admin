import { describe, expect, it } from "@jest/globals";
import { bayuFinanceReviewRequestEnabled, bayuProjectionReviewPreviewEnabled } from "./bayuFinanceReviewRequestEnvironment";
import {
  assertDevStagingEnvironment,
  DEV_DISABLED_FLAGS,
  isAllowedDevStagingRequest,
  devDateCorrectionQaEnabled,
  isDevDateCorrectionQaBooking,
  isDevDateCorrectionQaBody,
} from "./devStagingSafety";

function environment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "development",
    APP_ENV: "development",
    SUPABASE_DATABASE_URL_DEV:
      "postgresql://sc_booking_dev_737.xssrfshdrtdfupgqwfdw:test@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres",
    SUPABASE_URL_DEV: "https://xssrfshdrtdfupgqwfdw.supabase.co",
    SESSION_SECRET: "isolated-config-test-only",
    DB_POOL_MAX: "1",
    GYM_X904_DEVICE_SERIAL: "TDBD234200545",
    WA_DRY_RUN: "true",
    HOST: "127.0.0.1",
    PORT: "3219",
    SC_DEV_REVISION: "9f1ec070ca9130bdd627ff98c5e16d82f4bdd332",
    ...Object.fromEntries(DEV_DISABLED_FLAGS.map((key) => [key, "false"])),
  };
}

describe("isolated DEV staging environment", () => {
  it("accepts the designated DEV pooler and exposes only loopback configuration", () => {
    expect(assertDevStagingEnvironment(environment())).toEqual({
      port: 3219, revision: "9f1ec070ca9130bdd627ff98c5e16d82f4bdd332",
    });
  });

  it.each([
    ["NODE_ENV", "production"],
    ["APP_ENV", "production"],
    ["DATABASE_URL", "postgresql://prod.invalid/db"],
    ["SUPABASE_DATABASE_URL", "postgresql://prod.invalid/db"],
    ["SUPABASE_SERVICE_ROLE_KEY", "production-key"],
    ["SMTP_FROM", "sender@example.invalid"],
    ["SMTP_PASS", "test-secret"],
    ["GOOGLE_SERVICE_ACCOUNT_JSON", "{}"],
    ["ALLOW_DEV_ON_PROD_DB", "true"],
    ["WA_DRY_RUN", "false"],
    ["DB_POOL_MAX", "5"],
    ["GYM_X904_DEVICE_SERIAL", ""],
    ["GYM_X904_DEVICE_SERIAL", "different-device"],
    ["HOST", "0.0.0.0"],
    ["PORT", "NaN"],
    ["SESSION_SECRET", ""],
    ["SC_DEV_REVISION", ""],
    ...DEV_DISABLED_FLAGS.map((key) => [key, "true"]),
  ])("refuses unsafe setting %s before app import", (key, value) => {
    expect(() => assertDevStagingEnvironment({ ...environment(), [key]: value })).toThrow();
  });

  it.each([
    "postgresql://sc_booking_dev_737.nzdweipzckfszczzqtuw:test@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres",
    "postgresql://user:xssrfshdrtdfupgqwfdw@production.invalid/postgres",
    "postgresql://user.xssrfshdrtdfupgqwfdw:test@pooler.supabase.com.evil.invalid/postgres",
  ])("refuses a wrong database even when its text contains a DEV reference", (url) => {
    expect(() => assertDevStagingEnvironment({
      ...environment(), SUPABASE_DATABASE_URL_DEV: url,
    })).toThrow("DEV_STAGING_WRONG_DATABASE");
  });
});

describe("database URL query overrides", () => {
  it.each([
    "?host=production.invalid&user=postgres.nzdweipzckfszczzqtuw",
    "?hostaddr=192.0.2.1",
    "?database=template1",
    "?service=production",
  ])("refuses node-postgres authority overrides %s", (query) => {
    const env = environment();
    env.SUPABASE_DATABASE_URL_DEV += query;
    expect(() => assertDevStagingEnvironment(env))
      .toThrow("DEV_STAGING_DATABASE_QUERY_FORBIDDEN");
  });
});

describe("DEV request boundary", () => {
  it.each([
    ["POST", "/api/auth/admin-login"],
    ["POST", "/api/auth/admin-google"],
    ["GET", "/api/auth/me"],
    ["GET", "/api/settings"],
    ["GET", "/api/admin/gym-x904/users"],
    ["GET", "/api/admin/gym-x904/lan-status"],
    ["GET", "/api/admin/gym-x904/lan-users"],
    ["HEAD", "/api/admin/gym-x904/lan-users"],
    ["GET", "/api/admin/gym-x904/member-mapping"],
    ["GET", "/api/admin/gym-x904/cross-system-reconciliation"],
    ["GET", "/api/admin/gym-x904/user-command/capabilities"],
    ["HEAD", "/api/admin/gym-x904/live-access-status"],
    ["GET", "/api/admin/gym-x904/observed-pins"],
    ["GET", "/api/admin/gym-x904/lan-logs?date=2026-12-09"],
    ["GET", "/api/wa/x904-identity?pin=78"],
    ["GET", "/api/bookings?date=2099-01-01&facilityId=6"],
    ["POST", "/api/bookings"],
    ["POST", "/api/payments"],
    ["POST", "/api/payments/proof-upload"],
    ["PATCH", "/api/payments/12"],
    ["POST", "/api/bookings/12/x904-admin-card-handover"],
    ["POST", "/api/bookings/12/x904-admin-card-return"],
  ])("passes %s %s to existing application authorization", (method, path) => {
    expect(isAllowedDevStagingRequest(method, path)).toBe(true);
  });

  it.each([
    // Current QA staging deliberately does not admit public checkout.
    // A future reviewed QA profile must not silently relax this default.
    ["GET", "/api/wa/facilities"],
    ["GET", "/api/wa/facility/6"],
    ["POST", "/api/wa/gym-name-route"],
    ["POST", "/api/wa/booking/proof-scan"],
    ["POST", "/api/wa/booking"],
    ["GET", "/iclock/getrequest"],
    ["GET", "/api/admin/bookings/receipt-number/12"],
    ["GET", "/api/admin/system/connections/health"],
    ["GET", "/api/invoices/12"],
    ["POST", "/iclock/cdata"],
    ["POST", "/api/auth/setup-admin"],
    ["POST", "/api/auth/register"],
    ["POST", "/api/gym-x904/commands"],
    ["POST", "/api/admin/gym-x904/lan-users"],
    ["POST", "/api/admin/gym-x904/live-access-status"],
    ["POST", "/api/admin/gym-x904/member-mapping"],
    ["DELETE", "/api/admin/gym-x904/cross-system-reconciliation"],
    ["GET", "/api/admin/gym-x904/live-access-status/extra"],
    ["GET", "/api/admin/gym-x904/manual-access-pending"],
    ["PATCH", "/api/admin/gym-x904/lan-users"],
    ["DELETE", "/api/admin/gym-x904/lan-users"],
    ["POST", "/api/internal/gym-x904/lan/users"],
    ["POST", "/api/admin/gym-x904/vis006-nonfinancial-test"],
    ["POST", "/api/admin/gym-x904/user-command"],
    ["GET", "/api/admin/gym-x904/lan-users/extra"],
    ["GET", "/api/admin/gym-x904/%6can-users"],
    ["POST", "/api/bookings/12/x904-admin-card-handover/extra"],
    ["DELETE", "/api/bookings/12"],
    ["PATCH", "/api/settings"],
    ["POST", "/api/bookings/../auth/setup-admin"],
    ["POST", "/api/bookings/%31%32/x904-admin-card-handover"],
    ["GET", "//iclock/getrequest"],
  ])("blocks %s %s before business or device handlers", (method, path) => {
    expect(isAllowedDevStagingRequest(method, path)).toBe(false);
  });
});

describe("Bayu review submission only", () => {
  it("is disabled by default and does not relax the existing booking staging boundary", () => {
    expect(bayuFinanceReviewRequestEnabled(environment())).toBe(false);
    const enabled={...environment(),BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED:"true"};
    expect(bayuFinanceReviewRequestEnabled(enabled)).toBe(true);
    expect(isAllowedDevStagingRequest("POST","/api/memberships/80/historical-correction-review-request")).toBe(false);
    expect(isAllowedDevStagingRequest("POST","/api/memberships/80/historical-correction-finance-assessment")).toBe(false);
    expect(isAllowedDevStagingRequest("GET","/api/memberships/80/historical-correction-authorization-readiness")).toBe(false);
    expect(isAllowedDevStagingRequest("POST","/api/memberships/80/historical-correction-delegation-proposal")).toBe(false);
    expect(bayuFinanceReviewRequestEnabled({...enabled,NODE_ENV:"production"})).toBe(false);
    expect(bayuFinanceReviewRequestEnabled({...enabled,APP_ENV:"production"})).toBe(false);
    expect(bayuFinanceReviewRequestEnabled({...enabled,SUPABASE_DATABASE_URL:"postgresql://prod.invalid/postgres"})).toBe(false);
    expect(bayuFinanceReviewRequestEnabled({...enabled,SUPABASE_DATABASE_URL_DEV:"postgresql://qa:qa@wrong.invalid/postgres"})).toBe(false);
    expect(bayuFinanceReviewRequestEnabled({...enabled,ALLOW_DEV_ON_PROD_DB:"true"})).toBe(false);
  });
});


describe("Bayu read-only projection review preview",()=>{
  it("requires both explicit DEV options and still cannot cross the staging boundary",()=>{
    const env=environment();
    expect(bayuProjectionReviewPreviewEnabled(env)).toBe(false);
    expect(bayuProjectionReviewPreviewEnabled({...env,BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED:"true"})).toBe(false);
    const enabled={...env,BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED:"true",BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED:"true"};
    expect(bayuProjectionReviewPreviewEnabled(enabled)).toBe(true);
    expect(bayuProjectionReviewPreviewEnabled({...enabled,NODE_ENV:"production"})).toBe(false);
    expect(bayuProjectionReviewPreviewEnabled({...enabled,APP_ENV:"production"})).toBe(false);
    expect(bayuProjectionReviewPreviewEnabled({...enabled,SUPABASE_DATABASE_URL:"postgresql://prod.invalid/postgres"})).toBe(false);
    expect(isAllowedDevStagingRequest("GET","/api/memberships/80/historical-correction-projection-review-preview")).toBe(false);
  });
});


describe("separate loopback ingress for the Bayu projection preview",()=>{
  const path="/api/memberships/80/historical-correction-projection-review-preview";
  const ready=()=>({...environment(),BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED:"true",BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED:"true",BAYU_PROJECTION_REVIEW_PREVIEW_INGRESS_DEV_ENABLED:"true",BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED:"true",BAYU_PROJECTION_DELEGATION_PROPOSAL_DEV_ENABLED:"true",BAYU_REVIEW_DATABASE_URL_DEV:"postgresql://sc_bayu_review_login_dev:fixture-only@db.xssrfshdrtdfupgqwfdw.supabase.co:5432/postgres"});
  it("admits only the exact GET for a valid explicit DEV environment",()=>{
    expect(isAllowedDevStagingRequest("GET",path)).toBe(false);
    expect(isAllowedDevStagingRequest("GET",path,ready())).toBe(true);
    for (const method of ["HEAD","POST","PUT","PATCH","DELETE","OPTIONS"]) expect(isAllowedDevStagingRequest(method,path,ready())).toBe(false);
    for (const url of [path+"?anything=1",path+"/",path+"/extra",path.replace("/80/","/81/"),path.replace("/80/","/%38%30/"),"/api/memberships/80/historical-correction-review-request","/api/memberships/80/historical-correction-finance-assessment","/api/memberships/80/historical-correction-authorization-readiness","/api/memberships/80/historical-correction-delegation-proposal","/api/memberships/80/historical-correction-projection-review-request","/api/memberships/80/historical-correction-projection-review-assessment","/api/memberships/80/historical-correction-projection-review-delegation-proposal"]) {
      expect(isAllowedDevStagingRequest("GET",url,ready())).toBe(false);
      expect(isAllowedDevStagingRequest("POST",url,ready())).toBe(false);
    }
  });
  it.each(["BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED","BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED","BAYU_PROJECTION_REVIEW_PREVIEW_INGRESS_DEV_ENABLED"])("requires explicit %s",flag=>{
    expect(isAllowedDevStagingRequest("GET",path,{...ready(),[flag]:"false"})).toBe(false);
  });
  it.each([
    ["NODE_ENV","production"],["APP_ENV","production"],["HOST","0.0.0.0"],["ALLOW_DEV_ON_PROD_DB","true"],
    ["SUPABASE_DATABASE_URL","postgresql://prod.invalid/postgres"],
    ["BAYU_REVIEW_DATABASE_URL_DEV",""],
    ["BAYU_REVIEW_DATABASE_URL_DEV","postgresql://sc_bayu_otp_login_dev:fixture-only@db.xssrfshdrtdfupgqwfdw.supabase.co:5432/postgres"],
    ["BAYU_REVIEW_DATABASE_URL_DEV","postgresql://sc_bayu_review_login_dev:fixture-only@db.nzdweipzckfszczzqtuw.supabase.co:5432/postgres"],
    ["BAYU_REVIEW_DATABASE_URL_DEV","postgresql://sc_bayu_review_login_dev:fixture-only@db.xssrfshdrtdfupgqwfdw.supabase.co:5432/postgres?host=prod.invalid"],
  ])("rejects unsafe environment %s",(key,value)=>{
    expect(isAllowedDevStagingRequest("GET",path,{...ready(),[key]:value})).toBe(false);
  });
});

describe("SC-1854 exact DEV date-correction fixture ingress", () => {
  const path = "/api/bookings/161/dates";
  const enabled = () => ({ ...environment(), SC_DEV_DATE_CORRECTION_QA_ENABLED: "true" });
  const fixture = {
    id: 161, orderNumber: "SC-0278", customerName: "E2E-DEV-fixture",
    source: "gym_membership_payment", membershipId: 644, membershipPaymentId: 3,
    groupRef: null, companyInvoiceId: null, status: "confirmed",
  };
  it("requires explicit opt-in and admits only the exact PATCH on the web DEV port", () => {
    expect(isAllowedDevStagingRequest("PATCH", path)).toBe(false);
    expect(isAllowedDevStagingRequest("PATCH", path, environment())).toBe(false);
    expect(isAllowedDevStagingRequest("PATCH", path, enabled())).toBe(true);
    for (const method of ["GET", "HEAD", "POST", "DELETE", "PUT"]) {
      expect(isAllowedDevStagingRequest(method, path, enabled())).toBe(false);
    }
    for (const url of [path + "?x=1", path + "/", path.replace("/161/", "/162/"),
      path.replace("/161/", "/%31%36%31/"), "/api/bookings/161/dates/extra",
      "/api/payments/20/reconciliation-sync"]) {
      expect(isAllowedDevStagingRequest("PATCH", url, enabled())).toBe(false);
    }
    expect(isAllowedDevStagingRequest("POST", "/api/payments/20/reconciliation-sync", enabled())).toBe(false);
  });
  it.each([
    ["NODE_ENV", "production"], ["APP_ENV", "production"], ["PORT", "3218"],
    ["SUPABASE_DATABASE_URL_DEV", "postgresql://postgres@db.nzdweipzckfszczzqtuw.supabase.co/postgres"],
    ["ALLOW_DEV_ON_PROD_DB", "true"], ["WA_DRY_RUN", "false"], ["HOST", "0.0.0.0"],
  ])("refuses unsafe setting %s even when opted in", (key, value) => {
    const env = { ...enabled(), [key]: value };
    expect(devDateCorrectionQaEnabled(env)).toBe(false);
    expect(isAllowedDevStagingRequest("PATCH", path, env)).toBe(false);
  });
  it("requires exact persisted synthetic booking identity", () => {
    expect(isDevDateCorrectionQaBooking(fixture)).toBe(true);
    for (const bad of [{ id: 162 }, { orderNumber: "SC-1854" }, { customerName: "Not a fixture" },
      { source: "admin" }, { membershipId: 645 }, { membershipPaymentId: 4 },
      { groupRef: "group" }, { companyInvoiceId: 3 }, { status: "cancelled" }]) {
      expect(isDevDateCorrectionQaBooking({ ...fixture, ...bad })).toBe(false);
    }
  });
  it("accepts only payment-only correction and exact round-trip test dates", () => {
    for (const paymentDate of ["2026-10-29", "2026-11-29"]) {
      expect(isDevDateCorrectionQaBody({ paymentDate, paymentDateOnly: true })).toBe(true);
    }
    expect(isDevDateCorrectionQaBody({ paymentDate: "2026-12-07", paymentDateOnly: true })).toBe(false);
    expect(isDevDateCorrectionQaBody({ paymentDate: "2026-11-29", paymentDateOnly: false })).toBe(false);
    for (const extra of [{ bookingDate: "2026-11-01" }, { startTime: "00:00" }, { endTime: "01:00" }, { amount: 1 }]) {
      expect(isDevDateCorrectionQaBody({ paymentDate: "2026-11-29", paymentDateOnly: true, ...extra })).toBe(false);
    }
  });
});
