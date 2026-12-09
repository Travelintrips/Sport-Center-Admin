import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { BOOKING_TICKET_TTL_MS, bookingInvoiceUrl, bookingStatusUrl, createBookingTicket, verifyBookingTicket } from "./bookingTicket";

afterEach(() => jest.restoreAllMocks());

describe("scoped booking read ticket", () => {
  it("authorizes exactly one order and purpose, including group-invoice isolation", () => {
    const ticket = createBookingTicket("SC-TEST-1");
    expect(verifyBookingTicket(ticket, "SC-TEST-1")).toBe(true);
    expect(verifyBookingTicket(ticket, "SC-TEST-2")).toBe(false);
    expect(verifyBookingTicket(ticket, "SC-TEST-1", "group_invoice")).toBe(false);
    const group = createBookingTicket("GROUP-TEST", "group_invoice");
    expect(verifyBookingTicket(group, "GROUP-TEST", "group_invoice")).toBe(true);
    expect(verifyBookingTicket(group, "GROUP-TEST")).toBe(false);
  });

  it("rejects altered payloads, signatures, malformed and oversized credentials", () => {
    const ticket = createBookingTicket("SC-TEST-1");
    const parts = ticket.split(".");
    const changed = JSON.parse(Buffer.from(parts[1]!, "base64url").toString());
    changed.reference = "SC-TEST-2";
    const tampered = [parts[0], Buffer.from(JSON.stringify(changed)).toString("base64url"), parts[2]].join(".");
    for (const value of [undefined, null, "", "SC-TEST-1", ticket + ".extra", ticket.slice(0, -3) + "aaa", "x".repeat(1201), tampered]) {
      expect(verifyBookingTicket(value, "SC-TEST-2")).toBe(false);
    }
  });

  it("expires at its exact deadline and rejects a future issue time", () => {
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now);
    const ticket = createBookingTicket("SC-TEST-1");
    clock.mockReturnValue(now + BOOKING_TICKET_TTL_MS - 1);
    expect(verifyBookingTicket(ticket, "SC-TEST-1")).toBe(true);
    clock.mockReturnValue(now + BOOKING_TICKET_TTL_MS);
    expect(verifyBookingTicket(ticket, "SC-TEST-1")).toBe(false);
    clock.mockReturnValue(now - 1);
    expect(verifyBookingTicket(ticket, "SC-TEST-1")).toBe(false);
  });

  it("preserves a guest ticket's original deadline in an invoice link", () => {
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now);
    const ticket = createBookingTicket("SC-TEST-1");
    clock.mockReturnValue(now + 24 * 60 * 60 * 1000);
    const link = new URL(bookingInvoiceUrl("https://example.invalid", "SC-TEST-1", false, ticket));
    expect(link.searchParams.get("ticket")).toBe(ticket);
    clock.mockReturnValue(now + BOOKING_TICKET_TTL_MS);
    expect(verifyBookingTicket(link.searchParams.get("ticket"), "SC-TEST-1")).toBe(false);
    expect(() => bookingInvoiceUrl("https://example.invalid", "SC-TEST-2", false, ticket)).toThrow();
  });

  it("only issuance creates a valid ticketed status or group invoice link", () => {
    const status = new URL(bookingStatusUrl("https://example.invalid/", "SC TEST/1"));
    expect(status.pathname).toBe("/status/SC%20TEST%2F1");
    expect(verifyBookingTicket(status.searchParams.get("ticket"), "SC TEST/1")).toBe(true);
    const group = new URL(bookingInvoiceUrl("https://example.invalid", "GROUP-TEST", true));
    expect(verifyBookingTicket(group.searchParams.get("ticket"), "GROUP-TEST", "group_invoice")).toBe(true);
  });

  it("fails closed without a configured secret", () => {
    const saved = process.env.SESSION_SECRET;
    try {
      delete process.env.SESSION_SECRET;
      expect(() => createBookingTicket("SC-TEST-1")).toThrow("SESSION_SECRET");
      expect(verifyBookingTicket("bkt1.e30." + "a".repeat(43), "SC-TEST-1")).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = saved;
    }
  });
});
