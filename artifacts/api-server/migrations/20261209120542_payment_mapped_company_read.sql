-- Payment enrichment reads only the identity of active companies already
-- referenced by Sport Center facility ownership mappings. Historical mappings
-- remain readable; the payment query applies its own effective-date window.
BEGIN;

GRANT SELECT (id, code, name, company_name, is_active)
  ON public.companies TO sport_center_app;

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sport_center_app_mapped_company_read ON public.companies;
CREATE POLICY sport_center_app_mapped_company_read
  ON public.companies
  FOR SELECT
  TO sport_center_app
  USING (
    is_active IS TRUE
    AND EXISTS (
      SELECT 1
      FROM sport_center.facility_company_mappings AS fcm
      WHERE fcm.company_id = companies.id
        AND fcm.is_active IS TRUE
    )
  );

COMMIT;
