-- F9's clinic-written terms block (H1) was withdrawn on 2026-12-17. The patient
-- terms are the same for every clinic and now live on one static page at
-- /patient/terms-and-conditions, which the onboarding form links to.
--
-- This strips the blocks clinics had already saved. It is required, not
-- tidying: 'terms' is gone from FORM_FIELD_TYPES, so a template still holding
-- one could not be saved again by its clinic (the enum refuses the stored
-- field, with an error pointing at a row the builder no longer draws), and the
-- patient would see nothing where the text used to be, because the renderer
-- has no fallback branch for an unknown type.
--
-- Safe against the "a form needs at least one field" rule: the rule it
-- replaces ("a form needs at least one question") already guaranteed every
-- template holds a field that is not a terms block, so the filter can never
-- empty the array.
UPDATE "FormTemplate"
SET "fields" = COALESCE(
  (
    SELECT jsonb_agg(field ORDER BY ordinality)
    FROM jsonb_array_elements("fields") WITH ORDINALITY AS t(field, ordinality)
    WHERE field ->> 'type' IS DISTINCT FROM 'terms'
  ),
  '[]'::jsonb
)
WHERE jsonb_typeof("fields") = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("fields") AS t(field)
    WHERE field ->> 'type' = 'terms'
  );
