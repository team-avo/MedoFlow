# F16 · F17 · F18 · F10 · F20 · F21 (+ F12) — the Component 1 scheduling round

**Date:** 2026-12-16 · **Branch:** `feat/component-1-scheduling` (from `development` at `d292210`) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** F16, F17, F18, F20, F21 and F10 in [medoflow-feature-list-2026-12-16.md](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-16.md) §3, tracing back to I1-I8 and H6 in [khush-feedback-and-actions.md](../arh-agent-docs/kush-notes/khush-feedback-and-actions.md).

**Owner decisions taken while building:**

- **F12 was pulled forward**, out of priority order, because the summary modal is what the user asked for in place of F10's "link to the originating visit". It is the largest single item in this round and it opens a second PHI path to the model provider.
- **One branch, one PR.** Raised that six features plus an AI path is hard to review as one PR; the user reaffirmed one PR. The eight commits are per-feature and independently revertable.
- **The follow-up badge does not link.** The route to the originating visit is the summary modal, which lists every visit. A second, quieter link from the badge would be two ways to the same place carrying different amounts of context. This means **F10's done-when is not met as written** (§8.1).
- **The summary modal is clinicians and the owner only**, to be narrowed later to the patient's own doctor (§8.4).
- **F16 is a UX and access change, not a schema change.** No date-scoped availability, so "I will work this one Saturday" stays unexpressible (§8.6).
- **The clinic's display zone has no owner UI knob** (§5.3) — a stated departure from the approved plan.

---

## 1. Outcome

| AC    | What                                                                                 | Status    | Evidence                                                                                                                                           |
| ----- | ------------------------------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| F16.1 | A doctor sets their own hours from their own sidebar                                 | ✅        | `/dashboard/provider/availability` + "My hours" in the PROVIDER sidebar; `providerAvailability.int.test.ts` reads and writes without a provider id |
| F16.2 | A doctor cannot write another clinician's hours                                      | ✅        | "keeps the hours on the provider who asked, never on another one"; "still refuses a doctor the admin route that names a provider id"               |
| F16.3 | Time off can be created, listed **and removed**                                      | ✅        | The API had no delete and no list at all before this; "is created, listed and removed"                                                             |
| F16.4 | The admin screen and the doctor screen are one component                             | ✅        | `components/availability/AvailabilityEditor.tsx`; the admin page shrank from 584 lines to a scope prop                                             |
| F18.1 | A visit carries one of the three types                                               | ✅        | `enum VisitType`; "is whatever staff booked it as", "refuses a type that is not one of the three"                                                  |
| F18.2 | Every read endpoint returns it, the calendar included                                | ✅        | `appointmentVisitTypeSelect`; "comes back on the calendar, which selects its columns by name"                                                      |
| F10.1 | A follow-up booked through note approval is marked as one                            | ✅        | `bookProposal` writes `visitType` and `followUpForId`; asserted in `followUpBooking.int.test.ts`                                                   |
| F10.2 | Follow-ups booked **before** this change are marked too                              | ✅        | Migration backfill, proved on rows created before `migrate deploy` ran (§4)                                                                        |
| F10.3 | The marker appears everywhere staff see a visit                                      | ✅        | Seven surfaces, §3.4; icon-only on a calendar block, with the word in its `title` and `aria-label`                                                 |
| F10.4 | Clicking through reaches the visit it came from                                      | ⚠️ varied | Two clicks, via the summary modal, by decision. §8.1                                                                                               |
| F17.1 | Patient first, visit type beside it, no View details column, the row opens the visit | ✅        | `appointments/page.tsx` columns rewritten; `AppTable.onRowClick` wired for the first time                                                          |
| F17.2 | The list is fully keyboard-operable                                                  | ✅        | `AppTable` desktop rows gained `tabIndex`, an `aria-label` and an Enter/Space handler; 11 cases in `appointmentsListRow.test.tsx`                  |
| F17.3 | The clinician's name opens their details                                             | ✅        | `ClinicianPopover`, which fetches only once opened                                                                                                 |
| F17.4 | The status offers to cancel                                                          | ✅        | `isCancellable` + the existing `CancelAppointmentDialog`; a single appointment could not be cancelled from this list at all before                 |
| F20.1 | Every staff time says which zone it is in                                            | ✅        | `displayTimeZoneLabel()` in the header; `DisplayTimeZoneProvider`                                                                                  |
| F20.2 | Staff can switch zone, and the choice survives a reload                              | ✅        | `TimeZoneSwitcher`, `mf_display_tz` cookie; 6 cases in `displayTimeZone.test.tsx`                                                                  |
| F20.3 | The default is the clinic's own zone                                                 | ✅        | `Clinic.timezone`, backfilled from the oldest active location; `clinicTimeZone.int.test.ts`                                                        |
| F20.4 | Patients keep their own zone, labelled                                               | ✅        | The switcher is staff-only; the portal and the reminder emails were already correct and were left alone                                            |
| F21.1 | A form says what it needs before anyone types                                        | ✅        | `AppFormField` emits `aria-required` / `aria-invalid` / `aria-describedby`; `aria-required` appeared nowhere in the repo before                    |
| F21.2 | The either/or rule is told truthfully                                                | ✅        | Email **or** phone shown on both fields, neither asterisked, matching `clinicPatientCreateSchema`'s `.refine`; §5.5                                |
| F12.1 | Approving a note rebuilds the patient's summary                                      | ✅        | Queued from the post-commit block of `approveDraft`; asserted in `aiScribe.int.test.ts` and `criticalRemediation.test.ts`                          |
| F12.2 | The summary names exactly the visits it covers                                       | ✅        | `coveredVisitIds` written from the same list sent to the model, in the same call; "covers exactly the approved visits it names, and says so"       |
| F12.3 | A patient with no approved visits gets an honest empty state                         | ✅        | "is honest about a patient with no approved visits"; the modal says there is nothing to summarise                                                  |
| F12.4 | A front-desk user is refused                                                         | ✅        | "refuses a front-desk user"; the guard is "has an active provider row in this clinic"                                                              |
| F12.5 | With no AI provider configured the appointment list still renders                    | ✅        | `ai_not_configured` stored as a code; the modal says "not switched on" and lists the visits                                                        |

**Universal standard:**

- Backend: typecheck clean (`tsc` + `tsconfig.test.json`), lint zero-warnings, synthetic-fixture check clean (140 files), **922 unit tests green** (55 files), **583 integration tests green** (41 files, 2 benchmark files skipped).
- Frontend: typecheck clean, lint zero-warnings, **963 unit and component tests green** (85 files), **32 timezone tests green** under `TZ=Asia/Kolkata`, production build clean.
- CTO-11 em-dash guard: clean, 1001 files.
- **Three Prisma migrations**, all applied to an empty database by `prisma migrate deploy` with no manual step.
- **One new `ENCRYPTED_FIELDS` entry** (`PatientCollectiveSummary.summary`), and one new RLS-protected table.
- **One new production dependency**, `@radix-ui/react-popover`, which the CI audit gate checks.
- **One new PHI path**: a whole-history summary to the same model provider the scribe already uses. See §7.
- **Still open:** peer review and merge; the owner steps in §6.

---

## 2. Problems found before building

These are defects the round uncovered rather than introduced. Each one was in `development` before this branch.

1. **`Appointment` had no link to an originating visit at all.** The only connection was `FollowUpProposal.bookedAppointmentId`, a plain `String?` with no relation, no foreign key and no index, which nothing in the repo ever queried in reverse. `bookProposal` wrote `bookingSource: 'PROVIDER'` on the new appointment, which is what every staff booking writes. So "the data is already there" was true only on the proposal, and no surface could tell a follow-up from any other doctor booking.

2. **All four availability write routes had no validation schema.** The required-field checks were hand-rolled in the controller. There was no availability DELETE, and no list or delete for unavailability at all, so time off could be created and never removed.

3. **The conflict preview used server-local time.** `getDay()` and `timeToMinutes` ran in the server's zone, not the location's, so a booking's weekday could be computed wrongly either side of midnight. It also inspected only the one weekday being edited, so a delete or a new time-off block got no preview at all: a deletion path that silently orphans bookings, sitting beside an update path that warns.

4. **`updateAvailability` discarded a per-location assignment.** It reset `locationId` to the online location on every update.

5. **`AppTable.onRowClick` existed and no caller in the repo used it.** Wiring it up is what turned up the real problem: the desktop `<TableRow>` got no `tabIndex`, `role` or key handler, so only the mobile card branch was keyboard-accessible. Fixed in `AppTable` itself, where all 13 call sites benefit.

6. **The appointments list carried no cancellation-policy fields.** Three read sites selected `service: { id, name }` only, so a cancellation started from the list would have been described to the user as free regardless of the window or the fee. This is the defect behind F17's "the status should offer to cancel": the dialog was correct, the data feeding it was not.

7. **`aria-required` appeared nowhere in the repo.** `AppFormField` already rendered an asterisk and an error paragraph, but emitted no `aria-required`, no `aria-invalid` and no `aria-describedby`, and the error `<p>` had no `id` and no `role="alert"`. A screen reader was told nothing.

8. **The availability row labelled its date input "Weekday", and `AddSlotForm` labelled it "Effective Date"** — and both discarded the date and sent `{ weekday, startTime, endTime }`. The UI already implied day-specific editing the backend does not do.

9. **`/dashboard/providers` was a 404.** The admin availability screen's back link pointed at it; that directory holds only `[id]/`. Now `/dashboard/staff`.

10. **`findProviderHoursConflict` ignores `ProviderUnavailability`.** A staff booking placed without a hold can land inside a doctor's time off. Pre-existing, widened in visibility by F16 giving doctors a time-off screen. Flagged, not fixed (§8.7).

### Four found in this round's own work, by the verification rather than by review

Each was written, then caught, then fixed on this branch. They are listed because a walkthrough that only shows the finished state hides where the risk actually was.

11. **A clickable row must not be `role="button"`.** F17's first version put it on the `<tr>`. A button's accessible name is computed from its contents, so the row's name became every cell's text run together, including the labels of the buttons in the actions column: unusable read aloud, and ambiguous to every by-name query. On a table it is worse than cosmetic, because `role="button"` replaces the row semantics and a screen reader loses the grid and its column headers. `waitlist-recurring.spec.ts` caught it by resolving `getByRole('button', { name: 'Cancel series' })` to the **row**, clicking it, and navigating away before the confirm dialog could open. The row is now a row with `tabIndex`, an Enter/Space handler, and an `aria-label` from the new `rowLabel` prop that says what activating it does.

12. **F21 marked email and phone as required, which is the lie the plan set out to avoid.** Neither is individually required; `clinicPatientCreateSchema` wants one of the two. Both carried an asterisk and `aria-required="true"`. Only `name` is required now, and the either/or is carried by the description and the shared error on both fields (§5.5). Found because `getByLabel('Email')` started matching two controls once the accessible name became "Email (required)".

13. **The F12 enqueue was awaited.** BullMQ's connection sets no `maxRetriesPerRequest`, so with Redis unreachable a queued command waits rather than failing, and awaiting it would have held every note approval open for the length of the outage. `criticalRemediation.test.ts`, which has no Redis, timed out at 5 s. The module import is still awaited; the acknowledgement is not.

14. **`PatientCollectiveSummary` was missing from `CLINIC_SCOPED_MODELS`.** `tenantGuard.test.ts` walks the DMMF and fails on any model with a required `clinicId` that is neither guarded nor explicitly exempt, which is exactly what a new clinic-scoped table should trip.

---

## 3. What changed (files)

### 3.1 F16 — a doctor's own hours (commits `5aabbbb`, `8789054`, `74d2e56`, `985bc59`)

- `backend/src/routes/providers.ts` — seven provider-self routes (`GET/POST/PUT/DELETE /providers/me/availability[/:id]`, `GET/POST/DELETE /providers/me/unavailability[/:id]`), following the existing `/providers/me/profile` precedent, which resolves the provider by `userId`. `req.user` carries no `providerId`, so that lookup is the only correct answer to "is this me".
- `backend/src/validation/module1Schemas.ts` — zod schemas for all of them, and the four pre-existing admin routes retrofitted.
- `backend/src/services/availabilityService.ts` — the timezone-correct conflict preview, a preview for deletions and time off, and the `locationId` reset removed.
- `frontend/components/availability/AvailabilityEditor.tsx` — extracted from the 584-line admin page, taking a `scope` of `{ kind: 'provider', providerId }` or the doctor's own. The grid replaces the `flex flex-wrap items-end` idiom whose helper-text column pushed the date input ~22px out of line (I10), and the labels stop implying date-scoped hours: "Every Thursday", and "Block time off" for one date.
- `frontend/components/ImpactModal.tsx` — `role="dialog"`, `aria-modal`, `aria-labelledby`, Escape to close, focus on the confirm button, and `action`/`confirmLabel` props so a removal does not say "Force update".

Two commits in this group (`8789054`, `985bc59`) are **prettier-only**, made separately so the functional diff is readable.

### 3.2 F18 + F10 backend — visit types and the origin link (commit `8d890c9`)

One piece of work, not two: the feature list says the visit-type field is "tidier for reporting and for F10's follow-up tag", so building F10's marker first and F18's enum second would build the same thing twice.

- `backend/prisma/migrations/20261216000000_visit_type_and_follow_up_link/` — `enum VisitType`, `Appointment.visitType` defaulting to `CONSULTATION`, `Appointment.followUpForId` with a one-to-many self-relation (`FollowUpOf`) and `ON DELETE SET NULL`, two indexes, the missing index on `FollowUpProposal.bookedAppointmentId`, and the backfill from confirmed proposals. **Not `@unique`**, unlike `rescheduledFrom`: one visit can spawn more than one follow-up over time.
- `backend/src/services/appointmentService.ts` — `appointmentVisitTypeSelect`, spread into `getAppointmentsForCalendar`. Six read sites each repeat their own include/select; five are `include`-based and return every scalar for free, so the calendar's explicit select was the single read that would have silently dropped the new columns.
- `backend/src/controllers/appointmentController.ts` — `visitType` is accepted from staff only; a patient labelling their own visit is ignored, and `followUpForId` is never taken from a request body at all.

### 3.3 F17 — the appointments list (commit `31aa4de`)

- `frontend/app/dashboard/appointments/page.tsx` — patient first with the visit markers, a `when` column, the clinician popover, a status cell that opens the cancel dialog, no View details column, and the row itself opening the visit.
- `frontend/components/ui-system/AppTable.tsx` — keyboard support on desktop rows, a new `rowLabel` prop giving the row a real accessible name (§2.11), and `fromInteractiveChild`, which keeps a click on a control inside the row from also firing the row.
- `backend/src/services/appointmentService.ts` — the three list reads now carry `cancellationWindowHours`, `cancellationFeeType` and `cancellationFeeValue` (problem 6).

### 3.4 F10 frontend — the badge (commit `7564be3`)

`frontend/components/appointments/FollowUpBadge.tsx` exports `FOLLOW_UP_LABEL`, `isFollowUp`, `FollowUpBadge` and `VisitMarkers`. Seven surfaces: the appointments list, `AppointmentSheet`, the appointment-detail hero (`onDark`), `TodayAppointmentsCard`, `ProviderDashboard`, the front-desk list, and the calendar block (icon only). The patient portal gets a plain badge with no link.

`VisitMarkers` picks one marker rather than two, because a follow-up's type badge would read "Follow-up" beside a second pill reading "Follow-up".

### 3.5 F20 — the display zone (commit `65f74e0`)

- `backend/prisma/migrations/20261216010000_clinic_timezone/` — `Clinic.timezone`, backfilled with `DISTINCT ON ("clinicId") ... ORDER BY "clinicId", "createdAt" ASC` from the oldest active location.
- `backend/src/services/clinicService.ts` — `syncClinicTimeZoneToLaunchLocation`, called from both branches of `upsertLaunchLocation` and from the practice-details write, which follows the location unless the clinic deliberately differs.
- `backend/src/controllers/authController.ts` — both session payloads now carry `clinic.timezone` and the oldest active location's zone, so the **first** dashboard render already knows the zone and no time is printed twice.
- `frontend/contexts/DisplayTimeZoneContext.tsx`, `lib/timezone.ts` — a module-level active zone the provider sets, so **none of the ~55 call sites changed**.
- `frontend/components/layout/TimeZoneSwitcher.tsx`, `TopBar.tsx`, `DashboardLayout.tsx`.

### 3.6 F21 — required fields (commit `11bddca`)

- `frontend/components/ui-system/AppFormField.tsx` — clones its single element child and sets the accessibility attributes, with the caller's own value always winning. All 12 existing consumers gain them.
- `frontend/components/appointments/NewAppointmentDialog.tsx` — the three new-patient inputs become `AppFormField`s with labels, ids, touch state and the shared either/or message.
- Twelve further forms switched to the fixed component.

### 3.7 F12 — the patient summary (commit `62d98ec`)

- `backend/prisma/migrations/20261216020000_patient_collective_summary/` — the table, `@@unique([patientId, clinicId])`, RLS enabled with the same `medoflow_rls_clinic_allowed("clinicId")` policy as its neighbours, and the grant to `medoflow_app`.
- `backend/src/utils/fieldCrypto.ts` — `PatientCollectiveSummary: { summary: 's' }`. `coveredVisitIds` is deliberately **not** registered (§5.4).
- `backend/src/services/patientSummaryService.ts` — the digest (dates, visit type, subjective/assessment/plan; no names, no ids), the regeneration, the audit row, the read view and the access guard.
- `backend/src/services/scribeAnalysis.ts` — `COLLECTIVE_SUMMARY_PROMPT` and `generateCollectiveSummary`, modelled on `labelSpeakers` rather than `generateAnalysis`: one plain system prompt, `temperature: 0`, prose back rather than a JSON tree.
- `backend/src/queues/aiScribeQueue.ts` — a `patient-summary` job kind on the **existing** queue (§5.6).
- `frontend/components/patient/PatientSummaryModal.tsx`, wired to the patient's name in the list and to a button on the appointment page.

### 3.8 The two accessibility fixes (commit `efb0c1e`)

Separate from the features, because they correct this branch's own work rather than adding to it: §2.11 (the row's role and its accessible name, plus the new `rowLabel` prop) and §2.12 (email and phone no longer claiming to be required). The two e2e specs that addressed those inputs by their old `aria-label`s were updated with them.

---

## 4. Verification: commands and results

```
$ node scripts/check-no-em-dash.js backend frontend shared
No em dashes in 1001 files.

$ cd backend && pnpm run typecheck && pnpm run lint
(clean)

$ node scripts/check-synthetic-fixtures.js
✓ synthetic-fixture check passed (140 files scanned)

$ pnpm run test:coverage
Test Files  55 passed (55)
     Tests  922 passed (922)

$ DATABASE_URL=postgresql://postgres:postgres@localhost:55432/mf_fresh pnpm exec prisma migrate deploy
  └─ 20261216000000_visit_type_and_follow_up_link/
  └─ 20261216010000_clinic_timezone/
  └─ 20261216020000_patient_collective_summary/
All migrations have been successfully applied.

$ INTEGRATION_DATABASE_URL=... INTEGRATION_ADMIN_DATABASE_URL=... FRONTEND_URL=... \
    pnpm run test:integration:coverage
Test Files  41 passed | 2 skipped (43)
     Tests  583 passed | 2 skipped (585)

$ cd ../frontend && pnpm run typecheck && pnpm run lint
(clean)

$ pnpm run test:coverage
Test Files  85 passed (85)
     Tests  963 passed (963)

$ pnpm run test:tz            # TZ=Asia/Kolkata
Test Files  3 passed (3)
     Tests  32 passed (32)

$ pnpm run build
✓ Compiled successfully in 26.8s

$ pnpm test:e2e            # CI has e2e commented out; run locally
22 skipped
113 passed (4.7m)
```

The two skipped integration files are the pre-existing opt-in benchmarks (`availability.bench`, `liveCaption.bench`). The 22 skipped e2e are the pre-existing live-backend cases.

**The first e2e run was not trustworthy and is not the number above.** It was started while the backend integration suite was still running, and came back with six failures: two real (§2.11, §2.12) and four timeouts that passed unchanged once the machine was free. The e2e suite shares a 240-second budget per smoke case with whatever else is on the box, so the figure quoted is from a clean run with a fresh build and nothing else competing.

**The backfills were proved, not asserted.** For F10.2 the rows were created in a scratch database _before_ `migrate deploy` ran, then the migration was applied and the rows read back: a confirmed proposal's booking became `FOLLOW_UP` with its `followUpForId` set, a **dismissed** proposal's booking stayed `CONSULTATION`, and a proposal pointing at its own booking was left alone by the `p."appointmentId" <> a."id"` guard. The clinic-timezone backfill was proved the same way, against a clinic with two locations where only the older one is active.

**No pre-existing assertion was weakened.** Two files gained assertions rather than losing any: `followUpBooking.int.test.ts` now also checks the two new columns, and `aiScribe.int.test.ts` gained the F12 enqueue case. `criticalRemediation.test.ts` gained a queue stand-in and one extra assertion; the two assertions it already made (that approval does **not** publish the per-visit patient summary) are unchanged.

**Two defects were caught by the sweep itself and fixed inside the F12 commit**, both named in its message: the enqueue was awaited, which would have held every note approval open for the length of a Redis outage, and `PatientCollectiveSummary` was missing from `CLINIC_SCOPED_MODELS`.

---

## 5. Design notes

### 5.1 Why one enum serves F18 and F10

A follow-up is a kind of visit, not a flag on a visit. Giving it `visitType: 'FOLLOW_UP'` means the type column answers F18's reporting ask and F10's marker ask with one write and one read. The alternative, a `isFollowUp` boolean beside a three-value enum, would let the two disagree, and nothing downstream could say which was right.

`isFollowUp()` accepts either signal — the type or the origin link. A row with an origin link and no type is still a follow-up, and saying so is better than hiding it because one of two columns disagrees.

### 5.2 Why the zone became runtime state instead of 55 edited call sites

33 files make about 55 time-printing calls, all funnelling through `fmt()` in `lib/timezone.ts`, and `getDisplayTimeZone()` was a pure env read. Threading a zone parameter through every call site would have been 55 edits with 55 chances to miss one, and a missed one prints the wrong hour with no visible symptom.

Instead the provider sets a module-level active zone and `getDisplayTimeZone()` prefers it. Every call site re-reads on the re-render the state change causes, so none of them changed.

The zone is applied **during render**, gated on `mounted`, not in an effect. With an effect, the keyed remount rendered its children before the effect ran, so `getDisplayTimeZone()` returned the old zone while the context already said the new one. The gate keeps the first render identical on server and client, so nothing hydrates twice.

### 5.3 Why there is no owner UI knob for the clinic zone

**A departure from the approved plan**, which said the zone would be "settable through the existing `clinicUpdateSchema`" and implied a settings control. The API accepts it and validates it with `IANAZone.isValidZone`; there is no screen for it.

The reason is that the clinic already states its zone, in the practice-details location, and two controls for one fact is how they drift. `syncClinicTimeZoneToLaunchLocation` makes the clinic zone follow that location unless the clinic has deliberately chosen another, so the common case needs no second answer and the uncommon one is one API call away. If a clinic ever needs a zone different from its address, that is the moment to add the control.

### 5.4 Why the summary stores its covered visits instead of deriving them

Nothing in the schema held a patient-level AI record before this: `AIScribeSession` is per-visit, and `timeline.continuity` is free text with no visit ids. The provenance line is the only thing that makes a rolling summary checkable, so it has to be a record of what was read, written in the same call that read it — not a query re-run later against a history that has since moved.

`coveredVisitIds` is the one clinical-adjacent column deliberately left unencrypted. An encrypted column cannot be `where`-filtered (`EncryptedFieldFilterError`), and a provenance you cannot check against the visits it names is decoration. The ids are already foreign keys elsewhere; the clinical text is what is sealed.

### 5.5 Why "phone is required" would have been a lie

`clinicPatientCreateSchema` requires `name`, and `email` **or** `phone`, via a `.refine` whose message is attached to `path: ['email']`. A bare asterisk on the phone field says something the server does not enforce.

The first version of this did exactly that, marking both contact fields `required` (§2.12). What ships: only `name` carries the asterisk and `aria-required`. Both contact fields carry the description "Email or phone: at least one." before anything is typed, and the same error, "Enter an email or a phone number.", once one of them is touched and neither is filled. The requirement is a property of the pair, so it is stated on the pair rather than asserted falsely of each.

### 5.6 Why F12 shares the scribe's queue

A second BullMQ queue means a second idle worker, and an idle worker is the Redis bill: with BullMQ's defaults that is about 37k commands a day per worker with no jobs at all, which is what used up the Upstash free tier once already. A job kind on the existing `ai-scribe-processing` queue costs nothing while idle.

### 5.7 Why the summary is regenerated and never edited

A rolling summary that is amended in place can quietly lose something from visit two by visit nine, and nothing would show that it had. Regenerating from the full approved set every time means the text is always a function of the visits named beside it. That does not make the summary safe (§8.1 of the feature list's own warning stands, and §8.2 here), but it makes it checkable.

---

## 6. What you must do manually

1. **Set `AI_SCRIBE_*` on Render (P0a).** Until then every AI path on the hosted app is unconfigured: `DisabledLlm` rejects with `ai_not_configured`, so the summary modal shows the appointment list and a "not switched on" line and never any text. Note the bare-key hazard already recorded: an incomplete provider env takes the API down at boot.
2. **Confirm the BAA covers a whole-history summary.** F12 adds a second PHI flow to the same vendor the scribe already uses. That is the right place for it to go, but the agreement was signed against per-visit transcription (§7).
3. **Decide when the modal narrows to the patient's own clinician.** Shipped role-based by your decision; any clinician in the clinic can open any patient's whole history (§8.4).
4. **Retune or confirm the 25-visit summary window.** `SUMMARY_VISIT_LIMIT` caps what reaches the model; a patient with more than 25 approved visits is summarised from the most recent 25, and the provenance says so.
5. **Walk the six features once in a real browser** (§9), including a Safari pass: the clinician popover and the zone switcher are both new, and the live-captions Safari codec bug is still open elsewhere in the app.
6. **Tell staff the zone switcher exists**, and that it changes what they read, not what is stored.

---

## 7. HIPAA / review checklist

- **One new PHI path, no new vendor.** The summary goes to whatever `AI_SCRIBE_*` configures, which is the provider the scribe already uses. The egress allowlist is unchanged, so the host is the one already approved.
- **The egress guard is boot-time only.** `egressPolicy.ts` is folded into `validateProductionEnv`, which `process.exit(1)`s in production on an off-allowlist host. There is no per-request re-check, so F12 inherits the scribe's allowlist rather than asserting its own (§8.3).
- **Minimum necessary, asserted.** The digest carries dates, the visit type and the subjective/assessment/plan text. It carries no patient name, no email and no ids; `patientSummary.int.test.ts` asserts the patient's id and email do not appear in what was sent.
- **One new encrypted column.** `PatientCollectiveSummary.summary` is registered in `ENCRYPTED_FIELDS` as `'s'`, and `fieldEncryption.test.ts` checks every registered field against the DMMF. "is sealed at rest" reads the raw column and asserts the `fle:v1:` envelope.
- **RLS on the new table**, with the same clinic-isolation policy and the same grant as its neighbours, and the model registered in `CLINIC_SCOPED_MODELS` so the tenant guard covers it. `tenantGuard.test.ts` enforces that registration.
- **The audit row carries provenance only.** `AI_SUMMARY_GENERATED` stores `{ aiProvider, aiModel, visitCount }`. Not the summary, not the notes it came from.
- **A read is audited per visit.** `GET /patients/:id/collective-summary` writes a `logRead` for each covered visit record plus one for the summary itself, following the longitudinal controller's pattern. `readVisitRecordIds` is stripped from the response body.
- **A failure is a safe code.** Provider error text can carry a host or a prompt fragment; only `AiError.code` or `safeFailureMessage` is stored and logged.
- **Another clinic's patient is a 404**, not an empty summary.
- **ADR 0006 unchanged.**

---

## 8. Known limits

1. **F10's done-when is not met as written.** "Clicking through reaches the visit it came from" is two clicks and a scan, via the summary modal. The badge does not link, by decision.
2. **The summary is a clinical artefact with a silent failure mode.** A rolling summary that drops something from visit two by visit nine loses it without saying so. Regenerating rather than amending, and always naming the visits covered, make it checkable; neither makes it complete. It is a reading aid above the record, not the record.
3. **The PHI egress guard is boot-time only**, so F12 adds a PHI flow without adding a check that it is going somewhere approved. It inherits the scribe's allowlist (§7).
4. **Modal access is role-based, not relationship-based.** Any clinician in the clinic can open any patient's whole history. A `TODO` sits at the guard and this line sits in the PR.
5. **There is no patient-facing summary.** The endpoint refuses a patient outright. A portal version needs its own endpoint and its own judgement about showing a patient an AI-written account of their own history; it was recorded here rather than half-built.
6. **F16 cannot add hours on a single date.** No date-scoped availability, by decision. "I will work this one Saturday" remains unexpressible; "Thursday half day" is a blocked afternoon.
7. **`findProviderHoursConflict` still ignores `ProviderUnavailability`.** A staff booking placed without a hold can land inside a doctor's time off. Pre-existing; F16 widens its visibility by giving doctors a time-off screen.
8. **One new production dependency**, `@radix-ui/react-popover`.
9. **The summary covers at most 25 approved visits** (§6.4).
10. **A queue outage leaves the previous summary in place.** That is stale but true as of the visits it names, and the next approval rebuilds it. Nothing in the UI says the summary is behind.
11. **The visit type cannot be changed after booking.** It is set at creation and by `bookProposal`; there is no edit path, so a visit booked as a consultation that turns into a procedure keeps the wrong label.
12. **A row that predates the migration and was not a confirmed follow-up reads as `CONSULTATION`**, because that is the column default. `VisitTypeBadge` renders nothing for an unset type, but a defaulted one is indistinguishable from a deliberate one.

---

## 9. Manual local testing guide

```bash
docker start mf-pg mf-redis
pnpm install && pnpm -C backend exec prisma generate
pnpm -C backend exec prisma migrate deploy
pnpm -C backend run dev      # :4314
pnpm -C frontend run dev     # :3014
```

**1. F16 — a doctor's own hours.** Sign in as a clinician. The sidebar's Settings section has **My hours**.

- Shorten a Thursday and save; open the booking flow and confirm the afternoon slots are gone.
- Block one afternoon as time off, confirm it appears in the list, then remove it and confirm the slots return. Removal did not exist before this change.
- Try to shorten a Thursday that already has a booking in the part you are cutting: the impact dialog names what would be stranded, the confirm button reads **Save anyway**, Escape closes it, and the confirm button has focus when it opens.
- Delete a weekday that has bookings: the same dialog appears, reading **Remove anyway**. Before this change a delete gave no preview at all.
- Sign in as the owner and open a clinician's availability from Staff: the same editor, with the admin-only profile and services sections above it, and the back link returns to **Staff**, not a 404.

**2. F18 + F10 — visit types and follow-ups.** Book a visit as staff and pick **Procedure**; the list shows a Procedure pill.

- Finish a consultation, approve the note with a follow-up proposal, and accept it. The new appointment shows **Follow-up** on: the appointments list, the calendar sheet, the appointment-detail hero, Today's appointments, the provider dashboard and the front-desk list.
- Find it on the week calendar. In a 30-minute block and in a split lane it is the icon only; hover it and the tooltip says "Follow-up", and a screen reader reads it from the block's label.
- Open the patient portal: the same appointment shows a plain Follow-up badge and nothing links.

**3. F17 — the appointments list.** Open Appointments as staff.

- The first column is the patient, with the visit markers under the name. There is no View details column.
- Click anywhere in a row: the visit opens. Tab to a row and press Enter: the same. Press Space: the same, and the page does not scroll.
- Click the **patient's name**: the summary modal opens and the row does **not** navigate.
- Click the **clinician's name**: a popover with their details. Nothing was fetched until you clicked.
- Click a **Confirmed** status inside the cancellation window: the cancel dialog opens and states the window and the fee. Outside the window the status is not clickable.

**4. F20 — the zone.** The header shows the clinic's zone.

- Switch to another zone: every printed time on the page moves together, and the label follows.
- Reload: the choice survives.
- Sign in as a patient: there is no switcher, and the portal reads the patient's own zone, labelled.
- Change the clinic's address zone in practice details and reload: the default follows it. Set the clinic zone through the API to something else, change the address zone again, and the clinic zone stays where you put it.

**5. F21 — required fields.** Appointments → New appointment → **New patient**.

- Before typing anything: Full name carries an asterisk, and both contact fields read "Enter an email or a phone number."
- Tab through Full name without typing: the error appears on blur, not on submit.
- Type an email only, then a phone only: both are accepted, and the either/or message clears from both fields.
- With a screen reader: the name field announces as required and, once empty and touched, as invalid, with the error read out.

**6. F12 — the patient summary.** With no `AI_SCRIBE_*` set, open any appointment as a clinician and press **Patient Summary**.

- The modal lists every appointment, labelled, and says written summaries are not switched on. No error, no empty box.
- Set a provider, approve a note, and reopen it: a paragraph, then "Covering N approved visits, <date> to <date>", then the list. Count the visits with notes and check N matches.
- Click a date in the list: the visit opens.
- Open it for a patient with no approved notes: it says there is nothing to summarise, and still lists any booked visits.
- Sign in as front desk and call the endpoint: 403. The button is not shown to them.

---

## 10. Follow-up, 2026-12-17: the New appointment dialog reads its own zone

**Reported:** the New appointment dialog has no time zone control, and the slots should convert to the chosen zone.

**What was already true.** The slots in that dialog have always converted: `SlotPicker` bands them by each slot's hour in the display zone and `formatSlotTime` prints them there. The zone they followed was the header's, which already defaults to the clinic's own. What the dialog never did was _say_ which zone it was showing, and the modal covers the header, so at the moment a receptionist chooses between 12:00 PM and 4:30 PM nothing on screen named the zone. That is a gap against F20.1's own rule.

**Why the header's switcher could not simply be reused.** Changing the app-wide zone remounts the page under the header: that is how the 55 formatter call sites that subscribe to nothing get re-rendered (§5, and `DisplayTimeZoneContext` note 2). Dropping that control into the dialog would have destroyed the dialog, and the patient, service, clinician and date already chosen, the first time anyone touched it.

**What changed.** The dialog gets its own picker with its own local state, defaulting to the clinic's zone, and the formatters it uses gained an optional explicit zone:

- `lib/timezone.ts` — `fmt`, `formatTime`, `formatWeekdayDate`, `zonedParts`, `dateKeyInZone`, `formatSlotTime`, `displayTimeZoneAbbreviation` and `displayTimeZoneLabel` take an optional `tz`. Omitted, which is every other caller, behaviour is identical.
- `components/ui-system/SlotPicker.tsx` — an optional `timeZone` prop driving both the banding and the labels, so a slot cannot be filed under Afternoon while its button reads 9:00 PM.
- `components/appointments/NewAppointmentDialog.tsx` — the picker, the zone abbreviation, the amber "Not clinic time" marker, and the zone on the "Booking ..." line. Reset with the rest of the form.
- `lib/constants/timezones.ts` — `buildZoneOptions`, now shared with the header's switcher rather than duplicated in it.

**Deliberately unchanged.** The Date field still means a clinic day, and the slot instants sent to the API are untouched, so this is a reading aid and cannot alter what gets booked. The choice does not persist and does not move any other screen; the header still governs the rest of the app. The Reschedule and Recurring series dialogs were not given one, since the prop is optional and they were not part of the ask.

**Verification.** `slotPicker.test.tsx` gained three cases, including a slot that lands on the next date in the chosen zone. `new-appointment.spec.ts` gained one that switches zone and asserts the dialog is still open with its service and clinician intact, which is the regression that matters. Frontend: 961 passed, lint clean, typecheck clean. Checked by hand against the running local stack: 9:00 AM to 4:30 PM clinic time (Pacific) read as 12:00 PM to 7:30 PM Eastern, re-banded into Afternoon and Evening, with the header still reading clinic time.
