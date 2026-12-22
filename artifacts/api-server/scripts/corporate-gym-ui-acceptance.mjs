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
  else if(method==="GET"&&path==="/11/credit")data={revision:"synthetic-rev",approval:{approved_at:"2099-01-01",grace_days:7,proration:"full_period",approved_company_limit:"5000000"},requests:[],replacements:replacement};
  else if(method==="GET"&&path==="/11/access")data={queueEnabled:false,rows:[],enrollments:[]};
  else if(method==="GET"&&path==="/11/ar-aging"){status=503;data={error:"Finance unavailable (fixture)"};}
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
} finally {
 await browser?.close();
 vite?.kill("SIGTERM");
 if(htmlCreated)await rm(html,{force:true});
 if(entryCreated)await rm(entry,{force:true});
}
