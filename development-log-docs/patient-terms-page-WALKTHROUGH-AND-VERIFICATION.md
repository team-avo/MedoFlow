# Patient terms and conditions: one static page, and the editable terms block removed

**Date:** 2026-12-17 · **Branch:** `feat/component-1-scheduling` (the same branch as the Component 1 scheduling round, PR #39) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** a direct owner instruction, not a feature-list item: "The terms and conditions that we have added on Onboarding forms does not need to be editable from the owner/provider dashboard. It should be a static page with route `/patient/terms-and-conditions` and the onboarding just mentions this, By Continuing you are agreeing to terms and conditions (linked to that static page). Write generic software T and C in that page."

**This reverses half of F9 / H1.** The clinic-written terms block was built in PR #37 and accepted on 2026-12-16. It is withdrawn here. The _consent question_ (`recordingConsent`) is untouched: it is a real question with a stored answer and a per-response wording snapshot, and nothing here goes near it. Both of Khush's records now carry a line saying so ([feature list](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-16.md) F9, [feedback](../arh-agent-docs/kush-notes/khush-feedback-and-actions.md) H1).

**Owner decisions taken while building:**

- **The `terms` field type is removed completely**, not hidden in the builder. Chosen over the softer "hide it, keep rendering saved ones". The consequence is that any terms text a clinic had already written is deleted, which needs a data migration rather than a code change alone (§4).
- **Nothing is recorded when a patient agrees.** The line is on screen and that is all: no version stamp on `FormResponse`. This is deliberately weaker than the consent question beside it, where F9 snapshots the wording per response. There is no later evidence of which text a patient saw (§8.3).
- **The page is patient-facing**, not MedoFlow's software terms of service. It speaks to the person filling in the form: their health information, who sees their records, recording, appointments, their rights. The marketing footer's "Terms" slot means something else and stays unwired (§8.4).
- **The route is `/patient/terms-and-conditions`**, as asked. It is a new top-level namespace: every other patient path today is `/account/*`, `/intake/*` or `/forms/open` (§8.5).

---

## 1. Outcome

| #   | What                                                                                          | Status | Evidence                                                                                                             |
| --- | --------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------- |
| 1   | A static page exists at `/patient/terms-and-conditions`                                       | ✅     | `app/(public)/patient/terms-and-conditions/page.tsx`; `next build` reports it as `○` (prerendered as static content) |
| 2   | The onboarding form says "By continuing you are agreeing to the Terms and Conditions", linked | ✅     | `DynamicFormRenderer`, above the submit button; 6 cases in `patientTerms.test.tsx`                                   |
| 3   | The link opens in a new tab, so half-filled answers survive                                   | ✅     | `target="_blank" rel="noopener noreferrer"`, asserted                                                                |
| 4   | The page works **on a clinic's own domain**, which is where a patient actually reads it       | ✅     | `PATIENT_PATHS` in `edgeRouting.ts`; `siteRouting.test.ts`                                                           |
| 5   | No clinic can shadow the route with a CMS page of its own                                     | ✅     | `patient` added to `RESERVED_SITE_SEGMENTS` on both sides; `siteBuilder.int.test.ts`                                 |
| 6   | The page carries no MedoFlow marketing nav or newsletter                                      | ✅     | `isClinicSite()` in `(public)/layout.tsx`, which matches on path, so this holds on the app host too                  |
| 7   | Terms are no longer editable from the owner or provider dashboard                             | ✅     | the type picker option, the body textarea and the `content` field are gone                                           |
| 8   | A clinic that had already saved a terms block can still save its form                         | ✅     | migration `20261217000000_drop_form_terms_blocks`, proved on rows written before it ran (§4)                         |
| 9   | Intake forms do not carry the line                                                            | ✅     | asserted: the notice is absent on an intake render                                                                   |

## 2. The blocker found before building

`/patient/terms-and-conditions` **did not resolve on a clinic host**, which is precisely the case that matters. A patient opens their onboarding form at `everwell.medoflow.com/account/onboarding` (that path is in `PATIENT_PATHS`, so it genuinely serves there) and clicks the link.

In `frontend/lib/site/edgeRouting.ts` the path matched neither `PATIENT_PATHS` nor `STAFF_PATHS` and has no file extension, so it fell through to the clinic-site rewrite: `/clinic-site/<host>/patient/terms-and-conditions`. `matchSitePath` then finds `patient` is not in `NESTED`, returns `{ type: 'none' }`, and the patient gets the clinic's branded 404.

So most of the routing work in §3 is not polish. Without it the link was broken for every clinic on its own domain. `startsWithAny` matches on an exact-or-`/` boundary, so adding `'/patient'` does not also catch `/patients` (the staff list), and there is a test pinning that.

A second finding: `templateForClient` strips `kind` from the response, and `kind` is optional on the frontend type, so deriving the notice from `template.kind` would have silently hidden it on every real onboarding form. It is an explicit prop instead (§5.2).

## 3. What changed (files)

**The page**

- `frontend/app/(public)/patient/terms-and-conditions/page.tsx` (new, 156 lines) — a **server** component with `export const metadata`. Static prose needs no client JS, and it avoids the `'use client'` + sibling-`layout.tsx` dance the other `(public)` pages use for metadata. Nine sections and a "Last updated" date, laid out after `pricing/page.tsx`: `max-w-7xl` outer, a `max-w-3xl` prose column. There is no `prose` class and no `@tailwindcss/typography` in this app, so none is used.

**Reaching the route**

- `frontend/lib/site/edgeRouting.ts` — `'/patient'` added to `PATIENT_PATHS`.
- `frontend/lib/site/routes.ts`, `backend/src/site/routing/routeKeys.ts` — `'patient'` added to `RESERVED_SITE_SEGMENTS` in both copies, which are held in parity and enforced by `pageService.ts` on page creation.
- `frontend/app/(public)/layout.tsx` — the path added to `isClinicSite()`, for the same reason that function already gives: "a patient's form link and their pre-visit forms are private, focused pages: no marketing nav, sign-up offers, store or newsletter around them".

No guard change was needed: `GATED_PREFIXES` is an allowlist of _authenticated_ paths, so a new public page is public by default.

**The line on the form**

- `frontend/components/forms/DynamicFormRenderer.tsx` — a new `showTermsAgreement?: boolean` prop (default `false`) and a muted `<p>` above the submit button, which previously had no text near it at all. The large diff on this file is mostly reindentation: removing the `terms` branch unwrapped a ternary that wrapped the whole field map.
- Three call sites set it: `app/(public)/account/onboarding/page.tsx`, `app/(public)/forms/open/page.tsx` (gated on `form.kind === 'ONBOARDING'`, which that page has from `FormLinkPreview`), and `components/forms/OnboardingActions.tsx` (the staff "fill in with the patient" dialog: the agreement is still the patient's, and staff should see what they are agreeing to on their behalf).

**Removing the type**

There is no DB enum: `FormTemplate.fields` is a plain JSONB column, so the type lived in three parallel code definitions plus stored JSON.

- `backend/src/validation/clinicalRecordsSchemas.ts` — `'terms'` out of `FORM_FIELD_TYPES`; the `content` property; the three field refines; `LIMITS.fieldContentMax`; the "at least one question" array refine, dead once every field is a question; the two terms branches in `answerProblems`.
- `frontend/lib/schemas/clinicalRecords.ts` — the same, mirrored, plus the `buildAnswersSchema` skip.
- `frontend/lib/formsApi.ts` — the hand-written union and `content?`.
- `frontend/components/forms/FormFieldsEditor.tsx` — the picker option, the `Heading` relabel, the type-change clearing, the body textarea and the required/placeholder hiding. `ConsentFieldRow`'s hint changed from "Put it in an Information / terms block above this question" to a sentence pointing at the static page, since the old advice no longer has anywhere to land.
- `backend/src/config/defaultPatientForms.ts` — the header comment that recommended a terms block.

**Migration** `backend/prisma/migrations/20261217000000_drop_form_terms_blocks/migration.sql` — strips `type = 'terms'` elements from `"FormTemplate"."fields"` with a `jsonb_agg` filter, touching only rows that contain one and preserving the order of the rest.

This is required, not tidying. Without it a clinic holding a saved block gets two failures at once: the patient silently sees nothing, and the clinic cannot save _any_ edit to that form because the narrowed enum rejects the stored field. The pre-existing "a form needs at least one question" rule guarantees every template already has a non-terms field, so stripping can never empty the array.

**Fixtures and tests**

- `shared/validation-cases/clinical-records.json` — 161 lines out: 2 valid and 5 invalid `formTemplateCreate` terms cases, the `$comment` sentence, and the live `clinicTerms` element in `formAnswers.fields`. That last one mattered: it is shared by _every_ `formAnswers` case, so leaving it would have failed both suites.
- `frontend/tests/components/f9TermsAndConsent.test.tsx` → `f9ConsentWording.test.tsx`, with the two terms describes deleted. Only the consent half survives, so the name should say so.
- `backend/src/tests/f1PatientForms.test.ts` — `describe('terms blocks (F9)')` replaced with `describe('a terms block is no longer a field type')`.
- `frontend/tests/components/patientTerms.test.tsx` (new) and cases in `siteRouting.test.ts` and `siteBuilder.int.test.ts`.

## 4. Verification: commands and results

| Gate                                                       | Result                                                                                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `backend` typecheck + lint                                 | pass                                                                                                                     |
| `node scripts/check-synthetic-fixtures.js`                 | pass, 140 files                                                                                                          |
| `backend pnpm run test:coverage`                           | **914 passed (914)**, 55 files                                                                                           |
| `backend pnpm run test:integration:coverage`               | **577 passed, 2 skipped, 1 failed**, then green after the fix below; `siteBuilder.int.test.ts` re-run **30 passed (30)** |
| `prisma migrate deploy` on an empty database               | pass, all migrations including the new one                                                                               |
| `frontend` typecheck + lint                                | pass                                                                                                                     |
| `frontend pnpm run test:coverage`                          | **958 passed (958)**, 86 files                                                                                           |
| `frontend pnpm run build`                                  | pass; `/patient/terms-and-conditions` listed as `○` static                                                               |
| `node scripts/check-no-em-dash.js backend frontend shared` | pass, 1003 files                                                                                                         |
| `frontend pnpm test:e2e`                                   | **112 passed, 22 skipped, 1 failed**, then green after the flake fix below                                               |

**The migration was proved on data, not asserted.** In scratch database `mf_terms` a `FormTemplate` was inserted whose `fields` held a terms block between two questions, plus a second clinic's template with no block as a control. After `migrate deploy`: the first row went 3 fields to 2, with the remaining order `["allergies", "recordingConsent"]` preserved, and the control row was untouched. An INTAKE template could not be used for the control because `FormTemplate_intake_shape_check` requires a provider id, so a second ONBOARDING template stood in.

**Two failures came out of this sweep, and both were mine to answer for.**

The integration suite failed on `siteBuilder.int.test.ts`: I added the reserved-slug case `{ slug: 'patient' }` to the `bad` array without extending the expected-codes list beside it, so the assertion was one entry short of the six requests it now makes. The route behaved correctly and returned 422; only the expectation was stale. Fixed and re-run: 30 passed.

Playwright failed on `clinic-signup.spec.ts`, "landing to pricing to plan to sign up". That one is **not** from this change: nothing on this branch touches the landing page, `PublicNav` or `PublicFooter`, and the spec passes in isolation. The cause is a genuine flake the full run exposed. The nav's "Start free trial" goes to `/pricing`; the footer carries a second link with the same accessible name pointing at `/get-started`. The test used `.first()`, which picks by DOM order whether or not the nav has finished its auth check, so under load it clicked the footer and landed on the wrong page. The locator is now scoped to the header landmark, which is what the test meant all along. This is the only change here outside the terms work, and it is a test-only fix.

**One test was rewritten after it failed, and the reason is worth recording.** The first version asserted that sending `content` on an ordinary question would be _rejected_. It is not: `formField` is a `z.object()` without `.strict()`, so an unknown key is stripped. The test now asserts the strip and says why that is the kinder failure, since a browser tab opened before this change can still save the form.

## 5. Design notes

**5.1 Why a server component.** Every other `(public)` page is `'use client'` and needs a sibling `layout.tsx` to carry metadata (`forms/open/layout.tsx` is the existing workaround). Static prose needs neither. The `(public)` layout is a client component; a server page inside it is fine, and the build confirms the page prerenders.

**5.2 Why an explicit prop, not `template.kind`.** `templateForClient` strips `kind` from the response and the frontend type marks it optional, so deriving the notice would have hidden it on every real onboarding form without failing anything. `showTermsAgreement` defaults to `false`, so the three onboarding call sites opt in and intake stays silent by construction.

**5.3 The copy.** Generic and factual: it claims no security property the product has not been assessed for, names no jurisdiction, and describes the clinic as the holder of the record with MedoFlow as the software the clinic uses. The "Last updated" date is duplicated in the test so the two cannot drift apart silently.

## 6. What you must do manually

1. **Have counsel review the page text before a real clinic relies on it.** It is boilerplate written to be replaced, not legal advice, and it names no jurisdiction.
2. **Tell Khush the terms half of F9 is withdrawn.** A clinic can no longer put its own terms on a form, and the migration deletes any it had already written. Both of his records carry a note, but the conversation is yours.
3. **Check production for saved terms blocks before deploying**, if you want to know what the migration will delete: `SELECT "clinicId", "name" FROM "FormTemplate" WHERE EXISTS (SELECT 1 FROM jsonb_array_elements("fields") AS t(f) WHERE f ->> 'type' = 'terms');`

## 7. HIPAA / review checklist

- The page is public and static. It holds no patient data, makes no API call and sets no cookie.
- Nothing new is stored. The agreement line is display only, so no new column, no new PHI and no new retention question.
- The migration deletes clinic-authored text, not patient data. No `FormResponse` row is touched.
- No new network egress, no new third party, no change to any auth boundary.

## 8. Known limits

**8.1 The T&C text is boilerplate.** §6.1. It is the first owner step and the page should not be treated as reviewed.

**8.2 This withdraws a feature that was asked for and accepted.** If a clinic needs clinic-specific terms later, either the block has to come back or the page has to become per-clinic. The migration makes the first option lossy: the text clinics had written is gone.

**8.3 Nothing records the agreement.** By decision. There is no evidence of which version of the terms a patient saw, which is weaker than the consent question beside it on the same form.

**8.4 The marketing footer's "Terms" link stays a dead `href="#"`**, along with Privacy, HIPAA notice, Security and Status. That slot means MedoFlow's _platform_ terms; this page is patient-facing, so wiring it there would mislabel it. Out of scope by choice, not by oversight.

**8.5 `/patient/...` is a new top-level namespace** inconsistent with `/account/*`, which `next.config.js` and `lib/routeGuards.ts` both record as where patients live. Following the instruction as given; `patient` is at least reserved against clinic slugs like every other patient path.

**8.6 I4 is still open on the same screen.** The consent answers render as plain text where they should be a dropdown, and the builder's layout needs tidying. Removing the terms row changes that layout but does not fix I4.

## 9. Manual local testing guide

1. `pnpm dev`, then open `http://localhost:3014/patient/terms-and-conditions`. Expect nine sections and a "Last updated" line, with no marketing nav and no newsletter. `isClinicSite()` tests the path, not the host, exactly as it already does for `/forms/open` and `/intake/*`, so the chrome is suppressed on the app host too. That is deliberate: the page is written for a patient, and MedoFlow's sign-up offers do not belong around it on either host.
2. Open the same path on a clinic host (`http://everwell.localhost:3014/patient/terms-and-conditions`). Expect the same page. This is the case that 404'd before.
3. As a patient, open an onboarding form. The line sits above Submit. Half-fill it, click the link, confirm it opens in a new tab and the answers are still there behind it.
4. Open an intake form. No line.
5. In the dashboard form builder, add a field: "Information / terms (no answer)" is gone from the type picker. Open a form that previously held a block and save it: it saves cleanly.
6. Confirm the consent question still cannot be removed and still renders with its two answers.
