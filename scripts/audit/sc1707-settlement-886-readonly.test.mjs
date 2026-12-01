import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const sql = readFileSync(
  fileURLToPath(new URL("./sc1707-settlement-886-readonly.sql", import.meta.url)),
  "utf8",
);

test("Issue #886 audit does not mutate financial rows or bypass posted guards", () => {
  assert.match(sql, /BEGIN TRANSACTION READ ONLY;/i);
  assert.match(sql, /\bCOMMIT;/i);
  const withoutComments = sql.split("\n").filter(line => !line.trimStart().startsWith("--")).join("\n");
  assert.doesNotMatch(withoutComments, /\b(?:INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|GRANT|REVOKE|CALL|PERFORM)\b/i);
  assert.doesNotMatch(sql, /(?:session_replication_role|disable trigger|set_config\s*\()/i);
});

test("Issue #886 audit checks the bank row, posted batch, item dates and reversal references", () => {
  for (const evidence of [
    "434462", "5738", "reversal_of_id", "expected_settlement_date",
    "reversal_journal_count", "wrong_settlement_date_items",
    "834,843,853,858",
  ]) {
    assert.ok(sql.includes(evidence), `Missing audit evidence: ${evidence}`);
  }
});
