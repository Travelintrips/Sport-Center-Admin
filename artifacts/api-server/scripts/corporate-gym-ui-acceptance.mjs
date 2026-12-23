import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const frontend = fileURLToPath(new URL("../../sport-center/", import.meta.url));
const port = 55749;
const origin = `http://127.0.0.1:${port}`;
const apiPrefix = "/__cg_ui_fixture__/corporate-gym/drafts";
const html = frontend + "cg-ui-acceptance.fixture.html";
const entry = frontend + "cg-ui-acceptance.fixture.tsx";
const calls = [];
let browser, vite, htmlCreated=false, entryCreated=false;
const contract = {id:11,company_id:1,company_name:"QA Corporate Alpha",contract_number:"QA-CG-11",start_date:"2099-01-01",end_date:"2099-12-31",seat_count:1,rate_per_seat:"250000",top_days:30,billing_cycle:"monthly",assigned_seats:1};
const employee = {id:21,employee_code:"QA001",employee_name:"QA Employee",membership_id:null,replaced_at:null,x904_mapping:"unmapped"};
let replacement = [];
let financeReady=false, invoice=null, proof=null, cash=0, withheld=0, staleIssue=true;
const ep='/11/finance-request/41';
const pdf=Buffer.from('%PDF-1.4\n% SYNTHETIC UI QA ONLY\n%%EOF\n');
const bankReview=(id)=>({kind:'review',requestId:41,invoiceNumber:'QA-CG-INV-41',mutationId:id,bankDate:'2099-01-31',amount:id===81?100000:152500,remainingAfter:id===81?152500:0,withholding:id===82?proof:null,description:'QA synthetic receipt',bankCoa:{code:'QA-BANK',name:'QA Bank'},reviewRevision:'bank-rev-'+id});
try {
 await writeFile(html,'<!doctype html><html><body><div id="root"></div><script type="module" src="/cg-ui-acceptance.fixture.tsx"></script></body></html>',{flag:"wx"}); htmlCreated=true;
 await writeFile(entry,`import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import CorporateGymMembership from "./src/pages/admin/CorporateGymMembership";
import "./src/index.css";
localStorage.setItem("sport_center_token","synthetic-ui-only");
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><CorporateGymMembership/></QueryClientProvider>);`,{flag:"wx"}); entryCreated=true;
 vite=spawn("pnpm",["exec","vite","--host","127.0.0.1","--port",String(port),"--strictPort"],{cwd:frontend,env:{...process.env,NODE_ENV:"development",PORT:String(port),VITE_GYM_CORPORATE_DRAFT_ENABLED:"true",VITE_API_BASE_URL:"/__cg_ui_fixture__"},stdio:"inherit"});
 for(let i=0;i<60;i++){try{const r=await fetch(origin+"/cg-ui-acceptance.fixture.html");if(r.ok)break;}catch{};if(i===59)throw new Error("Vite did not become ready");await new Promise(r=>setTimeout(r,500));}
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:900}});
 page.on("pageerror",e=>console.error("Browser error",e.message));
 const unexpected=[];
 await page.route("**/*",async route=>{
  const req=route.request(),u=new URL(req.url());
  if(u.origin!==origin){unexpected.push(req.url());return route.abort();}
  if(!u.pathname.startsWith(apiPrefix)){
   if(u.pathname.startsWith("/api/")){unexpected.push(req.url());return route.abort();}
   return route.continue();
  }
  const path=u.pathname.slice(apiPrefix.length),method=req.method();
  calls.push({path,method,body:req.postDataJSON?.()??null});
  let data,status=200;
  if(method==="GET"&&path==="/companies")data=[{id:1,name:contract.company_name,payment_terms_days:30}];
  else if(method==="GET"&&path==="")data=[contract];
  else if(method==="GET"&&path==="/11/roster")data=[employee];
  else if(method==="GET"&&path==="/11/credit")data={revision:"synthetic-rev",approval:{approved_at:"2099-01-01",grace_days:7,proration:"full_period",approved_company_limit:"5000000"},requests:invoice?[invoice]:[],replacements:replacement};
  else if(method==="GET"&&path==="/11/access")data={queueEnabled:false,rows:[],enrollments:[]};
  else if(method==="GET"&&path==="/11/ar-aging"){
   if(!financeReady){status=503;data={error:"Finance unavailable (fixture)"};}
   else{const gross=invoice?.status==="issued"?277500:0, outstanding=gross-cash-withheld;
    data={asOf:"2099-01-31",totals:{gross:String(gross),bankCash:String(cash),withholding:String(withheld),outstanding:String(outstanding),notDue:String(outstanding),days1to30:"0",days31to60:"0",days61to90:"0",over90:"0"},invoices:[]};}
  }
  else if(financeReady&&method==="POST"&&path==="/11/finance-request"){
   assert.deepEqual(req.postDataJSON(),{rosterRevision:"synthetic-rev",periodMonth:"2099-01",grossReservation:300000});
   assert.equal(invoice,null);invoice={id:41,period_key:"2099-01",subtotal_before_tax:"250000",reserved_gross:"300000",proposed_due_date:"2099-01-31",status:"pending"};status=201;data={id:41};
  }
  else if(financeReady&&method==="GET"&&path===ep+"/review"){
   assert.equal(invoice.status,"pending");data={kind:"review",requestId:41,issueDate:"2099-01-01",dueDate:"2099-01-31",periodStart:"2099-01-01",periodEnd:"2099-01-31",reviewRevision:staleIssue?"old-rev":"issue-rev",tax:{dpp:250000,ppn:27500,gross:277500,pph:25000,net:252500}};
  }
  else if(financeReady&&method==="POST"&&path===ep+"/issue"){
   assert.equal(invoice.status,"pending");
   if(staleIssue){assert.deepEqual(req.postDataJSON(),{reviewRevision:"old-rev"});staleIssue=false;status=409;data={error:"QA review sudah berubah"};}
   else{assert.deepEqual(req.postDataJSON(),{reviewRevision:"issue-rev"});Object.assign(invoice,{status:"issued",invoice_id:51,invoice_number:"QA-CG-INV-41",issued_on:"2099-01-01",due_on:"2099-01-31",grand_total:"277500",net_amount:"252500",pph_amount:"25000",public_entry_id:61,payment_status:"unpaid",remaining_amount:"252500",settlement_mutation_id:null});status=201;data={invoiceId:51,invoiceNumber:invoice.invoice_number,entryId:61,paymentStatus:"unpaid",accessStatus:"not_authorized",reused:false};}
  }
  else if(financeReady&&method==="POST"&&path===ep+"/settlement-review"){
   const b=req.postDataJSON();assert.equal(invoice.status,"issued");assert.ok([81,82].includes(b.mutationId));
   if(b.mutationId===82&&!proof?.reviewed){status=400;data={error:"QA bukti potong belum diperiksa"};}
   else{assert.equal(cash,b.mutationId===81?0:100000);data=bankReview(b.mutationId);}
  }
  else if(financeReady&&method==="POST"&&path===ep+"/settle"){
   const b=req.postDataJSON();assert.deepEqual(b,{mutationId:cash===0?81:82,reviewRevision:"bank-rev-"+(cash===0?81:82)});
   if(b.mutationId===81){cash=100000;Object.assign(invoice,{payment_status:"partial_paid",remaining_amount:"152500",settlement_mutation_id:81});}
   else{assert.equal(proof.reviewed,true);cash=252500;withheld=25000;proof.allocated=true;Object.assign(invoice,{payment_status:"paid",remaining_amount:"0",settlement_mutation_id:82});}
   status=201;data={paymentStatus:invoice.payment_status,remainingAmount:Number(invoice.remaining_amount)};
  }
  else if(financeReady&&method==="GET"&&path===ep+"/withholding-proof")data=proof;
  else if(financeReady&&method==="POST"&&path===ep+"/withholding-proof"){
   assert.equal(proof,null);
   assert.deepEqual(req.postDataJSON(),{taxType:"pph23",certificateReference:"QA-PROOF-41",certificateDate:"2099-01-31",amount:25000,pdfBase64:pdf.toString("base64")});
   proof={documentId:71,invoiceNumber:invoice.invoice_number,taxType:"pph23",certificateReference:"QA-PROOF-41",certificateDate:"2099-01-31",amount:25000,sha256:"synthetic-only",reviewRevision:"proof-rev",reviewed:false,allocated:false};status=201;data=proof;
  }
  else if(financeReady&&method==="POST"&&path===ep+"/withholding-proof/confirm"){
   assert.deepEqual(req.postDataJSON(),{reviewRevision:"proof-rev",confirmOriginal:true});assert.equal(proof.reviewed,false);proof.reviewed=true;data=proof;
  }
  else if(method==="POST"&&path==="/11/invoice-preview"){const b=req.postDataJSON();assert.equal(b.periodMonth,"2099-01");data={contractNumber:contract.contract_number,periodStart:"2099-01-01",periodEnd:"2099-01-31",invoiceDate:b.invoiceDate,dueDate:"2099-01-31",seatCount:1,ratePerSeat:250000,subtotalBeforeTax:250000,roster:[employee]};}
  else if(method==="POST"&&path==="/11/replacement-request"){const b=req.postDataJSON();assert.equal(b.oldRosterId,21);assert.equal(b.rosterRevision,"synthetic-rev");assert.equal(b.employeeCode,"QA002");replacement=[{id:31,old_roster_id:21,new_employee_code:b.employeeCode,new_employee_name:b.employeeName,desired_effective_date:b.effectiveDate,status:"pending"}];data={id:31};}
  else{unexpected.push(method+" "+path);status=500;data={error:"Unexpected fixture request"};}
  await route.fulfill({status,json:data});
 });
 await page.goto(origin+"/cg-ui-acceptance.fixture.html");
 await page.getByRole("button",{name:/QA Corporate Alpha/}).click();
 await page.getByRole("button",{name:"Buka Finance"}).waitFor();
 assert.equal(await page.locator("#cg-month").inputValue(),"2099-01");
 assert.equal(calls.filter(c=>c.path.endsWith("/ar-aging")).length,0);
 await page.locator("#cg-invoice-date").fill("2099-01-01");
 await page.getByRole("button",{name:"Hitung Preview"}).click();
 await page.getByText("Tanggal invoice 2099-01-01 · Jatuh tempo 2099-01-31").waitFor();
 assert.equal(await page.getByRole("button",{name:"Ajukan Invoice ke Finance"}).count(),0);
 console.log("PASS 1/3: independent preview, in-contract month, no AR fetch");
 await page.getByRole("button",{name:"Buka Finance"}).click();
 await page.getByRole("alert").filter({hasText:"Laporan AR tidak tersedia"}).waitFor();
 await page.getByRole("button",{name:"Tutup Finance"}).click();
 assert.equal(await page.getByRole("button",{name:"Ajukan Invoice ke Finance"}).count(),0);
 await page.getByRole("button",{name:"Hitung Preview"}).click();
 await page.getByText("Tanggal invoice 2099-01-01 · Jatuh tempo 2099-01-31").waitFor();
 console.log("PASS 2/3: Finance unavailable does not prevent preview");
 await page.getByRole("button",{name:"Ganti",exact:true}).click();
 await page.locator("#cg-employee-code").fill("QA002");
 await page.locator("#cg-employee-name").fill("QA Replacement");
 await page.locator("#cg-effective").fill("2099-01-02");
 await page.getByRole("button",{name:"Ajukan Penggantian"}).click();
 await page.getByText(/Permintaan penggantian disimpan/).waitFor();
 await page.getByText(/QA Employee → QA Replacement/).waitFor();
 assert.ok(await page.getByRole("button",{name:"Selesaikan setelah ACK Group 2"}).isDisabled());
 assert.ok(await page.getByRole("button",{name:"Enrollment PIN baru pengganti"}).isDisabled());
 assert.equal(calls.filter(c=>c.method==="POST").every(c=>["/11/invoice-preview","/11/replacement-request"].includes(c.path)),true);
 assert.deepEqual(unexpected,[]);
 console.log("PASS 3/3: replacement request, ACK and enrollment disabled, zero external calls");
 // Additional independent finance UI acceptance: fixture state only, no bank reader or database.
 financeReady=true;
 const financeStart=calls.length;
 await page.getByRole("button",{name:"Buka Finance"}).click();
 await page.getByRole("heading",{name:"AR Aging · 2099-01-31"}).waitFor();
 await page.locator("#cg-reserve").fill("300000");
 await page.getByRole("button",{name:"Ajukan Invoice ke Finance"}).click();
 await page.getByRole("button",{name:"Review Penerbitan Invoice"}).click();
 await page.getByRole("heading",{name:"Review invoice sebelum terbit"}).waitFor();
 assert.equal(calls.filter(c=>c.path===ep+"/issue").length,0);
 await page.getByRole("button",{name:"Terbitkan Invoice dan AR (Owner)"}).click();
 await page.getByText("QA review sudah berubah",{exact:true}).waitFor();
 assert.equal(await page.getByRole("button",{name:"Terbitkan Invoice dan AR (Owner)"}).count(),0);
 await page.getByRole("button",{name:"Review Penerbitan Invoice"}).click();
 await page.getByRole("button",{name:"Terbitkan Invoice dan AR (Owner)"}).click();
 await page.getByText(/Invoice QA-CG-INV-41 · Bruto/).waitFor();
 await page.getByText(/Piutang bruto tersisa.*277.500/).waitFor();
 console.log("FINANCE UI PASS 1/3: invoice review, stale revision rejected, explicit issuance, gross AR");
 const bank=async(id)=>{
   await page.getByRole("button",{name:"Rekonsiliasi Bank",exact:true}).click();
   await page.locator("#cg-bank").fill(String(id));
   await page.getByRole("button",{name:"Review Mutasi Bank"}).click();
 };
 await bank(81);
 await page.getByRole("heading",{name:"Konfirmasi rekonsiliasi"}).waitFor();
 assert.equal(calls.filter(c=>c.path===ep+"/settle").length,0);
 await page.getByRole("button",{name:"Konfirmasi Rekonsiliasi (Owner)"}).click();
 await page.getByText(/Bayar sebagian · Sisa.*152.500/).waitFor();
 await page.getByText(/Piutang bruto tersisa.*177.500/).waitFor();
 await bank(82);
 await page.getByText("QA bukti potong belum diperiksa",{exact:true}).waitFor();
 assert.equal(await page.getByRole("button",{name:"Konfirmasi Rekonsiliasi (Owner)"}).count(),0);
 await page.getByRole("button",{name:"Batal",exact:true}).click();
 console.log("FINANCE UI PASS 2/3: partial cash; separate gross AR; final settlement denied without proof");
 await page.getByRole("button",{name:"Bukti Potong PPh"}).click();
 await page.locator("#cg-proof-type").selectOption("pph23");
 await page.locator("#cg-proof-ref").fill("QA-PROOF-41");
 await page.locator("#cg-proof-date").fill("2099-01-31");
 await page.locator("#cg-proof-file").setInputFiles({name:"qa-only.pdf",mimeType:"application/pdf",buffer:pdf});
 await page.getByRole("button",{name:"Simpan Bukti Privat"}).click();
 await page.getByText("Menunggu pemeriksaan Owner",{exact:true}).waitFor();
 assert.ok(await page.getByRole("button",{name:"Konfirmasi Bukti (Owner)"}).isDisabled());
 await page.getByRole("checkbox",{name:/Saya telah memeriksa dokumen asli/}).check();
 await page.getByRole("button",{name:"Konfirmasi Bukti (Owner)"}).click();
 await page.getByText("Sudah diperiksa Owner",{exact:true}).waitFor();
 await page.getByRole("button",{name:"Tutup",exact:true}).click();
 await bank(82);
 await page.getByText(/Alokasi PPh terpisah.*QA-PROOF-41/).waitFor();
 await page.getByRole("button",{name:"Konfirmasi Rekonsiliasi (Owner)"}).click();
 await page.getByText(/Invoice QA-CG-INV-41.*Lunas/).waitFor();
 await page.getByText(/Piutang bruto tersisa.*Rp\s*0$/).waitFor();
 assert.equal(await page.getByRole("button",{name:"Rekonsiliasi Bank",exact:true}).count(),0);
 await page.getByRole("button",{name:"Bukti Potong PPh"}).click();
 await page.getByText("Sudah dialokasikan",{exact:true}).waitFor();
 assert.deepEqual({cash,withheld,outstanding:277500-cash-withheld},{cash:252500,withheld:25000,outstanding:0});
 assert.deepEqual(calls.slice(financeStart).filter(c=>c.method==="POST").map(c=>c.path),[
  "/11/finance-request",ep+"/issue",ep+"/issue",ep+"/settlement-review",ep+"/settle",ep+"/settlement-review",ep+"/withholding-proof",ep+"/withholding-proof/confirm",ep+"/settlement-review",ep+"/settle"
 ]);
 assert.deepEqual(unexpected,[]);
 console.log("FINANCE UI PASS 3/3: private synthetic PPh upload, explicit confirmation, allocation, zero AR and no external calls");
 // Real browser renders the existing shared invoice template against a synthetic issued membership snapshot.
 const docs=await page.evaluate(async()=>{
   const {renderCompanyInvoiceDocument:render}=await import("/src/lib/companyInvoiceDocument.ts");
   const settings={centerName:"QA Sport Center",centerAddress:"QA Address",phone:"",logoUrl:null,bankHolder:"QA Holder",bankName:"QA Bank",bankAccount:"QA-ONLY",financeName:"QA Finance",financeTitle:"Finance",signatureUrl:null,prefixes:{}};
   const base={invoiceNumber:"QA-CG-DOC",companyName:"QA <img src=x onerror=alert(1)>",periodMonth:"2099-01",status:"partial_paid",items:[],totalAmount:277500,dpp:250000,dppNilaiLain:229167,ppnAmount:27500,pphRate:10,pphAmount:25000,grandTotal:277500,netAmount:252500};
   const membership={kind:"corporate_gym",contractNumber:"QA-CG-11",issuedOn:"2099-01-01",dueOn:"2099-01-31",periodStart:"2099-01-01",periodEnd:"2099-01-31",seatCount:1,ratePerSeat:250000,topDays:30,billingCycle:"monthly",proration:"full_period",subtotal:250000,dppNilaiLain:229167,ppn:27500,pph:25000,pphRate:10,gross:277500,net:252500,cash:100000,withheld:0,cashRemaining:152500,grossRemaining:177500,status:"partial_paid"};
   return {unpaid:render({...base,corporateMembership:{...membership,cash:0,withheld:0,cashRemaining:252500,grossRemaining:277500,status:"unpaid"}},settings,"1 Februari 2099"),
    partial:render({...base,corporateMembership:membership},settings,"1 Februari 2099"),
    extended:render({...base,companyName:"QA PT Corporate Nusantara — Divisi Operasional, Transportasi dan Teknologi",picName:"QA Person In Charge",picPhone:"QA-ONLY",picEmail:"qa@example.invalid",billingAddress:"QA Gedung Operasional, Lantai 5, Jalan Pengujian Dokumen 100, Tangerang",notes:"Catatan QA: pembayaran sebagian hanya simulasi, bukan penagihan.",corporateMembership:membership},settings,"1 Februari 2099"),
    paid:render({...base,corporateMembership:{...membership,cash:252500,withheld:25000,cashRemaining:0,grossRemaining:0,status:"paid"}},settings,"2 Februari 2099"),
    legacy:render({...base,companyName:"QA Booking",status:"unpaid",items:[{customerName:"QA Guest",facilityName:"QA Court",durationHours:2,subtotal:277500,totalAmount:277500}]},settings,"1 Februari 2099")};
 });
 const docPage=await browser.newPage({viewport:{width:1000,height:1200}});
 const docUnexpected=[];
 await docPage.route("**/*",r=>{docUnexpected.push(r.request().url());return r.abort();});
 const loadDoc=async html=>docPage.setContent(html.replace('<script>window.onload=function(){window.print();};</script>',"").replace("<body>",'<body><div style="padding:12px;border:2px solid #b91c1c;font-weight:bold;text-align:center">QA SINTETIS — BUKAN INVOICE RESMI / JANGAN BAYAR</div>'));
 const assertSingleA4=async label=>{
   const bytes=await docPage.pdf({format:"A4",printBackground:true,preferCSSPageSize:true});
   assert.equal(bytes.subarray(0,5).toString(),"%PDF-",label);
   const raw=bytes.toString("latin1");
   assert.equal((raw.match(/\/Type\s*\/Page\b/g)??[]).length,1,label+" page count");
   const boxes=[...raw.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
   assert.ok(boxes.length>0&&boxes.every(b=>Math.abs(Number(b[1])-595.28)<3&&Math.abs(Number(b[2])-841.89)<3),label+" A4 dimensions");
 };
 try {
   await loadDoc(docs.partial);
   const body=await docPage.locator("body").innerText();
   for(const expected of ["Tanggal Terbit: 2099-01-01","Jatuh Tempo: 2099-01-31","TOP 30 hari","1 karyawan","250.000","BAYAR SEBAGIAN","Sisa tagihan kas","152.500","Sisa piutang bruto","177.500","PPh teralokasi","QA Bank"])assert.ok(body.includes(expected),expected);
   assert.ok(!body.includes("0 jam")&&!body.includes("Jumlah Sesi"));
   assert.equal(await docPage.locator("img").count(),0);
   const visual=await docPage.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
   assert.ok(visual.scroll<=visual.client);
   await assertSingleA4("partial");
   await loadDoc(docs.unpaid);
   assert.ok((await docPage.locator("body").innerText()).includes("BELUM LUNAS"));
   await assertSingleA4("unpaid");
   await loadDoc(docs.paid);
   const paidDoc=await docPage.locator("body").innerText();
   assert.ok(paidDoc.includes("LUNAS")&&paidDoc.includes("Tagihan kas telah lunas.")&&!paidDoc.includes("Harap melakukan pembayaran"));
   await assertSingleA4("paid");
   await loadDoc(docs.extended);
   const extendedDoc=await docPage.locator("body").innerText();
   for(const expected of ["QA Person In Charge","QA Gedung Operasional","Catatan QA","Hormat kami","Sisa piutang bruto","177.500"])assert.ok(extendedDoc.includes(expected),expected);
   await assertSingleA4("extended");
   await loadDoc(docs.legacy);
   const legacyDoc=await docPage.locator("body").innerText();
   assert.ok(legacyDoc.includes("Detail Pemakaian Fasilitas")&&legacyDoc.includes("2 jam")&&!legacyDoc.includes("Detail Corporate Membership"));
   assert.ok(!docs.legacy.includes("cg-summary")&&!docs.legacy.includes("margin: 12mm 14mm"));
   assert.deepEqual(docUnexpected,[]);
   assert.deepEqual(unexpected,[]);
   console.log("DOCUMENT UI PASS: 4/4 single-page A4 corporate PDFs, stored TOP and quota, partial/lunas projection, extended metadata, escaped text, legacy booking, no external calls");
 }finally{await docPage.close();}

} finally {
 await browser?.close();
 vite?.kill("SIGTERM");
 if(htmlCreated)await rm(html,{force:true});
 if(entryCreated)await rm(entry,{force:true});
}
