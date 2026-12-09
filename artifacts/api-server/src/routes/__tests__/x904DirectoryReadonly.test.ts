import { jest, beforeEach, describe, expect, it } from "@jest/globals";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { isAllowedDevStagingRequest } from "../../lib/devStagingSafety";

// Isolated HTTP tests exercise real session verification and route authorization.
// Database rows below are fixtures; no live credentials, gateway or device is used.
process.env.SESSION_SECRET = "x904-directory-isolated-tests-only";
process.env.APP_ENV = "development";
process.env.GYM_X904_DEVICE_SERIAL = "TDBD234200545";
process.env.GYM_X904_USER_WRITE_ENABLED = "false";
process.env.GYM_X904_MANUAL_ACCESS_ENABLED = "false";
const account = jest.fn<() => Promise<Array<{role:string;status:string}>>>();
const execute = jest.fn<(query:SQL) => Promise<{rows:Record<string,any>[]}>>();
const select = () => ({from: () => ({where: () => ({limit: account})})});
jest.unstable_mockModule("@workspace/db", () => ({db:{select,execute},
  usersTable:{role:"role",accountStatus:"account_status",id:"id"}}));
jest.unstable_mockModule("../x904AdmsGate", () => ({getX904ReceiverState:()=>({})}));
jest.unstable_mockModule("../../services/x904NonmemberDailyAccessWorker", () => ({getX904NonmemberWorkerReadiness:()=>null}));
jest.unstable_mockModule("../../services/processX904Event", () => ({processX904Event:()=>{throw new Error("Read endpoint attempted event processing");}}));
const {default:express} = await import("express");
const {default:supertest} = await import("supertest");
const {createToken} = await import("../../lib/auth");
const {default:integration} = await import("../gymX904Integration");
const {default:events} = await import("../gymX904Events");
const app=express();app.use(express.json());app.use("/api",integration,events);
const staged=express();staged.use(express.json());
staged.use((req,res,next)=>isAllowedDevStagingRequest(req.method,req.originalUrl)?next():res.status(403).json({error:"DEV_STAGING_OPERATION_DISABLED"}));
staged.use("/api",integration,events);
const request=supertest(app), dev=supertest(staged);
const endpoint="/api/admin/gym-x904/live-access-status";
const roster={user_pin:"15",device_uid:15,display_name:"VIS 006",device_role:0};
const machine={pin:"15",name:"VIS 006",role:0,group:2,enabled:true};
const snapshot=(users:any[]= [machine])=>({snapshot_id:1,observed_at:new Date().toISOString(),user_count:1,users});
const auth=(role="admin")=>{account.mockResolvedValue([{role,status:"active"}]);return "Bearer "+createToken(123,role);};
beforeEach(()=>{account.mockReset();execute.mockReset();});

describe("X904 directory read authorization is independent of device control",()=>{
  it.each([undefined,"Bearer invalid"])("rejects unauthenticated access %s without querying device data",async header=>{
    const req=request.get(endpoint);if(header)req.set("Authorization",header);
    expect((await req).status).toBe(401);expect(execute).not.toHaveBeenCalled();
  });
  it("rejects a token whose account role has changed",async()=>{
    const header=auth("owner");account.mockResolvedValue([{role:"customer",status:"active"}]);
    expect((await request.get(endpoint).set("Authorization",header)).status).toBe(401);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(["owner","admin","super_admin"])("lets %s read real stored state without enabling writes",async role=>{
    execute.mockResolvedValueOnce({rows:[snapshot()]}).mockResolvedValueOnce({rows:[roster]});
    const res=await dev.get(endpoint).set("Authorization",auth(role));
    expect(res.status).toBe(200);expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({available:true,machineCount:1,appCount:1,users:[{user_pin:"15",device_uid:15,device_group:2,identityMatched:true}]});
    const dialect=new PgDialect();for(const [query] of execute.mock.calls)expect(dialect.sqlToQuery(query).sql.trim()).toMatch(/^SELECT\b/);
  });
  it.each(["finance","staff","admin_booking","customer"])("does not extend read permission to %s",async role=>{
    expect((await request.get(endpoint).set("Authorization",auth(role))).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });
  it("reports admin read capability while all device controls remain disallowed",async()=>{
    const res=await dev.get("/api/admin/gym-x904/user-command/capabilities").set("Authorization",auth());
    expect(res.status).toBe(200);expect(res.body).toMatchObject({allowed:false,enabled:false,accessSnapshotReadable:true,manualAccessEnabled:false,manualAccessAllEnabled:false,nonmemberWorkerReadiness:null});
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(["manual-access-status","manual-access-pending"])("retains owner-only permission on %s",async path=>{
    expect((await request.get("/api/admin/gym-x904/"+path).set("Authorization",auth())).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(["user-command","vis006-nonfinancial-test","member-mapping","live-access-status"])("blocks DEV POST %s before device handlers",async path=>{
    const res=await dev.post("/api/admin/gym-x904/"+path).set("Authorization",auth("owner")).send({});
    expect(res.status).toBe(403);expect(res.body.error).toBe("DEV_STAGING_OPERATION_DISABLED");
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(["member-mapping","cross-system-reconciliation","observed-pins"])("allows authenticated stored %s reads only",async path=>{
    execute.mockResolvedValue({rows:[]});
    expect((await dev.get("/api/admin/gym-x904/"+path)).status).toBe(401);
    expect(execute).not.toHaveBeenCalled();
    expect((await dev.get("/api/admin/gym-x904/"+path).set("Authorization",auth())).status).toBe(200);
    const query=new PgDialect().sqlToQuery(execute.mock.calls[0][0]);
    expect(query.sql.trim()).toMatch(/^(SELECT|WITH)\b/);expect(query.params).toContain("TDBD234200545");
  });
});

describe("stored group read never substitutes fake or incomplete state",()=>{
  it("keeps absent SDK data unknown even when the LAN inventory exists",async()=>{
    execute.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[roster]});
    const res=await dev.get(endpoint).set("Authorization",auth());
    expect(res.body).toMatchObject({available:false,machineCount:null,appCount:1,observedAt:null,users:[]});
  });
  it.each([
    {users:[],count:1}, {users:[machine,machine],count:2},
    {users:[{...machine,enabled:"true"}],count:1}, {users:[{...machine,group:"1"}],count:1},
  ])("rejects malformed/incomplete SDK census %#",async ({users,count})=>{
    execute.mockResolvedValueOnce({rows:[{...snapshot(users),user_count:count}]}).mockResolvedValueOnce({rows:[roster]});
    const res=await dev.get(endpoint).set("Authorization",auth());
    expect(res.body).toMatchObject({available:false,reason:"INCOMPLETE_ACCESS_SNAPSHOT",machineCount:null,users:[]});
  });
  it.each([{...roster,display_name:"Different identity"},{...roster,device_role:14}])("does not supply UID for mismatched LAN identity %#",async user=>{
    execute.mockResolvedValueOnce({rows:[snapshot()]}).mockResolvedValueOnce({rows:[user]});
    const res=await dev.get(endpoint).set("Authorization",auth());
    expect(res.body.users[0]).toMatchObject({identityMatched:false,device_uid:null});
  });
  it("keeps SDK identity unverified when it is absent from the completed LAN roster",async()=>{
    execute.mockResolvedValueOnce({rows:[snapshot()]}).mockResolvedValueOnce({rows:[]});
    const res=await dev.get(endpoint).set("Authorization",auth());
    expect(res.body.users[0]).toMatchObject({identityMatched:false,device_uid:null});
    expect(res.body.appCount).toBe(0);
  });
  it("returns an unavailable error on database failure, not an empty success",async()=>{
    execute.mockRejectedValueOnce(new Error("isolated database failure"));
    const res=await dev.get(endpoint).set("Authorization",auth());
    expect(res.status).toBe(503);expect(res.body.error).toBe("LIVE_ACCESS_SNAPSHOT_UNAVAILABLE");
  });
});
