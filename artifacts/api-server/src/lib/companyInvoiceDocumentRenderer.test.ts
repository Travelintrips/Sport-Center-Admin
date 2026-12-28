import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { db, companyInvoicesTable, companyInvoiceItemsTable, bookingsTable, usersTable } from "@workspace/db";
import { renderDocument } from "./documentRenderer";

afterEach(() => jest.restoreAllMocks());

function fixture(status: string, snapshot: boolean) {
  const inv = {id:32,invoiceNumber:"QA-001",companyCustomerId:99,periodMonth:"2026-12",status,paidAmount:status==="paid"?2304620:0,
    totalAmount:2532800,grandTotal:2532800,ppnRate:11,ppnAmount:250998,dppNilaiLain:2091652,pphRate:10,pphAmount:228180,netAmount:2304620,createdAt:new Date("2026-12-28")};
  const items=Array.from({length:10},(_,i)=>({id:i+1,bookingId:i+1,invoiceId:32,orderNumber:"QA-"+i,bookingDate:"2026-12-02",startTime:"16:00",endTime:"18:00",durationHours:2,
    subtotal:i===0?732800:200000,totalAmount:i===0?732800:200000,pphAmount:i===0?66018:18018,ppnRate:11,
    additionalChargesSnapshot:snapshot?(i===0?[{name:"Air Mineral 4 Dus",amount:532800}]:[]):null}));
  const bookingRows=items.map(i=>({id:i.bookingId,totalPrice:i.subtotal,additionalCharges:i.id===1?[{name:"Air Mineral 4 Dus",amount:532800}]:[]}));
  let bookingReads=0;
  jest.spyOn(db,"select").mockImplementation((() => ({
    from: (table: unknown) => {
      const rows = table===companyInvoicesTable?[inv]:table===companyInvoiceItemsTable?items:table===usersTable?[{companyName:"QA Company"}]:table===bookingsTable?(bookingReads++,bookingRows):[];
      const query={where:()=>query,limit:async()=>rows,then:(resolve:any,reject:any)=>Promise.resolve(rows).then(resolve,reject)};
      return query;
    },
  })) as any);
  const forbidden=()=>{throw new Error("DOCUMENT_RENDER_MUST_BE_READ_ONLY");};
  jest.spyOn(db,"insert").mockImplementation(forbidden as any);
  jest.spyOn(db,"update").mockImplementation(forbidden as any);
  jest.spyOn(db,"delete").mockImplementation(forbidden as any);
  return {bookingReads:()=>bookingReads};
}

describe("Company Billing actual document renderer (mocked DB)",()=>{
  it("uses invoice charge snapshots without booking reads or financial writes",async()=>{
    const f=fixture("unpaid",true);
    const result=await renderDocument({documentType:"invoice",entityId:32,issueDocumentNumber:false});
    const html=result.html.replace(/\u00a0/g," ");
    for(const v of ["Air Mineral","4 dus","Rp 133.200","Rp 180.180","Rp 2.000.000","Rp 532.800","Rp 2.281.802","Rp 250.998","Rp 2.532.800","Rp 2.304.620"]) expect(html).toContain(v);
    expect(f.bookingReads()).toBe(0);
  });
  it("reads linked legacy metadata only for unpaid invoices",async()=>{
    const f=fixture("unpaid",false);
    const {html}=await renderDocument({documentType:"invoice",entityId:32});
    expect(html).toContain("Air Mineral");
    expect(html).toContain("bukan snapshot historis invoice");
    expect(f.bookingReads()).toBe(1);
  });
  it("does not invent historical charges for paid legacy invoices",async()=>{
    const f=fixture("paid",false);
    const {html}=await renderDocument({documentType:"invoice",entityId:32});
    expect(html).not.toContain("Air Mineral");
    expect(html).toContain("tidak dapat diverifikasi");
    expect(f.bookingReads()).toBe(0);
  });
});
