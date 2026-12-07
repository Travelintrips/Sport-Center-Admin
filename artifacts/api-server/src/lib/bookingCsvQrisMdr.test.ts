import { describe, expect, it } from "@jest/globals";
import { csvQrisColumns, csvQrisMetrics, csvQrisReportColumns } from "./bookingCsvQrisMdr";

const qris = (amount: number, mdrAmount: number, netAmount: number, status = "settled") => ({
  amount: String(amount), paymentMethod: "QRIS", mdrAmount: String(mdrAmount),
  netAmount: String(netAmount), settlementStatus: status,
});

describe("Sport Center booking CSV: QRIS MDR, expected vs recorded", () => {
  it("matches merchant statement's 30k free and 200k at 0.7%", () => {
    expect(csvQrisMetrics([qris(30000,0,30000)])).toMatchObject({
      gross:30000,expectedMdr:0,expectedNet:30000,check:"MATCH",
    });
    expect(csvQrisMetrics([qris(200000,1400,198600)])).toMatchObject({
      gross:200000,expectedMdr:1400,expectedNet:198600,check:"MATCH",
    });
    expect(csvQrisMetrics([qris(700000,4900,695100)])).toMatchObject({
      gross:700000,expectedMdr:4900,expectedNet:695100,check:"MATCH",
    });
  });
  it("exactly 100,000 is free; 100,001 is charged", () => {
    expect(csvQrisMetrics([qris(100000,0,100000)])?.expectedMdr).toBe(0);
    expect(csvQrisMetrics([qris(100001,700.01,99300.99)])?.expectedMdr).toBe(700.01);
  });
  it("two 100k QRIS receipts must not be treated as one 200k charge", () => {
    const m = csvQrisMetrics([qris(100000,0,100000),qris(100000,0,100000)]);
    expect(m).toMatchObject({count:2,gross:200000,expectedMdr:0,expectedNet:200000,check:"MATCH"});
  });
  it("does not allow opposing per-receipt errors to hide in booking totals", () => {
    const m = csvQrisMetrics([qris(200000,0,200000),qris(200000,2800,197200)]);
    expect(m).toMatchObject({count:2,gross:400000,expectedMdr:2800,
      recordedMdr:2800,expectedNet:397200,recordedNet:397200,check:"MISMATCH"});
  });
  it("exposes recorded payment discrepancies, never overwrites them", () => {
    expect(csvQrisMetrics([qris(200000,0,200000)])).toMatchObject({
      gross:200000,expectedMdr:1400,recordedMdr:0,recordedNet:200000,
      expectedNet:198600,check:"MISMATCH",
    });
    expect(csvQrisMetrics([qris(30000,0,0)])?.check).toBe("MISMATCH");
  });
  it("non-QRIS/unknown receipts are blank, never assumed to have a bank settlement", () => {
    expect(csvQrisColumns([{paymentMethod:"Transfer Bank",amount:200000}])).toEqual(
      ["","","","","","","","",""]
    );
    const m = csvQrisMetrics([qris(200000,1400,198600,"unsettled")]);
    expect(m?.settlement).toBe("not_all_settled");
  });
  it("missing snapshot remains labelled, not fabricated as a bank value", () => {
    const m = csvQrisMetrics([{paymentMethod:"qris",amount:200000,mdrAmount:null,netAmount:null}]);
    expect(m).toMatchObject({expectedMdr:1400,expectedNet:198600,
      recordedMdr:null,recordedNet:null,check:"SNAPSHOT_MISSING"});
  });
});

describe("Compact CSV: recorded QRIS MDR and net Total Price", () => {
  it("puts actual MDR and net price after Duration, with receipt-level rule", () => {
    expect(csvQrisReportColumns([qris(30000, 0, 30000)], 30000)).toEqual([
      "0%", 0, 30000, 1, 30000, "settled",
    ]);
    expect(csvQrisReportColumns([qris(200000, 1400, 198600)], 200000)).toEqual([
      "0.7%", 1400, 198600, 1, 200000, "settled",
    ]);
  });
  it("keeps recorded zero on an MDR mismatch instead of silently changing historic payments", () => {
    expect(csvQrisReportColumns([qris(200000, 0, 200000)], 200000)).toEqual([
      "0.7%", 0, 200000, 1, 200000, "settled",
    ]);
    expect(csvQrisMetrics([qris(200000, 0, 200000)])?.check).toBe("MISMATCH");
  });
  it("computes each QRIS receipt independently and keeps partial or mixed payment totals intact", () => {
    const receipts = [qris(100000, 0, 100000), qris(200000, 1400, 198600)];
    expect(csvQrisReportColumns(receipts, 400000)).toEqual([
      "0% / 0.7%", 1400, 398600, 2, 300000, "settled",
    ]);
    expect(csvQrisReportColumns([qris(100000, 0, 100000), qris(100000, 0, 100000)], 200000)[2]).toBe(200000);
  });
  it("leaves missing recorded MDR and net Total Price blank, never fabricates settlement", () => {
    expect(csvQrisReportColumns([{amount: 200000, paymentMethod: "QRIS", mdrAmount: null}], 200000)).toEqual([
      "0.7%", "", "", 1, 200000, "not_all_settled",
    ]);
  });
  it("preserves non-QRIS original price and empty QRIS audit fields", () => {
    expect(csvQrisReportColumns([{amount: 200000, paymentMethod: "Transfer Bank"}], 200000))
      .toEqual(["", "", 200000, "", "", ""]);
  });
});
