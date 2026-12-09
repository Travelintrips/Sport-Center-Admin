import { createHmac, timingSafeEqual } from "node:crypto";

// A ticket grants read access to one booking or one explicitly issued group invoice.
// It is not a session, payment approval, proof-upload token, or device command.
export const BOOKING_TICKET_TTL_MS = 30 * 24 * 60 * 60 * 1000;
type TicketScope = "booking" | "group_invoice";
type Ticket = { purpose: "booking-read-v1"; scope: TicketScope; reference: string; issuedAt: number; expiresAt: number };

function secret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value) throw new Error("SESSION_SECRET is required for booking tickets");
  return value;
}
function signature(data: string): Buffer {
  return createHmac("sha256", secret()).update("booking-read-v1\0" + data).digest();
}
export function createBookingTicket(reference: string, scope: TicketScope = "booking"): string {
  if (typeof reference !== "string" || !reference.trim() || reference.length > 160) throw new Error("Invalid booking ticket scope");
  const issuedAt = Date.now();
  const payload: Ticket = { purpose: "booking-read-v1", scope, reference, issuedAt, expiresAt: issuedAt + BOOKING_TICKET_TTL_MS };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return "bkt1." + data + "." + signature(data).toString("base64url");
}
export function verifyBookingTicket(token: unknown, reference: string, scope: TicketScope = "booking"): boolean {
  if (typeof token !== "string" || token.length > 1200) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "bkt1" || !/^[A-Za-z0-9_-]+$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2]!)) return false;
  try {
    const data = parts[1]!;
    const received = Buffer.from(parts[2]!, "base64url");
    const expected = signature(data);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) return false;
    const payload: Ticket = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    const now = Date.now();
    return payload.purpose === "booking-read-v1" && payload.scope === scope && payload.reference === reference &&
      Number.isSafeInteger(payload.issuedAt) && Number.isSafeInteger(payload.expiresAt) &&
      payload.issuedAt <= now && payload.expiresAt > now &&
      payload.expiresAt - payload.issuedAt === BOOKING_TICKET_TTL_MS;
  } catch { return false; }
}
export function bookingStatusUrl(baseUrl: string, orderNumber: string): string {
  return baseUrl.replace(/\/$/, "") + "/status/" + encodeURIComponent(orderNumber) + "?ticket=" + createBookingTicket(orderNumber);
}
export function bookingInvoiceUrl(baseUrl: string, reference: string, group = false, existingTicket?: string): string {
  const scope = group ? "group_invoice" : "booking";
  if (existingTicket !== undefined && !verifyBookingTicket(existingTicket, reference, scope)) {
    throw new Error("Invalid invoice ticket scope");
  }
  return baseUrl.replace(/\/$/, "") + "/api/public/invoices/" + (group ? "group/" : "") +
    encodeURIComponent(reference) + "/pdf?ticket=" + (existingTicket ?? createBookingTicket(reference, scope));
}
