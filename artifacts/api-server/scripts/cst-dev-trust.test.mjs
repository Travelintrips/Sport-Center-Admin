import test from "node:test";
import assert from "node:assert/strict";
import { verifiedCstDevTlsOptions as tls } from "./cst-dev-trust.mjs";
const base="postgresql://postgres.xssrfshdrtdfupgqwfdw:safeplaceholder@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres";
test("pinned CA and hostname enforced; SSL verification always on",()=>{
 const result=tls(base+"?sslmode=require");
 assert.equal(result.ssl.rejectUnauthorized,true);
 assert.equal(result.ssl.servername,"aws-1-ap-southeast-2.pooler.supabase.com");
 assert.equal(new URL(result.connectionString).searchParams.has("sslmode"),false);
 assert.match(result.ssl.ca,/BEGIN CERTIFICATE/);
});
test("wrong cluster rejected",()=>assert.throws(()=>tls(base.replace("aws-1-ap-southeast-2","aws-0-ap-southeast-2")),/HOST_SCOPE_DENIED/));
test("port outside verified pooler rejected",()=>assert.throws(()=>tls(base.replace(":6543",":5432")),/HOST_SCOPE_DENIED/));
test("explicit untrusted rootcert override removed",()=>assert.equal(new URL(tls(base+"?sslrootcert=%2Ftmp%2Ffake&sslmode=disable").connectionString).searchParams.has("sslrootcert"),false));
