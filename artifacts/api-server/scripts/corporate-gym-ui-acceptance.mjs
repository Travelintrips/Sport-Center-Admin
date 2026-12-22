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
let roster = [employee];
try {
 await writeFile(html,'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/cg-ui-acceptance.fixture.tsx"></script></body></html>',{flag:"wx"}); htmlCreated=true;
 await writeFile(entry,`import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import CorporateGymMembership from "./src/pages/admin/CorporateGymMembership";
import "./src/index.css";
localStorage.setItem("sport_center_token","synthetic-ui-only");
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><div className="min-h-[100dvh] flex flex-col md:flex-row"><aside aria-hidden="true" className="hidden md:block w-60 shrink-0"/><main className="flex-1 flex flex-col min-w-0 h-[100dvh] overflow-y-auto"><div className="flex-1 p-4 md:p-8"><CorporateGymMembership/></div></main></div></QueryClientProvider>);`,{flag:"wx"}); entryCreated=true;
 vite=spawn("pnpm",["exec","vite","--host","127.0.0.1","--port",String(port),"--strictPort"],{cwd:frontend,env:{...process.env,NODE_ENV:"development",PORT:String(port),VITE_GYM_CORPORATE_DRAFT_ENABLED:"true",VITE_API_BASE_URL:"/__cg_ui_fixture__"},stdio:"inherit"});
 for(let i=0;i<60;i++){try{const r=await fetch(origin+"/cg-ui-acceptance.fixture.html");if(r.ok)break;}catch{};if(i===59)throw new Error("Vite did not become ready");await new Promise(r=>setTimeout(r,500));}
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:900}});
 const responsiveWidths=[360,390,768,780,1024,1280,1536,2560];
 async function verifyResponsive(mode) {
  for(const width of responsiveWidths){
   await page.setViewportSize({width,height:900});
   const dimensions=await page.evaluate(()=>{
    const main=document.querySelector("main");
    const forms=[...main.querySelectorAll("form")].map(form=>{
     const bounds=form.getBoundingClientRect();
     const overflow=[...form.querySelectorAll("input,select,button")].filter(el=>{const r=el.getBoundingClientRect();return r.left<bounds.left-1||r.right>bounds.right+1;}).map(el=>el.id||el.textContent.trim());
     return {overflow,scroll:form.scrollWidth,client:form.clientWidth};
    });
    const table=main.querySelector("table").parentElement;
    const preview=main.querySelector("#cg-invoice-date").closest("form").parentElement;
    return {width:innerWidth,mainScroll:main.scrollWidth,mainClient:main.clientWidth,forms,tableOverflow:getComputedStyle(table).overflowX,previewScroll:preview.scrollWidth,previewClient:preview.clientWidth};
   });
   assert.equal(dimensions.width,width);
   assert.ok(dimensions.mainScroll<=dimensions.mainClient+1,`${mode} ${width}: page overflow ${JSON.stringify(dimensions)}`);
   for(const form of dimensions.forms){assert.deepEqual(form.overflow,[],`${mode} ${width}: controls outside form`);assert.ok(form.scroll<=form.client+1,`${mode} ${width}: horizontal form overflow`);}
   assert.equal(dimensions.tableOverflow,"auto");
   assert.ok(dimensions.previewScroll<=dimensions.previewClient+1,`${mode} ${width}: invoice preview overflow`);
  }
  await page.setViewportSize({width:1280,height:900});
  console.log(`PASS responsive ${mode}: ${responsiveWidths.join(", ")} CSS px; no form/page overflow, roster scroll contained`);
 }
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
  else if(method==="GET"&&path==="/11/roster")data=roster;
  else if(method==="POST"&&path==="/11/invoice-preview"){const b=req.postDataJSON();assert.equal(b.periodMonth,"2099-01");data={contractNumber:contract.contract_number,periodStart:"2099-01-01",periodEnd:"2099-01-31",invoiceDate:b.invoiceDate,dueDate:"2099-01-31",seatCount:1,ratePerSeat:250000,subtotalBeforeTax:250000,roster:roster.filter(r=>!r.replaced_at)};}
  else if(method==="POST"&&path==="/11/roster"){const b=req.postDataJSON();assert.equal(b.replacesId,21);assert.equal(b.employeeCode,"QA002");roster=[{...employee,replaced_at:"2099-01-02"},{...employee,id:22,employee_code:b.employeeCode,employee_name:b.employeeName}];data={id:22,accessStatus:"not_authorized"};}
  else{unexpected.push(method+" "+path);status=500;data={error:"Unexpected fixture request"};}
  await route.fulfill({status,json:data});
 });
 await page.goto(origin+"/cg-ui-acceptance.fixture.html");
 await page.getByRole("button",{name:/QA Corporate Alpha/}).click();
 await page.locator("#cg-month").waitFor();
 assert.equal(await page.locator("#cg-month").inputValue(),"2099-01");
 await page.locator("#cg-invoice-date").fill("2099-01-01");
 await page.getByRole("button",{name:"Hitung Preview"}).click();
 await page.getByText("Tanggal invoice 2099-01-01 · Jatuh tempo 2099-01-31").waitFor();
 assert.equal(await page.getByRole("button",{name:/Finance|Enrollment|ACK|Suspend/}).count(),0);
 console.log("PASS 1/2: preview works independently, no Finance or device controls");
 await verifyResponsive("normal and preview");
 await page.getByRole("button",{name:"Ganti",exact:true}).click();
 await verifyResponsive("replacement controls");
 await page.locator("#cg-employee-code").fill("QA002");
 await page.locator("#cg-employee-name").fill("QA Replacement");
 await page.getByRole("button",{name:"Simpan Pengganti Draft"}).click();
 await page.getByText(/Daftar karyawan draft diperbarui/).waitFor();
 await page.getByText("QA Replacement",{exact:true}).waitFor();
 await page.getByRole("button",{name:"Hitung Preview"}).click();
 await page.getByText("Tanggal invoice 2099-01-01 · Jatuh tempo 2099-01-31").waitFor();
 assert.equal(await page.getByText("1 karyawan ×", {exact:false}).count(),1);
 assert.equal(calls.filter(c=>c.method==="POST").every(c=>["/11/invoice-preview","/11/roster"].includes(c.path)),true);
 assert.deepEqual(unexpected,[]);
 console.log("PASS 2/2: employee replacement, same quota/price, no external calls");
} finally {
 await browser?.close();
 vite?.kill("SIGTERM");
 if(htmlCreated)await rm(html,{force:true});
 if(entryCreated)await rm(entry,{force:true});
}
