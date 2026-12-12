import { test, expect } from "@jest/globals";
import { parseReleaseApprovalTestDsn } from "../releaseApprovalTestDsn.js";

test("fixture DSN parser returns explicit validated pg connection fields", () => {
  const raw = "postgresql://postgres:fixture-only@127.0.0.1:5432/release_approval_ci";
  expect(parseReleaseApprovalTestDsn(raw)).toEqual({
    host: "127.0.0.1",
    port: 5432,
    database: "release_approval_ci",
    user: "postgres",
    password: "fixture-only",
  });
});

test("fixture DSN parser safely decodes encoded credentials without treating them as URL delimiters", () => {
  const raw = "postgresql://postgres:fixture%3Fonly%23secret@localhost:5432/release_approval_ci";
  expect(parseReleaseApprovalTestDsn(raw)).toEqual({
    host: "localhost",
    port: 5432,
    database: "release_approval_ci",
    user: "postgres",
    password: "fixture?only#secret",
  });
});

test("fixture DSN parser rejects query, fragment, wrong host, wrong database, protocol and port", () => {
  const valid = "postgresql://postgres:fixture-only@127.0.0.1:5432/release_approval_ci";
  for (const raw of [
    valid + "?host=attacker.example",
    valid + "#host=attacker.example",
    valid.replace("127.0.0.1","attacker.example"),
    valid.replace("/release_approval_ci","/postgres"),
    valid.replace("postgresql:","https:"),
    valid.replace(":5432/",":99999/"),
    valid.replace("fixture-only",""),
    valid.replace("://postgres:","://postgres%00admin:"),
    valid.replace("fixture-only","fixture%00only"),
    valid.replace("fixture-only","fixture%0Aonly"),
    valid.replace("fixture-only","fixture%7Fonly"),
    valid.replace("fixture-only","fixture\nonly"),
    valid.replace("fixture-only","fixture\ronly"),
    valid.replace("fixture-only","fixture\tonly"),
    valid.replace("://postgres:","://postgres%0Aadmin:"),
    "postgresql://postgres:fixture-only?host=127.0.0.1:5432/release_approval_ci",
  ]) {
    expect(() => parseReleaseApprovalTestDsn(raw)).toThrow("RELEASE_APPROVAL_TEST_DATABASE_SCOPE_DENIED");
  }
});
