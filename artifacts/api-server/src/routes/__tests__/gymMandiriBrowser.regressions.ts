import { expect } from "@jest/globals";
import type { Express } from "express";
import { once } from "node:events";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";

type Probe = (step: "active" | "collected" | "checkin") => Promise<void>;
interface MandiriFixture {
  app: Express;
  day: string;
  customer: string;
  pin?: string;
  setAmount: (amount: number) => void;
  checkEmpty: () => Promise<void>;
  confirm: (id: number, order: string) => Promise<void>;
  lifecycle: (id: number, observe: Probe) => Promise<void>;
  finish: (id: number) => Promise<void>;
}

const allowed = new Set([
  "GET /api/wa/facilities", "GET /api/facilities", "GET /api/settings",
  "GET /api/wa/facility/6", "POST /api/wa/gym-name-route",
  "POST /api/wa/booking/proof-scan", "POST /api/wa/booking",
]);

export async function runMandiriBrowser(f: MandiriFixture) {
  if (process.env.NODE_ENV !== "test" || process.env.SC934_MANDIRI_BROWSER !== "1")
    throw new Error("SC934_TEST_ONLY");
  const { default: express } = await import("express");
  const { invalidateBaseUrlCache } = await import("../../lib/appUrl.js");
  const { chromium } = await import("playwright");
  const ui = resolve("../sport-center/dist/public");
  const site = express();
  const flow = f.pin ? "PIN" : "VIS";
  const calls: string[] = [];
  const blocked: string[] = [];
  const oldUrl = process.env.DEV_APP_URL;
  // A short-lived test listener serves only the selected guest flow and the built UI.
  // No forwarding, remote service, live login, receipt store or payment channel.
  site.use((req,res,next) => {
    res.setHeader("Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'");
    if (!req.path.startsWith("/api/")) return next();
    const key = req.method + " " + req.path;
    const status = /^GET \/api\/wa\/status\/[^/]+$/.test(key);
    if (req.headers.authorization || (!status && !allowed.has(key))) {
      blocked.push("unexpected_api_request");
      res.sendStatus(403);
      return;
    }
    res.on("finish", () => calls.push((status ? "GET /api/wa/status" : key) + " " + res.statusCode));
    f.app(req,res,next);
  });
  site.use(express.static(ui, { index: false }));
  site.get(["/booking/mandiri","/wa/booking/:facility","/status/:order"], (_req,res) => {
    res.sendFile(resolve(ui,"index.html"));
  });
  const server = site.listen(0,"127.0.0.1");
  let browser: Browser | undefined;
  let stage = "init";
  try {
    await once(server,"listening");
    const address = server.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1")
      throw new Error("SC934_LOOPBACK_ONLY");
    const origin = "http://127.0.0.1:" + address.port;
    process.env.DEV_APP_URL = origin;
    invalidateBaseUrlCache();
    browser = await chromium.launch({ channel: "chrome", headless: true, chromiumSandbox: true });
    const context = await browser.newContext({
      viewport:{ width:390, height:844 }, timezoneId:"Asia/Jakarta", serviceWorkers:"block",
    });
    await context.route(url => url.origin !== origin, route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      blocked.push(route.request().resourceType());
      return route.abort();
    });
    const page: Page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on("pageerror", () => blocked.push("browser_error"));
    // Browser runs on its native clock. Application and SQL use the visit day.
    const responseTo = (pathname:string) =>
      page.waitForResponse(r => new URL(r.url()).pathname === pathname);
    stage = "facility";
    await page.goto(origin + "/booking/mandiri",{waitUntil:"domcontentloaded"});
    await page.locator('a[href="/wa/booking/6?nonmember=1&self=1"]').click();
    await page.locator("#name").waitFor();
    const nameRoute = responseTo("/api/wa/gym-name-route");
    await page.locator("#name").fill(f.customer);
    await page.locator("#phone").fill("8111222333");
    await page.locator("#date").fill(f.day);
    await page.locator('input[type="time"]').fill("08:00");
    stage = "identity";
    expect((await (await nameRoute).json()).route).toBe(f.pin ? "registered" : "visitor_card");
    const pin = page.locator("#self-gym-machine-pin");
    if (f.pin) await pin.fill(f.pin);
    else expect(await pin.count()).toBe(0);
    await page.getByRole("button",{name:/QRIS.*Scan/i}).first().click();
    const submit = page.locator('button[type="submit"]');
    const upload = async (amount:number) => {
      f.setAmount(amount);
      const scanned = responseTo("/api/wa/booking/proof-scan");
      await page.locator('input[type="file"]').setInputFiles({
        name:"synthetic-"+amount+".png", mimeType:"image/png",
        buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aXcAAAAASUVORK5CYII=", "base64"),
      });
      expect(await (await scanned).json()).toMatchObject({
        expectedAmount:30000, ocrScan:{amount, amountMatch:amount===30000},
      });
    };
    stage = "proof_preview";
    await upload(29000);
    await page.getByText(/tidak sama dengan tagihan/).waitFor();
    expect(await submit.isDisabled()).toBe(true);
    await f.checkEmpty();
    await upload(30000);
    stage = "checkout";
    const created = responseTo("/api/wa/booking");
    await submit.click();
    const receipt = await created;
    expect(receipt.status()).toBe(201);
    const data = await receipt.json();
    expect(data).toMatchObject({ proofStatus:"waiting_confirmation", totalPrice:30000,
      gymGuestIdentityRoute:f.pin ? "registered" : "visitor_card", x904Identity:null });
    const { id, orderNumber } = data;
    await page.getByText(/Bukti pembayaran sudah diterima sistem/).waitFor();
    const statusPath = "/api/wa/status/" + orderNumber;
    const read = async (first = false) => {
      const result = responseTo(statusPath);
      if (first) await page.getByRole("link",{name:/Cek Status Booking/}).click();
      else await page.getByRole("button",{name:"Perbarui Status"}).click();
      const r = await result;
      expect(r.status()).toBe(200);
      const status = await r.json();
      expect(status.orderNumber).toBe(orderNumber);
      return status;
    };
    stage = "received";
    const received = await read(true);
    expect(received.status).toBe("waiting_confirmation");
    expect(received.payment.status).not.toBe("confirmed");
    expect(received.gymAccessStatus).not.toBe("active");
    await page.getByText("Menunggu Verifikasi Admin",{exact:true}).waitFor();
    await f.confirm(id,orderNumber);
    stage = "paid";
    expect(await read()).toMatchObject({status:"confirmed",payment:{status:"confirmed"},gymAccessStatus:"pending"});
    await page.getByText("Menunggu Aktivasi X904",{exact:true}).waitFor();
    await f.lifecycle(id, async step => {
      stage = step;
      const status = await read();
      expect(status.gymAccessStatus).toBe("active");
      await page.getByText(/Aktif .* Silakan Scan/).waitFor();
      if (step === "checkin") {
        expect(status.checkedInAt).toBeTruthy();
        await page.getByText(/Check-in:/).first().waitFor();
      }
      if (!f.pin) {
        expect(status.visitorCard?.state).toBe(step === "active" ? "reserved" : "collected");
        await page.getByText(status.visitorCard.code, {exact:true}).waitFor();
        const instructions = page.getByText("Tiket Kartu Pengunjung Gym", {exact:true}).locator("..");
        if (step === "active") {
          await instructions.getByText(/untuk mengambil kartu fisik/).waitFor();
        }
        if (step === "collected") {
          await page.getByRole("button", {name:"Perbarui Status"}).waitFor();
          await instructions.getByText(/Kartu sudah Anda terima/).waitFor();
          expect(await instructions.getByText(/untuk mengambil kartu fisik/).count()).toBe(0);
          console.log("SC934 VIS custody=collected, promptToCollect=false");
          await instructions.screenshot({path:resolve("../../SC934-VIS-fixed.png")});
        }
      }
    });
    stage = "expired";
    expect(await read()).toMatchObject({status:"completed",gymAccessStatus:"expired"});
    await page.getByText("Masa Akses Berakhir",{exact:true}).waitFor();
    if (!f.pin) await page.getByText(/Kembalikan kartu kepada petugas/).waitFor();
    await f.finish(id);
    if (!f.pin) {
      stage = "returned";
      expect((await read()).visitorCard).toBeNull();
      await page.getByText("Tiket Kartu Pengunjung Gym").waitFor({state:"hidden"});
    }
    expect(calls).toEqual(expect.arrayContaining([...allowed].map(key =>
      key + (key === "POST /api/wa/booking" ? " 201" : " 200"))));
    expect(calls.filter(s=>s.startsWith("POST /api/wa/booking "))).toHaveLength(1);
    expect(blocked).toEqual([]);
    console.log("SC934 "+flow+" BROWSER_PASS", calls.join(" | "));
  } catch (error) {
    console.log("SC934",flow,"stopped",stage,calls.join(" | "),blocked);
    throw error;
  } finally {
    if (oldUrl === undefined) delete process.env.DEV_APP_URL;
    else process.env.DEV_APP_URL = oldUrl;
    invalidateBaseUrlCache();
    try { await browser?.close(); } finally {
      server.closeAllConnections();
      await new Promise<void>(done=>server.close(()=>done()));
    }
  }
}
