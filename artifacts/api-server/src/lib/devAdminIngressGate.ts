import type { Request, Response, NextFunction, RequestHandler } from "express";
import { superAdminMiddleware } from "./auth";
import { allowsDevAdminRole, devAdminIngressPolicy, type DevAdminIngressPolicy } from "./devAdminIngressPolicy";

// Only known read-only Company Billing and dashboard routes are candidates.
// Unknown routes, writes, public APIs, uploads, native devices and callbacks are denied.
const readOnly = [
  /^\/api\/(?:admin\/dashboard|bookings|customers|company-invoices|company-billing-requirements|auth\/me|settings|document-settings\/public|invoice-settings\/public)$/,
  /^\/api\/company-invoices\/(?:preview|[0-9]+(?:\/(?:billing-document-status|audit-trail))?)$/,
];
const login = new Set(["/api/auth/admin-login", "/api/auth/admin-google"]);
function rawHeader(req: Request, name: string): string[] {
  const values: string[] = [];
  for (let i=0;i<req.rawHeaders.length;i+=2) if (req.rawHeaders[i].toLowerCase() === name) values.push(req.rawHeaders[i+1]);
  return values;
}
function deny(res: Response, status=403) { res.setHeader("Cache-Control","no-store"); res.status(status).json({error:"DEV admin ingress denied"}); }
export function createDevAdminIngressGate(policy: DevAdminIngressPolicy, authenticate: RequestHandler=superAdminMiddleware): RequestHandler {
  return (req:Request,res:Response,next:NextFunction) => {
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    const host=rawHeader(req,"host"), proto=rawHeader(req,"x-forwarded-proto"), forwardedHost=rawHeader(req,"x-forwarded-host");
    if(host.length!==1 || host[0]!==policy.host || proto.length!==1 || proto[0]!=="https" ||
       forwardedHost.length>1 || (forwardedHost.length===1 && forwardedHost[0]!==policy.host) ||
       ["forwarded","x-original-url","x-rewrite-url"].some(h=>rawHeader(req,h).length)) return deny(res);
    if(!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") || rawHeader(req,"authorization").length>1) return deny(res);
    const question=req.originalUrl.indexOf("?");
    const pathname=question<0 ? req.originalUrl : req.originalUrl.slice(0,question);
    const query=question<0 ? "" : req.originalUrl.slice(question+1);
    if(!pathname.startsWith("/") || /[%\\\\\x00-\x20]/.test(pathname) || pathname.includes("//") ||
       pathname.split("/").some(p=>p==="."||p==="..") ||
       [...new URLSearchParams(query).keys()].some(k=>k.toLowerCase()==="_token")) return deny(res);
    if(req.method==="POST" && login.has(pathname)) return next();
    // Static UI is served by the separately gated Nginx frontend, not by this API.
    if(req.method!=="GET" || !readOnly.some(pattern=>pattern.test(pathname))) return deny(res);
    return authenticate(req,res,()=>{
      const user=(req as Request & {user?:{userId:number;role:string}}).user;
      if(!user || !allowsDevAdminRole(policy,user)) return deny(res);
      return next();
    });
  };
}
export const dedicatedDevAdminIngressGate = devAdminIngressPolicy ? createDevAdminIngressGate(devAdminIngressPolicy) : null;
