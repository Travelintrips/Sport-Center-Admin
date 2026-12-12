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

test("fixture DSN parser rejects query, fragment, wrong host, wrong database, protocol, port and credential controls", () => {
  const valid = "postgresql://postgres:fixture-only@127.0.0.1:5432/release_approval_ci";
  const controlCharacters = ["\\u0000", "\\n", "\\r", "\\t", "\\u007f"];
  const controlCases = controlCharacters.flatMap((control) => {
    const encoded = encodeURIComponent(control);
    return [
      valid.replace("fixture-only", "fixture" + control + "only"),
      valid.replace("://postgres:", "://postgres" + control + "admin:"),
      valid.replace("fixture-only", "fixture" + encoded + "only"),
      valid.replace("://postgres:", "://postgres" + encoded + "admin:"),
    ];
  });
  for (const raw of [
    ...controlCases,
    valid + "?host=attacker.example",
    valid + "#host=attacker.example",
    valid.replace("127.0.0.1","attacker.example"),
    valid.replace("/release_approval_ci","/postgres"),
    valid.replace("postgresql:","https:"),
    valid.replace(":5432/",":99999/"),
    valid.replace("fixture-only",""),
    "postgresql://postgres:fixture-only?host=127.0.0.1:5432/release_approval_ci",
  ]) {
    expect(() => parseReleaseApprovalTestDsn(raw)).toThrow("RELEASE_APPROVAL_TEST_DATABASE_SCOPE_DENIED");
  }
});
