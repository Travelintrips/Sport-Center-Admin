#!/usr/bin/env node
/**
 * Default: a read-only inventory/plan. Apply/rollback only a reviewed manifest.
 * Explicit process env: INVOICE_PRIVACY_DATABASE_URL,
 * INVOICE_PRIVACY_SUPABASE_URL, INVOICE_PRIVACY_SERVICE_ROLE_KEY.
 * Never changes bucket visibility or customer/payment/status fields, sends
 * messages, or deletes Storage metadata with SQL. Output is aggregate only.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, rename, mkdir, open, unlink } from "node:fs/promises";
import { resolve, dirname, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const hash = value => createHash("sha256").update(value).digest("hex");
const fail = code => Object.assign(new Error(code), { code });
const PREFIX = "/storage/v1/object/public/invoice-pdfs/";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const MODERN = new RegExp("^invoice-(?:group-)?" + UUID + "\\.pdf$", "i");
const LEGACY = /^invoice-(?:group-)?[A-Za-z0-9-]+\.pdf$/;
const STAGES = new Set(["planned", "copying", "copied", "linking", "linked",
  "remove_requested", "revoked", "rollback_requested", "rolled_back"]);
const denied = status => [400, 401, 403, 404, 410].includes(status);
const canonicalUrl = (origin, path) => origin + PREFIX + path;
const safeName = value => String(value).replace(/[^a-zA-Z0-9-]/g, "-");

export function parseStoredUrl(raw, origin) {
  try {
    const url = new URL(raw);
    if (url.origin !== origin || url.search || url.hash || url.username || url.password) return null;
    if (!url.pathname.startsWith(PREFIX)) return null;
    const path = decodeURIComponent(url.pathname.slice(PREFIX.length));
    return canonicalUrl(origin, path) === raw ? path : null;
  } catch { return null; }
}

export function validateMigrationTarget(projectRef, databaseUrl, storageUrl) {
  if (!/^[a-z0-9]{20}$/.test(projectRef)) throw fail("INVALID_PROJECT_REF");
  const storage = new URL(storageUrl);
  const origin = "https://" + projectRef + ".supabase.co";
  if (storage.origin !== origin || storage.pathname !== "/" || storage.search ||
      storage.hash || storage.username || storage.password) throw fail("STORAGE_PROJECT_MISMATCH");
  const connection = new URL(databaseUrl);
  if (connection.hash) throw fail("DATABASE_FRAGMENT_FORBIDDEN");
  const queryKeys = [...connection.searchParams.keys()];
  if (new Set(queryKeys).size !== queryKeys.length) throw fail("DATABASE_QUERY_DUPLICATE");
  if (queryKeys.some(key => key !== "sslmode")) throw fail("DATABASE_QUERY_OPTION_FORBIDDEN");
  const username = decodeURIComponent(connection.username);
  const direct = connection.hostname === "db." + projectRef + ".supabase.co";
  const pooler = /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(connection.hostname) &&
    new RegExp("^[^.]+\\." + projectRef + "$").test(username);
  if (!["postgres:", "postgresql:"].includes(connection.protocol) || (!direct && !pooler) ||
      !username || !connection.password || (connection.port && !["5432", "6543"].includes(connection.port))) {
    throw fail("DATABASE_PROJECT_NOT_PROVEN");
  }
  const sslmode = connection.searchParams.get("sslmode");
  if (sslmode !== null && !["require", "verify-ca", "verify-full"].includes(sslmode)) {
    throw fail("DATABASE_TLS_REQUIRED");
  }
  // pg parses query keys into connection options, which can override URL
  // authority. Only reviewed sslmode is accepted, then removed so verified
  // TLS is supplied explicitly; no query option reaches the driver.
  connection.search = "";
  return { origin, connectionString: connection.toString() };
}

/** All bucket objects are classified, including historical/orphan uploads.
 * Known historical names win over UUID shape (a group ref may itself be UUID).
 * Unknown paths are a blocker, never silently certified or automatically deleted.
 */
export function planInvoiceInventory(bookings, groups, paths, origin, uuid = randomUUID) {
  const known = new Set();
  for (const row of bookings) {
    known.add("invoice-" + safeName(row.order_number) + ".pdf");
    if (row.group_ref) known.add("invoice-group-" + safeName(row.group_ref) + ".pdf");
  }
  for (const row of groups) if (row.group_ref) known.add("invoice-group-" + safeName(row.group_ref) + ".pdf");
  const inventory = new Set(paths);
  if (inventory.size !== paths.length) throw fail("DUPLICATE_STORAGE_OBJECT");
  const legacy = new Set();
  const unclassifiedPaths = [];
  let modernObjects = 0;
  for (const path of inventory) {
    if (known.has(path) || (LEGACY.test(path) && !MODERN.test(path))) legacy.add(path);
    else if (MODERN.test(path)) modernObjects++;
    else unclassifiedPaths.push(path);
  }
  const refs = new Map();
  const unsupportedReferenceIds = [];
  for (const row of bookings) {
    if (!row.invoice_pdf_url) continue;
    const path = parseStoredUrl(row.invoice_pdf_url, origin);
    if (!path || (!MODERN.test(path) && !LEGACY.test(path))) {
      unsupportedReferenceIds.push(Number(row.id));
      continue;
    }
    if (known.has(path) || !MODERN.test(path)) {
      legacy.add(path);
      const ids = refs.get(path) ?? [];
      ids.push(Number(row.id));
      refs.set(path, ids);
    }
  }
  const entries = [...legacy].sort().map(oldPath => {
    let newPath;
    do { newPath = "invoice-" + uuid() + ".pdf"; } while (inventory.has(newPath) || known.has(newPath));
    const bookingIds = (refs.get(oldPath) ?? []).sort((a, b) => a - b);
    return {
      id: uuid(), oldPath, oldUrl: canonicalUrl(origin, oldPath),
      newPath, newUrl: canonicalUrl(origin, newPath), bookingIds,
      kind: bookingIds.length ? "referenced" : "orphan",
      sourceMissing: !inventory.has(oldPath), stage: "planned",
    };
  });
  return {
    entries, inventoryObjects: inventory.size, modernObjects,
    unclassifiedPaths: unclassifiedPaths.sort(),
    unsupportedReferenceIds: unsupportedReferenceIds.sort((a, b) => a - b),
    missingReferencedPaths: entries.filter(e => e.sourceMissing && e.bookingIds.length).map(e => e.oldPath),
  };
}

export function assertInventoryCoverage(manifest, current, final = false) {
  if (current.unclassifiedPaths.length) throw fail("UNCLASSIFIED_STORAGE_OBJECTS");
  if (current.unsupportedReferenceIds.length) throw fail("UNSUPPORTED_INVOICE_REFERENCES");
  if (current.missingReferencedPaths.length) throw fail("REFERENCED_SOURCE_MISSING");
  const planned = new Map(manifest.entries.map(entry => [entry.oldPath, entry]));
  for (const entry of current.entries) {
    const reviewed = planned.get(entry.oldPath);
    if (!reviewed) throw fail("UNPLANNED_LEGACY_OBJECT");
    if (entry.bookingIds.some(id => !reviewed.bookingIds.includes(id))) throw fail("LEGACY_REFERENCE_SCOPE_CHANGED");
  }
  if (final && current.entries.length) throw fail("LEGACY_INVENTORY_NOT_EMPTY");
}

export async function probeLegacyPublicUrl(raw, origin, fetcher = fetch) {
  const url = new URL(raw);
  if (url.origin !== origin) throw fail("PUBLIC_PROBE_ORIGIN_MISMATCH");
  url.searchParams.set("privacy_probe", randomUUID());
  let status;
  // The exact old URL may still be served by a CDN even after native removal.
  // Both that address and a fresh cache key must deny access.
  for (const target of [raw, url.toString()]) {
    const response = await fetcher(target, {
      method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15000), cache: "no-store",
    });
    status = response.status;
    if (!denied(status)) return status;
  }
  return status;
}

async function verifyPdf(io, path, sha256, code) {
  const bytes = await io.storage.download(path);
  if (bytes.subarray(0, 5).toString() !== "%PDF-" || hash(bytes) !== sha256) throw fail(code);
}
async function verifyRevoked(entry, io) {
  await verifyPdf(io, entry.newPath, entry.sha256, "VERIFIED_COPY_CHANGED");
  if (!await io.storage.missing(entry.oldPath)) throw fail("REVOKED_SOURCE_REAPPEARED");
  if (await io.database.references(entry.oldUrl)) throw fail("LEGACY_URL_REFERENCED_AFTER_REVOKE");
  if (!denied(await io.publicProbe(entry.oldUrl))) throw fail("PUBLIC_REVOCATION_UNVERIFIED");
  if (await io.database.references(entry.oldUrl)) throw fail("LEGACY_URL_REFERENCED_AFTER_REVOKE");
}

export async function migrateInvoiceEntry(entry, io) {
  if (!STAGES.has(entry.stage)) throw fail("ENTRY_STAGE_INVALID");
  if (entry.stage === "rollback_requested" || entry.stage === "rolled_back") throw fail("ROLLBACK_REQUIRES_REPLAN");
  // A saved stage is evidence of an earlier check, never proof of current state.
  if (entry.stage === "revoked") { await verifyRevoked(entry, io); return; }
  if (!entry.sha256) {
    const source = await io.storage.download(entry.oldPath);
    if (source.subarray(0, 5).toString() !== "%PDF-") throw fail("SOURCE_NOT_PDF");
    entry.sha256 = hash(source);
    await io.save();
  }
  if (entry.stage === "planned" || entry.stage === "copying") {
    await verifyPdf(io, entry.oldPath, entry.sha256, "SOURCE_CHANGED");
    entry.stage = "copying";
    await io.save();
    if (await io.storage.missing(entry.newPath)) await io.storage.copy(entry.oldPath, entry.newPath);
    await verifyPdf(io, entry.newPath, entry.sha256, "COPY_HASH_MISMATCH");
    entry.stage = "copied";
    await io.save();
  }
  if (entry.stage === "copied" || entry.stage === "linking") {
    await verifyPdf(io, entry.oldPath, entry.sha256, "SOURCE_CHANGED");
    await verifyPdf(io, entry.newPath, entry.sha256, "VERIFIED_COPY_CHANGED");
    // Write-ahead state survives a successful COMMIT followed by save failure.
    entry.stage = "linking";
    await io.save();
    await io.database.swap(entry.bookingIds, entry.oldUrl, entry.newUrl);
    entry.stage = "linked";
    await io.save();
  }
  if (entry.stage === "linked" || entry.stage === "remove_requested") {
    await verifyPdf(io, entry.newPath, entry.sha256, "VERIFIED_COPY_CHANGED");
    if (await io.database.references(entry.oldUrl)) throw fail("LEGACY_URL_STILL_REFERENCED");
    if (!await io.storage.missing(entry.oldPath)) {
      // Never delete an invoice regenerated under the same old filename.
      await verifyPdf(io, entry.oldPath, entry.sha256, "SOURCE_CHANGED");
    }
    entry.stage = "remove_requested";
    await io.save();
    if (!await io.storage.missing(entry.oldPath)) await io.storage.remove(entry.oldPath);
    await verifyRevoked(entry, io);
    entry.stage = "revoked";
    entry.revokedAt = new Date().toISOString();
    await io.save();
  }
}

export async function rollbackInvoiceEntry(entry, io) {
  if (!STAGES.has(entry.stage)) throw fail("ENTRY_STAGE_INVALID");
  if (entry.stage === "planned" && !entry.sha256) return;
  // Includes copied/linking: the DB may already have committed even when the
  // next state was never saved. Preserve intent BEFORE republishing old bytes.
  entry.stage = "rollback_requested";
  await io.save();
  if (await io.storage.missing(entry.oldPath)) {
    await verifyPdf(io, entry.newPath, entry.sha256, "ROLLBACK_COPY_HASH_MISMATCH");
    await io.storage.copy(entry.newPath, entry.oldPath);
  }
  await verifyPdf(io, entry.oldPath, entry.sha256, "ROLLBACK_COPY_HASH_MISMATCH");
  await io.database.swap(entry.bookingIds, entry.newUrl, entry.oldUrl);
  entry.stage = "rolled_back";
  entry.rolledBackAt = new Date().toISOString();
  await io.save();
}

function argumentsFor(argv) {
  const allowed = new Set(["--plan", "--apply", "--rollback", "--expected-project-ref", "--manifest"]);
  for (const arg of argv) if (arg.startsWith("--") && !allowed.has(arg)) throw fail("UNKNOWN_ARGUMENT");
  const value = name => { const at = argv.indexOf(name); return at < 0 ? "" : argv[at + 1] ?? ""; };
  const operations = ["--plan", "--apply", "--rollback"].filter(flag => argv.includes(flag));
  if (operations.length > 1) throw fail("CHOOSE_ONE_OPERATION");
  const operation = (operations[0] ?? "--plan").slice(2);
  const manifestPath = value("--manifest");
  const projectRef = value("--expected-project-ref");
  if (!isAbsolute(manifestPath) || !/^[a-z0-9]{20}$/.test(projectRef)) throw fail("ABSOLUTE_MANIFEST_AND_PROJECT_REQUIRED");
  const repository = fileURLToPath(new URL("../", import.meta.url));
  const within = relative(repository, resolve(manifestPath));
  if (!within || (!isAbsolute(within) && within !== ".." && !within.startsWith(".." + sep))) {
    throw fail("MANIFEST_MUST_BE_OUTSIDE_REPOSITORY");
  }
  return { operation, manifestPath: resolve(manifestPath), projectRef };
}

export function validateManifest(manifest, projectRef, origin) {
  if (manifest.version !== 2 || manifest.projectRef !== projectRef || manifest.origin !== origin ||
      manifest.bucket !== "invoice-pdfs" || !Array.isArray(manifest.entries) ||
      !Array.isArray(manifest.unclassifiedPaths) || !Array.isArray(manifest.unsupportedReferenceIds) ||
      !Array.isArray(manifest.missingReferencedPaths)) throw fail("MANIFEST_PROJECT_MISMATCH");
  const oldPaths = new Set(), newPaths = new Set();
  for (const entry of manifest.entries) {
    if (!LEGACY.test(entry.oldPath) || !MODERN.test(entry.newPath) ||
        entry.oldPath === entry.newPath || oldPaths.has(entry.oldPath) || newPaths.has(entry.newPath) ||
        parseStoredUrl(entry.oldUrl, origin) !== entry.oldPath ||
        parseStoredUrl(entry.newUrl, origin) !== entry.newPath ||
        !Array.isArray(entry.bookingIds) || new Set(entry.bookingIds).size !== entry.bookingIds.length ||
        !entry.bookingIds.every(id => Number.isSafeInteger(id) && id > 0) || !STAGES.has(entry.stage) ||
        (entry.sha256 != null && !/^[0-9a-f]{64}$/.test(entry.sha256)) ||
        (!["planned", "copying"].includes(entry.stage) && !entry.sha256)) throw fail("MANIFEST_SCOPE_INVALID");
    oldPaths.add(entry.oldPath); newPaths.add(entry.newPath);
  }
  if ([...oldPaths].some(path => newPaths.has(path))) throw fail("MANIFEST_PATH_COLLISION");
}

async function main() {
  const args = argumentsFor(process.argv.slice(2));
  const dbUrl = process.env.INVOICE_PRIVACY_DATABASE_URL ?? "";
  const storageUrl = process.env.INVOICE_PRIVACY_SUPABASE_URL ?? "";
  const serviceKey = process.env.INVOICE_PRIVACY_SERVICE_ROLE_KEY ?? "";
  if (!dbUrl || !storageUrl || !serviceKey) throw fail("EXPLICIT_MIGRATION_ENV_REQUIRED");
  const { origin, connectionString } = validateMigrationTarget(args.projectRef, dbUrl, storageUrl);
  const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
  const { createClient } = require("@supabase/supabase-js");
  const { Pool } = require("pg");
  const client = createClient(origin, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const bucket = client.storage.from("invoice-pdfs");
  const pool = new Pool({ connectionString, ssl: { rejectUnauthorized: true }, max: 1, connectionTimeoutMillis: 10000 });
  let manifest, lockHandle;
  const lockPath = args.manifestPath + ".lock";
  const storage = {
    async inventory() {
      const paths = [], folders = [""];
      const visited = new Set();
      while (folders.length) {
        const folder = folders.shift();
        if (visited.has(folder)) throw fail("DUPLICATE_STORAGE_FOLDER");
        visited.add(folder);
        if (visited.size > 10000 || paths.length > 100000) throw fail("STORAGE_INVENTORY_LIMIT");
        for (let offset = 0; ; offset += 100) {
          const { data, error } = await bucket.list(folder, {
            limit: 100, offset, sortBy: { column: "name", order: "asc" },
          });
          if (error || !Array.isArray(data)) throw fail("STORAGE_INVENTORY_UNAVAILABLE");
          for (const row of data) {
            if (!row || typeof row.name !== "string" || !row.name ||
                /[\\/]/.test(row.name) || [".", ".."].includes(row.name)) throw fail("STORAGE_OBJECT_NAME_INVALID");
            const path = folder ? folder + "/" + row.name : row.name;
            if (row.id == null) folders.push(path);
            else paths.push(path);
            if (paths.length > 100000 || visited.size + folders.length > 10000) throw fail("STORAGE_INVENTORY_LIMIT");
          }
          if (data.length < 100) break;
        }
      }
      return paths;
    },
    async download(path) {
      const { data, error } = await bucket.download(path);
      if (error || !data) throw fail("STORAGE_DOWNLOAD_FAILED");
      return Buffer.from(await data.arrayBuffer());
    },
    async missing(path) {
      const { data, error } = await bucket.download(path);
      if (data && !error) return false;
      const code = String(error?.statusCode ?? error?.status ?? "");
      const message = String(error?.message ?? "").toLowerCase();
      if (code === "404" || /object not found|notfound|no such key/.test(message)) return true;
      throw fail("STORAGE_EXISTENCE_UNVERIFIED");
    },
    async copy(from, to) {
      const { error } = await bucket.copy(from, to);
      if (error) throw fail("STORAGE_COPY_FAILED");
    },
    async remove(path) {
      const { data, error } = await bucket.remove([path]);
      if (error || !data?.some(row => row.name === path)) throw fail("STORAGE_REMOVE_NOT_ACKNOWLEDGED");
    },
  };
  const publicProbe = raw => probeLegacyPublicUrl(raw, origin);
  const save = async () => {
    const temporary = args.manifestPath + ".tmp";
    await writeFile(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await rename(temporary, args.manifestPath);
  };
  async function transaction(readOnly, callback) {
    const connection = await pool.connect();
    try {
      await connection.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
      await connection.query("SET LOCAL statement_timeout='15s'");
      // A filtered RLS view must fail rather than conceal references or objects.
      await connection.query("SET LOCAL row_security=off");
      const result = await callback(connection);
      await connection.query("COMMIT");
      return result;
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally { connection.release(); }
  }
  const database = {
    async references(url) {
      return transaction(true, async connection => Number((await connection.query(
        "SELECT count(*)::int n FROM sport_center.sport_bookings WHERE invoice_pdf_url=$1", [url],
      )).rows[0].n));
    },
    async swap(ids, oldUrl, newUrl) {
      if (!ids.length) return; // Reviewed orphan: preserve its bytes without inventing booking links.
      await transaction(false, async connection => {
        const rows = (await connection.query(
          "SELECT id,invoice_pdf_url FROM sport_center.sport_bookings WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [ids],
        )).rows;
        if (rows.length !== ids.length) throw fail("BOOKING_SCOPE_CHANGED");
        if (rows.every(row => row.invoice_pdf_url === newUrl)) return;
        if (!rows.every(row => row.invoice_pdf_url === oldUrl)) throw fail("BOOKING_URL_CAS_CONFLICT");
        const changed = await connection.query(
          "UPDATE sport_center.sport_bookings SET invoice_pdf_url=$1 WHERE id=ANY($2::int[]) AND invoice_pdf_url=$3 RETURNING id",
          [newUrl, ids, oldUrl],
        );
        if (changed.rowCount !== ids.length) throw fail("BOOKING_URL_CAS_CONFLICT");
      });
    },
  };
  const snapshot = async () => {
    const { bookings, groups } = await transaction(true, async connection => ({
      bookings: (await connection.query(
        "SELECT id,order_number,group_ref,invoice_pdf_url FROM sport_center.sport_bookings ORDER BY id",
      )).rows,
      groups: (await connection.query("SELECT group_ref FROM sport_center.booking_groups ORDER BY group_ref")).rows,
    }));
    return planInvoiceInventory(bookings, groups, await storage.inventory(), origin);
  };

  try {
    await mkdir(dirname(args.manifestPath), { recursive: true });
    // A leftover lock after a crash requires checking the recorded local PID
    // before removing that lock; never race two writers against one manifest.
    try { lockHandle = await open(lockPath, "wx", 0o600); }
    catch (error) { if (error?.code === "EEXIST") throw fail("MANIFEST_LOCKED"); throw error; }
    await lockHandle.writeFile(JSON.stringify({ pid: process.pid, operation: args.operation, createdAt: new Date().toISOString() }));
    const { data: bucketInfo, error } = await client.storage.getBucket("invoice-pdfs");
    if (error || !bucketInfo) throw fail("INVOICE_BUCKET_UNAVAILABLE");
    if (args.operation === "plan") {
      try { await readFile(args.manifestPath); throw fail("MANIFEST_ALREADY_EXISTS"); }
      catch (error) { if (error?.code !== "ENOENT") throw error; }
      const planned = await snapshot();
      manifest = {
        version: 2, projectRef: args.projectRef, origin, bucket: "invoice-pdfs",
        bucketPublic: bucketInfo.public, createdAt: new Date().toISOString(), ...planned,
      };
      for (const entry of manifest.entries) entry.sourcePublicStatus = await publicProbe(entry.oldUrl);
      await save();
    } else {
      manifest = JSON.parse(await readFile(args.manifestPath, "utf8"));
      validateManifest(manifest, args.projectRef, origin);
      if (manifest.unclassifiedPaths.length || manifest.unsupportedReferenceIds.length || manifest.missingReferencedPaths.length) {
        throw fail("PLAN_BLOCKERS_REQUIRE_REPLAN");
      }
      if (manifest.bucketPublic !== bucketInfo.public) throw fail("BUCKET_VISIBILITY_CHANGED_REPLAN");
      // Inventory preflight occurs before any copy, row update or removal.
      assertInventoryCoverage(manifest, await snapshot());
      for (const entry of manifest.entries) {
        const io = { storage, database, publicProbe, save };
        if (args.operation === "rollback") await rollbackInvoiceEntry(entry, io);
        else await migrateInvoiceEntry(entry, io);
      }
      if (args.operation === "apply") {
        assertInventoryCoverage(manifest, await snapshot(), true);
        // Recheck after the complete inventory, including resumed "revoked" entries.
        for (const entry of manifest.entries) await verifyRevoked(entry, { storage, database, publicProbe });
        manifest.verifiedLegacyRevocationAt = new Date().toISOString();
        await save();
      } else {
        delete manifest.verifiedLegacyRevocationAt;
        await save();
      }
    }
    const blocked = manifest.unclassifiedPaths.length + manifest.unsupportedReferenceIds.length +
      manifest.missingReferencedPaths.length;
    console.log(JSON.stringify({
      operation: args.operation, bucketPublic: manifest.bucketPublic,
      inventoryObjects: manifest.inventoryObjects, objects: manifest.entries.length,
      orphanObjects: manifest.entries.filter(entry => entry.kind === "orphan").length,
      references: manifest.entries.reduce((sum, entry) => sum + entry.bookingIds.length, 0),
      publicAccessibleAtPlan: manifest.entries.filter(entry => entry.sourcePublicStatus >= 200 && entry.sourcePublicStatus < 300).length,
      unclassifiedObjects: manifest.unclassifiedPaths.length,
      unsupportedReferences: manifest.unsupportedReferenceIds.length,
      missingReferencedObjects: manifest.missingReferencedPaths.length,
      revoked: manifest.entries.filter(entry => entry.stage === "revoked").length,
      rolledBack: manifest.entries.filter(entry => entry.stage === "rolled_back").length,
      verifiedLegacyRevocation: args.operation === "apply" && !!manifest.verifiedLegacyRevocationAt,
      needsAttention: blocked + manifest.entries.filter(entry => !["planned", "revoked", "rolled_back"].includes(entry.stage)).length,
    }));
    if (args.operation === "plan" && blocked) process.exitCode = 2;
  } finally {
    await pool.end();
    if (lockHandle) { await lockHandle.close(); await unlink(lockPath); }
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    const code = typeof error?.code === "string" && /^[A-Z_]{3,80}$/.test(error.code) ? error.code : "MIGRATION_FAILED_DETAILS_REDACTED";
    console.error(JSON.stringify({ error: code }));
    process.exitCode = 1;
  });
}
