import { describe, expect, it } from "@jest/globals";
import { shouldAllowReadOnlyDevGoogleAdminLogin } from "./adminGoogleReadOnlyFallback";

describe("read-only DEV Google admin login fallback", () => {
  it("allows verified-email fallback only when both DEV guards are explicit", () => {
    expect(shouldAllowReadOnlyDevGoogleAdminLogin({
      APP_ENV: "development",
      NODE_ENV: "development",
      SC_DEV_GOOGLE_LOGIN_READONLY_EMAIL_FALLBACK: "true",
    })).toBe(true);
  });

  it.each([
    { APP_ENV: "production", NODE_ENV: "production", SC_DEV_GOOGLE_LOGIN_READONLY_EMAIL_FALLBACK: "true" },
    { APP_ENV: "development", NODE_ENV: "production", SC_DEV_GOOGLE_LOGIN_READONLY_EMAIL_FALLBACK: "true" },
    { APP_ENV: "development", NODE_ENV: "development", SC_DEV_GOOGLE_LOGIN_READONLY_EMAIL_FALLBACK: "false" },
    { APP_ENV: "development", NODE_ENV: "development" },
  ])("fails closed outside the explicit DEV setting", (env) => {
    expect(shouldAllowReadOnlyDevGoogleAdminLogin(env)).toBe(false);
  });
});
