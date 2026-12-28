import { buildCompanyInvoicePresentation } from "@workspace/api-zod/company-invoice-presentation";
import { renderCompanyInvoiceDetails } from "./companyInvoiceDocumentTable";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Company Billing shared document details", () => {
  it("splits the ten sessions, charge and rounding in the server document", () => {
    const model = buildCompanyInvoicePresentation({
      grandTotal: 2532800, dpp: 2281802, dppNilaiLain: 2091652, ppnAmount: 250998, pphAmount: 228180, netAmount: 2304620,
      items: Array.from({length:10},(_,i)=>({id:i+1,bookingId:i+1,orderNumber:"QA-"+i,subtotal:i===0?732800:200000,pphAmount:i===0?66018:18018,additionalCharges:i===0?[{name:"Air Mineral 4 Dus",amount:532800}]:[]})),
    });
    const html = renderCompanyInvoiceDetails(model).replace(/\u00a0/g, " ");
    for (const value of ["Detail Pemakaian (10 sesi)","Biaya Tambahan","Air Mineral","4 dus","Rp 133.200","Rp 180.180","Rp 2.000.000","Rp 532.800","Penyesuaian pembulatan invoice","PPN -Rp 2"]) expect(html).toContain(value);
    expect(html).not.toContain("Rp 732.800");
    expect(model.reconciled).toBe(true);
  });
  it("escapes charge descriptions and never fabricates quantities",()=>{
    const model = buildCompanyInvoicePresentation({grandTotal:100,ppnAmount:0,items:[{subtotal:100,additionalCharges:[{name:"<script>",amount:20}]}]});
    const html=renderCompanyInvoiceDetails(model);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("uses read-only linked enrichment and transactionally scoped sync",()=>{
    const route=readFileSync(resolve(process.cwd(),"src/routes/companyInvoices.ts"),"utf8");
    const sync=route.split('router.post("/company-invoices/:id/rebuild-items"')[1]?.split('router.')[0]??"";
    expect(sync).toContain("db.transaction");
    expect(sync).toContain("eq(bookingsTable.companyInvoiceId, id)");
    expect(sync).not.toContain("update(bookingsTable)");
    const read=route.split("async function resolveInvoiceItems")[1]?.split("router.get")[0]??"";
    expect(read).not.toContain("update(bookingsTable)");
    expect(read).not.toContain("buildAndInsertItems");
  });
});
