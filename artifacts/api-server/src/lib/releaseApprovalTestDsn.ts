export type ReleaseApprovalTestPgConfig = {
  host: "127.0.0.1" | "localhost";
  port: number;
  database: "release_approval_ci";
  user: string;
  password: string;
};

export function parseReleaseApprovalTestDsn(raw: string): ReleaseApprovalTestPgConfig {
  const match = /^(postgres|postgresql):\/\/([^:@/?#\\]+):([^@/?#\\]+)@(127\.0\.0\.1|localhost):([1-9][0-9]{0,4})\/release_approval_ci$/.exec(raw);
  if (!match || match[0] !== raw) throw new Error("RELEASE_APPROVAL_TEST_DATABASE_SCOPE_DENIED");
  let parsed: URL;
  let user: string;
  let password: string;
  try {
    parsed = new URL(raw);
    user = decodeURIComponent(match[2]);
    password = decodeURIComponent(match[3]);
  } catch {
    throw new Error("RELEASE_APPROVAL_TEST_DATABASE_SCOPE_DENIED");
  }
  const port = Number(match[5]);
  const hasControlCharacter = /[\u0000-\u001F\u007F]/;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 ||
      parsed.protocol !== match[1] + ":" || parsed.hostname !== match[4] ||
      parsed.port !== String(port) || parsed.pathname !== "/release_approval_ci" ||
      parsed.search !== "" || parsed.hash !== "" ||
      decodeURIComponent(parsed.username) !== user ||
      decodeURIComponent(parsed.password) !== password ||
      !user || !password || hasControlCharacter.test(user) || hasControlCharacter.test(password)) {
    throw new Error("RELEASE_APPROVAL_TEST_DATABASE_SCOPE_DENIED");
  }
  return { host: match[4] as "127.0.0.1" | "localhost", port, database: "release_approval_ci", user, password };
}
