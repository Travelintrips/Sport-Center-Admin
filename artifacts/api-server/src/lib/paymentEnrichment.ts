import { createHash } from "node:crypto";
import {
  db,
  paymentSettlementConfigsTable,
  bankImportSourceMappingsTable,
  paymentsTable,
  settingsTable,
} from "@workspace/db";
import { and, desc, eq, lte, gte, isNull, or, sql } from "drizzle-orm";
import type { Booking, Payment } from "@workspace/db";
import { createPaymentProviderId, createPaymentProviderOrderId, normalizeProviderName } from "./paymentMetadata";
import type { PaymentProvider } from "./paymentProvider";
import {
  resolvePaymentCompanyEvidence,
  resolveEffectiveFacilityCompanyMapping,
  type PaymentCompanyEvidence,
  type PaymentCompanyResolution,
} from "./paymentCompanyResolution";

export type SettlementProvider = "mandiri_direct" | "paylabs" | "unknown";
export type { PaymentCompanyEvidence, PaymentCompanyResolution } from "./paymentCompanyResolution";

export type PaymentEnrichment = {
  companyId: number | null;
  settlementRuleVersion: string | null;
  settlementSource: string | null;
  settlementCalculationMethod: string | null;
  fixedProviderFee: number;
  feeTaxRate: number;
  mdrRate: number;
  mdrAmount: number;
  netAmount: number | null;
  companyEvidenceSource: PaymentCompanyResolution["evidenceSource"];
  companyEvidenceReference: string | null;
  companyDeterministic: boolean;
  bankAccountId: string | null;
  bankAccountEvidenceSource: "effective_settlement_config" | "default_center_settings" | "none";
  paidAt: Date | null;
  expectedSettlementDate: string | null;
};

export type PaymentEnrichmentOptions = {
  /**
   * Explicit company context is deliberately lower priority than the booking
   * relation. It is used for confirmation/replay when the payment already has
   * a trusted company snapshot but the booking relation is no longer
   * available.
   */
  facilityCompanyId?: number | null;
  merchantCompanyId?: number | null;
  sourcePaymentCompanyId?: number | null;
  explicitCompanyId?: number | null;
  /**
   * Keep the effective-date decision stable across the company, account and
   * expected-date resolver calls. Normally this is derived from paidAt.
   */
  effectiveDate?: string | null;
  settlementConfig?: {
    companyId: number;
    providerCode: SettlementProvider;
    bankAccountId: string;
    effectiveFrom: string;
    effectiveUntil?: string | null;
    settlementDelayBusinessDays: number;
  } | null;
};

export function computeCanonicalMdrSnapshot(input: {
  provider: SettlementProvider;
  effectiveDate: string | null;
  configuredRate: number;
  amount: number;
  source?: string | null;
  calculationMethod?: string | null;
  fixedProviderFee?: number;
  feeTaxRate?: number;
}): { mdrRate: number; mdrAmount: number; netAmount: number } {
  const configuredRate = Number(input.configuredRate ?? 0);
  const fixedProviderFee = Number(input.fixedProviderFee ?? 0);
  const feeTaxRate = Number(input.feeTaxRate ?? 0);
  const isExpandedZeroMdrMandiriQris =
    input.provider === "mandiri_direct" &&
    input.effectiveDate != null &&
    input.effectiveDate >= "2026-10-01" &&
    input.source === "OWNER_APPROVED" &&
    input.calculationMethod === "percentage_of_gross" &&
    Math.abs(configuredRate - 0.007) < 0.0000001 &&
    fixedProviderFee === 0 &&
    feeTaxRate === 0;

  const mdrRate = isExpandedZeroMdrMandiriQris && input.amount <= 100000
    ? 0
    : configuredRate;
  const mdrAmount = Math.round(input.amount * mdrRate * 100) / 100;
  return {
    mdrRate,
    mdrAmount,
    netAmount: Math.max(0, Math.round((input.amount - mdrAmount) * 100) / 100),
  };
}

export function paymentEffectiveDate(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

async function isBusinessDay(date: string): Promise<boolean> {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day === 0 || day === 6) return false;
  const rows = await db.execute(sql`
    SELECT is_business_day
      FROM sport_center.payment_business_calendar
     WHERE calendar_date = ${date}
     LIMIT 1
  `).catch(() => ({ rows: [] }));
  const row = (rows as any).rows?.[0];
  return row?.is_business_day == null ? true : Boolean(row.is_business_day);
}

async function addBusinessDays(date: string, days: number): Promise<string> {
  let cursor = date;
  let remaining = Math.max(0, days);
  while (remaining > 0) {
    cursor = addDays(cursor, 1);
    if (await isBusinessDay(cursor)) remaining--;
  }
  return cursor;
}

export async function validateCompanyId(companyId: number | null | undefined): Promise<boolean> {
  if (companyId == null || !Number.isInteger(companyId)) return false;
  const result = await db.execute(sql`
    SELECT 1
      FROM public.companies
     WHERE id = ${companyId}
       AND is_active = true
     LIMIT 1
  `).catch(() => ({ rows: [] }));
  return Boolean((result as any).rows?.[0]);
}

async function getPublicCompany(companyId: number | null | undefined): Promise<{
  id: number;
  code: string;
  name: string;
} | null> {
  if (companyId == null || !Number.isInteger(companyId)) return null;
  const result = await db.execute(sql`
    SELECT id, code, COALESCE(name, company_name, code) AS name
      FROM public.companies
     WHERE id = ${companyId}
       AND is_active = true
     LIMIT 1
  `).catch(() => ({ rows: [] }));
  const row = (result as any).rows?.[0];
  return row
    ? { id: Number(row.id), code: String(row.code), name: String(row.name) }
    : null;
}

export async function validateSettlementBankAccount(
  companyId: number | null | undefined,
  bankAccountId: string | null | undefined,
): Promise<boolean> {
  if (companyId == null || !bankAccountId?.trim()) return false;
  const result = await db
    .select({ id: paymentSettlementConfigsTable.id })
    .from(paymentSettlementConfigsTable)
    .where(and(
      eq(paymentSettlementConfigsTable.companyId, companyId),
      eq(paymentSettlementConfigsTable.bankAccountId, bankAccountId.trim()),
      eq(paymentSettlementConfigsTable.isActive, true),
    ))
    .limit(1)
    .catch(() => []);
  return Boolean(result[0]);
}

export async function resolvePaymentCompany(
  booking: Pick<Booking, "payerType" | "companyCustomerId" | "companyInvoiceId"> & { facilityId?: number | null },
  options?: Pick<
    PaymentEnrichmentOptions,
    "facilityCompanyId" | "merchantCompanyId" | "sourcePaymentCompanyId" | "explicitCompanyId" | "effectiveDate"
  >,
): Promise<PaymentCompanyResolution> {
  const candidates: PaymentCompanyEvidence[] = [];

  const addPublicCompanyEvidence = async (
    companyId: number | null | undefined,
    evidenceSource: PaymentCompanyEvidence["evidenceSource"],
    evidenceReference: string,
    effectiveDate?: string | null,
  ) => {
    const company = await getPublicCompany(companyId);
    if (!company) return;
    candidates.push({
      companyId: company.id,
      companyCode: company.code,
      companyName: company.name,
      evidenceSource,
      evidenceReference,
      effectiveDate,
    });
  };

  if (options?.sourcePaymentCompanyId != null) {
    await addPublicCompanyEvidence(
      options.sourcePaymentCompanyId,
      "source_payment_company",
      `source_payment.company_id:${options.sourcePaymentCompanyId}`,
      options.effectiveDate,
    );
  }

  // companyCustomerId/company_invoice_id currently reference the legacy
  // Sport Center user model. They are intentionally not treated as public
  // company IDs until an explicit validated bridge exists.

  if (options?.facilityCompanyId != null) {
    await addPublicCompanyEvidence(
      options.facilityCompanyId,
      "facility_ownership",
      "validated_facility_context",
      options.effectiveDate,
    );
  }

  if (booking.facilityId != null && options?.effectiveDate) {
    const mappingRows = await db.execute(sql`
      SELECT fcm.id, fcm.facility_id, fcm.company_id,
             c.code AS company_code,
             COALESCE(c.name, c.company_name, c.code) AS company_name,
             fcm.effective_from::text, fcm.effective_until::text, fcm.is_active
        FROM sport_center.facility_company_mappings fcm
        JOIN public.companies c ON c.id = fcm.company_id AND c.is_active = true
       WHERE fcm.facility_id = ${booking.facilityId}
         AND fcm.is_active = true
         AND fcm.effective_from <= ${options.effectiveDate}::date
         AND (fcm.effective_until IS NULL OR fcm.effective_until >= ${options.effectiveDate}::date)
       ORDER BY fcm.effective_from DESC, fcm.id DESC
    `).catch(() => ({ rows: [] }));
    const mapping = resolveEffectiveFacilityCompanyMapping(
      ((mappingRows as any).rows ?? []).map((row: any) => ({
        id: Number(row.id),
        facilityId: Number(row.facility_id),
        companyId: Number(row.company_id),
        companyCode: String(row.company_code),
        companyName: String(row.company_name),
        effectiveFrom: String(row.effective_from),
        effectiveUntil: row.effective_until == null ? null : String(row.effective_until),
        isActive: Boolean(row.is_active),
      })),
      options.effectiveDate,
    );
    if (mapping) {
      candidates.push({
        companyId: mapping.companyId,
        companyCode: mapping.companyCode,
        companyName: mapping.companyName,
        evidenceSource: "facility_company_mapping",
        evidenceReference: `mapping:${mapping.id}:facility:${mapping.facilityId}`,
        effectiveDate: options.effectiveDate,
      });
    }
  }

  if (options?.merchantCompanyId != null) {
    await addPublicCompanyEvidence(
      options.merchantCompanyId,
      "validated_explicit_configuration",
      "validated_merchant_context",
      options.effectiveDate,
    );
  }

  if (options?.explicitCompanyId != null) {
    await addPublicCompanyEvidence(
      options.explicitCompanyId,
      "validated_explicit_configuration",
      "validated_explicit_context",
      options.effectiveDate,
    );
  }

  // Personal bookings do not carry a company-customer relation. Resolve their
  // merchant company from the active settlement configuration for the center's
  // configured receiving account instead of rejecting the payment with a
  // missing-company error. This remains deterministic: only one active public
  // company may own the effective receiving-account configuration.
  if (candidates.length === 0 && options?.effectiveDate) {
    const [settings] = await db
      .select({ bankAccount: settingsTable.bankAccount })
      .from(settingsTable)
      .limit(1);
    const receivingAccount = settings?.bankAccount?.trim();
    if (receivingAccount) {
      const settlementRows = await db.execute(sql`
        SELECT
          psc.company_id,
          c.code AS company_code,
          COALESCE(c.name, c.company_name, c.code) AS company_name
        FROM sport_center.payment_settlement_configs psc
        JOIN public.companies c
          ON c.id = psc.company_id
         AND c.is_active = true
        WHERE psc.bank_account_id = ${receivingAccount}
          AND psc.is_active = true
          AND psc.effective_from <= ${options.effectiveDate}::date
          AND (
            psc.effective_until IS NULL
            OR psc.effective_until >= ${options.effectiveDate}::date
          )
      `).catch(() => ({ rows: [] }));
      const rows = ((settlementRows as any).rows ?? []) as Array<{
        company_id: number;
        company_code: string;
        company_name: string;
      }>;
      const uniqueCompanyIds = [...new Set(rows.map((row) => Number(row.company_id)))];
      if (uniqueCompanyIds.length === 1) {
        const row = rows.find((candidate) => Number(candidate.company_id) === uniqueCompanyIds[0]);
        if (row) {
          candidates.push({
            companyId: Number(row.company_id),
            companyCode: String(row.company_code),
            companyName: String(row.company_name),
            evidenceSource: "merchant_settlement_configuration",
            evidenceReference: `active_receiving_account:${options.effectiveDate}`,
            effectiveDate: options.effectiveDate,
          });
        }
      }
    }
  }

  return resolvePaymentCompanyEvidence(candidates);
}

export async function resolveSettlementBankAccount(
  companyId: number | null,
  provider: SettlementProvider,
  paidAt: Date | null,
  options?: Pick<PaymentEnrichmentOptions, "effectiveDate" | "settlementConfig">,
): Promise<{ bankAccountId: string | null; evidenceSource: "effective_settlement_config" | "none" }> {
  if (companyId == null || !paidAt) return { bankAccountId: null, evidenceSource: "none" };
  const effectiveDate = options?.effectiveDate ?? paymentEffectiveDate(paidAt);
  const configured = options?.settlementConfig;
  if (
    configured &&
    configured.companyId === companyId &&
    configured.providerCode === provider &&
    configured.effectiveFrom <= effectiveDate &&
    (!configured.effectiveUntil || configured.effectiveUntil >= effectiveDate) &&
    configured.bankAccountId.trim()
  ) {
    return { bankAccountId: configured.bankAccountId.trim(), evidenceSource: "effective_settlement_config" };
  }
  const rows = await db
    .select({
      bankAccountId: paymentSettlementConfigsTable.bankAccountId,
    })
    .from(paymentSettlementConfigsTable)
    .where(and(
      eq(paymentSettlementConfigsTable.companyId, companyId),
      eq(paymentSettlementConfigsTable.providerCode, provider),
      eq(paymentSettlementConfigsTable.isActive, true),
      lte(paymentSettlementConfigsTable.effectiveFrom, effectiveDate),
      or(
        isNull(paymentSettlementConfigsTable.effectiveUntil),
        gte(paymentSettlementConfigsTable.effectiveUntil, effectiveDate),
      ),
    ))
    .orderBy(desc(paymentSettlementConfigsTable.effectiveFrom))
    .limit(1)
    .catch(() => []);
  return rows[0]?.bankAccountId
    ? { bankAccountId: rows[0].bankAccountId, evidenceSource: "effective_settlement_config" }
    : { bankAccountId: null, evidenceSource: "none" };
}

export async function resolveExpectedSettlementDate(
  provider: SettlementProvider,
  paidAt: Date | null,
  companyId: number | null,
  bankAccountId: string | null,
  options?: Pick<PaymentEnrichmentOptions, "effectiveDate" | "settlementConfig">,
): Promise<string | null> {
  if (!paidAt || companyId == null || !bankAccountId) return null;
  const paidDate = options?.effectiveDate ?? paymentEffectiveDate(paidAt);
  const configured = options?.settlementConfig;
  if (
    configured &&
    configured.companyId === companyId &&
    configured.providerCode === provider &&
    configured.bankAccountId === bankAccountId &&
    configured.effectiveFrom <= paidDate &&
    (!configured.effectiveUntil || configured.effectiveUntil >= paidDate)
  ) {
    return addBusinessDays(paidDate, configured.settlementDelayBusinessDays);
  }
  const rows = await db
    .select({ delay: paymentSettlementConfigsTable.settlementDelayBusinessDays })
    .from(paymentSettlementConfigsTable)
    .where(and(
      eq(paymentSettlementConfigsTable.companyId, companyId),
      eq(paymentSettlementConfigsTable.providerCode, provider),
      eq(paymentSettlementConfigsTable.bankAccountId, bankAccountId),
      eq(paymentSettlementConfigsTable.isActive, true),
      lte(paymentSettlementConfigsTable.effectiveFrom, paidDate),
      or(
        isNull(paymentSettlementConfigsTable.effectiveUntil),
        gte(paymentSettlementConfigsTable.effectiveUntil, paidDate),
      ),
    ))
    .orderBy(desc(paymentSettlementConfigsTable.effectiveFrom))
    .limit(1)
    .catch(() => []);
  if (!rows[0]) return null;
  return addBusinessDays(paidDate, rows[0].delay);
}

export async function enrichPayment(
  booking: Pick<Booking, "payerType" | "companyCustomerId" | "companyInvoiceId"> & { facilityId?: number | null },
  provider: SettlementProvider,
  paidAt: Date | null,
  options?: PaymentEnrichmentOptions,
): Promise<PaymentEnrichment> {
  const company = await resolvePaymentCompany(booking, {
    ...options,
    effectiveDate: options?.effectiveDate ?? (paidAt ? paymentEffectiveDate(paidAt) : null),
  });
  const account = await resolveSettlementBankAccount(company.companyId, provider, paidAt, options);
  const expectedSettlementDate = await resolveExpectedSettlementDate(
    provider,
    paidAt,
    company.companyId,
    account.bankAccountId,
    options,
  );

  let settlementRuleVersion: string | null = null;
  let settlementSource: string | null = null;
  let settlementCalculationMethod: string | null = null;
  let fixedProviderFee = 0;
  let feeTaxRate = 0;
  let mdrRate = 0;
  let mdrAmount = 0;
  let netAmount: number | null = null;
  const effectiveDate = options?.effectiveDate ?? (paidAt ? paymentEffectiveDate(paidAt) : null);

  if (company.companyId != null && account.bankAccountId && effectiveDate) {
    const result = await db.execute(sql`
      SELECT
        mdr_rate,
        fixed_provider_fee,
        fee_tax_rate,
        source,
        rule_version,
        calculation_method
      FROM sport_center.payment_settlement_configs
      WHERE company_id = ${company.companyId}
        AND provider_code = ${provider}
        AND bank_account_id = ${account.bankAccountId}
        AND is_active = true
        AND effective_from <= ${effectiveDate}::date
        AND (effective_until IS NULL OR effective_until >= ${effectiveDate}::date)
      ORDER BY effective_from DESC, id DESC
      LIMIT 1
    `).catch(() => ({ rows: [] }));

    const rawRule = (result as any).rows?.[0] ?? null;
    const rule = rawRule ? {
      mdrRate: rawRule.mdr_rate,
      fixedProviderFee: rawRule.fixed_provider_fee,
      feeTaxRate: rawRule.fee_tax_rate,
      source: rawRule.source,
      ruleVersion: rawRule.rule_version,
      calculationMethod: rawRule.calculation_method,
    } : null;
    if (rule) {
      settlementRuleVersion = rule.ruleVersion ?? null;
      settlementSource = rule.source ?? null;
      settlementCalculationMethod = rule.calculationMethod ?? null;
      const configuredRate = Number(rule.mdrRate ?? 0);
      const fixedFee = Number(rule.fixedProviderFee ?? 0);
      const configuredFeeTaxRate = Number(rule.feeTaxRate ?? 0);
      fixedProviderFee = fixedFee;
      feeTaxRate = configuredFeeTaxRate;

      if (
        provider === "mandiri_direct" &&
        effectiveDate >= "2026-10-01" &&
        String(rule.source ?? "") === "OWNER_APPROVED" &&
        String(rule.calculationMethod ?? "") === "percentage_of_gross" &&
        Math.abs(configuredRate - 0.007) < 0.0000001 &&
        fixedFee === 0 &&
        configuredFeeTaxRate === 0
      ) {
        // BI expanded zero-MDR threshold for this approved Sport Center QRIS rule.
        // The amount-specific snapshot is filled by the caller because enrichment
        // intentionally does not know the payment amount.
        mdrRate = configuredRate;
      } else {
        mdrRate = configuredRate;
      }
    }
  }

  return {
    companyId: company.companyId,
    settlementRuleVersion,
    settlementSource,
    settlementCalculationMethod,
    fixedProviderFee,
    feeTaxRate,
    mdrRate,
    mdrAmount,
    netAmount,
    companyEvidenceSource: company.evidenceSource,
    companyEvidenceReference: company.evidenceReference,
    companyDeterministic: company.deterministic,
    bankAccountId: account.bankAccountId,
    bankAccountEvidenceSource: account.evidenceSource,
    paidAt,
    expectedSettlementDate,
  };
}

/**
 * Resolve the account that must be present on every payment row.
 *
 * Company/provider settlement configuration remains the preferred source.
 * Consumer/manual payments and legacy configurations fall back to the
 * Sport Center receiving account. Returning null is never allowed for a
 * payment write.
 */
export async function resolveRequiredPaymentEnrichment(
  booking: Pick<Booking, "payerType" | "companyCustomerId" | "companyInvoiceId"> & { facilityId?: number | null },
  provider: SettlementProvider,
  paidAt: Date | null,
  options?: PaymentEnrichmentOptions,
): Promise<PaymentEnrichment & { companyId: number; bankAccountId: string }> {
  const enrichment = await enrichPayment(booking, provider, paidAt, options);
  if (
    enrichment.companyId == null ||
    !Number.isInteger(enrichment.companyId) ||
    enrichment.companyId <= 0
  ) {
    throw new Error("PAYMENT_COMPANY_ID_REQUIRED");
  }
  const companyId = enrichment.companyId;
  const configuredBankAccountId = enrichment.bankAccountId?.trim();
  if (configuredBankAccountId && configuredBankAccountId.toLowerCase() !== "unknown") {
    return {
      ...enrichment,
      companyId,
      bankAccountId: configuredBankAccountId,
    };
  }

  const [settings] = await db
    .select({ bankAccount: settingsTable.bankAccount })
    .from(settingsTable)
    .limit(1);
  const bankAccountId = settings?.bankAccount?.trim() || null;
  if (!bankAccountId || bankAccountId.toLowerCase() === "unknown") {
    throw new Error("RECEIVING_BANK_ACCOUNT_NOT_CONFIGURED");
  }

  return {
    ...enrichment,
    companyId,
    bankAccountId,
    bankAccountEvidenceSource: "default_center_settings",
  };
}

export async function preparePaymentBankAccountUpdate(
  payment: Payment,
  booking: Pick<Booking, "payerType" | "companyCustomerId" | "companyInvoiceId"> & { facilityId?: number | null },
  provider: SettlementProvider = payment.paymentProvider ?? "unknown",
  paidAt: Date | null = payment.paidAt ?? payment.confirmedAt ?? null,
): Promise<Partial<Payment> | null> {
  const normalizedProvider = provider;
  const providerId = payment.providerId?.trim()
    || createPaymentProviderId(normalizedProvider, payment.providerTradeNo ?? payment.providerReference ?? payment.merchantTradeNo);
  const providerOrderId = payment.providerOrderId?.trim()
    || createPaymentProviderOrderId(
      normalizedProvider,
      payment.merchantTradeNo ?? payment.providerTradeNo ?? payment.providerReference,
    );
  const providerName = payment.providerName?.trim().toLowerCase() === "unknown"
    ? normalizeProviderName(normalizedProvider)
    : payment.providerName?.trim() || normalizeProviderName(normalizedProvider);
  if (
    Number.isInteger(payment.companyId) &&
    Number(payment.companyId) > 0 &&
    payment.bankAccountId?.trim() &&
    payment.bankAccountId.trim().toLowerCase() !== "unknown" &&
    payment.providerId?.trim() &&
    payment.providerName?.trim() &&
    payment.providerName.trim().toLowerCase() !== "unknown" &&
    payment.providerOrderId?.trim()
  ) return null;

  const enrichment = await resolveRequiredPaymentEnrichment(booking, provider, paidAt, {
    sourcePaymentCompanyId: payment.companyId,
    explicitCompanyId: payment.companyId,
    effectiveDate: paidAt ? paymentEffectiveDate(paidAt) : null,
  });
  return {
    companyId: payment.companyId ?? enrichment.companyId,
    bankAccountId: enrichment.bankAccountId,
    paymentProvider: normalizedProvider,
    providerName,
    providerId,
    providerOrderId,
    expectedSettlementDate: payment.expectedSettlementDate ?? enrichment.expectedSettlementDate,
    paidAt: payment.paidAt ?? enrichment.paidAt,
    updatedAt: new Date(),
  };
}

export async function ensurePaymentBankAccount(
  payment: Payment,
  booking: Pick<Booking, "payerType" | "companyCustomerId" | "companyInvoiceId"> & { facilityId?: number | null },
  provider: SettlementProvider = payment.paymentProvider ?? "unknown",
  paidAt: Date | null = payment.paidAt ?? payment.confirmedAt ?? null,
): Promise<Payment> {
  const update = await preparePaymentBankAccountUpdate(payment, booking, provider, paidAt);
  if (!update) return payment;
  const [updated] = await db.update(paymentsTable).set(update)
    .where(eq(paymentsTable.id, payment.id)).returning();
  if (!updated?.bankAccountId?.trim()) {
    throw new Error(`PAYMENT_BANK_ACCOUNT_REQUIRED:${payment.id}`);
  }
  return updated;
}

export async function resolveBankImportSource(
  sourceId: string,
  worksheetName?: string,
): Promise<{
  companyId: number;
  bankAccountId: string;
  providerName: string | null;
} | null> {
  const rows = await db
    .select({
      companyId: bankImportSourceMappingsTable.companyId,
      bankAccountId: bankImportSourceMappingsTable.bankAccountId,
      providerName: bankImportSourceMappingsTable.providerName,
    })
    .from(bankImportSourceMappingsTable)
    .where(and(
      eq(bankImportSourceMappingsTable.sourceType, "google_sheet"),
      eq(bankImportSourceMappingsTable.sourceId, sourceId),
      eq(bankImportSourceMappingsTable.isActive, true),
      or(
        eq(bankImportSourceMappingsTable.worksheetName, worksheetName ?? ""),
        isNull(bankImportSourceMappingsTable.worksheetName),
      ),
    ))
    .orderBy(desc(bankImportSourceMappingsTable.worksheetName))
    .limit(1)
    .catch(() => []);
  const mapping = rows[0];
  if (
    !mapping ||
    !(await validateCompanyId(mapping.companyId)) ||
    !(await validateSettlementBankAccount(mapping.companyId, mapping.bankAccountId))
  ) return null;
  return mapping;
}

export async function getEnvironmentIdentity(companyId?: number | null, marker?: string) {
  const rawUrl = process.env.NODE_ENV === "production"
    ? process.env.SUPABASE_DATABASE_URL ?? ""
    : process.env.SUPABASE_DATABASE_URL_DEV ?? "";
  let host = "unconfigured";
  try {
    host = new URL(rawUrl).hostname;
  } catch {
    // Do not expose malformed connection strings.
  }
  const projectReference = host.match(/([a-z0-9]{20,})/)?.[1] ?? null;
  const databaseFingerprint = createHash("sha256").update(`${host}|${process.env.NODE_ENV ?? "unknown"}`).digest("hex").slice(0, 12);
  let uatMarkerActive = false;
  if (marker) {
    const result = await db.execute(sql`
      SELECT EXISTS(
               SELECT 1
                 FROM sport_center.sport_payments
                WHERE uat_marker = ${marker}
             )
          OR EXISTS(
               SELECT 1
                 FROM sport_center.bank_mutations
                WHERE uat_marker = ${marker}
             ) AS active
    `).catch(() => ({ rows: [] }));
    uatMarkerActive = Boolean((result as any).rows?.[0]?.active);
  }
  return {
    appEnv: process.env.NODE_ENV ?? "unknown",
    databaseHost: host,
    projectReference,
    databaseFingerprint,
    companyId: companyId ?? null,
    uatMarkerActive,
    sourceSchema: "sport_center",
  };
}