import type { Request, Response } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { verifyToken } from "./auth";
import { isSessionCurrent } from "./roleAuthorization";
import { createBookingTicket, verifyBookingTicket } from "./bookingTicket";

export type BookingReadScope = { orderNumber: string; customerId?: number | null; bookedByUserId?: number | null };
export type BookingReadActor = { userId: number; role: string };
// Match the existing booking list policy, including operator shift handovers.
const PRIVILEGED_READ_ROLES = new Set(["owner", "admin", "super_admin", "finance", "admin_booking", "staff"]);

export function isBookingOperator(actor: BookingReadActor | null): boolean {
  return !!actor && PRIVILEGED_READ_ROLES.has(actor.role);
}
export function actorMayReadBooking(actor: BookingReadActor | null, booking: BookingReadScope): boolean {
  return !!actor && (PRIVILEGED_READ_ROLES.has(actor.role) ||
    actor.userId === booking.customerId || actor.userId === booking.bookedByUserId);
}
export function requestBookingTicket(req: Request): string | null {
  const header = req.headers["x-booking-ticket"];
  const query = req.query.ticket;
  if (typeof header === "string" && typeof query === "string" && header !== query) return null;
  return typeof header === "string" ? header : typeof query === "string" ? query : null;
}
export function bookingReadHeaders(res: Response): void {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
}
export function denyBookingRead(res: Response): false {
  bookingReadHeaders(res);
  res.status(403).json({ code: "BOOKING_ACCESS_REQUIRED", error: "Buka tautan tiket yang sah atau masuk dengan akun pemilik booking." });
  return false;
}
export function hasBookingReadCredential(req: Request, res: Response): boolean {
  bookingReadHeaders(res);
  return (!!requestBookingTicket(req) || typeof req.headers.authorization === "string") || denyBookingRead(res);
}
export async function readBookingActor(req: Request): Promise<BookingReadActor | null> {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  const payload = verifyToken(auth.slice(7));
  if (!payload || !Number.isSafeInteger(payload.userId) || payload.userId <= 0) return null;
  const [account] = await db.select({ role: usersTable.role, status: usersTable.accountStatus })
    .from(usersTable).where(eq(usersTable.id, payload.userId)).limit(1);
  if (!isSessionCurrent(payload.role, account)) return null;
  return { userId: payload.userId, role: payload.role };
}
// Mutations require an authenticated, current account; a read ticket cannot approve or alter a booking.
export async function requireBookingActorAccess(req: Request, res: Response, booking: BookingReadScope): Promise<boolean> {
  return actorMayReadBooking(await readBookingActor(req), booking) || denyBookingRead(res);
}
// Preserve the original expiry for guests; reading a ticket never renews it.
export async function authorizedBookingReadTicket(req: Request, booking: BookingReadScope): Promise<string> {
  const ticket = requestBookingTicket(req);
  if (verifyBookingTicket(ticket, booking.orderNumber)) return ticket!;
  if (actorMayReadBooking(await readBookingActor(req), booking)) return createBookingTicket(booking.orderNumber);
  throw new Error("Booking read authorization required");
}
export async function requireBookingReadAccess(req: Request, res: Response, booking: BookingReadScope): Promise<boolean> {
  bookingReadHeaders(res);
  const ticket = requestBookingTicket(req);
  if (verifyBookingTicket(ticket, booking.orderNumber)) return true;
  return actorMayReadBooking(await readBookingActor(req), booking) || denyBookingRead(res);
}
export async function requireGroupInvoiceReadAccess(req: Request, res: Response, groupRef: string, bookings: BookingReadScope[]): Promise<boolean> {
  bookingReadHeaders(res);
  if (verifyBookingTicket(requestBookingTicket(req), groupRef, "group_invoice")) return true;
  const actor = await readBookingActor(req);
  return (bookings.length > 0 && bookings.every(booking => actorMayReadBooking(actor, booking))) || denyBookingRead(res);
}
