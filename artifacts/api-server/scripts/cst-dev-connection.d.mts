export declare const CST_DEV_PROJECT_REF: string;
export declare const CST_DEV_SHARED_POOLER_HOST: string;
export declare function normalizeCstDevTransactionPooler(raw: string, options?: { ciRoleOnly?: boolean }): {
  connectionString: string;
  source: "dedicated" | "shared";
};
export declare function createCstDevTransactionPoolerClientConfig(raw: string, options?: { ciRoleOnly?: boolean }): {
  connectionString: string;
  ssl: { ca: string; rejectUnauthorized: true };
  connectionTimeoutMillis: number;
  statement_timeout: number;
  query_timeout: number;
};
