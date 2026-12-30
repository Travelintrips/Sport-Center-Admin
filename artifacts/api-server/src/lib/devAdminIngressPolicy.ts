// Additional, opt-in ingress for a dedicated Sport Center DEV runtime.
// Never infer the security mode from a request Host header.
export type DevAdminIngressPolicy = { host: string; ids: ReadonlySet<number>; sessionSecret: string; googleAudience: string; proxySecret: string; googleSubjects: ReadonlyMap<string,number> };
const strictRoles = new Set(["owner", "admin", "super_admin"]);

export function readDevAdminIngressPolicy(env: NodeJS.ProcessEnv = process.env): DevAdminIngressPolicy | null {
  const flag = env.SC_DEV_ADMIN_INGRESS_ONLY;
  if (flag === undefined || flag === "" || flag === "false") return null;
  const ids = (env.SC_DEV_ADMIN_INGRESS_IDS ?? "").split(",");
  const parsed = ids.map(Number);
  const secret = env.SC_DEV_ADMIN_INGRESS_SESSION_SECRET ?? "";
  const proxySecret = env.SC_DEV_ADMIN_INGRESS_PROXY_SECRET ?? "";
  const googleSubjects = new Map<string,number>();
  const subjectIds = new Set<number>();
  for (const pair of (env.SC_DEV_ADMIN_INGRESS_GOOGLE_SUBJECTS ?? "").split(",").filter(Boolean)) {
    const parts = pair.split(":");
    const id = Number(parts[0]);
    const sub = parts[1];
    if (parts.length !== 2 || !/^[1-9][0-9]*$/.test(parts[0]) || !parsed.includes(id) || !/^[A-Za-z0-9_-]{1,128}$/.test(sub) || googleSubjects.has(sub) || subjectIds.has(id))
      throw Error("Invalid dedicated DEV Google identity binding");
    googleSubjects.set(sub,id); subjectIds.add(id);
  }
  const audience = env.SC_DEV_ADMIN_INGRESS_GOOGLE_CLIENT_ID ?? "";
  if (flag !== "true" || env.APP_ENV !== "development" || env.NODE_ENV !== "development" ||
      env.ALLOW_DEV_ON_PROD_DB === "true" || !env.SUPABASE_DATABASE_URL_DEV ||
      (env.SUPABASE_DATABASE_URL && env.SUPABASE_DATABASE_URL_DEV === env.SUPABASE_DATABASE_URL) ||
      ids.length !== 3 || !ids.every(id => /^[1-9][0-9]*$/.test(id)) ||
      !parsed.every(Number.isSafeInteger) || new Set(parsed).size !== 3 ||
      !env.SESSION_SECRET || secret.length < 32 || secret === env.SESSION_SECRET ||
      !audience || audience !== audience.trim() || !/^[a-f0-9]{64}$/.test(proxySecret) || proxySecret === secret || proxySecret === env.SESSION_SECRET) {
    throw new Error("Invalid dedicated DEV admin ingress configuration");
  }
  return {host:"sc-dev.travelintrips.co.id", ids:new Set(parsed), sessionSecret:secret, googleAudience:audience,proxySecret,googleSubjects};
}
export const devAdminIngressPolicy = readDevAdminIngressPolicy();
export function isAllowedDevAdmin(policy: DevAdminIngressPolicy, account: { id:number; role:string; accountStatus:string|null }): boolean {
  return policy.ids.has(account.id) && strictRoles.has(account.role) && account.accountStatus === "active";
}
export function allowsDevAdminRole(policy: DevAdminIngressPolicy, user: {userId:number;role:string}): boolean {
  return policy.ids.has(user.userId) && strictRoles.has(user.role);
}
