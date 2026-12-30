import express from "express";
import type { NextFunction, Request, Response } from "express";
import { dedicatedDevAdminIngressGate } from "./lib/devAdminIngressGate";
import auth from "./routes/auth";
import authSocial from "./routes/auth-social";
import dashboard from "./routes/dashboard";
import bookings from "./routes/bookings";
import customers from "./routes/customers";
import invoices from "./routes/companyInvoices";
import billingRequirements from "./routes/companyBillingRequirements";
import settings from "./routes/settings";
import invoiceSettings from "./routes/invoiceSettings";
import documentSettings from "./routes/documentSettings";
import { logger } from "./lib/logger";

// Do not import app, routes/index, bootstrap or index: those initialize normal
// service workers, migrations and uploads. The gate precedes every router.
export function createReadOnlyDevAdminApp() {
  if (!dedicatedDevAdminIngressGate) throw Error("DEV_ADMIN_GATE_REQUIRED");
  const app = express();
  app.disable("x-powered-by");
  app.use(dedicatedDevAdminIngressGate);
  // Route handlers expect req.log. Suppress handler log payloads here: they may
  // contain credentials, query strings, personal data or provider errors.
  app.use((req, _res, next) => { req.log = logger.child({}, {level:"silent"}); next(); });
  app.use(express.json({limit:"16kb"}));
  app.use("/api", auth, authSocial, dashboard, bookings, customers, invoices,
    billingRequirements, settings, invoiceSettings, documentSettings);
  app.use((_req,res) => { res.status(404).json({error:"DEV admin route not found"}); });
  app.use((_err:unknown,_req:Request,res:Response,_next:NextFunction) => {
    if (!res.headersSent) res.status(400).json({error:"DEV admin request rejected"});
  });
  return app;
}
