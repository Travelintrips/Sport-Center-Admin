import {jest,describe,it,expect,beforeEach} from "@jest/globals";
import crypto from "node:crypto";
import {usersTable} from "../../../../lib/db/src/schema/users";
const secret=process.env.SESSION_SECRET!;
Object.assign(process.env,{NODE_ENV:"development",APP_ENV:"development",SC_DEV_ADMIN_INGRESS_ONLY:"true",SC_DEV_ADMIN_INGRESS_IDS:"101,102,103",SC_DEV_ADMIN_INGRESS_SESSION_SECRET:"synthetic-key-for-dev-admin-login-test-only",SC_DEV_ADMIN_INGRESS_GOOGLE_CLIENT_ID:"synthetic-dev-audience",SC_DEV_ADMIN_INGRESS_PROXY_SECRET:"a".repeat(64),SC_DEV_ADMIN_INGRESS_GOOGLE_SUBJECTS:"101:synthetic-sub",SUPABASE_DATABASE_URL_DEV:"postgresql://qa:qa@127.0.0.1:1/qa"});
type Row = {id:number;email:string;name:string;role:string;accountStatus:string;registrationSource:string;googleId:string|null;passwordHash:string};
const admin:Row={id:101,email:"admin@example.invalid",name:"Synthetic",role:"admin",accountStatus:"active",registrationSource:"web",googleId:null,passwordHash:crypto.createHmac("sha256",secret).update("synthetic-password").digest("hex")};
const mockLimit=jest.fn<()=>Promise<Row[]>>();
const mutation=jest.fn(()=>{throw Error("UNEXPECTED_DB_MUTATION");});
const verifyGoogle=jest.fn<(options:{idToken:string;audience:string})=>Promise<{getPayload:()=>{sub:string;email:string;email_verified:boolean}}>>();
jest.unstable_mockModule("@workspace/db",()=>({db:{select:()=>({from:()=>({where:()=>({limit:mockLimit})})}),update:mutation,insert:mutation,delete:mutation},usersTable,bookingsTable:{},facilitiesTable:{}}));
jest.unstable_mockModule("google-auth-library",()=>({OAuth2Client:class{verifyIdToken=verifyGoogle;}}));
jest.unstable_mockModule("../lib/passwordResetEmail",()=>({getPasswordResetEmailConfig:jest.fn(),sendPasswordResetEmail:jest.fn()}));
jest.unstable_mockModule("../lib/appUrl",()=>({getBaseUrl:async()=>"https://example.invalid"}));
jest.unstable_mockModule("../lib/fonnteConfig",()=>({getFonnteConfig:jest.fn()}));
jest.unstable_mockModule("../lib/whatsappSafety",()=>({allowWhatsAppProviderSend:()=>false}));
jest.unstable_mockModule("../lib/logger",()=>({logger:{debug:jest.fn()}}));
const {default:express}=await import("express");
const {default:supertest}=await import("supertest");
const {default:passwordRouter}=await import("./auth.js");
const {default:googleRouter}=await import("./auth-social.js");
const {verifyToken}=await import("../lib/auth.js");
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.log={error:jest.fn(),warn:jest.fn(),info:jest.fn()} as unknown as typeof req.log;next();});app.use(passwordRouter);app.use(googleRouter);
const http=supertest(app);
beforeEach(()=>{mockLimit.mockReset();mutation.mockClear();verifyGoogle.mockReset();verifyGoogle.mockResolvedValue({getPayload:()=>({sub:"synthetic-sub",email:admin.email,email_verified:true})});});
describe("actual DEV login handlers, synthetic DB and verified Google payload",()=>{
 it("permits an existing admin password without lazy rehash",async()=>{
   mockLimit.mockResolvedValue([admin]);
   const r=await http.post("/auth/admin-login").send({email:admin.email,password:"synthetic-password"});
   expect(r.status).toBe(200);expect(verifyToken(r.body.token)?.userId).toBe(101);expect(mutation).not.toHaveBeenCalled();
 });
 it.each([{id:104},{role:"admin_booking"},{accountStatus:"suspended"}])("rejects wrong password-login account scope %# without writing",async override=>{
   mockLimit.mockResolvedValue([{...admin,...override}]);
   const r=await http.post("/auth/admin-login").send({email:admin.email,password:"synthetic-password"});
   expect(r.status).toBe(403);expect(r.body.token).toBeUndefined();expect(mutation).not.toHaveBeenCalled();
 });
 it("uses dedicated Google audience and explicitly bound subject without link",async()=>{
   mockLimit.mockResolvedValueOnce([]).mockResolvedValueOnce([admin]);
   const r=await http.post("/auth/admin-google").send({idToken:"synthetic-google-token"});
   expect(r.status).toBe(200);expect(verifyToken(r.body.token)?.userId).toBe(101);
   expect(verifyGoogle).toHaveBeenCalledWith({idToken:"synthetic-google-token",audience:"synthetic-dev-audience"});expect(mutation).not.toHaveBeenCalled();
 });
 it("rejects verified email alone when Google subject is not authorized",async()=>{
   mockLimit.mockResolvedValue([admin]);
   verifyGoogle.mockResolvedValue({getPayload:()=>({sub:"unapproved-sub",email:admin.email,email_verified:true})});
   mockLimit.mockResolvedValueOnce([]);
   const r=await http.post("/auth/admin-google").send({idToken:"synthetic-google-token"});
   expect(r.status).toBe(403);expect(mutation).not.toHaveBeenCalled();
 });
 it("rejects ambiguous Google subject matches",async()=>{
   mockLimit.mockResolvedValue([{...admin,googleId:"synthetic-sub"},{...admin,id:102,googleId:"synthetic-sub"}]);
   const r=await http.post("/auth/admin-google").send({idToken:"synthetic-google-token"});
   expect(r.status).toBe(403);expect(mutation).not.toHaveBeenCalled();
 });
 it.each([{id:104},{role:"customer",registrationSource:"admin_invitation",accountStatus:"pending_verification"},{role:"finance"},{accountStatus:"suspended"},{googleId:"other-sub"}])("rejects incompatible Google account scope %# without writing",async override=>{
   mockLimit.mockResolvedValueOnce([]).mockResolvedValueOnce([{...admin,...override}]);
   const r=await http.post("/auth/admin-google").send({idToken:"synthetic-google-token"});
   expect(r.status).toBe(403);expect(r.body.token).toBeUndefined();expect(mutation).not.toHaveBeenCalled();
 });
});
