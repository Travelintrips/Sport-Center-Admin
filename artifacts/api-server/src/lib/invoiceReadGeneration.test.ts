import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { db } from "@workspace/db";

const pdf = Buffer.from("%PDF-ISOLATED");
const render = jest.fn(async () => pdf);
const upload = jest.fn(async () => "https://fixture.supabase.co/storage/v1/object/public/invoice-pdfs/isolated.pdf");
const audit = jest.fn(async () => undefined);
const customerLink = jest.fn(() => { throw new Error("READ_MUST_NOT_PREPARE_CUSTOMER_DELIVERY"); });
jest.unstable_mockModule("./pdfGenerator.js", () => ({
  generatePdfBufferFromUrl: render,
  generatePdfBufferFromHtml: render,
}));
jest.unstable_mockModule("./storage.js", () => ({ uploadFile: upload }));
jest.unstable_mockModule("./auditLog.js", () => ({ logAudit: audit }));
jest.unstable_mockModule("./appUrl.js", () => ({ getBaseUrl: customerLink }));
const { sendInvoiceToCustomer, sendGroupInvoiceToCustomer } = await import("./invoiceDelivery.js");

beforeEach(() => { render.mockClear(); upload.mockClear(); audit.mockClear(); customerLink.mockClear(); });
afterEach(() => jest.restoreAllMocks());

describe("authorized invoice read generation without notifications", () => {
  function writes() {
    const update = jest.spyOn(db, "update").mockImplementation((() => ({
      set: () => ({ where: async () => undefined }),
    })) as any);
    const select = jest.spyOn(db, "select").mockImplementation((() => ({
      from: () => ({ where: async () => [
        { id: 1, orderNumber: "SC-PRIVATE-1" }, { id: 2, orderNumber: "SC-PRIVATE-2" },
      ] }),
    })) as any);
    return { update, select };
  }
  it("generates and stores a single PDF without entering ticket/email/WhatsApp delivery", async () => {
    const dbCalls = writes();
    const result = await sendInvoiceToCustomer("SC-PRIVATE-1", { userName: "authorized-invoice-read" }, { notifyCustomer: false });
    expect(result).toMatchObject({ emailSent: false, waSent: false, errors: [] });
    expect(render).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]?.[1]).toMatch(/^invoice-[0-9a-f-]{36}\.pdf$/);
    expect(upload.mock.calls[0]?.[1]).not.toContain("SC-PRIVATE-1");
    expect(dbCalls.update).toHaveBeenCalledTimes(1);
    expect(dbCalls.select).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledTimes(1);
    expect(customerLink).not.toHaveBeenCalled();
  });
  it("generates one group PDF and persists its scope without delivering a message or fresh ticket", async () => {
    const dbCalls = writes();
    const result = await sendGroupInvoiceToCustomer("GROUP-PRIVATE", { userName: "authorized-invoice-read" }, { notifyCustomer: false });
    expect(result).toMatchObject({ emailSent: false, waSent: false, errors: [] });
    expect(render).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]?.[1]).toMatch(/^invoice-group-[0-9a-f-]{36}\.pdf$/);
    expect(upload.mock.calls[0]?.[1]).not.toContain("GROUP-PRIVATE");
    expect(dbCalls.update).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(customerLink).not.toHaveBeenCalled();
  });
});
