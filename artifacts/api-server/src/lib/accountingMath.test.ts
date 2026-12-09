import { jest } from "@jest/globals";

const mockSelect = jest.fn();
const mockInsert = jest.fn();
const mockUpdate = jest.fn();

jest.unstable_mockModule("@workspace/db", () => ({
  db: {
    select: mockSelect,
    insert: mockInsert,
    update: mockUpdate,
  },
  accountingJournalsTable: {
    id: "id",
    paymentId: "payment_id",
    journalType: "journal_type",
    isReversal: "is_reversal",
  },
  accountingJournalLinesTable: {},
  taxTransactionsTable: {},
  taxSettingsTable: {},
  usersTable: {},
  paymentsTable: {},
  bookingsTable: {},
}));

jest.unstable_mockModule("drizzle-orm", () => ({
  eq: (left: unknown, right: unknown) => ({ left, right }),
  and: (...conditions: unknown[]) => conditions,
}));

const { extractBookingDpp } = await import("./accountingMath.js");
const { createJournalEntry } = await import("./accounting.js");
const {
  calculateBookingWithholdingTax,
  calculateWithholdingTax,
  calculateTaxFromTreatment,
  calculateInclusiveInvoiceTax,
} = await import("./tax.js");

function selectResult(rows: unknown[]) {
  const result = Object.assign(Promise.resolve(rows), {
    limit: jest.fn().mockResolvedValue(rows),
  });
  return { from: () => ({ where: () => result }) };
}

function insertResult(returningRows: unknown[] = []) {
  return {
    values: jest.fn().mockImplementation((values: unknown) => ({
      returning: jest.fn().mockResolvedValue(returningRows),
      values,
    })),
  };
}

describe("confirmed booking payment accounting", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdate.mockReturnValue({
      set: () => ({
        where: jest.fn().mockResolvedValue([]),
      }),
    });
  });

  it("extracts DPP from an inclusive-PPN price", () => {
    const amounts = extractBookingDpp({
      totalPrice: "200000",
      grandTotal: "200000",
      ppnAmount: "19820",
    });

    expect(amounts).toEqual({ dpp: 180180, ppnAmount: 19820, ppnCollectedByCustomer: false });
    expect(amounts.dpp + amounts.ppnAmount).toBe(200000);
  });

  it("calculates PPh from DPP while keeping gross unchanged", () => {
    expect(calculateWithholdingTax(200000, 180180, true, 10)).toEqual({
      enabled: true,
      rate: 10,
      amount: 18018,
      grossAmount: 200000,
      netAmount: 181982,
    });
  });

  it("rounds PPh from the displayed DPP so DPP x rate equals PPh", () => {
    expect(calculateWithholdingTax(6000000, 5405405, true, 10)).toEqual({
      enabled: true,
      rate: 10,
      amount: 540541,
      grossAmount: 6000000,
      netAmount: 5459459,
    });
    expect(calculateWithholdingTax(6000000, 5405404, true, 10)).toEqual({
      enabled: true,
      rate: 10,
      amount: 540540,
      grossAmount: 6000000,
      netAmount: 5459460,
    });
  });

  it("calculates the inclusive company group invoice from aggregate DPP", () => {
    expect(calculateWithholdingTax(7500000, 6756757, true, 10)).toEqual({
      enabled: true,
      rate: 10,
      amount: 675676,
      grossAmount: 7500000,
      netAmount: 6824324,
    });
  });

  it("returns zero PPh when withholding is disabled", () => {
    expect(calculateWithholdingTax(200000, 180180, false, 10)).toMatchObject({
      enabled: false,
      rate: 0,
      amount: 0,
      grossAmount: 200000,
      netAmount: 200000,
    });
  });

  it("recalculates a company booking snapshot from gross and DPP", () => {
    expect(calculateBookingWithholdingTax({
      companyCustomerId: 42,
      grandTotal: "6000000",
      dpp: "5405405",
      ppnAmount: "594595",
      pphRate: "10",
      pphAmount: "540540",
    })).toMatchObject({
      enabled: true,
      rate: 10,
      amount: 540541,
      grossAmount: 6000000,
      netAmount: 5459459,
    });
  });

  it("keeps an inclusive Rp500,000 invoice at Rp500,000", () => {
    expect(calculateInclusiveInvoiceTax(500000)).toEqual({
      dpp: 450450,
      dppNilaiLain: 412913,
      ppnAmount: 49550,
      grandTotal: 500000,
    });
  });

  it("does not invent PPh for a booking without withholding", () => {
    const tax = calculateInclusiveInvoiceTax(500000);
    expect(calculateWithholdingTax(tax.grandTotal, tax.dpp, false, 10)).toMatchObject({
      enabled: false,
      rate: 0,
      amount: 0,
      grossAmount: 500000,
      netAmount: 500000,
    });
  });

  it("applies the four customer tax treatments without reinterpreting the subtotal", () => {
    expect(calculateTaxFromTreatment(200000, 11, "PPN_OUT_11", "inclusive")).toMatchObject({
      dpp: 180180, taxAmount: 19820, grandTotal: 200000, ppnCollectedByCustomer: false,
    });
    expect(calculateTaxFromTreatment(200000, 11, "PPN_OUT_11", "none")).toMatchObject({
      dpp: 200000, taxAmount: 0, grandTotal: 200000, ppnCollectedByCustomer: false,
    });
    expect(calculateTaxFromTreatment(200000, 11, "PPN_OUT_11", "normal")).toMatchObject({
      dpp: 200000, taxAmount: 22000, grandTotal: 222000, ppnCollectedByCustomer: false,
    });
    expect(calculateTaxFromTreatment(200000, 11, "PPN_OUT_11", "collected_by_customer")).toMatchObject({
      dpp: 200000, taxAmount: 22000, grandTotal: 222000, ppnCollectedByCustomer: true,
    });
  });

  it("keeps PPh based on DPP in both company PPN modes", () => {
    expect(calculateWithholdingTax(222000, 200000, true, 2)).toMatchObject({
      amount: 4000, grossAmount: 222000, netAmount: 218000,
    });
    expect(calculateWithholdingTax(200000, 200000, true, 2)).toMatchObject({
      amount: 4000, grossAmount: 200000, netAmount: 196000,
    });
  });

  it("creates exactly one internal journal on a duplicate confirmation", async () => {
    const journalValues: Record<string, unknown>[] = [];
    let journalLookupCount = 0;

    mockSelect.mockImplementation(() =>
      selectResult(journalLookupCount++ === 0 ? [] : [{ id: 101 }]),
    );
    mockInsert
      .mockImplementationOnce(() => ({
        values: jest.fn().mockImplementation((values: Record<string, unknown>) => {
          journalValues.push(values);
          return { returning: jest.fn().mockResolvedValue([{ id: 101 }]) };
        }),
      }))
      .mockImplementationOnce(() => insertResult());

    await createJournalEntry(
      15,
      "SC-0015",
      180180,
      19820,
      "2026-08-08",
      "Transfer Bank",
      15,
    );
    await createJournalEntry(
      15,
      "SC-0015",
      180180,
      19820,
      "2026-08-08",
      "Transfer Bank",
      15,
    );

    expect(journalValues).toHaveLength(1);
    expect(journalValues[0]).toMatchObject({
      paymentId: 15,
      status: "draft",
      debitAmount: "200000",
      creditRevenueAmount: "180180",
      creditPpnAmount: "19820",
    });
    expect(mockInsert).toHaveBeenCalledTimes(2);
  });

  it("treats a matching posted journal retry as a no-op", async () => {
    mockSelect
      .mockImplementationOnce(() => selectResult([{
        id: 303,
        status: "posted",
        bookingId: 15,
        grossAmount: "200000",
        dppAmount: "180180",
        taxAmount: "19820",
        debitAmount: "200000",
        creditRevenueAmount: "180180",
        creditPpnAmount: "19820",
      }]))
      .mockImplementationOnce(() => selectResult([
        { id: 9001, lineType: "debit", accountCode: "1104", amount: "200000" },
        { id: 9002, lineType: "credit", accountCode: "4-1001", amount: "180180" },
        { id: 9003, lineType: "credit", accountCode: "2-1101", amount: "19820" },
      ]));

    await createJournalEntry(
      15,
      "SC-0015",
      180180,
      19820,
      "2026-08-08",
      "QRIS",
      803,
      {
        companyId: 1,
        paymentProvider: "mandiri_direct",
        grossAmount: 200000,
        dppAmount: 180180,
        taxAmount: 19820,
      },
    );

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("fails closed when a posted journal retry has a different financial snapshot", async () => {
    mockSelect
      .mockImplementationOnce(() => selectResult([{
        id: 304,
        status: "posted",
        bookingId: 15,
        grossAmount: "200000",
        dppAmount: "180180",
        taxAmount: "19820",
        debitAmount: "200000",
        creditRevenueAmount: "180180",
        creditPpnAmount: "19820",
      }]))
      .mockImplementationOnce(() => selectResult([
        { id: 9001, lineType: "debit", accountCode: "1104", amount: "200000" },
        { id: 9002, lineType: "credit", accountCode: "4-1001", amount: "180180" },
        { id: 9003, lineType: "credit", accountCode: "2-1101", amount: "19820" },
      ]));

    await expect(createJournalEntry(
      15,
      "SC-0015",
      170000,
      19820,
      "2026-08-08",
      "QRIS",
      804,
      {
        companyId: 1,
        paymentProvider: "mandiri_direct",
        grossAmount: 189820,
        dppAmount: 170000,
        taxAmount: 19820,
      },
    )).rejects.toThrow("POSTED_JOURNAL_AMOUNT_MISMATCH");

    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("stores invoice PPh and net cash in the internal journal snapshot", async () => {
    const journalValues: Record<string, unknown>[] = [];
    mockInsert
      .mockImplementationOnce(() => ({
        values: jest.fn().mockImplementation((values: Record<string, unknown>) => {
          journalValues.push(values);
          return { returning: jest.fn().mockResolvedValue([{ id: 202 }]) };
        }),
      }))
      .mockImplementationOnce(() => insertResult());

    await (await import("./accounting.js")).createInvoiceJournalEntry(
      22,
      "INV-202608-0022",
      180180,
      19820,
      "2026-08-08",
      18018,
      10,
    );

    expect(journalValues[0]).toMatchObject({
      debitAmount: "200000",
      creditRevenueAmount: "180180",
      creditPpnAmount: "19820",
      pphRate: "10",
      pphAmount: "18018",
      netAmount: "181982",
    });
  });
});

describe("posted payment journal PPh replay", () => {
  type PaymentContext = NonNullable<Parameters<typeof createJournalEntry>[7]>;
  type JournalLine = { id: number; lineType: string; accountCode: string; amount: string };
  const context: PaymentContext = { grossAmount: 111000, pphAmount: 2000, netAmount: 109000 };
  const header = () => ({
    id: 305, status: "posted", bookingId: 15,
    debitAmount: "109000", pphAmount: "2000",
    creditRevenueAmount: "100000", creditPpnAmount: "11000",
    grossAmount: "111000", dppAmount: "100000", taxAmount: "11000",
  });
  const lines = (): JournalLine[] => [
    { id: 1, lineType: "debit", accountCode: "1104", amount: "109000" },
    { id: 2, lineType: "debit", accountCode: "1-1301", amount: "2000" },
    { id: 3, lineType: "credit", accountCode: "4-1001", amount: "100000" },
    { id: 4, lineType: "credit", accountCode: "2-1101", amount: "11000" },
  ];
  const replay = (overrides: Partial<PaymentContext> = {}) => createJournalEntry(
    15, "SC-0015", 100000, 11000, "2026-12-09", "Transfer Bank", 805,
    { ...context, ...overrides },
  );

  function mockPosted(
    journal = header(),
    journalLines = lines(),
  ): void {
    mockSelect.mockImplementation((selection: unknown) =>
      selectResult("status" in (selection as Record<string, unknown>) ? [journal] : journalLines),
    );
  }

  beforeEach(() => {
    mockSelect.mockReset();
    mockInsert.mockReset();
    mockUpdate.mockReset();
  });

  afterEach(() => {
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("accepts repeated and concurrent net-cash plus PPh retries without writes", async () => {
    mockPosted();
    await replay();
    await Promise.all(Array.from({ length: 8 }, () => replay()));
    expect(mockSelect).toHaveBeenCalledTimes(18);
  });

  it.each([
    ["without withholding", 0, 111000, 777],
    ["with withholding", 2000, 109000, 763],
  ])("keeps QRIS receipt before MDR %s idempotent", async (_name, pph, receipt, mdr) => {
    const journalLines = lines().filter((line) => Number(pph) > 0 || line.accountCode !== "1-1301");
    journalLines[0].amount = String(receipt);
    mockPosted({ ...header(), debitAmount: String(receipt), pphAmount: String(pph) }, journalLines);
    const replayQris = () => createJournalEntry(
      15, "SC-0015", 100000, 11000, "2026-12-09", "QRIS", 805,
      {
        grossAmount: 111000, pphAmount: Number(pph), netAmount: Number(receipt),
        paymentProvider: "mandiri_direct", mdrRate: 0.007, mdrAmount: Number(mdr),
      },
    );
    await replayQris();
    await replayQris();
  });

  it("uses immutable header and lines when legacy group amount metadata is stale", async () => {
    mockPosted({ ...header(), grossAmount: "333000", dppAmount: "300000", taxAmount: "33000" });
    await replay();
  });

  it.each([
    ["cash", { netAmount: 110000 }],
    ["PPh", { pphAmount: 3000 }],
    ["gross", { grossAmount: 112000 }],
    ["negative PPh", { pphAmount: -2000 }],
    ["non-finite gross", { grossAmount: Number.NaN }],
  ])("rejects an incorrect caller %s snapshot", async (_name, overrides) => {
    mockPosted();
    await expect(replay(overrides as Partial<PaymentContext>))
      .rejects.toThrow("POSTED_JOURNAL_AMOUNT_MISMATCH");
  });

  it.each([
    ["cash", { debitAmount: "108000" }],
    ["PPh", { pphAmount: "3000" }],
    ["credit", { creditRevenueAmount: "99000" }],
  ])("rejects an incorrect posted %s header", async (_name, overrides) => {
    mockPosted({ ...header(), ...overrides });
    await expect(replay()).rejects.toThrow("POSTED_JOURNAL_AMOUNT_MISMATCH");
  });

  it.each([
    ["debit", 0, "108000"],
    ["credit", 2, "99000"],
    ["invalid amount", 1, "NaN"],
  ])("rejects %s lines even when header totals match", async (_name, index, amount) => {
    const journalLines = lines();
    journalLines[Number(index)].amount = String(amount);
    mockPosted(header(), journalLines);
    await expect(replay()).rejects.toThrow("POSTED_JOURNAL_AMOUNT_MISMATCH");
  });

  it("rejects a different cash/PPh split even when total debits and credits balance", async () => {
    const journalLines = lines();
    journalLines[0].amount = "108000";
    journalLines[1].amount = "3000";
    mockPosted(header(), journalLines);
    await expect(replay()).rejects.toThrow("POSTED_JOURNAL_AMOUNT_MISMATCH");
  });

  it("requires the withholding debit to use the PPh account", async () => {
    const journalLines = lines();
    journalLines[1].accountCode = "1104";
    mockPosted(header(), journalLines);
    await expect(replay()).rejects.toThrow("POSTED_JOURNAL_AMOUNT_MISMATCH");
  });

  it("keeps the posted-journal missing-lines guard", async () => {
    mockPosted(header(), []);
    await expect(replay()).rejects.toThrow("POSTED_JOURNAL_WITHOUT_LINES");
  });
});
