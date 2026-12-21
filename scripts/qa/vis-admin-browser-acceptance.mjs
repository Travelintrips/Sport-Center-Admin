// Actual built React application; all data and API replies below are synthetic.
// This test never starts the backend, connects to a database, or issues a device command.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat, mkdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium, expect } = require(process.env.VIS_PLAYWRIGHT_MODULE);
const root = resolve("artifacts/sport-center/dist/public");
const evidence = resolve(process.env.RUNNER_TEMP || "/tmp", "vis-browser-evidence");
await mkdir(evidence, { recursive: true });
const mime = {".html":"text/html",".js":"text/javascript",".css":"text/css",".json":"application/json",".svg":"image/svg+xml",".png":"image/png",".jpg":"image/jpeg",".woff2":"font/woff2"};
const server = createServer(async (req,res) => {
  try {
    if (req.method !== "GET" || req.url.startsWith("/api/")) { res.writeHead(403); res.end(); return; }
    let file = resolve(root, "."+decodeURIComponent(new URL(req.url,"http://127.0.0.1").pathname));
    if (file !== root && !file.startsWith(root+sep)) { res.writeHead(403);res.end();return; }
    if (!(await stat(file).catch(()=>null))?.isFile()) {
      if (extname(file)) { res.writeHead(404);res.end();return; }
      file=resolve(root,"index.html");
    }
    res.writeHead(200,{"Content-Type":mime[extname(file)]||"application/octet-stream"});
    res.end(await readFile(file));
  } catch { res.writeHead(500);res.end(); }
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
let browser;
try {
 browser=await chromium.launch({headless:true,args:["--disable-background-networking"]});
 for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
  const label=viewport.width===1440?"desktop":"mobile";
  const context=await browser.newContext({viewport, serviceWorkers:"block",timezoneId:"Asia/Jakarta",reducedMotion:"reduce"});
  const page=await context.newPage();
  const errors=[], unexpectedWrites=[], writes=[];
  page.on("pageerror",error=>errors.push(error.message));
  const booking={id:990001,orderNumber:"QA-VIS-990001",source:"admin",status:"confirmed",facilityId:6,facilityName:"Gym",facilityCategory:"gym",customerName:"QA SYNTHETIC VIS",customerPhone:"",customerEmail:"",bookingDate:"2026-12-19",startTime:"08:00",endTime:"09:00",duration:1,totalPrice:30000,grandTotal:30000,paidAmount:30000,payerType:"personal",paymentStatus:"confirmed",createdAt:"2026-12-19T01:00:00Z",payments:[{id:990002,amount:30000,status:"confirmed",paymentType:"full_payment",paymentMethod:"Cash",confirmedAt:"2026-12-19T01:00:00Z"}]};
  let grant={accessId:990003,grantRevision:"100",identityType:"card",identityLabel:"VIS001",userPin:"78",verificationState:"pending",accessState:"pending",paymentStatus:"confirmed",activatedAt:null,expiresAt:null,cardState:null,currentMachineGroup:2,latestCommand:null,readBackConfirmed:false,returnReady:false};
  let available=["VIS002","VIS003"],availableFailure=false,mode="conflict";
  const user={id:990004,name:"QA Operator",email:"qa@example.invalid",role:"admin_booking",accountStatus:"active"};
  await page.addInitScript(token=>localStorage.setItem("sport_center_token",token),Buffer.from(JSON.stringify({role:user.role,userId:user.id})).toString("base64")+".synthetic");
  await context.route("**/*",async route=>{
    const request=route.request(), url=new URL(request.url()),path=url.pathname;
    if(url.origin!==origin) {await route.abort();return;}
    if(!path.startsWith("/api/")) {await route.continue();return;}
    const send=(body,status=200,headers={})=>route.fulfill({status,contentType:"application/json",headers,body:JSON.stringify(body)});
    if(request.method()!=="GET"){
      const m=path.match(/^\/api\/bookings\/990001\/x904-admin-card-(handover|reassign|return)$/);
      if(request.method()!=="POST"||!m){unexpectedWrites.push(request.method()+" "+path);return send({error:"Unplanned mutation blocked"},403);}
      const body=request.postDataJSON(),operation=m[1];writes.push({operation,body});
      if(mode==="conflict")return send({code:"synthetic_conflict",error:"Konflik sintetis — periksa ulang"},409);
      if(operation==="reassign"){grant={...grant,identityLabel:body.newCardCode,userPin:"90",grantRevision:"101"};available=["VIS001","VIS003"];return send({success:true,cardCode:grant.identityLabel,grantRevision:grant.grantRevision});}
      if(operation==="handover"){grant={...grant,grantRevision:"102",verificationState:"verified",cardState:"collected",accessState:"pending"};return send({success:true,cardCode:grant.identityLabel,accessState:"pending"});}
      if(operation==="return"){grant={...grant,cardState:"returned",grantRevision:"104",returnReady:false};return send({success:true,cardCode:grant.identityLabel,state:"returned"});}
    }
    if(path==="/api/auth/me"||path==="/api/me"||path==="/api/users/me")return send(user);
    if(path==="/api/bookings")return send([booking],200,{"X-Total-Count":"1","X-Total-Bookings":"1","X-Page":"1","X-Page-Size":"25","X-Total-Pages":"1","X-Stats-Total":"1"});
    if(path==="/api/bookings/990001")return send(booking);
    if(path==="/api/bookings/990001/refunds")return send({capabilities:{canRequest:false,canVerify:false},scope:{bookingId:990001,bookingIds:[990001],orderNumbers:["QA-VIS-990001"],groupRef:null,kind:"booking",amount:"30000",currency:"IDR",paymentCount:1,eligible:false,blockers:[]},requests:[]});
    if(path==="/api/facilities")return send([{id:6,name:"Gym",isActive:true}]);
    if(path==="/api/bookings/groups"||path==="/api/admin/bookings/wa-unnotified")return send([]);
    if(path==="/api/bookings/x904-admin-card/availability")return availableFailure?send({error:"fixture unavailable"},503):send({cards:available});
    if(path==="/api/admin/wa-bookings/QA-VIS-990001/detail")return send({adminGymAccess:grant});
    if(path==="/api/bookings/990001/x904-paid-access")return send({paymentConfirmed:true,gymAccess:{state:grant.accessState==="expired"?"expired":"pending",action:"wait",message:"Synthetic only"}});
    if(path.endsWith("/qris-email-detection"))return send({detection:null});
    if(path==="/api/admin/paylabs/settings")return send({paymentMethodsConfig:[]});
    if(path==="/api/settings")return send({});
    return send({}); // no unknown API request reaches a service
  });
  try {
    await page.goto(origin+"/admin/bookings?search=QA-VIS-990001");
    const panel=page.getByText("Akses Gym — Booking Admin Lapangan",{exact:true}).locator("..");
    await expect(panel).toBeVisible({timeout:30000});
    const handover=panel.getByRole("button",{name:"Konfirmasi Penyerahan VIS"});
    const replace=panel.getByRole("button",{name:"Konfirmasi penggantian VIS"});
    const identity=panel.getByLabel("Identitas pengunjung sudah diperiksa secara langsung.");
    const physical=()=>panel.getByLabel(/Kartu fisik VIS00[1-6] telah diserahkan/);
    const notHanded=panel.getByLabel("Booking ini belum menerima kartu fisik apa pun.");
    const picker=panel.locator("#admin-vis-replacement");
    await expect(handover).toBeDisabled();await expect(replace).toBeDisabled();
    await expect(picker.locator("option[value=VIS002]")).toHaveCount(1);
    await expect(picker.locator("option[value=VIS001]")).toHaveCount(0);
    await identity.check();await expect(handover).toBeDisabled();await physical().check();
    await expect(handover).toBeEnabled();await expect(picker).toBeDisabled();
    await handover.click();await expect(handover).toBeDisabled();
    await expect(identity).not.toBeChecked();await expect(physical()).not.toBeChecked();
    assert.deepEqual(writes[0],{operation:"handover",body:{physicalCardHandedOver:true,identityChecked:true,expectedCardCode:"VIS001",expectedGrantRevision:"100"}});
    await picker.selectOption("VIS002");await notHanded.check();await expect(replace).toBeEnabled();
    await replace.click();await expect(picker).toHaveValue("");await expect(notHanded).not.toBeChecked();await expect(replace).toBeDisabled();
    assert.equal(writes[1].body.expectedGrantRevision,"100");
    mode="success";
    await picker.selectOption("VIS002");await notHanded.check();await replace.click();
    await expect(panel.getByText(/Identitas: VIS002/)).toBeVisible();
    await expect(identity).not.toBeChecked();await expect(handover).toBeDisabled();
    await expect(physical()).not.toBeChecked();await identity.check();await physical().check();await handover.click();
    await expect(panel.getByText("Diserahkan ke pengunjung",{exact:true})).toBeVisible();
    assert.equal(writes[3].body.expectedCardCode,"VIS002");assert.equal(writes[3].body.expectedGrantRevision,"101");
    await expect(panel.getByRole("button",{name:"Konfirmasi Pengembalian VIS"})).toBeDisabled();
    // Only the in-memory fixture changes; no worker or X904 endpoint exists.
    grant={...grant,accessState:"expired",grantRevision:"103",activatedAt:"2026-12-19T01:00:00Z",expiresAt:"2026-12-19T02:00:00Z",currentMachineGroup:2,latestCommand:"SUSPEND_USER",readBackConfirmed:true,returnReady:true};
    await page.reload();await expect(panel.getByText("Akses sudah aman — kartu dapat dikembalikan secara fisik.")).toBeVisible({timeout:30000});
    const returned=panel.getByLabel("Saya menyaksikan kartu fisik telah dikembalikan ke petugas.");
    const returnButton=panel.getByRole("button",{name:"Konfirmasi Pengembalian VIS"});
    await expect(returnButton).toBeDisabled();mode="conflict";await returned.check();await returnButton.click();
    await expect(returned).not.toBeChecked();await expect(returnButton).toBeDisabled();
    mode="success";await returned.check();await returnButton.click();
    await expect(panel.getByText("Sudah kembali ke petugas",{exact:true})).toBeVisible();
    assert.equal(writes.length,6);assert.deepEqual(unexpectedWrites,[]);assert.deepEqual(errors,[]);
    await panel.scrollIntoViewIfNeeded();await page.screenshot({path:resolve(evidence,label+"-returned.png")});
    console.log("VIS_BROWSER_PASS "+label+": conflicts, reassign/revision, handover, ACK-gated return; exactly 6 mocked POSTs; no other mutation.");
  } catch(error) {await page.screenshot({path:resolve(evidence,label+"-failure.png")}).catch(()=>{});console.error("fixture error",errors,unexpectedWrites,writes.map(w=>w.operation),await page.locator("body").innerText().catch(()=>""));throw error;}
  finally{await context.close();}
 }
} finally {await browser?.close();await new Promise(r=>server.close(r));}
