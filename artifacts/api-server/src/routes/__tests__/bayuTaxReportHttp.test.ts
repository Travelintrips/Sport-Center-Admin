import { jest, beforeAll, test, expect } from "@jest/globals";
import express from "express";
import request from "supertest";

// Read-only HTTP regression for the existing reports router. All rows below
// are synthetic; no connection to CST-DEV or PROD and no tax filing action.
const tables = {
  taxTransactionsTable: { name: "tax" },
  bookingsTable: { name: "bookings" },
  facilitiesTable: { name: "facilities" },
  paymentsTable: { name: "payments" },
  gymMembershipsTable: { name: "memberships" },
};
const base = {
  referenceType: "sport_center_payment", taxCode: "PPN_OUT_11", taxRate: "11",
  dpp: "270270", taxAmount: "29730", transactionDate: "2026-09-08",
  transactionType: "original", status: "posted", reversalOfId: null,
  createdAt: new Date("2026-09-08T10:00:00Z"),
};
const rows = [
  { ...base, id: 5392, referenceId: 530, referenceNumber: "QA-VALID-46" },
  { ...base, id: 5421, referenceId: 540, referenceNumber: "QA-DUPLICATE-51", status: "reversed" },
  { ...base, id: 9901, referenceId: 540, referenceNumber: "QA-REVERSAL-51",
    dpp: "-270270", taxAmount: "-29730", status: "reversed", transactionType: "reversal", reversalOfId: 5421 },
  { ...base, id: 6105, referenceId: 731, referenceNumber: "QA-OCTOBER-75", transactionDate: "2026-10-05" },
  { ...base, id: 9902, referenceId: 926, referenceNumber: "QA-DECEMBER-138", transactionDate: "2026-12-15" },
];
jest.unstable_mockModule("@workspace/db", () => ({
  ...tables,
  db: {
    select: () => ({ from: async (table: { name: string }) =>
      table.name === "tax" ? rows.map(r => ({ ...r })) : [] }),
    insert: () => { throw Error("UNEXPECTED_TAX_WRITE"); },
    update: () => { throw Error("UNEXPECTED_TAX_WRITE"); },
    delete: () => { throw Error("UNEXPECTED_TAX_WRITE"); },
  },
}));
jest.unstable_mockModule("../../lib/auth", () => ({
  adminMiddleware: (_req: any, _res: any, next: () => void) => next(),
}));
let app: ReturnType<typeof express>;
beforeAll(async () => {
  const { default: reportsRouter } = await import("../reports.js");
  app = express();
  app.use((req: any, _res, next) => { req.log = { error: () => {} }; next(); });
  app.use(reportsRouter);
});
const query = { startDate: "2026-09-01", endDate: "2026-09-30" };
const endpoint = "/admin/tax-report";
test("actual report counts one valid September tax transaction while retaining all audit rows", async () => {
  const r = await request(app).get(endpoint).query(query);
  expect(r.status).toBe(200);
  expect(r.body.summary).toEqual({ totalDpp: 270270, totalTaxAmount: 29730, totalGrandTotal: 300000, totalTransactions: 1 });
  expect(r.body.byPeriod).toEqual([{ period: "2026-09", dpp: 270270, taxAmount: 29730, grandTotal: 300000, count: 1 }]);
  expect(r.body.sptMasa).toHaveLength(1);
  expect(r.body.sptMasa[0]).toMatchObject({ masaPajak: "2026-09", ppnKeluaran: 29730, count: 1 });
  expect(r.body.transactions.map((t: any) => t.id).sort((a: number,b: number) => a-b)).toEqual([5392,5421,9901]);
});
test("taxable and reversal filters preserve separation of liabilities and audit trail", async () => {
  const valid = await request(app).get(endpoint).query({ ...query, taxStatus: "taxable" });
  expect(valid.status).toBe(200);
  expect(valid.body.transactions.map((t: any) => t.id)).toEqual([5392]);
  const rev = await request(app).get(endpoint).query({ ...query, taxStatus: "reversal" });
  expect(rev.status).toBe(200);
  expect(rev.body.transactions).toMatchObject([{ id: 9901, reversalOfId: 5421, taxAmount: -29730 }]);
  expect(rev.body.summary.totalTaxAmount).toBe(0);
});
test("CSV audit retains both duplicate and offset while taxable export excludes them", async () => {
  const all = await request(app).get(endpoint + "/export/csv").query(query);
  expect(all.status).toBe(200);
  expect(all.text).toContain("QA-VALID-46");
  expect(all.text).toContain("QA-DUPLICATE-51");
  expect(all.text).toContain("QA-REVERSAL-51");
  const taxable = await request(app).get(endpoint + "/export/csv").query({ ...query, taxStatus: "taxable" });
  expect(taxable.status).toBe(200);
  expect(taxable.text).toContain("QA-VALID-46");
  expect(taxable.text).not.toContain("QA-DUPLICATE-51");
  expect(taxable.text).not.toContain("QA-REVERSAL-51");
});
test("SPT export includes only the valid original and never emits a duplicate reversal", async () => {
  const r = await request(app).get(endpoint + "/export/spt-masa").query(query);
  expect(r.status).toBe(200);
  expect(r.text).toContain("QA-VALID-46");
  expect(r.text).toContain('"29730"');
  expect(r.text).not.toContain("QA-DUPLICATE-51");
  expect(r.text).not.toContain("QA-REVERSAL-51");
  const filtered = await request(app).get(endpoint + "/export/spt-masa").query({ ...query, taxStatus: "reversal" });
  expect(filtered.status).toBe(200);
  expect(filtered.text).not.toContain("QA-VALID-46");
  expect(filtered.text).not.toContain("QA-REVERSAL-51");
});
test("separate October and December confirmed tax rows remain unchanged", async () => {
  for (const [startDate,endDate,id] of [["2026-10-01","2026-10-31",6105],["2026-12-01","2026-12-31",9902]] as const) {
    const r = await request(app).get(endpoint).query({ startDate,endDate });
    expect(r.status).toBe(200);
    expect(r.body.summary.totalTaxAmount).toBe(29730);
    expect(r.body.transactions.map((t: any) => t.id)).toEqual([id]);
  }
});
