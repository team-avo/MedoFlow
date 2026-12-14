# F1 · Patient forms and the consultation-room check — walkthrough and verification

**Date:** 2026-12-14 · **Branch:** `feat/f1-patient-forms` (from `development` at `908291d`) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** Khush's 2026-12-09 feedback, [medoflow-feature-list-2026-12-09.md](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-09.md) §F1. He asked for two kinds of patient form:

- an **onboarding form**, filled once per clinic at registration, which carries the **recording consent** and is **required**;
- an **intake form** that **each doctor writes for themselves**, sent by text **about 30 minutes before every visit after the first**, and **optional**.

The doctor must not be able to enter the consultation room while the onboarding form is missing. The room shows a prompt instead.

This is an extension of Component 3 (clinical records and forms). It reuses F2's `services/messaging/`: there is still only one place a patient message is sent from.

**Owner decisions taken while building (2026-12-14):**

- **Branch from `development` as it is.** The 9 `f2-f3-final-fixes` commits were not on this branch when it started. They have since been merged into `development` (PR #34) and merged in here; see §14.
- **Lead time per doctor**, set on their intake form: 30 minutes by default, 15 to 120 allowed.
- **No backfill.** The database is wiped and re-stocked before clinics use this, so there are no "existing patients without an onboarding form" to excuse.
- **Video visits get the same gate.**
- **Signing in is required to fill a form.** A walk-in the front desk created has no password yet, so they set up their account through the link: an e-mail if theirs is the placeholder, and a password. After that they sign in like anyone else.
- **The consent question is Yes / No.** No still completes onboarding, but counts as a recording decline. Staff can change the answer later, and the later answer wins.

Also asked for while building: **the set-password page names the person it is for**, for every role, not only patients.

---

## 1. Outcome

### 1.1 Against F1's "Done when"

| #      | Done when                                                                                                             | Status | Evidence                                                                                                                                                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | A doctor builds an intake form; a returning patient receives it by text 30 minutes before; answers show to the doctor | ✅     | `/dashboard/provider/intake-form`; `preVisitIntakeService` on the one-minute cron. `f1PatientForms.int.test.ts` sender block (6); live run §4.5 steps 5–7, and the **real** cron in §4.6                                              |
| **D2** | A new patient can't be seen until the onboarding form (with consent) is done; the room shows the prompt instead       | ✅     | 403 `onboarding_incomplete` in **four** places (§3.3), `OnboardingGateCard`. Integration room block (12), `patient-forms.spec.ts`, live run §4.5 steps 1–4                                                                            |
| **D3** | A first visit gets no intake text                                                                                     | ✅     | `hasEarlierVisit` in the sender. `does not send for a patient's first visit at the clinic` (integration); live run §4.6: the walk-in's first visit got **no** `FormRequest`                                                           |
| **D4** | Tested on a freshly signed-up clinic; the text carries no clinical details                                            | ✅     | `tenantSignup.int.test.ts` and `freshClinicNoWebsite.int.test.ts` (sign-up now creates the onboarding form, and the fresh clinic's room is gated until it is filled). Message bodies pinned word for word in `f1PatientForms.test.ts` |

### 1.2 Against the seven things F1 said it would build

| #        | Requirement                                                                                              | Status | Where                                                                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F1.1** | Form kinds: Onboarding (one per clinic), Intake (one per doctor); old scopes keep working                | ✅     | `FormKind` enum, `FormTemplate.kind/providerId/leadMinutes`, two partial unique indexes. Discipline and service scopes untouched                  |
| **F1.2** | A doctor edits their own intake form, starting from a short default                                      | ✅     | `GET/PUT /forms/my-intake`, made lazily from `DEFAULT_PROVIDER_INTAKE`; page under the doctor's Settings in the sidebar                           |
| **F1.3** | The admin edits the onboarding form; the consent question can't be removed                               | ✅     | Settings → Forms, onboarding card. The question is locked in the editor **and** refused by the server (400) if removed, reworded or made optional |
| **F1.4** | Onboarding at registration: web sign-up asks it; the front desk fills it for walk-ins                    | ✅     | `AuthModal` sign-up step on a clinic's site; `NewAppointmentDialog` offers Fill in now / Send right after "Add new patient"                       |
| **F1.5** | Pre-visit intake by text, clinic + time + link only; answers on the visit; skipped is fine               | ✅     | `preVisitIntakeService.sendPreVisitIntakes`; `preVisitForm` template; answers in `IntakeFormsSection` on the visit page and the room's right rail |
| **F1.6** | Room check with "Send to patient" and "Fill in now"; scribe needs the consent; clinic setting relaxes it | ✅     | `assertOnboardingComplete`; consent source `ONBOARDING_FORM`; `Clinic.requireOnboardingForm` (default on), owner-only switch in Settings → Forms  |
| **F1.7** | One messaging channel, shared with F2                                                                    | ✅     | Both new messages go through F2's `notify()` (SMS, then e-mail, then the log channel). No second sender was written                               |

**Universal standard:**

The figures below are the **final ones, after merging `development`** (§14). The numbers each section quotes are from when that section was written; §13 and §14 say what changed.

- Backend: typecheck clean (`src` + `tsconfig.test.json`), lint zero-warnings, **890 unit tests green**, **526 integration tests green** (2 benchmark files skipped), synthetic-fixture check, em-dash check and dependency audit clean.
- Frontend: typecheck clean, lint zero-warnings, em-dash check and audit clean, **818 unit/component tests green**, `next build` green, **128 e2e tests green** (22 skipped: the opt-in live suites, this branch's included).
- **Live, with no mocks:** the real API (Postgres as `medoflow_app`, row-level security enforced, field encryption on) and the real frontend built against it, driven in Chromium. §4.5 and §4.6.
- **Still open:** peer review and merge, and the owner steps in §10.

---

## 2. Problems found before and while building

What F1 started from (all verified in the code, not assumed):

- **`FormTemplate` had no kind, no doctor and no "required" idea.** Only clinic, discipline and service scope.
- **Only the patient could submit answers**, and only against an appointment. "Fill in now" at the front desk had no route, and an onboarding form has no appointment.
- **Nothing scheduled a form.** F2 built `notify()`, but nothing sent a form ahead of a visit.
- **The consultation room checked only status, ownership and date.** `createOrGetSession` opened for any CONFIRMED or COMPLETED visit of the doctor.
- **Recording consent came from two places only**: the pre-ticked box at web booking, or the doctor's verbal attestation in the room.

Found on the way, and fixed on this branch:

1. **Sign-up on a clinic's own domain sent no `clinicId`.** `AuthModal` took the clinic from the URL path or a booking link, and a clinic's own domain has neither. The patient got an account at no clinic, so the onboarding step could never have shown. `LiveSite` now puts the site's clinic id into the auth context.
2. **The form-link token leaked in the `Referer` header.** The page set `<meta name="referrer" content="no-referrer">`, but the browser had already sent the first sub-resource requests with the full URL by then. The mocked browser spec caught it, by recording every request's `Referer` (1 failure in 17 before the fix). `next.config.js` now sends `Referrer-Policy: no-referrer` as an HTTP header on `/forms/open`, which applies from the first byte. Pinned by `patient-forms.spec.ts`.
3. **The set-password page didn't say who it was for.** Asked for during the build. New `POST /auth/set-password/preview` returns the name only, and the page reads "Hi Sam, set your password". An unknown or expired link gives the same "invalid or expired" answer before anything is typed.
4. **The mock API answers unknown routes with `{}`.** Two new components read `onboarding.template` straight off the response and would have thrown in any mocked spec that didn't stub the new route. Both now read it defensively. A real API never sends `{}`, but the guard costs nothing.

Found and **not** fixed here (pre-existing, recorded in §9):

- F2's `/appointments/manage?t=` page very likely has the same `Referer` leak as problem 2 (it uses the same pattern). Not touched: it isn't F1's code, and it belongs in its own change with its own test.
- `set-password` accepts a 6-character password; the new form-link account set-up asks for 8.

A full manual test round after this log was first written found more: three gaps and eleven UI defects. They, the fixes and the re-verification are in **§13**.

---

## 3. What changed (files)

**72 files, +7357 / −543, in 20 commits.** Twelve built F1 (6 backend, 6 frontend), one added the opt-in live spec and this log, and seven came from the manual test round (§13). Nothing pushed.

```
72133f2 feat(db): add F1 form kinds, the onboarding setting and form requests
3035d26 feat(forms): add the F1 default forms, locked consent question and lead-time rules
087e0df feat(forms): onboarding and doctor intake forms, form links and the pre-visit text
d4c2d6b feat(consultation): the room, video and scribe wait for the onboarding form
155dd91 feat(auth): the set-password page can greet the person by name
66148c6 test(forms): add F1 integration and unit suites, seeds and public-route docs
b654ec1 feat(forms): shared question builder, renderer and API calls for patient forms
e4c563e feat(forms): onboarding card, clinic switch and a doctor's own intake form page
fd51b0e feat(consultation): onboarding gate in the room and onboarding answers for the doctor
604af2b feat(patient): form-link page, portal registration form and sign-up step
5ff9002 feat(auth): the set-password page greets the person by name
b24a1b4 test(forms): component and browser tests for patient forms
        test(forms): opt-in live browser check for patient forms, and the F1 log
```

### 3.1 Backend — data

**One migration, `20261214000000_f1_patient_forms`:**

- `enum FormKind { GENERAL ONBOARDING INTAKE }`.
- `FormTemplate` gains `kind` (default `GENERAL`, so every existing template keeps its meaning), `providerId` (FK to `Provider`, cascade) and `leadMinutes`.
- Two **partial unique indexes**: one active ONBOARDING template per clinic, one active INTAKE template per doctor. Partial, so a disabled old version doesn't block a new one.
- A **CHECK constraint**, `FormTemplate_intake_shape_check`: an INTAKE row must have a doctor and a lead time, and no other kind may have either. The service checks this too; the constraint is there so a script can't get it wrong.
- `Clinic.requireOnboardingForm` (default **true**) and `User.mustSetPassword` (default false).
- New table **`FormRequest`**: one row per form sent. It is both the link token (SHA-256 only, `tokenHash @unique`) and the "already sent" record (`@@unique([appointmentId, templateId])`), and it records `channel`, `sentAt`, `openedAt`, `completedAt` and `responseId`.
- RLS on `FormRequest`: `medoflow_clinic_isolation` through `medoflow_rls_clinic_allowed()`, **and the `GRANT ... TO medoflow_app`** (the F2 log's §8 trap). `FormRequest` is also in `CLINIC_SCOPED_MODELS` in `config/prisma.ts`, which `tenantGuard.test.ts` enforces.

**No new encrypted column.** Answers are still only in `FormResponse.responses`, which was already sealed (`fle:v1:`). A `FormRequest` row holds ids, times and a hash, nothing a patient wrote.

### 3.2 Backend — forms, links and the sender

| File                                               | What                                                                                                                                                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config/defaultPatientForms.ts`                    | `RECORDING_CONSENT_FIELD` (id `recordingConsent`, required Yes/No, fixed wording), `DEFAULT_ONBOARDING_TEMPLATE` (health history + consent), `DEFAULT_PROVIDER_INTAKE` (reason for visit, new symptoms, medicine changes), lead-time bounds |
| `validation/clinicalRecordsSchemas.ts`             | `kind` and `leadMinutes` on the strict create/update schemas; `consentFieldProblem()`; `myIntakeUpdateSchema`. Mirrored in `frontend/lib/schemas/clinicalRecords.ts`, with **8 new shared parity cases** in `clinical-records.json`         |
| `services/formService.ts`                          | `ensureOnboardingTemplate`, `ensureProviderIntakeTemplate` (both idempotent by kind), `getOnboardingStatus`, `assertOnboardingComplete`, staff "fill in now" submit, kind rules in `submitResponse` and `getTemplatesForAppointment`        |
| `services/formRequestService.ts` (new)             | Mint, deliver, preview, activate, open and submit a form link. 32 random bytes, SHA-256 stored, `^[0-9a-f]{64}$` checked before any lookup                                                                                                  |
| `services/preVisitIntakeService.ts` (new)          | `sendPreVisitIntakes(now)`: CONFIRMED visits starting within the next 120 minutes, each doctor's own lead time, not the patient's first visit, not already answered, once per visit                                                         |
| `services/messaging/templates.ts`                  | `preVisitForm` and `registrationForm`. Clinic name, time and link, nothing else (§7)                                                                                                                                                        |
| `scheduler/cronJobs.ts`                            | The sender on the existing one-minute tick, inside `withTenantBypass('cron:pre-visit-intake')`. Never throws                                                                                                                                |
| `routes/forms.ts`, `controllers/formController.ts` | `GET/PUT /forms/my-intake`, `POST /forms/templates/onboarding/default`, `GET /forms/onboarding/me`, `GET /forms/onboarding/appointment/:id`, `POST /forms/onboarding/patient/:id` (fill in now), `POST .../send`                            |
| `routes/formLinks.ts` (new)                        | `/form-links/preview` and `/activate` (public, rate-limited), `/open` and `/submit` (signed in as the link's own patient)                                                                                                                   |
| `tenantService.ts`                                 | A new clinic gets the default **onboarding** form at sign-up, in place of CTO-21's general "Patient intake" form. `POST /forms/templates/default` still adds the general one for a clinic that wants it                                     |
| `clinicPatientService.ts`                          | A patient the front desk creates gets `mustSetPassword: true`                                                                                                                                                                               |
| `clinicService.ts`, `module1Schemas.ts`            | `requireOnboardingForm` in the clinic update, audited as a field change                                                                                                                                                                     |

### 3.3 Backend — the gate and consent

`formService.assertOnboardingComplete(clinicId, patientId)` throws **403 `onboarding_incomplete`** when the clinic requires the form and the patient's latest ONBOARDING response is missing. It is called in **four** places, because there are four doors into a consultation:

1. `consultationService.createOrGetSession`, after the visit-window check and **before** the existing-session branch, so a video session pre-created at booking doesn't slip through;
2. `consultationController.createVideoRoom`;
3. the **doctor's** side of `getVideoToken`;
4. `aiScribeService.createSession`, the standalone scribe console.

The patient's own join-by-token video link is **not** gated: the doctor can't get in, so there is no visit to join (§9).

**Consent.** `aiScribeService.getConsentState` has a new source, `ONBOARDING_FORM`. When the room opens, a session takes its consent from the onboarding answer (Yes → GRANTED, No → DECLINED). Where that provenance is audited depends on timing:

- **The form was answered before any session existed** (the usual case): the session is created with the consent already set, and the provenance is on `CONSULTATION_SESSION_CREATED` `{"consent":"yes","consentSource":"ONBOARDING_FORM"}`.
- **An existing PENDING session is updated**: audited `CONSENT_GRANTED` / `CONSENT_DECLINED` with `source: 'ONBOARDING_FORM'`.

Either way it is recorded. (Corrected after the manual round, §13: the first version of this paragraph named only the second case.) **A decline always wins**: a No in the form can't be attested over in the room, and a decline the patient gives in the room after a Yes still stands. Staff change the answer by filling the form again; the latest answer counts.

### 3.4 Backend — set-password preview

`POST /auth/set-password/preview` returns `{ name }` for a valid, unexpired invite and the same 400 "invalid or expired" otherwise. Rate-limited like the other auth routes. Setting a password through an invite now also clears `mustSetPassword`.

### 3.5 Frontend

| File                                                                                         | What                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/forms/FormFieldsEditor.tsx` (new)                                                | The question builder, lifted out of Settings → Forms so the doctor's page can use it. `lockedFieldIds` renders the consent row read-only, with no Remove                     |
| `components/forms/DynamicFormRenderer.tsx`                                                   | `appointmentId` optional; `onSubmit`, `submitLabel`, `className`. Without `onSubmit` it posts to `/forms/respond` exactly as before                                          |
| `components/forms/OnboardingActions.tsx` (new)                                               | `OnboardingFillDialog` (Fill in now) and `SendOnboardingButton`. With nothing set up to send, it shows the link in a box: "No text or e-mail is set up, so nothing was sent" |
| `components/consultation/OnboardingGateCard.tsx` (new)                                       | "Onboarding form not completed", **Send to patient**, **Fill in now**, **Check again**; it opens the room by itself once the form is done                                    |
| `.../appointments/[id]/consultation/page.tsx`                                                | On `onboarding_incomplete`, the gate card instead of the room; the patient's forms in the right rail                                                                         |
| `components/intake/IntakeFormsSection.tsx`                                                   | The latest onboarding answers (badge "Onboarding") alongside the visit's own forms                                                                                           |
| `app/dashboard/forms/page.tsx`                                                               | Onboarding card; "Require the onboarding form before a consultation" (owner only); a kind badge per template; no Disable for onboarding                                      |
| `app/dashboard/provider/intake-form/page.tsx` (new)                                          | "My intake form": questions, "How long before the visit" (15 min to 2 h), "Send before visits". Sidebar item **Intake form**                                                 |
| `app/(public)/forms/open/page.tsx` + `layout.tsx` (new)                                      | The link page: expired / done, set up your account (greeted by name), sign in and come back, the form, "this link is for another account", thanks. `noindex`, no referrer    |
| `app/(public)/account/onboarding/page.tsx` (new), `account/page.tsx`, `OnboardingBanner.tsx` | The portal's "Complete your registration form" banner and page                                                                                                               |
| `components/appointments/NewAppointmentDialog.tsx`                                           | After "Add new patient" books, offers **Fill in now** / **Send to patient**; the close button reads **Later** until one is done                                              |
| `components/auth/AuthModal.tsx`, `components/site/LiveSite.tsx`                              | Sign-up on a clinic's site asks the onboarding questions (with "Later"); skipped while booking, so the held slot isn't lost; the clinic id from the site (problem 1)         |
| `app/(auth)/set-password/page.tsx`                                                           | "Hi {name}, set your password"; an expired link says so up front                                                                                                             |
| `lib/formsApi.ts`, `lib/clinicAdminApi.ts`                                                   | The new calls and fields. `clinicAdminApi.ts` was also reformatted by the repo's prettier hook on commit (semicolons only, no logic)                                         |
| `next.config.js`                                                                             | `Referrer-Policy: no-referrer` on `/forms/open` (problem 2)                                                                                                                  |

---

## 4. Verification

### 4.1 Commands and recorded output

Each line below is from a run with nothing else heavy going (see the F2 log §4.7 on false timeouts on this machine).

```
# Backend
npm run typecheck                        # src + tsconfig.test.json: clean
npm run lint                             # 0 warnings
node scripts/check-synthetic-fixtures.js # ok
node ../scripts/check-no-em-dash.js backend shared   # ok
npm run test:coverage
#        Tests  864 passed (864)
npx prisma migrate deploy && npx prisma migrate diff ...   # no drift
npm run test:integration                 # against mf_f1, as medoflow_app
#        Tests  509 passed | 2 skipped
node scripts/audit-backend.js            # ok

# Frontend
rm -rf .next/types && pnpm typecheck     # clean
pnpm lint                                # 0 warnings
node ../scripts/check-no-em-dash.js frontend         # ok
pnpm test:coverage
#        Tests  783 passed (783)        (779 before the manual round, §13)
node scripts/audit-frontend.js           # ok
NEXT_PUBLIC_DISPLAY_TIMEZONE=UTC pnpm build          # ok
E2E_SKIP_BUILD=1 NEXT_PUBLIC_DISPLAY_TIMEZONE=UTC pnpm exec playwright test
#   125 passed, 22 skipped (10.8m)        exit 0
```

### 4.2 New tests

| File                                                       | Count | Covers                                                                                                                                                                                                           |
| ---------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/tests/integration/f1PatientForms.int.test.ts` | 47    | Form kinds (7), doctors' intake forms (6), the room gate incl. video and scribe (12), Send to patient and the form link (11), the portal's onboarding (2), the pre-visit sender (6), set-password preview (3)    |
| `backend/src/tests/f1PatientForms.test.ts`                 | 11    | Message bodies **word for word** and free of clinical words; when a form is due; the locked consent question; lead-time bounds                                                                                   |
| `shared/validation-cases/clinical-records.json`            | +8    | Kind, lead time and consent-question cases, run by **both** the backend and frontend parity suites                                                                                                               |
| `frontend/tests/components/f1PatientForms.test.tsx`        | 18    | Locked row in the editor, renderer `onSubmit`, the gate card, every state of the link page, set-password greeting, the doctor's view of a patient's forms                                                        |
| `frontend/e2e/patient-forms.spec.ts`                       | 6     | Mocked browser runs of the gate, Send, the walk-in's account set-up and form, an expired link, the doctor's intake page, the set-password greeting; **asserts no token in any `Referer` and no name in any URL** |
| `frontend/e2e/live-patient-forms.spec.ts`                  | 6     | Opt-in, **no mocks**. §4.5                                                                                                                                                                                       |

The sender tests check each visit's own `FormRequest` rows and sent messages (matched by token hash), not "the last message sent". An earlier version read the last message and failed on a re-run, because the previous run's visits at the same time were also due.

### 4.3 Tests changed, and why

| File                               | Change                                                                                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenantSignup.int.test.ts`         | A new clinic now gets the **onboarding** form (not "Patient intake"), and `requireOnboardingForm` is true. Both are deliberate changes                                             |
| `freshClinicNoWebsite.int.test.ts` | The fresh clinic's scribe start is now **403 `onboarding_incomplete`**; the owner fills the form through `/forms/onboarding/patient/:id`, and the start then gives 201. That is D4 |
| `demoStockClinic.int.test.ts`      | Counts the demo stock's forms and responses; asserts the onboarding template, Dr. Chen's intake form and Anika's completed onboarding                                              |
| `criticalRemediation.test.ts`      | Its `prisma` stub now answers the two new lookups the room makes (clinic setting, onboarding response). No assertion changed                                                       |
| `fixtures.ts`                      | `createClinicFixture(label, { requireOnboarding = false })`: the older room and scribe suites keep testing what they tested. F1's suite turns the gate on                          |

No pre-existing assertion was weakened.

### 4.4 Playwright, mocked

The whole suite, mocked API, one worker: **125 passed, 22 skipped, in 10.8 minutes, exit 0** (after the manual round, §13; it was 124 passed before, with the new scribe-console test added).

The 22 skipped are the opt-in live specs, which need a running stack: the older ones (`live-fresh-clinic` 6, `live-site` 4, `live-records`, `live-rx-cart` and `live-scribe` 2 each) plus this branch's `live-patient-forms` (6). An earlier count of "16 skipped" was taken before the live F1 spec existed. Every spec that passed before this branch still passes, alongside `patient-forms.spec.ts` (7).

Before the `Referer` fix the four specs nearest this change ran 16 of 17. The one failure was the no-referrer check in `patient-forms.spec.ts` (§2 problem 2). After the header was added, that spec ran 6 of 6, and then the full suite ran as above.

### 4.5 A walk-in end to end, in a real browser, against the real stack

The frontend built with `NEXT_PUBLIC_API_URL=http://127.0.0.1:4302` and served on `:4310` (sending `Referrer-Policy: no-referrer` on `/forms/open`, checked with `curl -D -`). `frontend/e2e/live-patient-forms.spec.ts` drove it in Chromium. **6 passed in 14.1 s, on the first run.**

| #   | Step                                                                                                                       | Result                                                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The admin adds a walk-in with **only a name and a `+1555…` phone** and books them 3 minutes from now                       | ✅ 201, 201                                                                                                                                                                                                                |
| 2   | The doctor opens the room                                                                                                  | ✅ **Onboarding form not completed** instead of the room; **Send to patient** puts the link in the "Onboarding form link" box (`/forms/open?t=` + 64 hex), because nothing is set up to send                               |
| 3   | The walk-in opens the link signed out                                                                                      | ✅ **Hi Sam Walkin …**, an e-mail field (theirs is the placeholder), a password; **Set up my account** signs them in and shows the form. Yes to recording, No to conditions, **Thank you**. Opened again: **Already done** |
| 3a  | Every request the page made during step 3                                                                                  | ✅ no `Referer` carrying the token; no URL carrying the name; the token in no URL except the page's own                                                                                                                    |
| 4   | The doctor opens the room again                                                                                            | ✅ the room (`consult-controls`), with **Patient registration** in the rail; the API's session says `consentStatus: GRANTED`                                                                                               |
| 5   | The doctor opens **Intake form**, picks **45 minutes before**, saves                                                       | ✅ "Intake form saved"                                                                                                                                                                                                     |
| 6   | A second visit tomorrow 10:00; the walk-in signs in with **the password they chose in step 3** and opens `/intake/<visit>` | ✅ the doctor's form ("What would you like to discuss") and the clinic's general form, one after the other; both submitted                                                                                                 |
| 7   | The doctor opens that visit                                                                                                | ✅ **Before your visit** with "Synthetic: follow-up on sleep", and **Patient registration** with the onboarding answers                                                                                                    |

Then the real cron and the database, §4.6.

**What this pass proves that the mocked suites can't:** the gate is enforced by the real API under row-level security; the walk-in's new password works on the ordinary login; the activation really replaced the placeholder e-mail; consent really came from the form; the answers really are ciphertext at rest; and the real one-minute job sent the intake form once, and not for a first visit.

### 4.6 The real cron and the database

No mocks: the real API on `:4302`, with the real cron running, against `mf_f1` as **`medoflow_app`**. Row-level security and `TENANT_ISOLATION_MODE=enforce` were on, and field encryption used key `k1`. Seeded by `backend/scripts/seed-e2e-live.ts` (synthetic clinic `live-307cdb`). Nothing configured to send (no Twilio, no SMTP), so every message went to the log channel. After the browser run in §4.5, the real cron was watched and the database read directly:

```
--- the real cron: a third visit for the walk-in, booked 08:29:09 UTC for 09:13 (44 min ahead, doctor's lead 45)
FormRequest for that visit at 08:29:36:  INTAKE | channel log | sentAt (empty) | expires 09:43 | tokenHash length 64
audit  FORM_REQUEST_SENT {"kind":"INTAKE","sent":false,"channel":"log","appointmentId":"cmxn0h5os..."}
API log  [Messaging] no channel configured. Not sent: A short form from Live Clinic 307cdb
         [Cron] Pre-visit forms sent: 1.
after another tick (08:31:17):  still 1 row, still 1 "sent" line          (must not repeat)

--- D3, live: the walk-in's FIRST visit (08:31, inside the 45-minute lead the whole time)
INTAKE form requests for it:  0                                           (must be 0)

--- answers at rest, the walk-in's three responses
ONBOARDING | no visit | "fle:v1:k1:FormResponse.responses:j:lNz9...
INTAKE     | visit    | "fle:v1:k1:FormResponse.responses:j:edzn...
GENERAL    | visit    | "fle:v1:k1:FormResponse.responses:j:jf_x...
FormResponse rows in the whole database not sealed:  0

--- the walk-in's account after the link
mustSetPassword false | placeholder e-mail false
PATIENT_ACCOUNT_ACTIVATED {"via":"form_link","emailSet":true,"formRequestId":"..."}

--- consent
CONSENT_GRANTED {"source":"ONBOARDING_FORM"}

--- audit rows holding the walk-in's name, e-mail, phone or any answer text:  0
```

Three things worth knowing from this:

- **`sentAt` stays empty on the log channel.** Nothing was delivered, so nothing is stamped. The row still exists, which is what stops a second send.
- **`[Cron] Pre-visit forms sent: 1` counts forms issued, not delivered.** With no channel set up, "sent" means "a link was made and handed to the log channel". The audit row's `"sent": false` is the honest one.
- **My first privacy query reported 12 audit rows**, because it also matched the word "Synthetic". All 12 were the integration suites' template and treatment-plan **names** ("Synthetic intake v2", "Synthetic knee plan"): labels staff type, not patient data. Narrowed to the walk-in's real name, e-mail, phone and answers, the count is 0. Recorded because the first number looked alarming.

---

## 5. How to run this locally

```
docker start mf-pg                       # postgres on 55432, role medoflow_app
cd backend && npx prisma migrate deploy  # one new migration: 20261214000000_f1_patient_forms
npm run dev
cd ../frontend && pnpm dev
```

The demo stock (`prisma/demoStock.ts`) now seeds the onboarding form, Dr. Chen's intake form (30 minutes) and a completed onboarding for Anika, **sealed with the field-encryption key**. Without keys loaded it skips those rows and says so, rather than storing answers in plain text. A clinic with no onboarding form yet (seeded before this branch) can get the default with `POST /forms/templates/onboarding/default`, or from the Settings → Forms card.

To run the live browser check yourself, see the header of `frontend/e2e/live-patient-forms.spec.ts`: seed with `backend/scripts/seed-e2e-live.ts`, start the API with field-encryption keys, build the frontend with `NEXT_PUBLIC_API_URL` pointing at it, then run the spec with `E2E_LIVE_API`, `E2E_LIVE_SEED`, `E2E_LIVE_PASSWORD` and `E2E_EXTERNAL_SERVER=1`.

---

## 6. Design notes

**Why `FormRequest` is one table for two jobs.** The pre-visit text must go out **once** per visit, even with two API instances ticking the same minute. `@@unique([appointmentId, templateId])` makes the insert the lock: the loser's insert fails and it skips. The same row is the link token, so "was it opened, was it answered, by which channel was it sent" is one row, not three.

**Why the token is in a query string.** As in F2's `/appointments/manage?t=`: the page stays one static route, and the pattern is already reviewed. The cost is the `Referer` header, which §2 problem 2 closes.

**Why the room is gated on the server, not in the page.** The page only renders what the API says. A doctor with the URL, a stale tab, the video-room route and the standalone scribe console are all other doors. All four call the same helper.

**Why the gate sits before the existing-session branch.** A video visit has its session created at booking. Checking only when a session is _created_ would let every video visit through.

**Why "No" completes onboarding.** It is an answer. A patient who declines recording must still be seen. They are just not recorded. Treating No as "incomplete" would lock the room on a patient who did everything asked of them.

**Why the latest answer wins, but a decline in the room still wins.** Staff must be able to correct a mistaken No at the desk, so the latest onboarding response is the patient's position. But a decline spoken in the room is the most recent thing the patient said, and recording consent must never be inferred over it.

**Why sign-in is required to answer, and the account set-up lives on the link.** An unauthenticated form keyed only by a link would let anyone holding a forwarded text write into a medical record. A walk-in has no password, so the link is the one place they can get one: `activate` works only while `mustSetPassword` is true, sets the e-mail only if theirs is the `@patients.invalid` placeholder (and 409 if it's taken), revokes old sessions, and then the page signs in through the normal `/auth/login`. There is no second login path.

**Why the sender looks 120 minutes ahead.** That is the longest lead time a doctor can pick. Each visit is then checked against its own doctor's lead time; `isPreVisitFormDue` is a pure function with its own unit tests.

**Why the onboarding step is skipped while booking.** A sign-up from inside a booking has a slot held for a few minutes. Putting a health form between the patient and the payment step would cost them the slot. The portal banner and the room's gate both catch it later.

---

## 7. Privacy and HIPAA

**The message body rule.** A pre-visit or registration text carries the **clinic name, the time (in the clinic's zone) and the link**. No patient name, no doctor, no service, no form name, no clinical word. The two templates are pinned **word for word**:

- `"<Clinic> has a short form for you before your appointment on <time>: <link>"`
- `"<Clinic> has asked you to fill in your registration form: <link>"`

`f1PatientForms.test.ts` also runs a forbidden-word list over both. The integration sender test checks the **real outbound message** too: it must end with the link, show the time, and contain none of `consult`, `provider`, `doctor`, `intake`, `reason` or `synthetic` (every fixture name, patient, doctor and service, starts with "Synthetic").

**What the link page shows before sign-in.** The clinic's name, the kind of form, the visit time and whether the account needs setting up. The patient's **name** is returned only while the account still needs setting up, so the walk-in sees who the account is for before choosing a password, the same as the set-password page. Never answers, questions, e-mail or phone.

**Tokens.** 32 random bytes; only the SHA-256 is stored; malformed tokens are rejected before any database lookup; an unknown token and someone else's token both answer "not found"; a used link answers "already done"; an expired one 410. Onboarding links last 7 days; intake links expire when the visit ends.

**`Referrer-Policy: no-referrer`** on `/forms/open`, as an HTTP header (§2 problem 2), and the page is `noindex`.

**Answers are sealed.** `FormResponse.responses` is in `ENCRYPTED_FIELDS`. The integration suite asserts the stored row is `fle:v1:` ciphertext, and the live run checked it in the database directly (§4.6).

**Audit rows carry ids and provenance, never content** (FR-15): template id and kind (not question text), channel, `onBehalf: true` for front-desk fills, consent source. Checked in the live database in §4.6.

**Sign-in for the form itself.** A forwarded or intercepted link does not let anyone write into the record without the patient's password.

---

## 8. The two decisions worth re-reading before merge

1. **CTO-21's general "Patient intake" form is no longer created at sign-up.** A new clinic gets the onboarding form instead. The general form still exists as a template kind and can be added from Settings → Forms. If Khush wants both by default, it's one line in `tenantService.provisionTenant`.
2. **`requireOnboardingForm` defaults to on**, for new **and** existing clinics. After the planned database wipe that is what he asked for. On a database that is **not** wiped, every existing patient's next visit would be gated until their form is filled. Don't run this migration on a populated database without either the wipe or turning the setting off per clinic first.

---

## 9. Known limits

- **SMS needs `+country` numbers.** `normalisePhone` won't guess a country. Other numbers fall back to e-mail, then the log channel, which hands the link to staff.
- **The patient's join-by-token video link is not gated** (§3.3). The doctor's side is, which is what stops the visit.
- **The sign-up onboarding step is skipped while booking** (§6), on purpose.
- **F2's `/appointments/manage?t=` page likely leaks its token in `Referer`**, the same way problem 2 did here. Same one-line fix in `next.config.js`, plus a test. Not on this branch.
- **Password length is inconsistent:** `set-password` accepts 6 characters, the form-link set-up asks for 8. Pre-existing on the first; worth aligning on 8.
- **Pre-existing, from C3, still open:** `/visits/clinic` is shadowed by `/visits/:id`, and SOAP-note writes are not schema-validated.
- **No real SMS was sent.** Nothing is configured locally; every live message went to the log channel, which logs the subject only.

- **A patient link can carry database credentials when `FRONTEND_URL` is unset.** Seven services build their links as `FRONTEND_URL || APP_URL || 'http://localhost:3000'`: forms (F1), follow-ups, checkout, clinic applications, patient invites and provider reminders. `APP_URL` is a name the CI job already uses for the **Postgres connection string**, so with `FRONTEND_URL` unset the link became `postgresql://medoflow_app:<password>@localhost:5432/medoflow_ci/forms/open?t=...` and that went into the patient's message (§15). Production sets `FRONTEND_URL`, and `envValidation` checks its **format** but does **not require** it, so the fallback is reachable. CI is pinned and F1's messages are now guarded (§15), but **the fallback itself is unchanged in all seven services**: that is a one-line fix each and deserves its own change, with the owner's call on whether `APP_URL` should remain a fallback at all.

Found by the manual round (§13) and **not fixed, by the owner's decision**:

- **Gap A: staff can't correct a "No" in the UI.** `OnboardingFillDialog` is reached only from the new-appointment dialog and the room's gate card, and the gate card shows only while onboarding is incomplete. A "No" completes it, so the way to re-fill disappears. The API (`POST /forms/onboarding/patient/:id`) works, and is what the integration test calls, which is why no test caught this. Until a re-fill entry point exists (the Patients page or the room's rail), §11 step 13 is done through the API.
- **Gap B: "Demo: simulate conversation" ignores a declined consent.** `aiScribeService.simulateSession` checks only `isScribeDemoEnabled()` and the session status, so the demo drafts a SOAP note next to "Consent DECLINED". Demo-only (off in production unless `AI_SCRIBE_DEMO_ENABLED=true`), but it is the button a demo presses. The fix is a `getConsentState` check returning 403 `consent_declined`, as `uploadAudio` does.
- **Gap C: the portal banner says "Clinic scope required"** for a patient with no `PatientClinicMembership`: `GET /forms/onboarding/me` answers 400 and the page prints the raw message. The default seed's patient has no membership, so the banner can't be shown on the seed.

Also found, and not F1's:

- **Pre-existing from F2/F3:** the room header showed browser-local time, and "AI Scribe / Ready to record" contradicted a "Draft Ready" badge. Both were fixed on `f2-f3-final-fixes` and are now in this branch through the merge in §14.
- **Inviting a staff member needs a custom role first** ("No roles created yet"). Pre-existing; §11 step 19 now invites a provider.
- **The integration suite is order- and state-sensitive.** The tester's first run had 10 failures from app env leaking into the test process, and the second had 6 from rows left by the first; a clean run on a fresh database is green. Run it on a fresh DB with a clean env.
- **`frontend/next-env.d.ts` is rewritten** by `next dev` and `next build` (quote style) and is not git-ignored, so it always shows as modified. Restore it before committing.

---

## 10. After deployment (owner steps)

| #   | Step                                                                                                                                                                                                         | Who    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| 1   | **Wipe and re-stock the database** as planned, then run `20261214000000_f1_patient_forms`. Read §8 point 2 first if the wipe is not happening.                                                               | Arhant |
| 2   | **SMS vendor and BAA.** The text ties a person to a clinic and an appointment time. Twilio (or another vendor) needs a BAA before a real patient is texted. Until then the log channel hands links to staff. | Khush  |
| 3   | **Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`** on Render.                                                                                                                                  | Arhant |
| 4   | **Set `MESSAGING_PHI_POLICY=minimal-no-phi`.** With Twilio set and this unset, production boot fails, deliberately (F2 log §7).                                                                              | Arhant |
| 5   | **Check `FRONTEND_URL`** is the live front door: every form link is built from it.                                                                                                                           | Arhant |
| 6   | **Re-seed the demo clinic** with field-encryption keys loaded, so Anika's onboarding answers are seeded (they're skipped without keys).                                                                      | Arhant |
| 7   | **Walk §11 once on the deployed app** with a phone number you own.                                                                                                                                           | Arhant |
| 8   | **Tell doctors where their intake form is** (sidebar → Intake form) and that it is sent automatically from their second visit with a patient.                                                                | Khush  |

---

## 11. Manual test guide

Local stack, seeded accounts. A freshly seeded clinic's owner may be bounced to `/practice` until the practice application is done (F2 log §11 note). `npx prisma db seed` now creates the clinic's onboarding form (§13); on a database seeded before that, press **Add the onboarding form** in Settings → Forms first.

### The clinic's onboarding form

1. As the owner, open **Settings → Forms**. There is an **Onboarding form** card. Open it: the **recording consent** question is greyed out, with no Remove. Add a question and save.
2. The template list shows a **kind** badge on every row. The onboarding row has no **Disable**.
3. The **Require the onboarding form before a consultation** box is ticked. Only the owner can change it.

### The room

4. As the front desk, **New appointment → Add new patient**, name and a `+1555…` phone only. Book them for a few minutes from now. The dialog then offers **Fill in now** and **Send to patient**. Press **Later**.
5. As the doctor, open that visit and **Enter Consultation Room**. You see **Onboarding form not completed**, with **Send to patient** and **Fill in now**, instead of the room.
6. Press **Send to patient**. Locally nothing is set up to send, so the card shows the link and says nothing was sent. Copy it.
7. Open the visit page: an amber note under **Enter Consultation Room** says the room will ask for the onboarding form. Open the scribe console for the same visit (`/dashboard/provider/visits/<visit id>/scribe`): it shows the same **Onboarding form not completed** card in place of **Start documentation session**.

### The walk-in's link

8. In a private window, open the link. It says **Hi <name>**, asks for an e-mail (theirs is a placeholder) and a password. Set them up.
9. The onboarding form appears. Answer **Yes** to recording and submit. **Thank you**.
10. Open the link again: **Already done**.
11. Back as the doctor, press **Check again** (or reload). The room opens. Start the scribe: consent is already **granted**, from the form.

### The No case

12. Repeat 4–9 with another walk-in, answering **No**. The room **opens**, but recording is refused: consent is **declined**, and it can't be attested over in the room.
13. Change that patient's answer to **Yes**. There is **no UI for this yet** (§9 gap A): send `POST /api/v1/forms/onboarding/patient/<patient id>` as the front desk, with `{"responses": {"recordingConsent": "yes", ...}}`. The room now has consent: the later answer wins.

### The doctor's intake form

14. As the doctor, sidebar → **Intake form**. Three default questions; set **How long before the visit** to **45 minutes** and save.
15. Book the walk-in from step 8 a **second** visit with this doctor, starting in about 40 minutes. Within a minute the API log shows `[Messaging] ... Not sent:` with the subject only, and a `FormRequest` row exists for that visit.
16. Book a **first** visit for a brand-new patient at the same lead. **No** text, no row.
17. As the walk-in, open the second visit's link (or `/intake/<visit id>` signed in) and answer. As the doctor, the visit page shows **Before your visit** with the answers, and **Patient registration** with the onboarding answers.

### The setting

18. As the owner, untick **Require the onboarding form**. A patient with no form can now be seen. Tick it again.

### Set-password

19. Invite a **provider** (a staff invite needs a custom role first, §9). Their link opens on **Hi <name>, set your password**, then "Create a password for your Medoflow account." A used or made-up link says it is invalid or expired before anything is typed.

### What §11 did not cover before the manual round

20. **Web sign-up on a clinic's own site.** Open the clinic's site (`/clinic/<slug>` or its own domain), **Sign up** as a new patient. After the account is made, the onboarding questions appear, with **Later**. Answer them. Signing up from inside a booking (`/book/…`) skips this step, so the held slot isn't lost.
21. **The portal banner.** Sign in as a patient who **belongs** to the clinic (has a clinic membership; the seeded patient does not, §9 gap C) and hasn't filled the form: `/account` shows **Complete your registration form**, linking to `/account/onboarding`.
22. **The link's other states.** Take a sent link and:
    - sign in as a **different** patient and open it: "This form is for another account";
    - expire it (`UPDATE "FormRequest" SET "expiresAt" = now() - interval '1 minute' WHERE id = '<id>'`) and open it: "This link has expired";
    - `curl -sD - -o /dev/null "http://localhost:3000/forms/open?t=x" | grep -i referrer` shows `Referrer-Policy: no-referrer`.
23. **A freshly signed-up clinic.** Sign up a new clinic at `/get-started`. Settings → Forms already has the onboarding form; booking a new patient and opening the room shows the gate.
24. **Video visits.** The gate is on the doctor's video room and token too, but locally the video provider (JaaS) isn't configured, so "not set up" answers first. Covered by the integration suite (`video visits` block); not walkable locally.

### Result sheet

| Step  | Expected                                                   | Pass / fail | Notes |
| ----- | ---------------------------------------------------------- | ----------- | ----- |
| 1–3   | Onboarding card, consent locked, setting on, owner-only    |             |       |
| 4–7   | Room and scribe gated; link handed to staff                |             |       |
| 8–11  | Account set-up by name; form once; room opens with consent |             |       |
| 12–13 | No opens the room without recording; later Yes wins        |             |       |
| 14–17 | Intake text on the second visit only; answers on the visit |             |       |
| 18    | Setting off lets an un-onboarded patient through           |             |       |
| 19    | Set-password names the person                              |             |       |
| 20    | Clinic-site sign-up asks the onboarding questions          |             |       |
| 21    | Portal banner for a member patient with no form            |             |       |
| 22    | Another account / expired / no-referrer header             |             |       |
| 23    | Fresh clinic has the form and the gate                     |             |       |

---

## 12. Proposed plan IDs

To add to `development-plan.md` once this is merged, under Component 3:

| ID       | Item                                                                                        |
| -------- | ------------------------------------------------------------------------------------------- |
| **B3.5** | Form kinds, the onboarding form with locked recording consent, doctors' own intake forms    |
| **B3.6** | Form links (`FormRequest`), walk-in account set-up, the pre-visit intake text               |
| **B3.7** | The onboarding gate on the room, video and scribe; consent from the onboarding form         |
| **F3.5** | Settings → Forms onboarding card and clinic switch; the doctor's Intake form page           |
| **F3.6** | The room's gate card, Fill in now / Send, onboarding at sign-up and after "Add new patient" |
| **F3.7** | The public form-link page, the portal banner, and the set-password greeting                 |

---

## 13. The manual test round (2026-12-14)

After this log was first written, the whole of §11 was walked by hand and in a browser against a real API, on a throwaway database, with every automated gate re-run. **Every §11 step passed, and every gate matched this log.** The round also produced three gaps and eleven UI defects.

The owner's decision on what to do with them: **fix the UI defects and the blocker; leave the three gaps**, recorded in §9.

### 13.1 The tester's result sheet

| Step  | Expected                                                   | Result                                                                                                                                                                                                            |
| ----- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–3   | Onboarding card, consent locked, setting on, owner-only    | **Pass.** Consent greyed with a padlock, no Remove; kind badges; onboarding row has no Disable; the setting is absent for front desk and the API refuses their PATCH                                              |
| 4–7   | Room and scribe gated; link handed to staff                | **Pass.** Gate card instead of the room; "nothing was sent" and a 64-hex link; `FormRequest` ONBOARDING, channel `log`, 7-day expiry                                                                              |
| 8–11  | Account set-up by name; form once; room opens with consent | **Pass.** Greeted by name, placeholder e-mail replaced, `mustSetPassword` false, answers sealed `fle:v1:k1:`, "Already done" on reopen, room opens GRANTED                                                        |
| 12–13 | No opens the room without recording; later Yes wins        | **Pass** (13 through the API: §9 gap A). No → room opens, consent DECLINED, "Start recording" disabled, no verbal attestation offered; a later Yes → GRANTED, audited with `source: 'ONBOARDING_FORM'`            |
| 14–17 | Intake text on the second visit only; answers on the visit | **Pass.** Lead 45 saved; the second visit got its `FormRequest` and log line; the new patient's **first** visit got neither, past the due mark; answers show as "Before your visit" beside "Patient registration" |
| 18    | Setting off lets an un-onboarded patient through           | **Pass.** Toast, room opens AWAITING CONSENT with the verbal fallback; re-ticked, the gate returns                                                                                                                |
| 19    | Set-password names the person                              | **Pass.** A made-up token says invalid or expired before anything is typed                                                                                                                                        |

The tester also confirmed, outside §11: `Referrer-Policy: no-referrer` is served on `/forms/open`; a backdated link reads as expired; and both message templates carry the clinic, the time and the link only.

**Their throwaway-database changes, disclosed:** stamped `Tenant.termsAcceptedAt` to clear the `/practice` redirect; replaced `ProviderAvailability` with all-day windows (the machine clock sat outside the seeded Mon–Fri 09:00–17:00 ET, so "Walk-in, now" had no slot); created the onboarding template by hand (now unnecessary, see the blocker below); and backdated one `FormRequest` to test the expired state.

### 13.2 What was fixed

| #           | Found                                                                                                                   | Fix                                                                                     | Pinned by                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Blocker** | `prisma db seed` created no onboarding form, so §11 step 1 failed on a fresh seed                                       | The seed adds it, idempotent by kind                                                    | Seeding a fresh database twice: one ONBOARDING template, with the consent question |
| **1**       | After submitting, the link page stayed scrolled past "Thank you", on the newsletter block                               | Every stage starts at the top                                                           | Component test (`scrollTo`) and a 375px browser check (`toBeInViewport`)           |
| **2**       | `/forms/open` rendered inside the marketing shell: Features, Pricing, Clinic login, Start free trial, or Store and Cart | `/forms/open` and `/intake/…` are treated as the patient's own pages: no nav, no footer | Browser check that none of that chrome is present, mocked and live                 |
| **3**       | "Add question" appended off-screen with no scroll, so the click looked dead                                             | The new row scrolls into view and takes focus                                           | Component test                                                                     |
| **4**       | A new question landed after the locked consent question                                                                 | It goes above the first locked question                                                 | Component test on the resulting order                                              |
| **5**       | The scribe console offered "Start documentation session" and refused afterwards with a toast, with no way on            | It shows the room's own gate card instead, with Send and Fill in now                    | New mocked browser test                                                            |
| **6**       | The intake page's links pointed at `/dashboard/appointments`, which bounces a patient                                   | They point at `/account/appointments`                                                   | Component test                                                                     |
| **7**       | Submitting the pre-visit form redirected silently                                                                       | A "Thank you" with a link to their appointments                                         | Component test and the live spec                                                   |
| **8**       | "Sign out" on a link landed on the marketing home page, though its own copy says to open the link again                 | It returns to the link                                                                  | Component test                                                                     |
| **9**       | A walk-in's `@patients.invalid` placeholder was shown beside their name in five staff places                            | `contactLabel()` everywhere, as elsewhere in the app                                    | Typed as nullable; existing suites re-run                                          |
| **10**      | The set-password page named the person twice in two lines                                                               | The subtitle no longer repeats the name                                                 | Component test updated                                                             |
| **11a**     | A doctor's intake form read "Clinic-wide"                                                                               | It reads "This doctor"                                                                  | Seen in the live browser                                                           |
| **11b**     | A form name in the answers list underlined like a link                                                                  | No underline on hover                                                                   | —                                                                                  |
| **11c-d**   | The booking dialog kept "New appointment" after booking, with a lone primary "Later"                                    | "Appointment booked", the next step named, Later with the other choices                 | Assertion added to `new-appointment.spec.ts`                                       |

**11e, the "Clinic playbook" card clipping "guide →": not reproduced.** Walked as the owner at 1280x720 and 1280x900: "Open guide →" is fully visible, and `elementFromPoint` at its right edge is the arrow itself, nothing overlapping. What is true is that the sidebar's nav scrolls **under** the fixed card, so the last item is cut at the card's top edge; that is ordinary scrolling, and the list scrolls. Left alone rather than changing a shared layout with no reproducible defect. Screenshots were taken and checked.

**Defect 12** was two pre-existing F2/F3 issues (browser-local time in the room header, and a "Ready to record" label beside a "Draft Ready" badge), already fixed on `f2-f3-final-fixes`. Those fixes are now in this branch; see §14.

### 13.3 Re-verification after the fixes

```
# Backend
npm run lint                                  # src: 0 warnings
node ../scripts/check-no-em-dash.js backend frontend shared   # ok (953 files)
drop + create + migrate deploy, then npx prisma db seed twice
#   ONBOARDING | 1 | consent question present       (idempotent)

# Frontend
rm -rf .next/types && pnpm typecheck          # clean
pnpm lint                                     # 0 warnings
pnpm test:coverage
#   Test Files  65 passed (65)
#        Tests  783 passed (783)
NEXT_PUBLIC_API_URL=... next build --webpack  # exit 0
E2E_SKIP_BUILD=1 pnpm exec playwright test
#   125 passed, 22 skipped (10.8m)            exit 0

# Live, no mocks: fresh mf_f1, API as medoflow_app with RLS and encryption on
pnpm exec playwright test e2e/live-patient-forms.spec.ts
#   6 passed (12.2s)
```

The live spec now also checks the visit page's warning before the room, that neither the link page nor the pre-visit forms carry marketing chrome, and that each ends on a "Thank you" in view leading to the patient's own appointments.

The backend changed only in `prisma/seed.ts`, so its unit and integration suites were not re-run after the round; they stand at the §4.1 figures. Run them on a fresh database, with no app env in the shell (§9).

---

## 14. Merging `development` (2026-12-14)

`f2-f3-final-fixes` was merged into `development` as PR #34, so the nine commits this log expected to conflict with are now upstream. `origin/development` (`a91d7e9`) was merged into this branch as `2c67a8d`.

**Git reported no conflicts**, in the three files the log named or anywhere else. Six files had changes on both sides:

| File                                              | Both sides touched                                                                                                  | Outcome                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `NewAppointmentDialog.tsx`                        | F1's onboarding block and booked-state wording; development's booking-window and "only promise what was sent" fixes | Clean. Development's invite-link block survives word for word, nested inside F1's booked state |
| `consultation/page.tsx`                           | F1's gate card, patient forms and `contactLabel`; development's room-header fixes                                   | Clean                                                                                          |
| `consultationController.ts`                       | F1's onboarding gate on the video room and token; development's refusal codes                                       | Clean, no development line changed                                                             |
| `AppointmentSheet.tsx`                            | F1's `contactLabel`; development's clinician row                                                                    | Clean                                                                                          |
| `fixtures.ts`, `freshClinicNoWebsite.int.test.ts` | F1's `requireOnboarding` option and gate assertions                                                                 | Clean                                                                                          |

Each merged file was then read against `origin/development` line by line: every difference is an F1 addition, and nothing from development was dropped.

**One thing the merge broke, which only the tests caught.** Development's new `tests/components/appointmentSheet.test.tsx` replaces the whole `@/lib/patientApi` module with a mock exporting only `getAppointmentById`. F1 had added `contactLabel` to that component, so all three of development's new sheet tests failed with "No contactLabel export is defined on the mock". The component is right and so is the test's intent, so the mock now keeps the real module (`importOriginal`) and stubs only the fetch. This is the clearest argument for running the other side's tests after a clean merge: nothing conflicted, and three tests still broke.

### Verification after the merge

```
# Backend
npm run typecheck                  # src + tsconfig.test.json: clean
npm run lint                       # 0 warnings
npm test
#   Test Files  55 passed (55)
#        Tests  890 passed (890)        (864 before the merge)
npm run test:integration           # fresh mf_f1m, as medoflow_app, RLS enforced
#   Test Files  37 passed | 2 skipped (39)
#        Tests  526 passed | 2 skipped (528)   (509 before)

# Frontend
rm -rf .next/types && pnpm typecheck   # clean
pnpm lint                              # 0 warnings
pnpm test
#   Test Files  69 passed (69)
#        Tests  818 passed (818)        (783 before)
NEXT_PUBLIC_DISPLAY_TIMEZONE=UTC pnpm exec playwright test
#   128 passed, 22 skipped (11.4m)      exit 0      (125 before)
```

The live suite was not re-run after the merge: it needs a seeded stack, and the merge changed none of the paths it drives. It stands at the §4.5 result.

**A note on the integration database, worth copying.** Creating it with a blanket `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES TO medoflow_app` makes two suites fail: `AuditLog` and `ClinicAgreement` are **append-only**, and the migrations deliberately `REVOKE UPDATE, DELETE, TRUNCATE` on them. The blanket grant hands those rights back and the append-only tests correctly object. Create the database and run `prisma migrate deploy`, and nothing else: the migrations grant exactly what the app role should have.

---

## 15. What CI caught that nothing local did (2026-12-14)

The branch was pushed and [PR #35](https://github.com/team-avo/MedoFlow/pull/35) opened with every local gate green. **The backend quality gate failed**, on two F1 tests, and it was right to.

```
Expected: "Clinic f1-... has asked you to fill in your registration form: http://localhost:3000/forms/open?t=..."
Received: "Clinic f1-... has asked you to fill in your registration form: ***localhost:5432/medoflow_ci/forms/open?t=..."
```

GitHub masked the `***`. Reproduced locally with the same environment, it reads in full:

```
Clinic f1-2b22acc6 has asked you to fill in your registration form:
postgresql://medoflow_app:ci_app_password@localhost:5432/medoflow_ci/forms/open?t=496b611b...
```

**The patient's text message carried the database user and password.**

**Why.** `formRequestService.frontendUrl()` reads `FRONTEND_URL || APP_URL || 'http://localhost:3000'`, copied from the six services that already did it that way. The backend CI job sets `APP_URL` to the Postgres URL for the integration database (`deploy.yml` line 90) and sets no `FRONTEND_URL`, so the fallback resolved to the connection string. Nothing local reproduced it because a developer machine has neither variable, so the `localhost:3000` default held.

**It is not only a test problem.** Production sets `FRONTEND_URL`, and `envValidation` checks its format, but nothing **requires** it. An environment with `FRONTEND_URL` missing and an `APP_URL` holding a database URL would send credentials to patients by SMS. That reaches six other link types besides F1's; see §9.

**Fixed here:**

1. **CI pins `FRONTEND_URL=http://localhost:3000`** on the integration step, with the reason written beside it. That makes links deterministic for every service in CI, not only F1's.
2. **The two tests derive the expected origin** the same way the service does, instead of assuming `localhost:3000`, so they assert the message's wording rather than the runner's environment.
3. **A new `expectSafeLink()` guard** on both message assertions: the body must hold an `http(s)` link, must not contain `postgres`, and must carry no credentials before the token. Run against the broken environment it fails; that is the assertion that would have caught this before CI did.

**Left alone, deliberately:** the `FRONTEND_URL || APP_URL` fallback in all seven services. It is pre-existing, it reaches well beyond F1, and whether `APP_URL` should be a fallback at all is the owner's call. It is in §9 as a known limit with the evidence above.

**The lesson worth keeping:** every local gate passed because a developer machine happens to have neither variable set. CI had one of them set to something that was never a web address, and the fallback took it without question. A fallback chain that accepts any string will eventually be handed the wrong one.

### 15.1 The second run: the secret scan

With the link fix in place the integration suites passed in CI, and the backend gate
failed one step later instead, on **Secret scan (git history)**: `leaks found: 4`.

| Commit    | File                                                       | Line | Value                                                            |
| --------- | ---------------------------------------------------------- | ---- | ---------------------------------------------------------------- |
| `b24a1b4` | `frontend/tests/components/f1PatientForms.test.tsx`        | 285  | `Synthetic-Pass-2026`                                            |
| `66148c6` | `backend/src/tests/integration/f1PatientForms.int.test.ts` | 689  | `Synthetic-Walkin-2026`                                          |
| `66148c6` | `backend/src/tests/integration/f1PatientForms.int.test.ts` | 1121 | `Synthetic-Invite-2026` (twice, as password and confirmPassword) |

All four are made-up fixture passwords for the suites, matched by gitleaks'
`generic-api-key` rule on entropy alone. They are the same class of false positive the
repository already allow-lists for `rateLimit.int.test.ts` and `helpers.ts`, so they were
added to `.gitleaksignore` the same way: one commit-scoped fingerprint each, under a
comment giving the reason.

Verified locally with the same tool and the same commit range CI uses
(`gitleaks detect --log-opts="--no-merges --first-parent <base>^..HEAD"`), both ways:
**4 leaks** with the entries removed, **no leaks found** with them in place.

Worth noting against §15's lesson: this one could not have been caught by any local test,
only by running the scanner itself. It is now a one-line local check before a push.
