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
test("release approval is default-off and strictly DEV gated",()=>{
 assert.match(route,/APP_ENV === "development"/);
 assert.match(route,/SPORT_CENTER_RELEASE_OWNER_OTP_DEV_ENABLED === "true"/);
 assert.match(route,/SUPABASE_DATABASE_URL_DEV/);
 assert.match(route,/RELEASE_APPROVAL_PROD_DATABASE_FORBIDDEN/);
 assert.match(route,/xssrfshdrtdfupgqwfdw/);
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
 assert.match(route,/crypto\.timingSafeEqual/);
 assert.doesNotMatch(route,/from "\.\.\/lib\/auth"/);
 assert.match(route,/SELECT role::text AS role,account_status FROM sport_center\.users/);
 assert.doesNotMatch(route,/roleMiddleware/);
 assert.match(route,/account_status/);
 assert.match(route,/sport_center\.users/);
 assert.doesNotMatch(route,/from "@workspace\/db"/);
 assert.match(route,/crypto\.randomInt/);
 assert.match(route,/createHmac\("sha256"/);
 assert.match(route,/timingSafeEqual/);
 assert.match(route,/expires_at>now\(\)/);
 assert.match(route,/attempts<5/);
 assert.match(route,/interval '5 minutes'/);
 assert.match(route,/interval '10 minutes'/);
});
test("verified OTP creates a SHA-bound approval receipt, not an executor",()=>{
 assert.match(route,/approval_requests/);
 assert.match(route,/head_sha:TARGET\.headSha/);
 assert.match(route,/approval_type,metadata/);
 assert.match(route,/signed_email_otp/);
 assert.match(route,/otpEvidenceId/);
 assert.doesNotMatch(route,/router\.post\([^\n]*execute/);
 assert.doesNotMatch(route,/mergePullRequest|deployProduction|X904_SEND_ENABLED/);
});
test("route and Owner-only DEV page are mounted",()=>{
 assert.match(index,/sportCenterReleaseOwnerApprovalRouter/);
 assert.match(app,/\/admin\/release-approval/);
 assert.match(nav,/item\.href !== "\/admin\/release-approval" \|\| user\?\.role === "owner"/);
 assert.match(page,/\/admin\/release-approval\/otp\/request/);
 assert.match(page,/\/admin\/release-approval\/otp\/verify/);
 assert.match(page,/DEV only/);
 assert.doesNotMatch(page,/post\("[^"]*(execute|deploy|merge)/i);
});