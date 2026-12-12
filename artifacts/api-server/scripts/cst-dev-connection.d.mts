export declare const CST_DEV_PROJECT_REF: string;
export declare const CST_DEV_SHARED_POOLER_HOST: string;
export declare function normalizeCstDevTransactionPooler(raw: string): {
  connectionString: string;
  source: "dedicated" | "shared";
};