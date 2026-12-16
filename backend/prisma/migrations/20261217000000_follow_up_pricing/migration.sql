-- F19: let a clinic price a follow-up below a first visit, and let a clinician
-- set their own follow-up rate.
--
-- Both columns are nullable on purpose. A default would make "this clinic has
-- not decided" indistinguishable from "this clinic chose the same price", and
-- the fallback chain in resolveVisitPrice needs that distinction. Null means
-- "fall through to the next rule"; a stored 0 is a real decision and is kept.
ALTER TABLE "Service" ADD COLUMN "followUpPrice" DECIMAL(10,2);

ALTER TABLE "ProviderService" ADD COLUMN "followUpPriceOverride" DECIMAL(10,2);
