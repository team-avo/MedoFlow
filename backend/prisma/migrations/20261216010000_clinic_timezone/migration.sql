-- F20: the clinic's own time zone.
--
-- Until now the only zone in the schema was Location.timezone, and the
-- frontend read NEXT_PUBLIC_DISPLAY_TIMEZONE or, unset, whatever zone the
-- viewer's laptop happened to be in. That is what confused Khush: the clinic's
-- own schedule was being printed in the reader's zone with no label saying so.
--
-- Nullable rather than defaulted: a clinic that has not chosen falls back to
-- its launch location, which is the behaviour it already had, and the
-- difference between "chosen" and "inherited" stays visible.
ALTER TABLE "Clinic" ADD COLUMN "timezone" TEXT;

-- Seed from the oldest active location, which is the launch location for every
-- clinic created through onboarding. A clinic with no location keeps NULL and
-- the frontend falls back as before.
UPDATE "Clinic" AS c
SET "timezone" = l."timezone"
FROM (
  SELECT DISTINCT ON ("clinicId") "clinicId", "timezone"
  FROM "Location"
  WHERE "isActive" = true
  ORDER BY "clinicId", "createdAt" ASC
) AS l
WHERE l."clinicId" = c."id" AND c."timezone" IS NULL;
