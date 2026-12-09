import { afterAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const originalNodeEnv = process.env.NODE_ENV;
const originalE2E = process.env.SPORT_CENTER_E2E_PAYMENT_EVENTS;
const safetyMarkers = {
  resolver_exists: true,
  resolver_supports_manual_provider: true,
  trigger_exists: true,
  mirror_supports_manual_metadata_correction: true,
  public_entry_sync_trigger_exists: true,
  public_entry_sync_ignores_unchanged_classification: true,
  internal_journal_sync_trigger_exists: true,
};
const migrationFiles = [
  "patch_manual_provider_mirror_function.sql",
  "patch_resolve_function.sql",
  "patch_public_payment_entry_metadata_sync.sql",
  "patch_internal_payment_journal_metadata_sync.sql",
  "patch_posted_accounting_metadata_correction.sql",
  "patch_posted_accounting_journal_lines_backfill.sql",
];

type QueryResult = { rows: Record<string, unknown>[] };
type Transaction = { execute: (query: unknown) => Promise<QueryResult> };
let queries: string[];
let verificationRows: Record<string, unknown>[];
let queryFailure: Error | null;
let commitFailure: Error | null;
let transactionCount: number;
let migration: typeof import("./paymentMirrorMigration");

beforeEach(async () => {
  jest.resetModules();
  process.env.NODE_ENV = "development";
  delete process.env.SPORT_CENTER_E2E_PAYMENT_EVENTS;
  queries = [];
  verificationRows = [{ ...safetyMarkers }];
  queryFailure = null;
  commitFailure = null;
  transactionCount = 0;

  const { PgDialect } = await import("drizzle-orm/pg-core");
  const dialect = new PgDialect();
  const tx: Transaction = {
    execute: async (query) => {
      const text = dialect.sqlToQuery(query as Parameters<typeof dialect.sqlToQuery>[0]).sql;
      queries.push(text.trim());
      if (queryFailure) {
        const error = queryFailure;
        queryFailure = null;
        throw error;
      }
      return { rows: verificationRows };
    },
  };
  jest.unstable_mockModule("@workspace/db", () => ({
    db: {
      transaction: async (run: (transaction: Transaction) => Promise<QueryResult>) => {
        transactionCount += 1;
        const result = await run(tx);
        if (commitFailure) throw commitFailure;
        return result;
      },
    },
  }));
  // Import actual migration text, while keeping every database operation mocked.
  for (const file of migrationFiles) {
    const source = readFileSync(resolve(process.cwd(), "../../scripts", file), "utf8");
    jest.unstable_mockModule("../../../../scripts/" + file, () => ({ default: source }));
  }
  migration = await import("./paymentMirrorMigration");
});

afterAll(() => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalE2E === undefined) delete process.env.SPORT_CENTER_E2E_PAYMENT_EVENTS;
  else process.env.SPORT_CENTER_E2E_PAYMENT_EVENTS = originalE2E;
});

function expectVerificationOnly() {
  expect(queries.length).toBeGreaterThan(0);
  expect(queries.every((query) => /^SELECT\b/i.test(query))).toBe(true);
  expect(queries.some((query) => query.includes("AS resolver_exists"))).toBe(true);
}

describe("payment mirror startup verification", () => {
  test("verifies pre-provisioned DEV without DDL or backfills, then allows confirmation", async () => {
    const pending = migration.startPaymentMirrorMigration({ verifyOnly: true });
    expect(() => migration.assertPaymentMirrorMigrationReady())
      .toThrow("PAYMENT_MIRROR_MIGRATION_PENDING");

    await pending;
    expectVerificationOnly();
    expect(() => migration.assertPaymentMirrorMigrationReady()).not.toThrow();
    expect(process.env.NODE_ENV).toBe("development");

    await migration.startPaymentMirrorMigration({ verifyOnly: true });
    expect(transactionCount).toBe(1);
  });

  test.each(Object.keys(safetyMarkers))("requires safety marker %s", async (marker) => {
    verificationRows = [{ ...safetyMarkers, [marker]: false }];

    await expect(migration.startPaymentMirrorMigration({ verifyOnly: true }))
      .rejects.toThrow("PAYMENT_MIRROR_MIGRATION_NOT_PROVISIONED");
    expectVerificationOnly();
    expect(() => migration.assertPaymentMirrorMigrationReady())
      .toThrow("PAYMENT_MIRROR_MIGRATION_FAILED");
  });

  test("rejects an absent verification row", async () => {
    verificationRows = [];
    await expect(migration.startPaymentMirrorMigration({ verifyOnly: true }))
      .rejects.toThrow("PAYMENT_MIRROR_MIGRATION_NOT_PROVISIONED");
    expect(() => migration.assertPaymentMirrorMigrationReady())
      .toThrow("PAYMENT_MIRROR_MIGRATION_FAILED");
  });

  test("keeps confirmation blocked when the verification transaction fails to commit", async () => {
    commitFailure = new Error("COMMIT_FAILED");
    await expect(migration.startPaymentMirrorMigration({ verifyOnly: true }))
      .rejects.toThrow("COMMIT_FAILED");
    expectVerificationOnly();
    expect(() => migration.assertPaymentMirrorMigrationReady())
      .toThrow("PAYMENT_MIRROR_MIGRATION_FAILED");
  });

  test("keeps transient failure pending and verifies again before permitting confirmation", async () => {
    queryFailure = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    await expect(migration.startPaymentMirrorMigration({ verifyOnly: true }))
      .rejects.toThrow("connection reset");
    expect(() => migration.assertPaymentMirrorMigrationReady())
      .toThrow("PAYMENT_MIRROR_MIGRATION_PENDING");

    await migration.startPaymentMirrorMigration({ verifyOnly: true });
    expectVerificationOnly();
    expect(transactionCount).toBe(2);
    expect(() => migration.assertPaymentMirrorMigrationReady()).not.toThrow();
  });

  test("preserves default development provisioning behavior", async () => {
    await migration.startPaymentMirrorMigration();
    expect(queries.some((query) => /ALTER TABLE sport_center\.accounting_journals/.test(query))).toBe(true);
    expect(queries.some((query) => /UPDATE sport_center\.accounting_journals aj/.test(query))).toBe(true);
    expect(() => migration.assertPaymentMirrorMigrationReady()).not.toThrow();
  });

  test("preserves default production verification and rejects a missing safety marker", async () => {
    process.env.NODE_ENV = "production";
    verificationRows = [{ ...safetyMarkers, trigger_exists: false }];
    await expect(migration.startPaymentMirrorMigration())
      .rejects.toThrow("PAYMENT_MIRROR_MIGRATION_NOT_PROVISIONED");
    expectVerificationOnly();
    expect(() => migration.assertPaymentMirrorMigrationReady())
      .toThrow("PAYMENT_MIRROR_MIGRATION_FAILED");
  });
});
