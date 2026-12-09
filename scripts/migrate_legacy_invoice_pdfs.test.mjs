import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateInvoiceEntry, rollbackInvoiceEntry, planInvoiceInventory,
  assertInventoryCoverage, validateMigrationTarget, validateManifest, probeLegacyPublicUrl } from "./migrate_legacy_invoice_pdfs.mjs";

function fixture(options = {}) {
  const bytes = Buffer.from("%PDF-ISOLATED-CONTENT");
  let entry = { oldPath: "legacy.pdf", newPath: "random.pdf", oldUrl: "old", newUrl: "new", bookingIds: [1, 2], stage: "planned" };
  const objects = new Map([[entry.oldPath, bytes]]);
  const events = [];
  let pointer = "old";
  const io = {
    save: async () => { events.push("save:" + entry.stage); },
    database: {
      async swap(_ids, before, after) {
        events.push("CAS");
        if (options.casConflict) throw new Error("CAS_CONFLICT");
        if (pointer !== before && pointer !== after) throw new Error("CAS_CONFLICT");
        pointer = after;
      },
      async references(url) { return options.extraReference || pointer === url ? 1 : 0; },
    },
    storage: {
      async download(path) { if (!objects.has(path)) throw new Error("MISSING"); return objects.get(path); },
      async missing(path) { return !objects.has(path); },
      async copy(from, to) { events.push("copy:" + from + ":" + to); objects.set(to, options.corruptCopy ? Buffer.from("CORRUPT") : objects.get(from)); },
      async remove(path) { events.push("remove:" + path); if (options.removeFailure) throw new Error("REMOVE_FAILED"); objects.delete(path); },
    },
    publicProbe: async () => options.cachedPublic || objects.has("legacy.pdf") ? 200 : 404,
  };
  return { get entry() { return entry; }, set entry(value) { entry = value; },
    io, objects, events, pointer: () => pointer };
}

test("verified copy precedes database compare-and-swap and native object removal", async () => {
  const f = fixture();
  await migrateInvoiceEntry(f.entry, f.io);
  assert.equal(f.entry.stage, "revoked");
  assert.equal(f.pointer(), "new");
  assert.equal(f.objects.has("legacy.pdf"), false);
  assert.equal(f.objects.has("random.pdf"), true);
  assert.ok(f.events.indexOf("copy:legacy.pdf:random.pdf") < f.events.indexOf("CAS"));
  assert.ok(f.events.indexOf("CAS") < f.events.indexOf("remove:legacy.pdf"));
});

test("a corrupt copy cannot change database links or delete the original", async () => {
  const f = fixture({ corruptCopy: true });
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /COPY_HASH_MISMATCH/);
  assert.equal(f.pointer(), "old");
  assert.equal(f.objects.has("legacy.pdf"), true);
  assert.equal(f.events.includes("CAS"), false);
});

test("a concurrent database URL change leaves the original intact", async () => {
  const f = fixture({ casConflict: true });
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /CAS_CONFLICT/);
  assert.equal(f.objects.has("legacy.pdf"), true);
  assert.equal(f.entry.stage, "linking");
});

test("any remaining legacy reference prevents old-object revocation", async () => {
  const f = fixture({ extraReference: true });
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /LEGACY_URL_STILL_REFERENCED/);
  assert.equal(f.objects.has("legacy.pdf"), true);
  assert.equal(f.events.includes("remove:legacy.pdf"), false);
});

test("native remove failure remains resumable and never reports privacy complete", async () => {
  const f = fixture({ removeFailure: true });
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /REMOVE_FAILED/);
  assert.equal(f.entry.stage, "remove_requested");
  assert.equal(f.objects.has("random.pdf"), true);
  assert.equal(f.pointer(), "new");
});

test("a cached public success prevents false certification after native removal", async () => {
  const f = fixture({ cachedPublic: true });
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /PUBLIC_REVOCATION_UNVERIFIED/);
  assert.equal(f.entry.stage, "remove_requested");
  assert.equal(f.objects.has("legacy.pdf"), false);
});

test("rollback restores verified original bytes before restoring database URLs", async () => {
  const f = fixture();
  await migrateInvoiceEntry(f.entry, f.io);
  f.events.length = 0;
  await rollbackInvoiceEntry(f.entry, f.io);
  assert.equal(f.entry.stage, "rolled_back");
  assert.equal(f.pointer(), "old");
  assert.equal(f.objects.has("legacy.pdf"), true);
  assert.equal(f.objects.has("random.pdf"), true);
  assert.ok(f.events.indexOf("copy:random.pdf:legacy.pdf") < f.events.indexOf("CAS"));
});

test("a late reference after removal prevents a false completed manifest", async () => {
  const f = fixture();
  let checks = 0;
  f.io.database.references = async () => ++checks === 1 ? 0 : 1;
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /LEGACY_URL_REFERENCED_AFTER_REVOKE/);
  assert.equal(f.entry.stage, "remove_requested");
  assert.equal(f.objects.has("random.pdf"), true);
});

test("a previously removed object can be reverified and resumed without copying or relinking", async () => {
  const f = fixture();
  await migrateInvoiceEntry(f.entry, f.io);
  f.entry.stage = "remove_requested";
  f.events.length = 0;
  await migrateInvoiceEntry(f.entry, f.io);
  assert.equal(f.entry.stage, "revoked");
  assert.equal(f.events.includes("CAS"), false);
  assert.equal(f.events.some(event => event.startsWith("copy:")), false);
});


async function diskFixture(t) {
  const f = fixture();
  const directory = await mkdtemp(join(tmpdir(), "invoice-privacy-fault-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "manifest.json");
  f.io.save = async () => {
    f.events.push("save:" + f.entry.stage);
    await writeFile(path, JSON.stringify(f.entry), { mode: 0o600 });
  };
  await f.io.save();
  f.reload = async () => { f.entry = JSON.parse(await readFile(path, "utf8")); };
  return f;
}

test("resume after DB commit but failed linked save uses the persisted write-ahead stage", async t => {
  const f = await diskFixture(t);
  const persist = f.io.save;
  f.io.save = async () => {
    if (f.entry.stage === "linked") throw new Error("SIMULATED_PROCESS_EXIT");
    await persist();
  };
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /SIMULATED_PROCESS_EXIT/);
  assert.equal(f.pointer(), "new");
  await f.reload();
  assert.equal(f.entry.stage, "linking");
  f.io.save = persist;
  await migrateInvoiceEntry(f.entry, f.io);
  assert.equal(f.entry.stage, "revoked");
  assert.equal(f.objects.has("legacy.pdf"), false);
});

test("rollback after DB commit and failed stage save restores the persisted copied/linking uncertainty", async t => {
  const f = await diskFixture(t);
  const persist = f.io.save;
  f.io.save = async () => {
    if (f.entry.stage === "linked") throw new Error("SIMULATED_PROCESS_EXIT");
    await persist();
  };
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /SIMULATED_PROCESS_EXIT/);
  await f.reload();
  // Copied also covers the prior implementation's commit-before-stage-save gap.
  f.entry.stage = "copied";
  f.io.save = persist;
  await f.io.save();
  await f.reload();
  await rollbackInvoiceEntry(f.entry, f.io);
  assert.equal(f.pointer(), "old");
  assert.equal(f.entry.stage, "rolled_back");
  assert.equal(f.objects.has("legacy.pdf"), true);
  assert.equal(f.objects.has("random.pdf"), true);
});

test("rollback intent is durable before republishing a predictable URL; apply cannot certify a crashed rollback", async t => {
  const f = await diskFixture(t);
  await migrateInvoiceEntry(f.entry, f.io);
  const copy = f.io.storage.copy;
  f.io.storage.copy = async (from, to) => {
    await copy(from, to);
    if (to === "legacy.pdf") throw new Error("SIMULATED_PROCESS_EXIT_AFTER_COPY");
  };
  await assert.rejects(rollbackInvoiceEntry(f.entry, f.io), /SIMULATED_PROCESS_EXIT_AFTER_COPY/);
  await f.reload();
  assert.equal(f.entry.stage, "rollback_requested");
  assert.equal(f.objects.has("legacy.pdf"), true);
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /ROLLBACK_REQUIRES_REPLAN/);
  f.io.storage.copy = copy;
  await rollbackInvoiceEntry(f.entry, f.io);
  assert.equal(f.pointer(), "old");
  assert.equal(f.entry.stage, "rolled_back");
});

test("resume after physical removal but failed revoked save verifies the durable remove-requested state", async t => {
  const f = await diskFixture(t);
  const persist = f.io.save;
  f.io.save = async () => {
    if (f.entry.stage === "revoked") throw new Error("SIMULATED_PROCESS_EXIT");
    await persist();
  };
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /SIMULATED_PROCESS_EXIT/);
  await f.reload();
  assert.equal(f.entry.stage, "remove_requested");
  assert.equal(f.objects.has("legacy.pdf"), false);
  f.io.save = persist;
  await migrateInvoiceEntry(f.entry, f.io);
  assert.equal(f.entry.stage, "revoked");
});

test("previously revoked entries must be reverified when the old public object reappears", async () => {
  const f = fixture();
  await migrateInvoiceEntry(f.entry, f.io);
  f.objects.set("legacy.pdf", f.objects.get("random.pdf"));
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /REVOKED_SOURCE_REAPPEARED/);
});

test("a regenerated source is never deleted merely because the earlier verified copy is sound", async () => {
  const f = fixture();
  const save = f.io.save;
  f.io.save = async () => {
    await save();
    if (f.entry.stage === "linked") f.objects.set("legacy.pdf", Buffer.from("%PDF-NEW-INVOICE-VERSION"));
  };
  await assert.rejects(migrateInvoiceEntry(f.entry, f.io), /SOURCE_CHANGED/);
  assert.equal(f.objects.get("legacy.pdf").toString(), "%PDF-NEW-INVOICE-VERSION");
  assert.equal(f.objects.has("random.pdf"), true);
  assert.equal(f.events.includes("remove:legacy.pdf"), false);
});

test("reviewed orphan invoices retain a verified copy without inventing booking links", async () => {
  const f = fixture();
  f.entry.bookingIds = [];
  f.io.database.swap = async ids => { assert.deepEqual(ids, []); };
  f.io.database.references = async () => 0;
  await migrateInvoiceEntry(f.entry, f.io);
  assert.equal(f.entry.stage, "revoked");
  assert.equal(f.objects.has("legacy.pdf"), false);
  assert.equal(f.objects.has("random.pdf"), true);
});

const ref = "abcdefghijklmnopqrst";
const origin = "https://" + ref + ".supabase.co";
const publicUrl = path => origin + "/storage/v1/object/public/invoice-pdfs/" + path;
const modern = "invoice-11111111-2222-4333-8444-555555555555.pdf";
const booking = { id: 1, order_number: "SC1851", group_ref: null, invoice_pdf_url: publicUrl(modern) };

test("inventory includes a predictable historical object after UUID generation changed the current row URL", () => {
  const plan = planInvoiceInventory([booking], [], ["invoice-SC1851.pdf", modern], origin);
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].oldPath, "invoice-SC1851.pdf");
  assert.equal(plan.entries[0].kind, "orphan");
  assert.deepEqual(plan.entries[0].bookingIds, []);
  assert.equal(plan.modernObjects, 1);
});

test("inventory reports unreferenced legacy uploads and blocks unrelated unknown objects", () => {
  const plan = planInvoiceInventory([], [], ["invoice-OLD-DELETED-ORDER.pdf", "unrelated.pdf", "archive/invoice-OLD.pdf"], origin);
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].kind, "orphan");
  assert.deepEqual(plan.unclassifiedPaths, ["archive/invoice-OLD.pdf", "unrelated.pdf"]);
  assert.throws(() => assertInventoryCoverage(plan, plan), /UNCLASSIFIED_STORAGE_OBJECTS/);
});

test("missing referenced legacy objects block apply; they are not mislabeled successful revocations", () => {
  const plan = planInvoiceInventory([{ ...booking, invoice_pdf_url: publicUrl("invoice-SC1851.pdf") }], [], [], origin);
  assert.deepEqual(plan.missingReferencedPaths, ["invoice-SC1851.pdf"]);
  assert.throws(() => assertInventoryCoverage(plan, plan), /REFERENCED_SOURCE_MISSING/);
});

test("unknown post-plan legacy objects and unexpected extra references stop mutation and completion claims", () => {
  const planned = planInvoiceInventory([booking], [], ["invoice-SC1851.pdf", modern], origin);
  const extraObject = planInvoiceInventory([booking], [], ["invoice-SC1851.pdf", "invoice-NEW-ORPHAN.pdf", modern], origin);
  assert.throws(() => assertInventoryCoverage(planned, extraObject), /UNPLANNED_LEGACY_OBJECT/);
  const extraReference = planInvoiceInventory([{ ...booking, invoice_pdf_url: publicUrl("invoice-SC1851.pdf") }], [], ["invoice-SC1851.pdf"], origin);
  assert.throws(() => assertInventoryCoverage(planned, extraReference), /LEGACY_REFERENCE_SCOPE_CHANGED/);
  assert.throws(() => assertInventoryCoverage(planned, planned, true), /LEGACY_INVENTORY_NOT_EMPTY/);
  assert.doesNotThrow(() => assertInventoryCoverage(planned, planInvoiceInventory([booking], [], [modern], origin), true));
});

test("known historical UUID group names are not mistaken for newly randomized objects", () => {
  const group = "11111111-2222-4333-8444-555555555555";
  const path = "invoice-group-" + group + ".pdf";
  const plan = planInvoiceInventory([], [{ group_ref: group }], [path], origin);
  assert.equal(plan.entries[0].oldPath, path);
  assert.equal(plan.entries[0].kind, "orphan");
});

test("target binding accepts only exact direct/pooler projects and enforces verified TLS", () => {
  assert.equal(validateMigrationTarget(ref, "postgresql://postgres:secret@db." + ref + ".supabase.co:5432/postgres", origin).origin, origin);
  assert.equal(validateMigrationTarget(ref, "postgresql://postgres." + ref + ":secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require", origin).origin, origin);
  assert.throws(() => validateMigrationTarget(ref, "postgresql://postgres:secret@db." + ref + ".supabase.co.example.invalid/postgres", origin), /DATABASE_PROJECT_NOT_PROVEN/);
  assert.throws(() => validateMigrationTarget(ref, "postgresql://wrong." + ref + ".suffix:secret@aws-0-ap-southeast-1.pooler.supabase.com/postgres", origin), /DATABASE_PROJECT_NOT_PROVEN/);
  assert.throws(() => validateMigrationTarget(ref, "postgresql://postgres:secret@db." + ref + ".supabase.co/postgres?sslmode=disable", origin), /DATABASE_TLS_REQUIRED/);
  assert.throws(() => validateMigrationTarget(ref, "postgresql://postgres:secret@db." + ref + ".supabase.co/postgres", "https://otherproject123456789.supabase.co"), /STORAGE_PROJECT_MISMATCH/);
});

test("manifest validation allows reviewed orphans but rejects unknown stages, duplicate scope and overlapping paths", () => {
  const plan = planInvoiceInventory([booking], [], ["invoice-SC1851.pdf", modern], origin);
  const manifest = { version: 2, projectRef: ref, origin, bucket: "invoice-pdfs", ...plan };
  assert.doesNotThrow(() => validateManifest(manifest, ref, origin));
  const copy = () => JSON.parse(JSON.stringify(manifest));
  const stage = copy(); stage.entries[0].stage = "finished";
  assert.throws(() => validateManifest(stage, ref, origin), /MANIFEST_SCOPE_INVALID/);
  const ids = copy(); ids.entries[0].bookingIds = [1, 1];
  assert.throws(() => validateManifest(ids, ref, origin), /MANIFEST_SCOPE_INVALID/);
  const duplicate = copy(); duplicate.entries.push({ ...duplicate.entries[0] });
  assert.throws(() => validateManifest(duplicate, ref, origin), /MANIFEST_SCOPE_INVALID/);
});

test("public revocation checks the exact cached URL as well as a fresh cache key", async () => {
  const raw = publicUrl("invoice-SC1851.pdf");
  const calls = [];
  assert.equal(await probeLegacyPublicUrl(raw, origin, async url => {
    calls.push(String(url));
    return { status: String(url).includes("?") ? 404 : 200 };
  }), 200);
  assert.deepEqual(calls, [raw]);
  const deniedCalls = [];
  assert.equal(await probeLegacyPublicUrl(raw, origin, async (url, options) => {
    deniedCalls.push(String(url));
    assert.equal(options.method, "HEAD");
    assert.equal(options.redirect, "manual");
    return { status: 404 };
  }), 404);
  assert.equal(deniedCalls[0], raw);
  assert.equal(new URL(deniedCalls[1]).searchParams.has("privacy_probe"), true);
  assert.equal(await probeLegacyPublicUrl(raw, origin, async url => ({
    status: String(url).includes("?") ? 503 : 404,
  })), 503);
});

test("connection queries cannot override the validated host, user, port, database or password", () => {
  const base = "postgresql://postgres:secret@db." + ref + ".supabase.co:5432/postgres";
  for (const query of [
    "host=other.example.invalid", "user=other", "port=9999", "database=other",
    "password=other", "%68ost=other.example.invalid", "ssl=false",
  ]) {
    assert.throws(() => validateMigrationTarget(ref, base + "?" + query, origin), /DATABASE_QUERY_OPTION_FORBIDDEN/);
  }
  assert.throws(() => validateMigrationTarget(ref, base + "?sslmode=require&sslmode=verify-full", origin), /DATABASE_QUERY_DUPLICATE/);
  assert.throws(() => validateMigrationTarget(ref, base + "#fragment", origin), /DATABASE_FRAGMENT_FORBIDDEN/);
  const checked = validateMigrationTarget(ref, base + "?sslmode=require", origin);
  assert.equal(new URL(checked.connectionString).search, "");
});


test("unattributed nested CST and ERA invoices block a partial migration of recognized root objects", () => {
  // Synthetic metadata reproduces the observed counts, never customer filenames.
  const recognized = Array.from({ length: 4 }, (_, i) => `invoice-SYNTHETIC-${i + 1}.pdf`);
  const nested = [
    ...Array.from({ length: 4 }, (_, i) => `invoice-CST/SYNTHETIC/${i + 1}.pdf`),
    ...Array.from({ length: 15 }, (_, i) => `invoice-ERA/SYNTHETIC/${i + 1}.pdf`),
  ];
  const plan = planInvoiceInventory([], [], [...recognized, ...nested], origin);
  assert.equal(plan.inventoryObjects, 23);
  assert.equal(plan.entries.length, 4);
  assert.equal(plan.modernObjects, 0);
  assert.deepEqual(plan.unclassifiedPaths, nested.slice().sort());
  assert.equal(plan.entries.some(entry => entry.oldPath.includes("/")), false);
  assert.throws(() => assertInventoryCoverage(plan, plan), /UNCLASSIFIED_STORAGE_OBJECTS/);
  assert.throws(() => assertInventoryCoverage(plan, plan, true), /UNCLASSIFIED_STORAGE_OBJECTS/);
});
