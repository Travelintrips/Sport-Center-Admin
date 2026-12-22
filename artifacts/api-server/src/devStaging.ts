import { createServer } from "node:http";
import {
  assertDevStagingEnvironment,
  assertCorporateOpsEnvironment,
  isAllowedDevStagingRequest,
} from "./lib/devStagingSafety";

// This entry point intentionally does not import bootstrap/index or start workers,
// schedulers, Secret Manager, seed routines, or development schema migrations.
const corporate=process.env.GYM_CORPORATE_OPS_STAGING_ENABLED==="true";
const {port,revision}=corporate?assertCorporateOpsEnvironment(process.env):assertDevStagingEnvironment(process.env);
const {pool}=await import("@workspace/db");
const app=corporate ? await (async()=>{
  const {assertCorporateOpsRole}=await import("./lib/corporateOpsRole");
  await assertCorporateOpsRole(pool);
  const {default:createCorporateOpsApp}=await import("./corporateOpsStagingApp");
  return createCorporateOpsApp();
})() : await (async()=>{
  const [{default:app},{startPaymentMirrorMigration},{markStartupReady}]=await Promise.all([
    import("./app"),import("./lib/paymentMirrorMigration"),import("./lib/startupReadiness")
  ]);
  await startPaymentMirrorMigration({verifyOnly:true});
  markStartupReady();
  return app;
})();

const server = createServer((req, res) => {
  res.setHeader("X-Sport-Center-Revision", revision);
  res.setHeader("Cache-Control", "no-store");
  if (!isAllowedDevStagingRequest(req.method ?? "", req.url ?? "", process.env)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: "DEV_STAGING_OPERATION_DISABLED" }));
    return;
  }
  app(req, res);
});
server.listen(port, "127.0.0.1", () => {
  console.info("SC_DEV_STAGING_READY", { port, revision, deviceWrites: false });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
