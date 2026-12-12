import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const root=resolve(import.meta.dirname,"..");
const route=readFileSync(resolve(root,"artifacts/api-server/src/routes/sportCenterReleaseOwnerApproval.ts"),"utf8");
const index=readFileSync(resolve(root,"artifacts/api-server/src/routes/index.ts"),"utf8");
const app=readFileSync(resolve(root,"artifacts/sport-center/src/App.tsx"),"utf8");
const nav=readFileSync(resolve(root,"artifacts/sport-center/src/components/layout/AdminLayout.tsx"),"utf8");
const page=readFileSync(resolve(root,"artifacts/sport-center/src/pages/admin/OwnerReleaseApprovalDev.tsx"),"utf8");
const realPg=readFileSync(resolve(root,"artifacts/api-server/src/routes/__tests__/sportCenterReleaseOwnerApproval.realPg.test.ts"),"utf8");
const dsnUnit=readFileSync(resolve(root,"artifacts/api-server/src/lib/__tests__/releaseApprovalTestDsn.test.ts"),"utf8");
const dsn=readFileSync(resolve(root,"artifacts/api-server/src/lib/releaseApprovalTestDsn.ts"),"utf8");

test("release approval is default-off and strictly DEV gated",()=>{
 assert.match(route,/APP_ENV === "development"/);
 assert.match(route,/RELEASE_APPROVAL_DEPLOYMENT_TIER === "dev"/);
 assert.match(route,/NODE_ENV !== "test" \|\| Boolean\(process\.env\.RELEASE_APPROVAL_TEST_DATABASE_URL\)/);
 assert.match(route,/dev\.cstlogistic\.co\.id:8443/);
 assert.match(route,/req\.headers\.host/);
 assert.match(route,/RELEASE_APPROVAL_DEV_HOST_REQUIRED/);
 assert.match(route,/SPORT_CENTER_RELEASE_OWNER_OTP_DEV_ENABLED === "true"/);
 assert.match(route,/SUPABASE_DATABASE_URL_DEV/);
 assert.match(route,/RELEASE_APPROVAL_PROD_DATABASE_FORBIDDEN/);
 assert.match(route,/normalizeReleaseDevDsn\(raw\)/);
 assert.match(route,/aws-1-ap-southeast-2\.pooler\.supabase\.com/);
 assert.match(route,/ssl: \{ rejectUnauthorized: true \}/);
 assert.doesNotMatch(route,/rejectUnauthorized:\s*false/);
 assert.match(route,/REQUIRED_SCHEMA_COLUMNS/);
 assert.match(route,/parseReleaseApprovalTestDsn/);
 assert.match(route,/new Pool\(\{ \.\.\.testConfig/);
 assert.match(route,/ownerOnly,\s*async \(req,res,next\)/);
 assert.match(route,/RELEASE_APPROVAL_SCHEMA_UNAVAILABLE/);
});

test("DEV database parser rejects all connection-string overrides",()=>{
 assert.match(route,/queryEntries\.some\(\(\[key\]\) => key !== "sslmode"\)/);
 assert.match(route,/queryEntries\[0\]\[1\]\.toLowerCase\(\) !== "require"/);
 assert.match(route,/uri\.search = ""/);
 assert.match(route,/uri\.hostname = sharedHost/);
 assert.match(route,/uri\.username = `postgres\.\$\{projectRef\}`/);
});

test("approval target is immutable and bound to PR 915 SHA",()=>{
 assert.match(route,/Travelintrips\/Sport-Center-Admin/);
 assert.match(route,/pullRequest: 915/);
 assert.match(route,/ffc291c072556209f07e1d5bfaa1d572a213c769/);
 assert.match(route,/TARGET\.purpose/);
 assert.doesNotMatch(route,/req\.body\?\.(repository|pullRequest|headSha)/);
});

test("only current Owner can request and verify purpose-bound email OTP",()=>{
 assert.match(route,/verifyReleaseSession\(rawToken\)/);
 assert.match(route,/timingSafeEqual\(/);
 assert.doesNotMatch(route,/from "\.\.\/lib\/auth"/);
 assert.match(route,/SELECT role::text AS role,account_status FROM sport_center\.users/);
 assert.doesNotMatch(route,/roleMiddleware/);
 assert.match(route,/account_status/);
 assert.match(route,/sport_center\.users/);
 assert.doesNotMatch(route,/from "@workspace\/db"/);
 assert.match(route,/randomInt\(/);
 assert.match(route,/createHmac\("sha256"/);
 assert.match(route,/expires_at>clock_timestamp\(\)/);
 assert.match(route,/FOR UPDATE/);
 assert.match(route,/BEGIN ISOLATION LEVEL READ COMMITTED/);
 assert.match(route,/WITH decision AS MATERIALIZED/);
 assert.match(route,/clock_timestamp\(\)/);
 assert.match(route,/verified_at=\$5::timestamptz/);
 assert.match(route,/expires_at>\$5::timestamptz/);
 assert.match(route,/decision_epoch_ms/);
 assert.match(route,/timestamptzColumns/);
 assert.match(route,/timestamp with time zone/);
 assert.match(route,/datetime_precision !== 6/);
 assert.match(route,/to_char\(decided_at AT TIME ZONE 'UTC'/);
 assert.match(route,/AT TIME ZONE 'UTC'/);
 assert.match(route,/RELEASE_APPROVAL_SESSION_INVALID/);
 assert.match(route,/attempts<5/);
 assert.match(route,/attempts=LEAST\(attempts\+1,5\)/);
 assert.match(route,/code_hash=CASE WHEN attempts\+1>=5 THEN NULL/);
 assert.match(route,/interval '5 minutes'/);
 assert.match(route,/interval '10 minutes'/);
});

test("OTP is inactive until email accepted; resend and failures fail closed",()=>{
 assert.match(route,/VALUES\(\$1,\$2,\$3,NULL,0,clock_timestamp\(\)\+interval '5 minutes',clock_timestamp\(\)\)/);
 assert.match(route,/RELEASE_APPROVAL_EMAIL_DELIVERY_FAILED/);
 assert.match(route,/RELEASE_APPROVAL_OTP_SUPERSEDED/);
 assert.match(route,/expireOtpReservation/);
 assert.match(route,/UPDATE public\.bizportal_email_otp_codes SET code_hash=NULL,expires_at=clock_timestamp\(\) WHERE email=\$1 AND purpose=\$2/);
 assert.match(route,/FOR UPDATE SKIP LOCKED/);
 assert.match(route,/rollbackAndDiscard/);
 assert.match(route,/release\(discardClient\)/);
 assert.match(realPg,/SMTP failure persists only an inactive attempt/);
 assert.match(realPg,/resend invalidates the previous code/);
 assert.match(realPg,/fifth wrong OTP attempt irreversibly invalidates the code/);
 assert.match(realPg,/Owner revocation is rechecked under a row lock/);
 assert.match(realPg,/OTP expiring while verification waits on its row lock/);
 assert.match(realPg,/SMTP waits outside database transactions/);
 assert.match(realPg,/MOCK_SMTP_START_TIMEOUT/);
 assert.match(realPg,/fourth OTP request within ten minutes/);
 assert.match(realPg,/receipt insert failure rolls back OTP consumption/);
 assert.match(realPg,/waitForBlockedQuery/);
 assert.match(realPg,/pg_blocking_pids/);
 assert.match(realPg,/session expiry during Owner row lock wait/);
 assert.match(realPg,/session validity is enforced at the OTP decision after a database lock wait/);
 assert.match(realPg,/rate limited even without a created_at default/);
 assert.match(realPg,/RELEASE_APPROVAL_FIXTURE_DATABASE_NOT_EMPTY/);
 assert.match(realPg,/ownsSportCenterSchema/);
 assert.match(realPg,/standard Owner test sessions are issued by the production auth createToken function/);
 assert.match(realPg,/jest\.unstable_mockModule\("@workspace\/db"/);
 assert.match(realPg,/schema preflight rejects timezone-less verified_at/);
});

test("concurrent Owners cannot create duplicate active approval receipts",()=>{
 assert.match(route,/release-target:/);
 assert.match(route,/pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
 assert.match(route,/RELEASE_APPROVAL_ALREADY_EXISTS/);
 assert.match(realPg,/concurrent approvals remain single-receipt under a REPEATABLE READ database default/);
 assert.match(realPg,/ALTER DATABASE release_approval_ci SET default_transaction_isolation TO 'repeatable read'/);
 assert.match(realPg,/waitForBlockedQuery\("%pg_advisory_xact_lock\(hashtext\(\$1\)\)%", blockerPid, 3_000, 2\)/);
});

test("verified OTP creates a SHA-bound approval receipt, not an executor",()=>{
 assert.match(route,/approval_requests/);
 assert.match(route,/head_sha:TARGET\.headSha/);
 assert.match(route,/approval_type,metadata/);
 assert.match(route,/signed_email_otp/);
 assert.match(route,/otpEvidenceId/);
 assert.match(route,/"Kode OTP: " \+ code/);
 assert.match(route,/expires_at_utc:expiresAt/);
 assert.match(route,/\(metadata->>'expires_at_utc'\)::timestamptz>\$4::timestamptz/);
 assert.match(route,/receipt_expires_at/);
 assert.match(route,/to_char\(decided_at AT TIME ZONE 'UTC'/);
 assert.match(route,/to_char\(\(verified_at\+interval '30 minutes'\) AT TIME ZONE 'UTC'/);
 assert.doesNotMatch(route,/router\.post\([^\n]*execute/);
 assert.doesNotMatch(route,/mergePullRequest|deployProduction|X904_SEND_ENABLED/);
 assert.match(realPg,/\/admin\/release-approval\/execute/);
});

test("outer route, Owner-only guard and exact DEV host are enforced",()=>{
 assert.match(index,/sportCenterReleaseOwnerApprovalRouter/);
 assert.match(app,/\/admin\/release-approval/);
 assert.match(app,/getCurrentRole\(\) !== "owner"/);
 assert.match(app,/dev\.cstlogistic\.co\.id/);
 assert.match(nav,/item\.href !== "\/admin\/release-approval" \|\| user\?\.role === "owner"/);
 assert.match(page,/\/admin\/release-approval\/otp\/request/);
 assert.match(page,/\/admin\/release-approval\/otp\/verify/);
 assert.match(page,/approvalId\?:string/);
 assert.match(page,/typeof result\.approvalId!=="string"/);
 assert.match(page,/\^\\d\+\$/);
 assert.match(page,/dev\.cstlogistic\.co\.id/);
 assert.doesNotMatch(page,/hostname\.startsWith\("dev-/);
 assert.doesNotMatch(page,/post\("[^"]*(execute|deploy|merge)/i);
});

test("PostgreSQL HTTP test rejects schema drift and invalid OTP hash nullability",()=>{
 assert.match(route,/information_schema\.columns/);
 assert.match(route,/is_nullable/);
 assert.match(route,/metadataType/);
 assert.match(realPg,/parseReleaseApprovalTestDsn/);
 assert.match(realPg,/fixtureConfig/);
 assert.match(realPg,/release_approval_ci/);
 assert.match(realPg,/schema preflight fails closed on missing columns and non-null OTP hash schema/);
 assert.match(realPg,/ALTER TABLE public\.bizportal_email_otp_codes ALTER COLUMN code_hash SET NOT NULL/);
 assert.match(realPg,/ALTER TABLE public\.approval_requests DROP COLUMN approver_role/);
 assert.match(realPg,/DROP SCHEMA sport_center RESTRICT/);
 assert.match(realPg,/DROP TABLE sport_center\.users RESTRICT/);
 assert.match(realPg,/RELEASE_APPROVAL_FIXTURE_DATABASE_NOT_EMPTY/);
 assert.match(realPg,/ownsApprovalTable/);
 assert.match(dsnUnit,/encoded credentials/);
 assert.match(dsnUnit,/query, fragment, wrong host, wrong database, protocol and port/);
 assert.match(realPg,/parseReleaseApprovalTestDsn/);
 assert.match(realPg,/fixtureConfig/);
 assert.match(dsnUnit,/fixture DSN parser rejects query, fragment, wrong host, wrong database, protocol and port/);
 assert.match(dsn,/match\[0\] !== raw/);
 assert.match(realPg,/receipt expiry remains exact UTC under alternate TimeZone and DateStyle/);
 assert.match(realPg,/verified_at IS NOT NULL AS is_verified/);
 assert.match(realPg,/expires_at<=clock_timestamp\(\) AS expired/);
 assert.match(realPg,/ALTER DATABASE release_approval_ci SET TimeZone TO 'Pacific\/Honolulu'/);
 assert.match(realPg,/ALTER DATABASE release_approval_ci SET DateStyle TO 'SQL, DMY'/);
 assert.match(realPg,/otp\.verified_at=approval\.approved_at AND approval\.approved_at=approval\.decided_at/);
 assert.match(realPg,/\.\\d\{6\}Z\$/);
 assert.match(realPg,/schema preflight rejects reduced timestamp precision/);
 assert.match(realPg,/DROP SCHEMA sport_center RESTRICT/);
});