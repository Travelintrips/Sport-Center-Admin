import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright");
const origin = process.env.SC_UI_BASE_URL ?? "http://127.0.0.1:4175";
const target = new URL(origin);
if (target.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(target.hostname) || target.username || target.password) {
  throw new Error("LOCAL_SYNTHETIC_UI_ONLY");
}
const facility = {
  id: 6, name: "Gym / Fitness Center", category: "Gym", bookingMode: "walk_in",
  pricePerHour: 30000, openTime: "06:00", closeTime: "23:00", minDuration: 1,
  maxDuration: 12, isActive: true, images: [], description: "Isolated navigation fixture",
};
const futureDate = "2027-01-02";
const results = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
async function scenario(name, role, exercise, accountType = "personal", mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    timezoneId: "Asia/Jakarta", locale: "id-ID", serviceWorkers: "block",
  });
  const page = await context.newPage();
  const errors = [];
  const writes = [];
  const unknown = new Set();
  page.on("pageerror", error => errors.push(error.message));
  if (role) {
    const token = Buffer.from(JSON.stringify({ userId: 307, role })).toString("base64") + ".synthetic-ui-only";
    await context.addInitScript(value => localStorage.setItem("sport_center_token", value), token);
  }
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== target.origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const json = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + url.pathname);
      return json({ error: "Synthetic navigation never submits a transaction" }, 409);
    }
    if (url.pathname === "/api/auth/me") return role
      ? json({ id: 307, role, name: "ISOLATED NAVIGATION", email: "navigation@isolated.invalid", phone: "628111222333", accountStatus: "active", accountType })
      : json({ error: "Unauthenticated fixture" }, 401);
    if (url.pathname === "/api/wa/facility/6" || /\/(?:wa\/)?facilities\/6$/.test(url.pathname)) return json(facility);
    if (/\/(?:wa\/)?facilities$/.test(url.pathname)) return json([facility]);
    if (url.pathname === "/api/settings") return json({ whatsapp: "628111222333", name: "ISOLATED SPORT CENTER" });
    if (url.pathname.includes("billing-status")) return json({ eligible: false });
    if (/\/(?:availability|reviews|customers|vendors|companies)(?:\/|$)/.test(url.pathname)) return json([]);
    unknown.add(url.pathname);
    return json({ error: "No external or business data in UI fixture" }, 404);
  });
  try {
    await exercise(page);
    assert.deepEqual(errors, [], "rendered React page raised an exception");
    assert.deepEqual(writes, [], "navigation attempted a business write");
    results.push({ name, passed: true, evidence: "rendered React; synthetic API; no business writes", unknownReads: [...unknown] });
  } catch (error) {
    results.push({ name, passed: false, error: String(error), pageErrors: errors, unknownReads: [...unknown], writes });
    throw error;
  } finally { await context.close(); }
}
try {
  for (const role of ["admin", "admin_booking"]) {
    await scenario(role + " legacy Gym link preserves selected day into PIN/VIS checkout", role, async page => {
      await page.goto(origin + "/booking?facilityId=6&date=" + futureDate + "&mode=walk_in", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Lanjutkan Booking Gym", exact: true }).click();
      await page.waitForURL(/\/admin\/checkout\?/);
      const url = new URL(page.url());
      assert.equal(url.searchParams.get("facilityId"), "6");
      assert.equal(url.searchParams.get("date"), futureDate);
      await page.locator("#bookingDate").waitFor({ state: "visible" });
      assert.equal(await page.locator("#bookingDate").inputValue(), futureDate);
      assert.ok((await page.locator("body").innerText()).includes("VIS"));
    }, "personal", role === "admin_booking");
  }
  await scenario("guest legacy Gym link stays without login and preserves future day", null, async page => {
    await page.goto(origin + "/booking?facilityId=6&date=" + futureDate + "&mode=walk_in", { waitUntil: "networkidle" });
    await page.waitForURL(/\/wa\/booking\/6\?/);
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("nonmember"), "1");
    assert.equal(url.searchParams.get("self"), "1");
    assert.equal(url.searchParams.get("date"), futureDate);
    await page.locator('input[type="date"]').first().waitFor({ state: "visible" });
    assert.equal(await page.locator('input[type="date"]').first().inputValue(), futureDate);
  }, "personal", true);
  for (const role of [null, "admin_booking"]) {
    await scenario(String(role ?? "guest") + " facility button chooses the canonical Gym form", role, async page => {
      await page.goto(origin + "/facilities/6", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Booking Masuk Gym", exact: true }).click();
      await page.waitForURL(role ? /\/admin\/checkout\?/ : /\/wa\/booking\/6\?/);
      assert.match(new URL(page.url()).searchParams.get("date") ?? "", /^\d{4}-\d{2}-\d{2}$/);
    }, "personal", true);
  }
  await scenario("company facility entry retains existing billing form", "customer", async page => {
    await page.goto(origin + "/facilities/6", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Booking Masuk Gym", exact: true }).click();
    await page.waitForURL(/\/booking\?/);
    assert.equal(new URL(page.url()).pathname, "/booking");
    assert.equal(await page.getByRole("button", { name: "Lanjutkan Booking Gym", exact: true }).count(), 0);
  }, "company");
  await scenario("special booking login preserves the complete return URL", null, async page => {
    const returnPath = "/booking?facilityId=6&date=" + futureDate + "&mode=walk_in&options=1";
    await page.goto(origin + returnPath, { waitUntil: "networkidle" });
    await page.waitForURL(/\/login\?/);
    assert.equal(new URL(page.url()).searchParams.get("redirect"), returnPath);
  });
} finally {
  await browser.close();
  if (process.env.SC_UI_EVIDENCE) writeFileSync(process.env.SC_UI_EVIDENCE, JSON.stringify({ results }, null, 2));
  console.log(JSON.stringify({ passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length, results }, null, 2));
}
