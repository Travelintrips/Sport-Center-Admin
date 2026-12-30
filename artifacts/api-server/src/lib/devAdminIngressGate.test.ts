import {jest,describe,it,expect,beforeEach} from "@jest/globals";
import crypto from "node:crypto";
const originalSecret=process.env.SESSION_SECRET!;
const testSecret="synthetic-dedicated-dev-key-for-isolated-tests-only";
Object.assign(process.env,{NODE_ENV:"development",APP_ENV:"development",SC_DEV_ADMIN_INGRESS_ONLY:"true",SC_DEV_ADMIN_INGRESS_IDS:"101,102,103",SC_DEV_ADMIN_INGRESS_SESSION_SECRET:testSecret,SC_DEV_ADMIN_INGRESS_GOOGLE_CLIENT_ID:"synthetic-dev-audience",SC_DEV_ADMIN_INGRESS_PROXY_SECRET:"a".repeat(64),SUPABASE_DATABASE_URL_DEV:"postgresql://qa:qa@127.0.0.1:1/qa"});
const mockLimit=jest.fn<()=>Promise<Array<{role:string;status:string}>>>();
jest.unstable_mockModule("@workspace/db",()=>({db:{select:()=>({from:()=>({where:()=>({limit:mockLimit})})})},usersTable:{role:"role",accountStatus:"account_status",id:"id"}}));
const {default:express}=await import("express");
const {default:supertest}=await import("supertest");
const {createToken,verifyToken}=await import("./auth.js");
const {readDevAdminIngressPolicy,devAdminIngressPolicy,isAllowedDevAdmin}=await import("./devAdminIngressPolicy.js");
const {createDevAdminIngressGate}=await import("./devAdminIngressGate.js");
const policy=devAdminIngressPolicy!;
const app=express();
app.use(createDevAdminIngressGate(policy));
app.use((_req,res)=>res.status(200).json({ok:true}));
const http=supertest(app);
const request=(path:string, token?:string)=> {
  let req=http.get(path).set("Host",policy.host).set("X-Forwarded-Proto","https").set("X-SC-DEV-PROXY-AUTH","a".repeat(64));
  if(token)req=req.set("Authorization","Bearer "+token);
  return req;
};
const signed=(payload:object,secret:string)=>{
  const raw=JSON.stringify(payload);
  return Buffer.from(raw).toString("base64")+"."+crypto.createHmac("sha256",secret).update(raw).digest("hex");
};
beforeEach(()=>{mockLimit.mockReset();mockLimit.mockResolvedValue([{role:"admin",status:"active"}]);});
describe("dedicated DEV ingress config and session isolation",()=>{
  it("is opt-in",()=>expect(readDevAdminIngressPolicy({})).toBeNull());
  it.each([{APP_ENV:"production"},{NODE_ENV:"production"},{SC_DEV_ADMIN_INGRESS_IDS:"101,101,102"},{SC_DEV_ADMIN_INGRESS_IDS:"101,102"},{SC_DEV_ADMIN_INGRESS_SESSION_SECRET:originalSecret},{SC_DEV_ADMIN_INGRESS_GOOGLE_CLIENT_ID:""},{ALLOW_DEV_ON_PROD_DB:"true"},{SUPABASE_DATABASE_URL:process.env.SUPABASE_DATABASE_URL_DEV}])("rejects invalid or unsafe config %#",override=>expect(()=>readDevAdminIngressPolicy({...process.env,...override})).toThrow());
  it("rejects unlisted and inactive accounts",()=>{
    expect(isAllowedDevAdmin(policy,{id:101,role:"admin",accountStatus:"active"})).toBe(true);
    expect(isAllowedDevAdmin(policy,{id:104,role:"admin",accountStatus:"active"})).toBe(false);
    expect(isAllowedDevAdmin(policy,{id:101,role:"admin",accountStatus:"suspended"})).toBe(false);
    expect(isAllowedDevAdmin(policy,{id:101,role:"admin_booking",accountStatus:"active"})).toBe(false);
  });
  it("accepts signed scoped session",()=>expect(verifyToken(createToken(101,"admin"))?.userId).toBe(101));
  it("rejects legacy secret and missing or mismatched audience",()=>{
    const payload={userId:101,role:"admin",tenantId:null,exp:Date.now()+60000};
    expect(verifyToken(signed(payload,originalSecret))).toBeNull();
    expect(verifyToken(signed(payload,testSecret))).toBeNull();
    expect(verifyToken(signed({...payload,aud:"prod.invalid"},testSecret))).toBeNull();
  });
});
describe("dedicated DEV HTTP gate",()=>{
  it.each([101,102,103])("accepts allowed active admin %i",async id=>expect((await request("/api/company-invoices",createToken(id,"admin"))).status).toBe(200));
  it("rejects another administrator",async()=>expect((await request("/api/company-invoices",createToken(104,"admin"))).status).toBe(403));
  it("rejects a non-admin",async()=>{
    mockLimit.mockResolvedValue([{role:"customer",status:"active"}]);
    expect((await request("/api/company-invoices",createToken(101,"customer"))).status).toBe(403);
  });
  it("rejects missing and revoked session",async()=>{
    expect((await request("/api/company-invoices")).status).toBe(401);
    mockLimit.mockResolvedValue([{role:"admin",status:"suspended"}]);
    expect((await request("/api/company-invoices",createToken(101,"admin"))).status).toBe(401);
  });
  it("fails closed when DB unavailable",async()=>{
    mockLimit.mockRejectedValueOnce(Error("synthetic failure"));
    expect((await request("/api/company-invoices",createToken(101,"admin"))).status).toBe(503);
  });
  it.each(["/api/uploads/proofs/file","/api/public/invoices/abc/pdf","/api/unknown","/api/auth/setup-admin","/api/admin/release-approval","/iclock/cdata","/api/company-invoices%2fpreview","/api//company-invoices","/api/company-invoices?a=?&_token=secret","/api/admin/documents/invoice/123/pdf?_token=secret"])("denies %s",async path=>expect((await request(path,createToken(101,"admin"))).status).toBe(403));
  it("denies even header-authenticated generic document PDF, which can issue numbers",async()=>expect((await request("/api/admin/documents/invoice/123/pdf",createToken(101,"admin"))).status).toBe(403));
  it("rejects direct loopback requests and forged proxy markers",async()=>{
    const token=createToken(101,"admin");
    expect((await http.get("/api/company-invoices").set("Host",policy.host).set("X-Forwarded-Proto","https").set("Authorization","Bearer "+token)).status).toBe(403);
    expect((await request("/api/company-invoices",token).set("X-SC-DEV-PROXY-AUTH","b".repeat(64))).status).toBe(403);
  });
  it("denies host/proto/rewrite spoofing",async()=>{
    const token=createToken(101,"admin");
    expect((await request("/api/company-invoices",token).set("Host","wrong.invalid")).status).toBe(403);
    expect((await request("/api/company-invoices",token).set("X-Forwarded-Proto","http")).status).toBe(403);
    expect((await request("/api/company-invoices",token).set("X-Forwarded-Host","wrong.invalid")).status).toBe(403);
    expect((await request("/api/company-invoices",token).set("X-Original-URL","/api/auth/admin-login")).status).toBe(403);
  });
  it("only admits exact two login POSTs before auth",async()=>{
    for(const path of ["/api/auth/admin-login","/api/auth/admin-google"]) expect((await http.post(path).set("Host",policy.host).set("X-Forwarded-Proto","https").set("X-SC-DEV-PROXY-AUTH","a".repeat(64))).status).toBe(200);
    expect((await http.post("/api/company-invoices").set("Host",policy.host).set("X-Forwarded-Proto","https").set("X-SC-DEV-PROXY-AUTH","a".repeat(64)).set("Authorization","Bearer "+createToken(101,"admin"))).status).toBe(403);
  });
});
