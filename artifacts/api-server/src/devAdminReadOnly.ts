import { createServer } from "node:http";
import { assertReadOnlyDatabase, assertReadOnlyRuntimeEnvironment } from "./lib/devAdminReadOnlyRuntime";

async function main() {
  // Validate before importing any modules that construct connection pools or
  // read environment credentials. Never fall back to the normal bootstrap.
  const port = assertReadOnlyRuntimeEnvironment(process.env);
  const { devAdminIngressPolicy } = await import("./lib/devAdminIngressPolicy");
  if (!devAdminIngressPolicy) throw Error("DEV_ADMIN_GATE_REQUIRED");
  const { pool } = await import("@workspace/db");
  try {
    await assertReadOnlyDatabase(pool);
    const { createReadOnlyDevAdminApp } = await import("./devAdminReadOnlyApp");
    const server = createServer(createReadOnlyDevAdminApp());
    server.on("error", () => { void pool.end().finally(() => process.exit(1)); });
    server.listen(port, "127.0.0.1", () => console.info("SC_DEV_ADMIN_READ_ONLY_READY"));
    for (const signal of ["SIGTERM","SIGINT"] as const) {
      process.once(signal, () => {
        server.close(() => { void pool.end().finally(() => process.exit(0)); });
        setTimeout(() => process.exit(1), 10_000).unref();
      });
    }
  } catch {
    await pool.end();
    throw Error("DEV_ADMIN_READ_ONLY_STARTUP_DENIED");
  }
}
main().catch(() => { console.error("DEV_ADMIN_READ_ONLY_STARTUP_DENIED"); process.exit(1); });
