import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import * as bcrypt from "bcryptjs";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isSessionCurrent } from "./roleAuthorization";
import { devAdminIngressPolicy } from "./devAdminIngressPolicy";

/**
 * requireEnv — reads a required env var and throws a safe startup error if missing.
 * Never prints the value; only names the missing variable.
 */
function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) {
    throw new Error(
      `[startup] Required environment variable "${name}" is not set. ` +
      `Set it before starting the server. (value is not logged for security)`
    );
  }
  return val;
}

const SECRET: string = requireEnv("SESSION_SECRET");
const TOKEN_EXPIRY = 7 * 24 * 60 * 60 * 1000;
const BCRYPT_ROUNDS = 12;

export function createToken(userId: number, role: string, tenantId?: number | null): string {
  const payload = { userId, role, tenantId: tenantId ?? null, exp: Date.now() + TOKEN_EXPIRY, ...(devAdminIngressPolicy ? { aud: devAdminIngressPolicy.host } : {}) };
  const data = JSON.stringify(payload);
  const hmac = crypto.createHmac("sha256", devAdminIngressPolicy?.sessionSecret ?? SECRET).update(data).digest("hex");
  return Buffer.from(data).toString("base64") + "." + hmac;
}

export function verifyToken(token: string): { userId: number; role: string; tenantId: number | null } | null {
  try {
    const [dataB64, hmac] = token.split(".");
    if (!dataB64 || !hmac) return null;
    const data = Buffer.from(dataB64, "base64").toString("utf-8");
    const expectedHmac = crypto.createHmac("sha256", devAdminIngressPolicy?.sessionSecret ?? SECRET).update(data).digest("hex");
    if (hmac !== expectedHmac) return null;
    const payload = JSON.parse(data);
    if (payload.exp < Date.now() || (devAdminIngressPolicy && !Number.isFinite(payload.exp))) return null;
    if (devAdminIngressPolicy ? payload.aud !== devAdminIngressPolicy.host : payload.aud !== undefined) return null;
    return { userId: payload.userId, role: payload.role, tenantId: payload.tenantId ?? null };
  } catch {
    return null;
  }
}

/**
 * Hash a password using bcrypt (secret-independent).
 * SESSION_SECRET is NOT used here — it is only for JWT/session signing.
 */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

/**
 * Accept only credential hashes produced by the supported password schemes.
 * This guard must run before writing a password hash to the database so that
 * unresolved promises, objects, and empty values cannot become "{}".
 */
export function isValidPasswordHash(value: unknown): value is string {
  if (typeof value !== "string" || !value || value === "{}" || value === "[object Promise]") {
    return false;
  }
  const isBcrypt = /^\$2[ab]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value);
  const isLegacyHmac = /^[a-f0-9]{64}$/.test(value);
  return isBcrypt || isLegacyHmac;
}

/**
 * Verify a password against a stored hash.
 * Supports both bcrypt hashes and the legacy HMAC-SHA256 scheme.
 * Returns: { valid: boolean, legacy: boolean }
 *   - legacy=true means the stored hash used the old HMAC scheme and should be rehashed.
 */
export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<{ valid: boolean; legacy: boolean }> {
  // A malformed or empty stored hash must fail closed as invalid credentials.
  // Without this guard, timingSafeEqual can throw when the legacy value is
  // not a 32-byte hex digest, turning a login failure into HTTP 500.
  if (!isValidPasswordHash(storedHash)) {
    return { valid: false, legacy: false };
  }

  // bcrypt hashes always start with $2b$ or $2a$
  if (storedHash.startsWith("$2b$") || storedHash.startsWith("$2a$")) {
    const valid = await bcrypt.compare(password, storedHash);
    return { valid, legacy: false };
  }
  // Legacy HMAC-SHA256 check (64-char hex)
  const legacyHash = crypto.createHmac("sha256", SECRET).update(password).digest("hex");
  const valid = crypto.timingSafeEqual(
    Buffer.from(legacyHash, "hex"),
    Buffer.from(storedHash.padEnd(64, "0").slice(0, 64), "hex")
  );
  return { valid: storedHash === legacyHash, legacy: true };
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  const rawToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!rawToken) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const payload = verifyToken(rawToken);
  if (!payload) {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }
  // Tokens contain a role snapshot. Fail closed if the database role or
  // account status has changed (including demotions and disabled accounts).
  // This prevents previously issued admin tokens retaining elevated rights.
  db.select({ role: usersTable.role, status: usersTable.accountStatus })
    .from(usersTable).where(eq(usersTable.id, payload.userId)).limit(1)
    .then(([account]) => {
      if (!isSessionCurrent(payload.role, account)) {
        res.status(401).json({ error: "Hak akses akun berubah. Silakan login kembali." });
        return;
      }
      (req as any).user = payload;
      next();
    })
    .catch((error) => {
      req.log?.error?.({ error }, "Auth account verification failed");
      res.status(503).json({ error: "Verifikasi akun sementara tidak tersedia." });
    });
}

/**
 * Like authMiddleware but also accepts ?_token= query param.
 * Scoped ONLY to document preview/pdf endpoints where window.open()
 * makes it impossible to set custom headers. Never use globally.
 */
export function authMiddlewareWithQueryToken(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  const queryToken = typeof req.query._token === "string" ? req.query._token : null;
  const rawToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : queryToken;
  if (!rawToken) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const payload = verifyToken(rawToken);
  if (!payload) {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }
  // Tokens contain a role snapshot. Fail closed if the database role or
  // account status has changed (including demotions and disabled accounts).
  // This prevents previously issued admin tokens retaining elevated rights.
  db.select({ role: usersTable.role, status: usersTable.accountStatus })
    .from(usersTable).where(eq(usersTable.id, payload.userId)).limit(1)
    .then(([account]) => {
      if (!isSessionCurrent(payload.role, account)) {
        res.status(401).json({ error: "Hak akses akun berubah. Silakan login kembali." });
        return;
      }
      (req as any).user = payload;
      next();
    })
    .catch((error) => {
      req.log?.error?.({ error }, "Auth account verification failed");
      res.status(503).json({ error: "Verifikasi akun sementara tidak tersedia." });
    });
}

const ADMIN_ROLES = ["owner", "admin", "super_admin", "admin_booking", "finance", "staff"];

const ADMIN_BOOKING_DENIED_API_PREFIXES = [
  "/admin/system",
  "/settings",
  "/paylabs",
  "/payment-settlement",
  "/bank-reconciliation",
  "/expenses",
  "/vendors",
  "/notifications",
  "/notification-templates",
  "/document-settings",
  "/document-templates",
  "/tax",
  "/operator-accounts",
  "/user-roles",
  "/audit",
  "/data-connections",
  "/ap-members",
  "/promos",
  "/pricing-rules",
  "/maintenance",
  "/schedules",
  "/company-verifications",
  "/company-invoices",
  "/company-billing",
  "/discount-settings",
  "/gym-x904",
  "/wa-ai",
] as const;

function isAdminBookingApiDenied(req: Request): boolean {
  const path = String(req.path || req.originalUrl || "").split("?")[0] ?? "";
  return ADMIN_BOOKING_DENIED_API_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(prefix + "/"),
  );
}

/**
 * Admin middleware that also accepts ?_token= query param.
 * Use ONLY for document preview/pdf endpoints (window.open() flows).
 */
export function adminDocumentPreviewMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddlewareWithQueryToken(req, res, () => {
    const role = (req as any).user?.role;
    if (!ADMIN_ROLES.includes(role)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  });
}

export function adminMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddleware(req, res, () => {
    const role = (req as any).user?.role;
    if (!ADMIN_ROLES.includes(role)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (role === "admin_booking" && isAdminBookingApiDenied(req)) {
      res.status(403).json({ error: "Forbidden: Booking Admin scope only" });
      return;
    }
    next();
  });
}

export function superAdminMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddleware(req, res, () => {
    const role = (req as any).user?.role;
    if (role !== "owner" && role !== "admin" && role !== "super_admin") {
      res.status(403).json({ error: "Forbidden: Super Admin only" });
      return;
    }
    next();
  });
}

export function financeMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddleware(req, res, () => {
    const role = (req as any).user?.role;
    if (!["owner", "admin", "super_admin", "finance"].includes(role)) {
      res.status(403).json({ error: "Forbidden: Finance access required" });
      return;
    }
    next();
  });
}

export function bookingAdminMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddleware(req, res, () => {
    const role = (req as any).user?.role;
    if (!["owner", "admin", "super_admin", "admin_booking"].includes(role)) {
      res.status(403).json({ error: "Forbidden: Booking Admin access required" });
      return;
    }
    next();
  });
}

export function tenantMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddleware(req, res, () => {
    const role = (req as any).user?.role;
    if (role !== "tenant") {
      res.status(403).json({ error: "Forbidden: Tenant access required" });
      return;
    }
    next();
  });
}

export function roleMiddleware(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    authMiddleware(req, res, () => {
      const role = (req as any).user?.role;
      if (!roles.includes(role)) {
        res.status(403).json({ error: `Forbidden: requires one of [${roles.join(", ")}]` });
        return;
      }
      next();
    });
  };
}

/** Owner-only operations, such as assigning/removing privileged admin roles. */
export function ownerMiddleware(req: Request, res: Response, next: NextFunction): void {
  authMiddleware(req, res, () => {
    if ((req as any).user?.role !== "owner") {
      res.status(403).json({ error: "Forbidden: Owner only" });
      return;
    }
    next();
  });
}
