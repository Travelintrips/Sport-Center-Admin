import { describe,it,expect,jest } from "@jest/globals";
import type { PoolClient } from "pg";
import { assertReadOnlyRuntimeEnvironment, assertReadOnlyDatabaseClient } from "./devAdminReadOnlyRuntime";

const env={NODE_ENV:"development",APP_ENV:"development",SC_DEV_ADMIN_INGRESS_ONLY:"true",
  SC_DEV_ADMIN_INGRESS_PORT:"8444",
  SUPABASE_DATABASE_URL_DEV:"postgresql://qa_reader:test@db.xssrfshdrtdfupgqwfdw.supabase.co/postgres"};
describe("dedicated read-only startup preflight",()=>{
  it("accepts only explicitly selected dedicated DEV endpoint and port",()=>expect(assertReadOnlyRuntimeEnvironment(env)).toBe(8444));
  it.each([{NODE_ENV:"production"},{SC_DEV_ADMIN_INGRESS_ONLY:"false"},{SC_DEV_ADMIN_INGRESS_PORT:"80"},
    {SUPABASE_DATABASE_URL_DEV:"postgresql://qa:test@localhost/postgres"},
    {SUPABASE_DATABASE_URL_DEV:"postgresql://postgres:test@db.xssrfshdrtdfupgqwfdw.supabase.co/postgres"},
    {SUPABASE_DATABASE_URL_DEV:env.SUPABASE_DATABASE_URL_DEV+"?sslmode=disable"},
    {SUPABASE_DATABASE_URL_DEV:env.SUPABASE_DATABASE_URL_DEV+"?host=prod.invalid"},
    {SUPABASE_DATABASE_URL:"production-secret"},{SUPABASE_SERVICE_ROLE_KEY_DEV:"mock"},{NODE_OPTIONS:"--require evil"}])
  ("denies unsafe environment %#",override=>expect(()=>assertReadOnlyRuntimeEnvironment({...env,...override})).toThrow());
  const client=(rows:unknown[])=>({query:jest.fn(async()=>({rows}))} as unknown as Pick<PoolClient,"query">);
  it("requires affirmative database privilege proof",async()=>await expect(assertReadOnlyDatabaseClient(client([{safe:true}]))).resolves.toBeUndefined());
  it.each([[],[{safe:false}],[{safe:"true"}],[{safe:true},{safe:true}]].map(rows=>({rows})))("denies unclear database proof %#",async ({rows})=>await expect(assertReadOnlyDatabaseClient(client(rows))).rejects.toThrow());
  it("denies database errors",async()=>await expect(assertReadOnlyDatabaseClient({query:jest.fn(async()=>{throw Error("synthetic");})} as unknown as Pick<PoolClient,"query">)).rejects.toThrow());
});
