import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiDir = fileURLToPath(new URL("../artifacts/api-server/", import.meta.url));
const requireApi = createRequire(join(apiDir, "package.json"));
const { build } = requireApi("esbuild");
const express = requireApi("express");
const request = requireApi("supertest");

test("Issue #894: real Express Owner routes fail closed without secrets, DB, session or OTP", async () => {
  const tmp = mkdtempSync(join(apiDir, ".qris894-http-smoke-"));
  const old = Object.fromEntries(
    ["NODE_ENV", "APP_ENV", "QRIS894_FINANCE_DATABASE_URL_DEV", "SESSION_SECRET",
      "QRIS894_DEV_APPROVAL_ENABLED", "QRIS894_DEV_WRITE_ENABLED"]
      .map(name => [name, process.env[name]])
  );
  try {
    // The environment and database endpoint are explicitly non-routable.
    // No production or real CST-DEV database connection can be created.
    Object.assign(process.env, {
      NODE_ENV: "development",
      APP_ENV: "development",
      QRIS894_FINANCE_DATABASE_URL_DEV: "postgresql://nobody:nobody@127.0.0.1:1/qris894_unreachable_qa",
      SESSION_SECRET: "qris894-only-local-sandbox-session-key-0000000",
      QRIS894_DEV_APPROVAL_ENABLED: "false",
      QRIS894_DEV_WRITE_ENABLED: "false"
    });
    const output = join(tmp, "owner-route.mjs");
    await build({
      entryPoints: [join(apiDir, "src/routes/qrisMdrCorrection894Dev.ts")],
      outfile: output,
      platform: "node",
      target: "node22",
      bundle: true,
      format: "esm",
      loader: { ".sql": "text" },
      alias: { punycode: "punycode/" },
      banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
      external: ["*.node", "sharp", "better-sqlite3", "sqlite3", "bcrypt",
        "argon2", "pg-native", "canvas", "fsevents", "re2", "ssh2",
        "isolated-vm", "knex", "typeorm"],
      logLevel: "silent"
    });
    const router = (await import(pathToFileURL(output).href)).default;
    const app = express();
    app.use(express.json());
    app.use("/api", router);
    const prefix = "/api/admin/qris-mdr-corrections/dev";

    const disabled = await request(app).get(prefix + "/readiness");
    assert.equal(disabled.status, 404, "disabled route must not expose readiness");

    process.env.QRIS894_DEV_APPROVAL_ENABLED = "true";
    for (const [method, suffix, body] of [
      ["get", "/readiness", undefined],
      ["post", "/otp/request", {}],
      ["post", "/otp/verify", { code: "123456" }],
      ["post", "/execute", { approvalRequestId: 1 }]
    ]) {
      let call = request(app)[method](prefix + suffix);
      if (body) call = call.send(body);
      const denied = await call;
      assert.equal(denied.status, 401, method + " " + suffix + " must require signed Owner session");
    }
    process.env.APP_ENV = "production";
    assert.equal((await request(app).post(prefix + "/otp/request").send({})).status, 404);
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});
