# F1 · Patient forms and the consultation-room check — walkthrough and verification

**Date:** 2026-12-14 · **Branch:** `feat/f1-patient-forms` (from `development` at `908291d`) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** Khush's 2026-12-09 feedback, [medoflow-feature-list-2026-12-09.md](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-09.md) §F1. He asked for two kinds of patient form:

- an **onboarding form**, filled once per clinic at registration, which carries the **recording consent** and is **required**;
- an **intake form** that **each doctor writes for themselves**, sent by text **about 30 minutes before every visit after the first**, and **optional**.

The doctor must not be able to enter the consultation room while the onboarding form is missing. The room shows a prompt instead.

This is an extension of Component 3 (clinical records and forms). It reuses F2's `services/messaging/`: there is still only one place a patient message is sent from.

**Owner decisions taken while building (2026-12-14):**

- **Branch from `development` as it is.** The 9 unpushed `f2-f3-final-fixes` commits are not on this branch. Expect conflicts when both merge (§9).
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

- Backend: typecheck clean (`src` + `tsconfig.test.json`), lint zero-warnings, **864 unit tests green**, **509 integration tests green** (2 benchmark files skipped), synthetic-fixture check, em-dash check and dependency audit clean.
- Frontend: typecheck clean, lint zero-warnings, em-dash check and audit clean, **779 unit/component tests green** with coverage, `next build` green, **124 e2e tests green** (16 skipped: the opt-in live suites).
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

---

## 3. What changed (files)

60 files, +6331 / −503, in 12 commits (6 backend, 6 frontend), then one more commit adding the opt-in live spec and this log. Nothing pushed.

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

**Consent.** `aiScribeService.getConsentState` has a new source, `ONBOARDING_FORM`. When the room opens, a PENDING session takes its consent from the onboarding answer (Yes → GRANTED, No → DECLINED), audited `CONSENT_GRANTED` / `CONSENT_DECLINED` with `source: 'ONBOARDING_FORM'`. **A decline always wins**: a No in the form can't be attested over in the room, and a decline the patient gives in the room after a Yes still stands. Staff change the answer by filling the form again; the latest answer counts.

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
#        Tests  779 passed (779)
node scripts/audit-frontend.js           # ok
NEXT_PUBLIC_DISPLAY_TIMEZONE=UTC pnpm build          # ok
E2E_SKIP_BUILD=1 NEXT_PUBLIC_DISPLAY_TIMEZONE=UTC pnpm exec playwright test
#   124 passed, 16 skipped (11.1m)        exit 0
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

The whole suite, mocked API, one worker: **124 passed, 16 skipped, in 11.1 minutes, exit 0.** The 16 skipped are the older opt-in live specs (`live-fresh-clinic` 6, `live-site` 4, `live-records`, `live-rx-cart` and `live-scribe` 2 each), which need a running stack. Every spec that passed before this branch still passes, alongside the new `patient-forms.spec.ts` (6).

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
- **The 9 unpushed `f2-f3-final-fixes` commits will conflict** in `NewAppointmentDialog`, the consultation page and `consultationController`. Whichever merges second rebases.
- **The patient's join-by-token video link is not gated** (§3.3). The doctor's side is, which is what stops the visit.
- **The sign-up onboarding step is skipped while booking** (§6), on purpose.
- **F2's `/appointments/manage?t=` page likely leaks its token in `Referer`**, the same way problem 2 did here. Same one-line fix in `next.config.js`, plus a test. Not on this branch.
- **Password length is inconsistent:** `set-password` accepts 6 characters, the form-link set-up asks for 8. Pre-existing on the first; worth aligning on 8.
- **Pre-existing, from C3, still open:** `/visits/clinic` is shadowed by `/visits/:id`, and SOAP-note writes are not schema-validated.
- **No real SMS was sent.** Nothing is configured locally; every live message went to the log channel, which logs the subject only.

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

Local stack, seeded accounts. A freshly seeded clinic's owner may be bounced to `/practice` until the practice application is done (F2 log §11 note).

### The clinic's onboarding form

1. As the owner, open **Settings → Forms**. There is an **Onboarding form** card. Open it: the **recording consent** question is greyed out, with no Remove. Add a question and save.
2. The template list shows a **kind** badge on every row. The onboarding row has no **Disable**.
3. The **Require the onboarding form before a consultation** box is ticked. Only the owner can change it.

### The room

4. As the front desk, **New appointment → Add new patient**, name and a `+1555…` phone only. Book them for a few minutes from now. The dialog then offers **Fill in now** and **Send to patient**. Press **Later**.
5. As the doctor, open that visit and **Enter Consultation Room**. You see **Onboarding form not completed**, with **Send to patient** and **Fill in now**, instead of the room.
6. Press **Send to patient**. Locally nothing is set up to send, so the card shows the link and says nothing was sent. Copy it.
7. Try the scribe console for the same patient: it refuses for the same reason.

### The walk-in's link

8. In a private window, open the link. It says **Hi <name>**, asks for an e-mail (theirs is a placeholder) and a password. Set them up.
9. The onboarding form appears. Answer **Yes** to recording and submit. **Thank you**.
10. Open the link again: **Already done**.
11. Back as the doctor, press **Check again** (or reload). The room opens. Start the scribe: consent is already **granted**, from the form.

### The No case

12. Repeat 4–9 with another walk-in, answering **No**. The room **opens**, but recording is refused: consent is **declined**, and it can't be attested over in the room.
13. As the front desk, **Fill in now** for that patient again with **Yes**. The room now has consent: the later answer wins.

### The doctor's intake form

14. As the doctor, sidebar → **Intake form**. Three default questions; set **How long before the visit** to **45 minutes** and save.
15. Book the walk-in from step 8 a **second** visit with this doctor, starting in about 40 minutes. Within a minute the API log shows `[Messaging] ... Not sent:` with the subject only, and a `FormRequest` row exists for that visit.
16. Book a **first** visit for a brand-new patient at the same lead. **No** text, no row.
17. As the walk-in, open the second visit's link (or `/intake/<visit id>` signed in) and answer. As the doctor, the visit page shows **Before your visit** with the answers, and **Patient registration** with the onboarding answers.

### The setting

18. As the owner, untick **Require the onboarding form**. A patient with no form can now be seen. Tick it again.

### Set-password

19. Invite a staff member. Their link opens on **Hi <name>, set your password**. A used or made-up link says it is invalid or expired before anything is typed.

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
