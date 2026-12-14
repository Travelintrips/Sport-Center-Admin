export function shouldAllowReadOnlyDevGoogleAdminLogin(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.APP_ENV === "development" &&
    env.NODE_ENV === "development" &&
    env.SC_DEV_GOOGLE_LOGIN_READONLY_EMAIL_FALLBACK === "true";
}
