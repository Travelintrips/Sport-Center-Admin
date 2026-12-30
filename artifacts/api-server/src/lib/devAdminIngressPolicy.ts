// Additional, opt-in ingress for a dedicated Sport Center DEV runtime.
// Never infer the security mode from a request Host header.
export type DevAdminIngressPolicy = { host: string; ids: ReadonlySet<number>; sessionSecret: string; googleAudience: string };
const strictRoles = new Set(["owner", "admin", "super_admin"]);

export function readDevAdminIngressPolicy(env: NodeJS.ProcessEnv = process.env): DevAdminIngressPolicy | null {
  const flag = env.SC_DEV_ADMIN_INGRESS_ONLY;
  if (flag === undefined || flag === "" || flag === "false") return null;
  const ids = (env.SC_DEV_ADMIN_INGRESS_IDS ?? "").split(",");
  const parsed = ids.map(Number);
  const secret = env.SC_DEV_ADMIN_INGRESS_SESSION_SECRET ?? "";
  const audience = env.SC_DEV_ADMIN_INGRESS_GOOGLE_CLIENT_ID ?? "";
  if (flag !== "true" || env.APP_ENV !== "development" || env.NODE_ENV !== "development" ||
      env.ALLOW_DEV_ON_PROD_DB === "true" || !env.SUPABASE_DATABASE_URL_DEV ||
      (env.SUPABASE_DATABASE_URL && env.SUPABASE_DATABASE_URL_DEV === env.SUPABASE_DATABASE_URL) ||
      ids.length !== 3 || !ids.every(id => /^[1-9][0-9]*$/.test(id)) ||
      !parsed.every(Number.isSafeInteger) || new Set(parsed).size !== 3 ||
      !env.SESSION_SECRET || secret.length < 32 || secret === env.SESSION_SECRET ||
      !audience || audience !== audience.trim()) {
    throw new Error("Invalid dedicated DEV admin ingress configuration");
  }
  return {host:"sc-dev.travelintrips.co.id", ids:new Set(parsed), sessionSecret:secret, googleAudience:audience};
}
export const devAdminIngressPolicy = readDevAdminIngressPolicy();
export function isAllowedDevAdmin(policy: DevAdminIngressPolicy, account: { id:number; role:string; accountStatus:string|null }): boolean {
  return policy.ids.has(account.id) && strictRoles.has(account.role) && account.accountStatus === "active";
}
export function allowsDevAdminRole(policy: DevAdminIngressPolicy, user: {userId:number;role:string}): boolean {
  return policy.ids.has(user.userId) && strictRoles.has(user.role);
}
