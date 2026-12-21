import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import * as _pinoHttpModule from "pino-http";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pinoHttp: any = (_pinoHttpModule as any).default ?? _pinoHttpModule;
import router from "./routes";
import x904AdmsGate from "./routes/x904AdmsGate";
import healthRouter from "./routes/health";
import paymentProofShortLinkRouter from "./routes/paymentProofShortLink";
import { logger } from "./lib/logger";
import { isStartupReady } from "./lib/startupReadiness";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "node:url";

const app: Express = express();

const uploadsDir = path.resolve(process.cwd(), "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
app.use("/api/uploads", express.static(uploadsDir));
app.use("/api/uploads/proofs", express.static(path.join(uploadsDir, "proofs")));

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req: any) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res: any) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// Native iClock traffic is not a browser CORS preflight. Let the ADMS route
// handle OPTIONS rather than short-circuiting it with a generic 204.
app.use((req, res, next) => {
  if (/^\/iclock\/(?:cdata|getrequest)(?:\.aspx)?$/i.test(req.path)) return next();
  return cors()(req, res, next);
});
// Capture raw body buffer before JSON parsing — needed for Paylabs webhook signature verification.
// express.json() re-serialises req.body which may differ from the original bytes (whitespace, key
// order). Storing the raw buffer lets verifyPaylabsSignature work on the exact bytes Paylabs signed.
const generalJsonParser=express.json({
  verify: (req: any, _res, buf) => { req.rawBody = buf; },
});
// A bounded exception only for the private corporate evidence upload.
// Keep existing payload limits/signature raw-body behavior everywhere else.
const corporateProofJsonParser=express.json({limit:"768kb"});
app.use((req,res,next)=>{
  if(req.method==="POST"&&/^\/(?:api\/)?corporate-gym\/drafts\/\d+\/finance-request\/\d+\/withholding-proof\/?$/.test(req.path))
    return corporateProofJsonParser(req,res,next);
  return generalJsonParser(req,res,next);
});
app.use(express.urlencoded({ extended: true }));

// The bootstrap listener opens the port before external startup dependencies
// finish. Keep all business traffic fail-closed until runtime initialization
// completes; health/readiness probes remain reachable during startup.
app.use((req, res, next) => {
  const isHealthProbe =
    req.path === "/health" ||
    req.path === "/healthz" ||
    req.path === "/readiness" ||
    req.path === "/api/health" ||
    req.path === "/api/healthz" ||
    req.path === "/api/readiness";
  if (!isStartupReady() && !isHealthProbe) {
    res.setHeader("Retry-After", "2");
    // ADMS devices expect plain-text protocol responses, never JSON or SPA HTML.
    // Do not ACK requests while startup is incomplete: the device must retry.
    if (req.path.startsWith("/iclock/")) {
      res.setHeader("Cache-Control", "no-store");
      res.type("text/plain").status(503).send("SERVER NOT READY\n");
      return;
    }
    res.status(503).json({
      error: "Server sedang menyiapkan runtime. Coba lagi sebentar.",
      code: "STARTUP_INITIALIZATION_PENDING",
    });
    return;
  }
  next();
});

// ── Health / readiness endpoints at root level ────────────────────────────────
// Mounted without the /api prefix so App Engine liveness/readiness probes,
// uptime monitors, and the GAE default health check can reach them at:
//   GET /health     — liveness (process alive, no DB query)
//   GET /healthz    — legacy alias for /health
//   GET /readiness  — readiness (lightweight DB SELECT 1)
// They are also available under /api/health etc. via the api router below.
app.use(healthRouter);
app.use(paymentProofShortLinkRouter);

app.get("/api", (_req, res) => {
  res.json({ status: "ok" });
});

// Log iClock transport metadata only. Never log query strings, serial numbers,
// request bodies, credentials, biometric templates, or attendance records.
app.use("/iclock", (req, res, next) => {
  const startedAt = Date.now();
  const endpoint = req.path === "/cdata" ? "cdata" :
    req.path === "/getrequest" ? "getrequest" : "unknown";
  // Coarse ADMS operation classification; never log raw URL, serial, body or PIN.
  const parsed = new URL(req.originalUrl, "https://localhost");
  const table = (parsed.searchParams.get("table") ?? parsed.searchParams.get("Table") ?? "").toUpperCase();
  const options = parsed.searchParams.has("options") || parsed.searchParams.has("Options");
  const knownTables = ["ATTLOG","OPERLOG","USERINFO","ATTPHOTO","RTLOG","TRANSACTION","BIODATA","FP","FACE","USERPIC","ERRORLOG","ATTEVENT","DEVICELOG"];
  const postTable = req.method !== "POST" ? "not-post" : knownTables.includes(table) ? table : /^[A-Z_]{1,24}$/.test(table) ? table : table ? "other" : "missing";
  res.on("finish", () => {
    logger.info({
      x904: true,
      endpoint,
      postTable,
      optionsPresent: options,
      method: req.method,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    }, "[X904 ADMS] request finished");
  });
  next();
});
// Native X904 uploads use plain text, not JSON; bound request size.
app.use("/iclock", express.text({ type: "text/plain", limit: "32kb" }));
// Device endpoints on the existing SC origin; never serve the SPA as an ADMS ACK.
app.use(x904AdmsGate);
app.use("/iclock", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.type("text/plain").status(404).send("NOT FOUND\n");
});
app.use("/api", router);
// Never serve the frontend shell for unknown API endpoints. This also exposes
// missing deployment routes as 404 JSON instead of a misleading HTML 200.
app.use("/api", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(404).json({ error: "API route not found", code: "API_ROUTE_NOT_FOUND" });
});

if (process.env.NODE_ENV === "production") {
  // Resolve frontend dist relative to process.cwd() — the server's working
  // directory. This works for both environments:
  //
  //   dev (workspace root):   process.cwd()/artifacts/sport-center/dist/public
  //   gae-deploy (gae-deploy/): process.cwd()/artifacts/sport-center/dist/public
  //
  // cloudbuild.yaml copies the frontend to gae-deploy/artifacts/sport-center/dist/public
  // and GAE starts the process with the deployment directory as cwd.
  const runtimeDir = path.dirname(fileURLToPath(import.meta.url));
  const bundledFrontendDist = path.join(runtimeDir, "public");
  const workspaceFrontendDist = path.resolve(
    process.cwd(),
    "artifacts/sport-center/dist/public",
  );
  const frontendDist = fs.existsSync(bundledFrontendDist)
    ? bundledFrontendDist
    : workspaceFrontendDist;
  logger.info({ frontendDist, exists: fs.existsSync(frontendDist) }, "[app] frontend dist path");

  if (fs.existsSync(frontendDist)) {
    // redirect: false — prevent express.static from issuing 301 redirects for
    // /facilities → /facilities/ when a directory exists. The custom route
    // handler below serves the correct prerendered index.html directly.
    // Hashed Vite assets are immutable within a deployment. Old hashes from a
    // previous release MUST return 404, never the HTML SPA fallback. Otherwise
    // browser module imports fail as misleading HTTP 200 / text/html.
    app.use("/assets", express.static(path.join(frontendDist, "assets"), {
      redirect: false,
      immutable: true,
      maxAge: "1y",
      fallthrough: false,
    }));
    app.use("/assets", (_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.setHeader("Cache-Control", "no-store");
      res.status(404).type("text/plain").send("Asset not found");
    });
    app.use(express.static(frontendDist, {
      redirect: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache, must-revalidate");
      },
    }));
    // Serve prerendered per-route index.html when it exists (Phase 2 SEO),
    // fall back to root index.html only for routes without a dedicated file.
    app.get("/{*path}", (req, res) => {
      // Always revalidate the SPA shell after deployments. Do not serve index.html
      // for requests that look like missing static files (JS, CSS, images, maps).
      if (/\.[a-z0-9]{1,8}$/i.test(req.path)) {
        res.setHeader("Cache-Control", "no-store");
        res.status(404).type("text/plain").send("Static file not found");
        return;
      }
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
      const routeSegment = req.path === "/" ? "" : req.path.replace(/^\//, "").split("/")[0];
      const specificFile =
        routeSegment
          ? path.join(frontendDist, routeSegment, "index.html")
          : path.join(frontendDist, "index.html");
      if (routeSegment && fs.existsSync(specificFile)) {
        res.sendFile(specificFile);
      } else {
        res.sendFile(path.join(frontendDist, "index.html"));
      }
    });
  } else {
    // Frontend dist not found — log loudly so it shows in build logs,
    // but still respond 200 on GET / so the Cloud Run health check passes.
    logger.warn("[app] frontend dist not found — serving API-only mode; GET / returns health stub");
    app.get("/", (_req, res) => {
      res.json({ status: "ok", mode: "api-only" });
    });
  }
}

export default app;
