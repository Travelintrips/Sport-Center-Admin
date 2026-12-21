import { createServer } from "node:http";
import {
  assertDevStagingEnvironment,
  isAllowedDevStagingRequest,
} from "./lib/devStagingSafety";
import { readOnlyPreviewRequested, verifyReadOnlyPreviewConnection, isAllowedReadOnlyPreviewRequest } from "./lib/devReadOnlyPreview";

// This entry point intentionally does not import bootstrap/index or start workers,
// schedulers, Secret Manager, seed routines, or development schema migrations.
const { port, revision } = assertDevStagingEnvironment(process.env);
const readOnlyPreview = readOnlyPreviewRequested(process.env);
const [
  { default: app },
  { startPaymentMirrorMigration },
  { markStartupReady },
  { pool },
] = await Promise.all([
  import("./app"),
  import("./lib/paymentMirrorMigration"),
  import("./lib/startupReadiness"),
  import("@workspace/db"),
]);

if (readOnlyPreview) await verifyReadOnlyPreviewConnection(pool);
await startPaymentMirrorMigration({ verifyOnly: true });
markStartupReady();

const server = createServer((req, res) => {
  res.setHeader("X-Sport-Center-Revision", revision);
  res.setHeader("Cache-Control", "no-store");
  if (readOnlyPreview) {
    res.setHeader("X-Sport-Center-Read-Only-Preview", "true");
    if (!isAllowedReadOnlyPreviewRequest(req.method ?? "", req.url ?? "", req.headers)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "DEV_READONLY_PREVIEW_OPERATION_DISABLED" }));
      return;
    }
  }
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
