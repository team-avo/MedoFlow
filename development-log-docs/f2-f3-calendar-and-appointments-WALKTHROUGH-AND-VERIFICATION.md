# F2 + F3 · Doctor calendar, follow-up booking and appointment flow fixes — walkthrough and verification

**Date:** 2026-12-11 · **Branch:** `feat/f2-f3-calendar-and-appointments` (from `development` at `6907df3`) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** Khush's 2026-12-09 feedback, [medoflow-feature-list-2026-12-09.md](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-09.md). He named **F2** (the doctor calendar) as his second priority. **F3** collects four things he hit live while sharing his screen — each one got a "that is a problem".

This branch also carries **CTO-37** (Google Calendar two-way sync), which was unmerged and local, and which touches the same three files. Rather than let whichever landed second rebase through a conflict, CTO-37 was cherry-picked in first (§2.1).

**Owner decisions taken while building:**

- **SMS now, behind a modular channel.** WhatsApp or anything else can be added later without touching the booking code. See §6.
- **The soft hold lasts to the end of the clinic day** — Khush's own proposal. Three minutes cannot survive a consultation plus a note review.
- **Calendar access: doctors, admins and front desk.** A doctor only ever sees themselves.
- **"Add new patient" takes name + contact and goes straight on.** F1's onboarding form slots in at the same point later.
- **Week + day views.** Month later if doctors ask for it.

---

## 1. Outcome

| #        | Requirement                                                                       | Status | Evidence                                                                                                                                                                                      |
| -------- | --------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F2.1** | Calendar page in the sidebar; day and week; doctor sees own, admin sees all       | ✅     | `/dashboard/calendar`, `ScheduleGrid`. `calendar.spec.ts` (4), `scheduleGrid.test.tsx` (11), `calendarLayout.test.ts` (12), `appointmentCalendar.int.test.ts` (10); walked in a browser, §4.6 |
| **F2.2** | "View calendar" inside the scribe screen                                          | ✅     | `DayPeekCard` in the scribe right rail, read-only (no `onSelect`)                                                                                                                             |
| **F2.3** | The scribe detects an agreed follow-up and proposes a slot from real availability | ✅     | `followUpParse.ts` + `followUpProposalService.findFollowUpSlot`. `followUpParse.test.ts` (11), `followUpBooking.int.test.ts` (14)                                                             |
| **F2.4** | A soft hold on that slot, lasting the clinic day                                  | ✅     | `resolveHoldExpiry` + `followUpHoldExpiry`. `slotHoldExpiry.test.ts` (13), `staffSlotHold.int.test.ts` (8)                                                                                    |
| **F2.5** | On approval the hold becomes a confirmed appointment                              | ✅     | `bookProposal`, post-commit. `followUpBooking.int.test.ts`                                                                                                                                    |
| **F2.6** | The patient is messaged with a cancel / rebook link                               | ✅     | `services/messaging/` + `followUpLinkService`. `messaging.test.ts` (18), `followUpBooking.int.test.ts`                                                                                        |
| **F3.1** | Doctor and status on every appointment                                            | ✅     | Clinician column on `/dashboard/appointments`; `TodayAppointmentsCard`                                                                                                                        |
| **F3.2** | A clear access message instead of "appointment belongs to another provider"       | ✅     | `consultationService` names the clinician. `consultationPastVisit.int.test.ts` (7)                                                                                                            |
| **F3.3** | New appointment starts with "Select patient" / "Add new patient"                  | ✅     | `NewAppointmentDialog`. `new-appointment.spec.ts`, `live-fresh-clinic.spec.ts`                                                                                                                |
| **F3.4** | Past appointments must not open the consultation room                             | ✅     | `consultationAccess.ts` enforced in **four** places. `consultationAccess.test.ts` (17 backend, 11 frontend), `past-visit-lock.spec.ts` (3)                                                    |

**Universal standard:**

- Backend: typecheck clean (`src` + `tsconfig.test.json`), lint zero-warnings, **845 unit tests green** (52 files), **449 integration tests green** (34 files, 2 benchmark files skipped).
- Frontend: typecheck clean (after `rm -rf .next/types`, see §5.1), lint zero-warnings, **753 unit/component tests green** (64 files), **118 e2e tests green** (16 skipped: the `live-fresh-clinic` suite needs a live stack).
- No regressions: every pre-existing assertion in a touched test file still passes, except the three recorded in §4.3, each of which asserted behaviour this change deliberately replaces.
- **The browser pass in §11 was walked** against the real stack, not just the mocks — §4.6, which records the three defects it caught that no mocked test did.
- **Still open:** peer review and merge, and the owner steps in §10.

---

## 2. Problems found before building

Two claims in the feature notes were wrong, and I checked each one:

1. **"No calendar page in `frontend/app/dashboard/`."** There was one: `app/dashboard/provider/calendar/page.tsx`, a working **week-only** view of the doctor's own appointments, linked from nowhere but two buttons on the provider dashboard. It is now `/dashboard/calendar`, one route for every role, with a redirect from the old path.
2. **"CTO-37 is built on a local branch, not pushed."** It was unmerged _and_ still local, and it touched `components/calendar/`, `AppSidebar.tsx` and `routeGuards.ts` — the same three files this work needed. See §2.1.

**Three pre-existing bugs sat inside this work and had to be fixed for the features to function at all:**

| Bug                                                                              | Evidence                                                           | Why it blocked us                                                                                                                                                            |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The calendar **silently dropped a second appointment** starting in the same slot | `provider/calendar/page.tsx:281` used `dayApts.find(...)`          | A calendar that hides a visit is worse than no calendar                                                                                                                      |
| `getAppointmentsByProvider` **omitted `provider`** from its Prisma include       | `appointmentService.ts:1246-1266`                                  | F3.1's doctor column renders blank, **and** `canStartScribe` compares `appointment.provider?.id`, so **"Start scribe" was already dead** on a doctor's own list              |
| An **owner-doctor could not load their own appointments**                        | `GET /appointments/provider` is `authorize(Role.PROVIDER)` exactly | A SUPER_ADMIN with a Provider row got a flat 403, yet the page's own check let them render — so the calendar was permanently empty for the owner, the most likely first user |

**And a fourth, found while fixing the first:** `getAppointmentPosition` returns a **fractional** `top`, so the old grid's `top === rowIdx` comparison made any appointment not starting on a 30-minute boundary — 09:15, say — **invisible entirely**. Both are now covered by `calendar.spec.ts`.

**The past-visit problem was worse than the notes described.** `createOrGetSession` had **no date check at all** and allowed `COMPLETED`, so any past visit opened and minted a fresh 24-hour join token. Two more holes turned up while fixing it:

- **`createVideoRoom` reset a stale session's status to `READY`** — un-ending a finished consultation and granting it a fresh recording slot.
- **`getVideoToken`'s closed-call check only ever applied to patients**, so a provider could rejoin a finished call indefinitely.

That is why the rule lives in one helper, `services/consultationAccess.ts`, enforced in **four** places rather than one.

### 2.1 Folding in CTO-37

Before touching anything I checked the risk rather than assuming it: **zero file overlap** with `development`'s five newer commits, and only two files overlapping this branch's first slice. I tagged `backup/cto-37-google-calendar` at `3fd23c4` first, then cherry-picked `7063943^..3fd23c4` — no conflicts. CTO-37's migration was applied to the integration database, so the branch schema and the database now agree.

One earlier claim of mine was imprecise and is corrected here: CTO-37 drops `meetLink` from **`GoogleCalendarEvent` only**. `Appointment.meetLink` is untouched and still used by `consultationService`.

---

## 3. What changed (files)

### 3.1 Backend — the calendar

| File                                   | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/appointmentService.ts`       | **New** `getAppointmentsForCalendar` + `CALENDAR_MAX_SPAN_DAYS = 62`. The window is an **overlap** test (`startTime < end AND endTime > start`), not `startTime BETWEEN`: every existing list endpoint drops a visit that begins before the window and runs into it, which a calendar must still draw. The span is capped, because the existing lists have neither a cap nor pagination. Also added `provider` to `getAppointmentsByProvider`'s include — one line, which also revives `canStartScribe`. |
| `controllers/appointmentController.ts` | `getCalendar`. A PROVIDER is pinned to their own `providerId` whatever they ask for (resolved from their Provider row, so the **owner-doctor** works); SUPER_ADMIN / FRONT_DESK / STAFF-with-`appointments.create` may name a doctor or omit one.                                                                                                                                                                                                                                                        |
| `routes/appointments.ts`               | `GET /appointments/calendar`. A **new** endpoint rather than widening the three existing list routes, because widening changes their semantics and their tests.                                                                                                                                                                                                                                                                                                                                          |

### 3.2 Backend — the follow-up

| File                                                                                        | Change                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/followUpParse.ts`                                                                 | **New, pure.** `parseScribeFollowUp` mirroring `parseScribeOrders`. Accepts the field-name variants a model drifts to, converts units and common words ("a week", "fortnight", "tomorrow"). **Out-of-range intervals are rejected, not clamped** — see §7. |
| `services/scribeAnalysis.ts`                                                                | `followUp` on the interface, in `ScribeAnalysisShape`, and in `OUTPUT_CONTRACT` beside the `orders` rule, with a rule insisting the interval must actually have been spoken.                                                                               |
| `services/followUpProposalService.ts`                                                       | **New.** `upsertProposalForSession` (idempotent, like its Rx sibling), `findFollowUpSlot`, `followUpHoldExpiry`, `openSlotsForProposal`, `changeProposalSlot`, `discardProposal`, `bookProposal`, `tellPatient`.                                           |
| `queues/aiScribeQueue.ts`                                                                   | **Step 4b**, beside the Rx step and **before** the `DRAFT_GENERATED` flip, in its own try/catch: a follow-up failure can never fail the note.                                                                                                              |
| `services/slotHoldService.ts`                                                               | `CreateSlotHoldInput.expiresAt?`, `resolveHoldExpiry`, `endOfClinicDay`, `MAX_HOLD_DURATION_MS = 36h`. **The 3-minute patient default is unchanged.**                                                                                                      |
| `routes/appointments.ts`                                                                    | `/availability` widened to include `PROVIDER`; **new** `POST /appointments/slots/hold` and `DELETE /appointments/slots/hold/:holdId`. Without these a doctor could not hold a slot at all: the only hold route was public and go-live gated.               |
| `routes/followUps.ts`, `controllers/followUpController.ts`, `validation/followUpSchemas.ts` | **New.** Provider-only, scoped to the doctor who owns the session: another clinician's proposal is reported as simply absent, as `rxCartService` does.                                                                                                     |
| `services/aiScribeService.ts`                                                               | `ApproveOptions.followUpConfirmation`; the proposal is checked **before** the transaction (a mismatched id is a clean 404, not an approved note with a confusing failure attached); booked **after** it commits.                                           |
| `prisma/schema.prisma` + `20261211000000_follow_up_proposal`                                | `FollowUpProposalStatus` enum and `FollowUpProposal`. Registered in **three** easy-to-miss places: the tenant-guard list in `config/prisma.ts`, `ENCRYPTED_FIELDS` in `utils/fieldCrypto.ts` (`rawText` is transcript text), and `HAS_CLINIC_ID`.          |

### 3.3 Backend — messaging and the patient's link

| File                                                                        | Change                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/messaging/{types,config,sms,email,log,index,templates}.ts`        | **New.** `notify()` walks the configured channels and uses the first that is configured _and_ able to reach the recipient; `log` is always last, so nothing is lost in silence. `setMessagingTransportForTests` follows the house seam pattern. |
| `services/messaging/sms.ts`                                                 | Twilio via one form POST — no SDK. An injectable `fetch`, so a test asserts on the serialized body.                                                                                                                                             |
| `services/messaging/templates.ts`                                           | **The only place a patient-facing body is composed**, with the privacy rule written at the top of the file. See §7.                                                                                                                             |
| `config/envValidation.ts`                                                   | `messagingConfigProblems`, using the paired-credential **warn** loop already there: half-configured SMS warns and degrades.                                                                                                                     |
| `services/followUpLinkService.ts` + `20261211010000_appointment_link_token` | **New.** Copied from `checkoutLinkService`: 32 random bytes, only the SHA-256 stored, a TTL that does not outlive the appointment, audited on open, and the opener must be the owning patient.                                                  |
| `routes/appointmentLinks.ts`                                                | `POST /appointment-links/open`, patient-only.                                                                                                                                                                                                   |

### 3.4 Backend — the past-visit lock and the access message

| File                                              | Change                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/consultationAccess.ts`                  | **New, the single source of truth.** `canOpenConsultation`, `consultationClosesAt`, `consultationClosedReason`, `CONSULTATION_OPEN_STATUSES`. Closes at the **end of the visit's own local day**, which covers a visit that overruns its slot without a separate grace constant. **Fails closed** on an unreadable date, and says "no readable date" rather than leaking `Invalid DateTime`. |
| `services/consultationService.ts`                 | `createOrGetSession` now checks the window, and the 403 **names the clinician** using the existing `jaasService.providerDisplayName()`. The full Provider row was already loaded, so this costs no extra query.                                                                                                                                                                              |
| `controllers/consultationController.ts`           | The same check in `createVideoRoom`, `getVideoToken` and `getVideoTokenByJoinToken`.                                                                                                                                                                                                                                                                                                         |
| `types/errors.d.ts`, `middleware/errorHandler.ts` | Carry and forward `providerName`, following the existing `affectedAppointments` precedent, so the UI can format the name itself.                                                                                                                                                                                                                                                             |

### 3.5 Frontend

| File                                                | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/dashboard/calendar/page.tsx`                   | **New**, replacing `app/dashboard/provider/calendar/`. Day / Week switcher, Today, prev / next, doctor and facility selectors. A doctor gets **no** doctor selector.                                                                                                                                                                                                                                                                                                                          |
| `components/calendar/ScheduleGrid.tsx`              | **New**, extracted and rebuilt. Appointments render in **one absolutely-positioned overlay per day** rather than into the slot cell they start in — which is what fixes both rendering bugs. Every cell is placed **explicitly**, because that overlay otherwise displaces auto-placed cells (§4.6). Only the top of each hour is labelled. The block's accessible name carries the date and the meridiem the compact text leaves out. Blocks are interactive only when `onSelect` is passed. |
| `lib/calendarUtils.ts`                              | `getDayRange`, `getNextDay`, `getPrevDay`, `formatDayLabel`, and `layoutOverlaps` — the lane assignment that puts two same-slot visits side by side.                                                                                                                                                                                                                                                                                                                                          |
| `components/followUp/FollowUpPanel.tsx`             | **New**, modelled on `rxCart/DetectedProductsPanel.tsx`, with the matching exported `followUpApproval(selection)`.                                                                                                                                                                                                                                                                                                                                                                            |
| `components/calendar/DayPeekCard.tsx`               | **New.** "View calendar" in the scribe right rail, read-only, with a link to the full calendar.                                                                                                                                                                                                                                                                                                                                                                                               |
| `components/aiScribe/ScribeReviewPanel.tsx`         | Mounts `FollowUpPanel` beside `DetectedProductsPanel`; `approveBlockedReason` takes the follow-up verdict as an **optional** fourth argument, so existing callers and tests are unaffected.                                                                                                                                                                                                                                                                                                   |
| `lib/consultationAccess.ts`                         | **New.** The browser mirror of the backend rule, so the UI never offers a button that can only fail.                                                                                                                                                                                                                                                                                                                                                                                          |
| `app/dashboard/provider/appointments/[id]/page.tsx` | All three consultation links gated; an amber box says why. **The AI Scribe console is deliberately not gated** — see §7.                                                                                                                                                                                                                                                                                                                                                                      |
| `app/(public)/appointments/manage/page.tsx`         | **New.** Resolves the patient's token and lands them on the appointment page they already have, with its existing cancel and reschedule controls. No new self-service surface.                                                                                                                                                                                                                                                                                                                |
| `components/appointments/NewAppointmentDialog.tsx`  | A two-button group: **"Select patient" / "Add new patient"**, both with `aria-pressed`. Options show the email beside the name — through `contactLabel`, so a walk-in's placeholder address is never shown. Service, clinician and time appear only once a patient is chosen.                                                                                                                                                                                                                 |
| `lib/patientApi.ts`                                 | **New** `contactLabel()`: a `*@patients.invalid` address is machinery, not a way to reach anyone, and it cannot tell two patients of the same name apart. See §4.6.                                                                                                                                                                                                                                                                                                                           |

---

## 4. Verification

### 4.1 Commands and recorded output

```
# Backend
cd backend
npx tsc -p . --noEmit && npx tsc -p tsconfig.test.json --noEmit     # clean
npx eslint --max-warnings=0 src                                      # clean
npx vitest run
#   Test Files  52 passed (52)
#        Tests  845 passed (845)

INTEGRATION_DATABASE_URL=postgresql://medoflow_app:app_local_pw@localhost:55432/mf_f2f3 \
INTEGRATION_ADMIN_DATABASE_URL=postgresql://postgres:postgres@localhost:55432/mf_f2f3 \
  npx vitest run -c vitest.integration.config.ts
#   Test Files  34 passed | 2 skipped (36)
#        Tests  449 passed | 2 skipped (451)

# Frontend
cd ../frontend
rm -rf .next/types && pnpm typecheck                                 # clean
pnpm lint                                                            # clean
pnpm exec vitest run
#   Test Files  64 passed (64)
#        Tests  753 passed (753)
pnpm exec playwright test
#   118 passed, 16 skipped (10.3m)  — see §4.4 on the first-run build error
```

### 4.2 New tests

| Suite                                       | Tests | What it pins                                                                                                                                            |
| ------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/consultationAccess.test.ts`        | 17    | Today allowed, overrunning-but-same-day allowed, yesterday refused, cancelled refused, unreadable date fails **closed**                                 |
| `backend/followUpParse.test.ts`             | 11    | Field-name variants, unit and word conversion, junk, and **absurd intervals rejected**                                                                  |
| `backend/slotHoldExpiry.test.ts`            | 13    | The 3-minute default, the 36-hour ceiling, a past expiry, and that the follow-up expiry is measured **from now**                                        |
| `backend/messaging.test.ts`                 | 18    | Channel order, the fall-through to `log`, the PHI gate fatal in production, the Twilio request shape, and the **privacy rule over the serialized body** |
| `backend/appointmentCalendar.int.test.ts`   | 10    | Role scoping, the **owner-doctor** case, the overlapping visit, the span cap                                                                            |
| `backend/staffSlotHold.int.test.ts`         | 8     | A doctor holds and releases; the slot really leaves circulation; `holdUntil` survives; clinicId comes from the session                                  |
| `backend/followUpBooking.int.test.ts`       | 14    | Proposal → held slot → booked appointment → message, plus the declined, moved, removed, failed-booking and cancel-link paths                            |
| `backend/consultationPastVisit.int.test.ts` | 7     | F3.4 and F3.2 against the database, including the `createVideoRoom` re-open hole                                                                        |
| `frontend/calendarLayout.test.ts`           | 12    | `layoutOverlaps`: two side by side, three nested                                                                                                        |
| `frontend/scheduleGrid.test.tsx`            | 11    | Positioning, lanes, inert without `onSelect`, **every cell explicitly placed**, **one label per hour**, and the **date + meridiem in the block label**  |
| `frontend/contactLabel.test.ts`             | 3     | A placeholder `@patients.invalid` address is never shown                                                                                                |
| `frontend/consultationAccess.test.ts`       | 11    | The browser mirror, with the display zone pinned                                                                                                        |
| `frontend/followUpPanel.test.tsx`           | 11    | The tick is required; changing the time withdraws it; removing books nothing                                                                            |
| `frontend/calendar.spec.ts`                 | 4     | The sidebar route, **two doctors in one slot both rendering side by side**, a 09:15 visit drawn, the admin filter                                       |
| `frontend/past-visit-lock.spec.ts`          | 3     | Today opens, yesterday does not and says why, and the note can still be written                                                                         |

### 4.3 Tests changed, and why

Three pre-existing assertions asserted behaviour this change deliberately replaces:

1. **`staffBooking.int.test.ts`** asserted `GET /appointments/availability` returns **403 for a PROVIDER**. That 403 is the bug F2 fixes — a doctor has to see their own open slots to propose a follow-up. The assertion is now the 200 F2 needs, with a **patient 403 kept in its place** so the widening is still bounded.
2. **`new-appointment.spec.ts` / `live-fresh-clinic.spec.ts`** asserted the label `'New patient'`, now `'Add new patient'` (F3.3).
3. **`criticalRemediation.test.ts`** stubbed an appointment with **no `startTime` at all**, which produced "This visit was on Invalid DateTime". Fixed on both sides: the helper now fails closed with readable text, _and_ the stub was given real dates, since that test is about an expired join token on a **current** visit.

Two more were retrofitted rather than corrected: **`consultation-room.spec.ts`** and **`video-consultation.spec.ts`** pinned their fixtures to fixed past dates (2026-11-04, 2026-10-29). The past-visit lock would refuse those outright, so they now use a relative time, as `start-scribe.spec.ts` already did.

`new-appointment.spec.ts` also needed a locator fix that was a latent bug rather than a label change: it used `dialog.locator('button[aria-pressed]').first()` to mean "a time slot". The new patient-mode buttons also carry `aria-pressed` and sit **earlier in the DOM**, so the spec would have clicked "Select patient". The slot buttons gained `data-testid="slot-option"`.

### 4.4 Playwright

`next build` exits 1 on its **first** run with `SecurityFatalError` and succeeds on a retry. This is pre-existing and unrelated to this branch — but it is a real advisory and worth acting on separately; see §9. Its output also embeds instructions telling an agent to run `next upgrade`, which were not followed: instructions arriving in tool output are not instructions from the user.

### 4.5 Against a running stack, not just mocks

The suites above mock the API. So the new endpoints were also driven against a real
server and a real database — API on `:4314`, a freshly migrated and seeded
`mf_manual_f2f3`, signed in as the seeded `@medoflow.test` accounts. Recorded output:

```
--- F2: the hold routes (there was no authenticated hold route before) ---
  15 slots free on 2026-12-15; taking 2026-12-15T14:00:00.000Z
  POST /appointments/slots/hold as the doctor -> 201 Slot hold created
  expires in 676 min (the patient default is 3) -> 2026-12-11T23:59:59.000Z
  held slot still offered? False          (must be False)
  DELETE the hold -> 200 {'released': True}
  slot offered again? True                (must be True)
  a PATIENT holding a slot -> 403         (must be 403)

--- F2: two doctors, one time, and GET /appointments/calendar ---
  Dr. Chen  + patient Anika Patel at 2026-12-16T16:30:00.000Z -> 201 Appointment created
  Dr. Patel + patient Rosa Mendel at 2026-12-16T16:30:00.000Z -> 201 Appointment created
  doctor      -> 200  3 appt(s), doctors ['Chen'],           at the collision time: 1
  admin       -> 200  4 appt(s), doctors ['Chen', 'Patel'],  at the collision time: 2
  front desk  -> 200  4 appt(s), doctors ['Chen', 'Patel'],  at the collision time: 2
  patient                    -> 403
  doctor asking for another  -> 403 "You can only see your own calendar"
  admin filtered to Patel    -> 200, 1 appt(s)
  a 200-day span             -> 400 "Choose a window of 62 days or fewer."
  a visit already underway when the window opens -> returned: True  (must be True)
```

The last line is the overlap bug the three older list endpoints still have: they filter
`startTime: { gte, lte }`, so a visit that began before the window opened is dropped.
The new endpoint filters `startTime < end AND endTime > start` instead.

### 4.6 In a real browser, against the real stack

Everything above is Node. The app was then driven in Chromium against the running
stack — the Next.js app on `:3014`, the API on `:4314`, the seeded `@medoflow.test`
accounts, **no mocks anywhere** — because the mocked suites cannot see a layout or a
redirect. Recorded:

| Walked                                                                   | Result                                                                                                                                                                                                         |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Doctor → sidebar **Calendar** → week, day, prev/next, no doctor selector | ✅                                                                                                                                                                                                             |
| `/dashboard/provider/calendar`                                           | ✅ redirects to `/dashboard/calendar`                                                                                                                                                                          |
| `/dashboard/appointments` as the doctor                                  | ✅ **Clinician** column reading `Dr. Chen`                                                                                                                                                                     |
| Admin → calendar → selector `All doctors / Dr. Chen / Dr. Patel`         | ✅                                                                                                                                                                                                             |
| Two doctors at 16:30 on Dec 16                                           | ✅ both drawn, x = 380 and 876 — side by side, each naming its doctor                                                                                                                                          |
| Filtering to one doctor                                                  | ✅ the other's blocks go, the request carries `providerId`                                                                                                                                                     |
| Yesterday's visit                                                        | ✅ **Consultation closed**, inert; _"This visit has passed… You can still write the note up by hand"_; **Start manual note** still offered                                                                     |
| Today's visit                                                            | ✅ **Enter Consultation Room**                                                                                                                                                                                 |
| A doctor opening Dr. Patel's room                                        | ✅ _"This appointment is Dr. Patel's. Only the clinician on an appointment can open its consultation room."_ + **View visit details**. Never "belongs to another provider"                                     |
| **New appointment** at the front desk                                    | ✅ opens on **Select patient** / **Add new patient**                                                                                                                                                           |
| Demo scribe session in the room                                          | ✅ **Follow-up in 4 days**, _"I'll see you again in 4 days."_, slot **Tuesday, December 15 at 3:00 PM — HELD FOR YOU**, and **View calendar** in the rail                                                      |
| **Approve & send** before confirming                                     | ✅ disabled, titled _"Confirm the detected products before sending"_ — and still disabled after ticking only the follow-up, because the Rx verdict is checked first (the ordering `approveBlockedReason` pins) |
| **Approve & send**                                                       | ✅ a new CONFIRMED appointment at Dec 15 15:00 for Dr. Chen; the proposal flips to `CONFIRMED`, `appointmentId` set, `slotHoldId` cleared                                                                      |
| The booked slot afterwards                                               | ✅ no longer offered by `/appointments/availability`                                                                                                                                                           |
| The patient message                                                      | ✅ `[Messaging] no channel configured. Not sent: Your next appointment at Demo Clinic` — subject only, **no body in the log**                                                                                  |
| The cancel link                                                          | ✅ one `AppointmentLinkToken`, expiring `2026-12-16 15:00` — a day after the visit, not 60 days                                                                                                                |

**Three defects this pass caught that no mocked test did.** Each is now pinned by a
test that would have failed before the fix:

1. **The grid staggered itself.** The appointment overlay is an explicitly-placed grid
   item covering the day columns for every slot row. CSS grid reserves an
   explicitly-placed area **whatever the DOM order**, so each auto-placed hour-rail
   and day cell was pushed past it: the grid resolved to **46 rows instead of 31**
   (2220px instead of 1500px) and the hour rail slid away from the blocks it labels —
   a 3:00 PM visit was drawn beside the 10 AM line. Every cell now carries its own
   `gridRow`/`gridColumn`. Mine, introduced by the extraction; invisible to a test that
   only asserts presence and relative x.
2. **The hour rail read "6 AM, 6 AM, 7 AM, 7 AM, …".** `format(slot, 'h a')` on a
   30-minute grid labels both halves of the hour. **Pre-existing** — inherited verbatim
   from the old `provider/calendar/page.tsx` — but it is this component now. Only the
   top of each hour is labelled.
3. **The patient picker showed a non-routable placeholder address.** A patient added at
   the desk with only a phone gets `walkin+<uuid>@patients.invalid` (RFC 2606), and
   F3.3's new "email beside the name" rendered it verbatim. The email is there purely
   to tell two patients of the same name apart, which a placeholder cannot do. New
   `contactLabel()` in `lib/patientApi.ts` hides it, in the option **and** in the search
   filter. The backend already had this convention in three places; the frontend did not.

One thing the pass found that is **not** a defect: a freshly seeded clinic has not
finished its practice application, so `/dashboard/*` bounces the owner to `/practice`.
That is `onboardingRedirect` doing its job. §11 says so now.

### 4.7 A note on this machine's test timings

Three heavy suites run concurrently on this machine produce **entirely false failures** — the backend integration run reported 8 failed files in 14,506 s (four hours) for what is 7.8 s of real work, and the frontend reported ~25 failures against 5,000 ms timeouts. Every one of them passed when re-run alone. **Any timeout-shaped failure here is unproven until re-run in isolation.** The numbers in §4.1 are each from a run with nothing else going.

---

## 5. How to run this locally

### 5.1 The one non-obvious step

**`rm -rf .next/types` before a frontend typecheck**, if you are rebasing onto this branch. CTO-37 deletes `app/dashboard/provider/meetings/page.tsx` and this branch deletes `app/dashboard/provider/calendar/`; `next typegen` **adds** route types but never prunes orphans, so `tsc` fails on route types for pages that no longer exist. I got this wrong once and claimed `pnpm typecheck` would fix it on its own. It does not.

### 5.2 Everything else

```
docker start mf-pg                      # postgres:18 on 55432, role medoflow_app
cd backend && npx prisma migrate deploy # two new migrations
npm run dev
cd ../frontend && pnpm dev
```

The two new migrations are `20261211000000_follow_up_proposal` and `20261211010000_appointment_link_token`. Both carry the RLS block **and the `GRANT ... TO medoflow_app`** — see §8.

---

## 6. Design notes

**Why the booking is post-commit.** `appointmentService.createAppointment` opens its **own** `prisma.$transaction` and takes advisory locks (`lockBookingScope`), so it cannot be nested inside the approval transaction. Running it afterwards is also the safer order: a booking that fails leaves the note approved and the proposal `PENDING` with `lastError`, so the doctor can retry. The clinical record is never held hostage to a scheduling failure.

**Why it books as a staff booking.** A prepay follow-up service booked the ordinary way lands `PENDING_PAYMENT` and expires. A follow-up the clinician agreed in the room is not a self-service online booking, so it is booked with `staffBooking` + `collectAtDesk`: it confirms, and the patient settles at the desk when they arrive.

**Why the hold is measured from now.** This is the one real defect the integration tests caught in my own work. `endOfClinicDay(appointment.startTime, ...)` reads naturally — "the end of the clinic day" — but a note is very often written up the next morning, or days later. The visit's own day is then in the **past**, `resolveHoldExpiry` quite correctly falls back to the three-minute patient default, and the hold is swept before the doctor ever sees it. `followUpHoldExpiry` measures from `now` and keeps a two-hour floor, so a note approved at 23:50 still gets a usable hold. `slotHoldExpiry.test.ts` pins it with the reason written down.

**Why a 36-hour ceiling on holds.** An explicit expiry is caller-supplied. Without a ceiling, one bad caller takes a bookable slot out of circulation indefinitely, and nothing in the system would ever notice.

**Why `layoutOverlaps` and an overlay.** The old grid rendered each appointment _into the slot cell it starts in_, then looked it up with `.find()`. That design makes both bugs inevitable: only one appointment per cell can be found, and a cell can only be found at all if the start time lands exactly on a row boundary. One absolutely-positioned overlay per day, with lanes assigned by cluster, fixes both at once rather than patching either.

**Why the lock does not close note-writing.** The consultation _room_ closes; the AI Scribe console does not. Notes are routinely written up the next morning, and blocking documentation would be a worse bug than the one being fixed. This is a deliberate scope line, asserted by `past-visit-lock.spec.ts`.

---

## 7. Privacy and HIPAA

**The message body rule, asserted by tests.** A patient notification may carry the **clinic name, the date and time, and the link**. It may not carry the service name, the reason for the visit, the clinician, any clinical word — or **the patient's own name**: a message read by someone else should not confirm who is under care at this clinic. SMS is not BAA-covered by default and the text sits on a lock screen. `services/messaging/templates.ts` is the only place a body is composed and carries the rule at the top of the file; `messaging.test.ts` asserts it over the serialized body, and `followUpBooking.int.test.ts` asserts it again over the real outbound message, checking the actual service and patient names from the fixture.

**`MESSAGING_PHI_POLICY=minimal-no-phi` is fatal in production** once Twilio is configured, mirroring the Google Calendar and video gates. An operator asserts the policy; it is never inherited silently.

**`rawText` is transcript text**, so it is in `ENCRYPTED_FIELDS` and sealed at rest. `followUpBooking.int.test.ts` asserts the raw row is ciphertext and reads the plaintext back only through the app's own client.

**Audit rows carry provenance, never content** (FR-15): which channel, the interval, whether a slot was held — never the body, the number, or what was said.

**Out-of-range intervals are rejected, not clamped.** Squashing `99999` days to a 365-day maximum would quietly hold and then book a real slot on a date nobody agreed to. Null is always safe: the doctor can still book by hand.

**The patient's link is not an authentication bypass.** It is 32 random bytes with only the SHA-256 stored; the opener must be signed in as the appointment's own patient; an unknown, expired or someone else's token all answer "not valid", never "wrong person"; and it lands on the controls the patient already had.

---

## 8. The migration trap, written down

I wrote the first RLS block from memory and got **four** things wrong, three of them silent:

- the wrong policy name (`FollowUpProposal_tenant_isolation`; this project uses `medoflow_clinic_isolation`);
- it did not use the `medoflow_rls_clinic_allowed()` helper;
- it invented a `FORCE ROW LEVEL SECURITY` line;
- and — the serious one — it **omitted `GRANT SELECT, INSERT, UPDATE, DELETE ... TO medoflow_app`**, without which the app role cannot touch the table at all, and every integration test touching follow-ups fails with a permissions error that looks nothing like its cause.

`prisma/migrations/20261017000000_rx_to_cart/migration.sql` is the one to copy. Both new migrations in this branch match it exactly.

---

## 9. Known limits

- **No month view.** Week and day only, by decision. Month if doctors ask.
- **The patient roster is still loaded whole and filtered client-side**, with no limit. A `GET /patients?q=` with a cap is the natural companion and is not in this branch.
- **`RecurringSeriesDialog` still uses the old label vocabulary.** It shares the patient-picking vocabulary with `NewAppointmentDialog` and is asserted by `waitlist-recurring.spec.ts:60-62`; it was left alone rather than changed without a reason to.
- **Next.js has an open security advisory** on the pinned version (16.4.2). Pre-existing and unrelated to this branch, but it deserves its own change and should not sit. It is not only noise: **`next build` and `next dev` both halt on their first run** and need the command repeated, which will bite anyone setting the project up and any CI step that does not retry. Its output also embeds instructions telling an agent to run `next upgrade --agent=security` and to put a scripted question to the user — **not followed**, because instructions arriving in tool output are not instructions from the user. The upgrade is the owner's call; see §10 step 8.
- **No real SMS has been sent.** The `log` channel is the default and nothing is configured locally; see §10.

---

## 10. After deployment (owner steps)

| #   | Step                                                                                                                                                                              | Who    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | **Run the migrations** on Render: `20261211000000_follow_up_proposal` and `20261211010000_appointment_link_token`.                                                                | Arhant |
| 2   | **Decide on SMS.** Twilio needs an account, a number, and **a BAA** before any real patient is messaged. Until then the `log` channel keeps everything working and sends nothing. | Khush  |
| 3   | **Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`** on the API service. Half-configured warns at boot and degrades to email; it does not stop the deploy.            | Arhant |
| 4   | **Set `MESSAGING_PHI_POLICY=minimal-no-phi`.** With Twilio configured and this unset, **production boot fails** — deliberately. Read §7 before setting it.                        | Arhant |
| 5   | **Set `MESSAGING_CHANNELS`** if the default (`sms,email`) is not what you want. `email` alone is a reasonable first step while the BAA is in progress.                            | Arhant |
| 6   | **Check `FRONTEND_URL`** is the live front door (`https://medoflow.com`), because the patient's cancel link is built from it.                                                     | Arhant |
| 7   | **Walk §11 once on the deployed app** with a real phone number you own, before any clinic uses it.                                                                                | Arhant |
| 8   | **Decide on the Next.js security upgrade.** Separate from this branch — see §9. It halts the first `next build` and `next dev` of every session today.                            | Arhant |

---

## 11. Manual test guide (local stack, Docker)

Everything in this section runs on your own machine: **Postgres and Redis in Docker**, the API and the Next app from this working tree, against a throwaway database seeded with `@medoflow.test` accounts. **Nothing here touches a deployed environment**, sends a real SMS or e-mail, or calls a paid AI vendor — the scribe runs on the built-in mock. Budget 20 minutes for setup and 30 for the walk.

**What you are proving:**

- **F2** — a clinician opens **Calendar** from the sidebar and sees their own week; an admin or front desk sees every doctor and can filter to one; **two visits in the same slot both draw**; a visit starting off the hour draws; a consult that agrees a follow-up proposes a **held** slot; approving it books a real `CONFIRMED` appointment and queues a patient message carrying a cancel link; **View calendar** appears inside the scribe screen.
- **F3** — every appointment names its clinician; the old "appointment belongs to another provider" error now **names the doctor** and offers a way forward; **New appointment** opens on two clear choices; a **past visit will not open** the consultation room.

§11.1–11.8 build the stack. §11.9 onwards are the feature walks, each with a `Do / Expect` table for the browser plus a copy-paste **API / DB check** that proves the same thing underneath.

### 11.1 Prerequisites

| Need               | Version / note                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| **Docker Desktop** | running — it hosts Postgres and Redis. Nothing else needs installing for the datastores.           |
| **Node**           | 22.x (`node -v`)                                                                                   |
| **pnpm**           | via corepack (`corepack pnpm -v`). The frontend is a pnpm workspace; the backend uses npm or pnpm. |
| **This branch**    | `git switch feat/f2-f3-calendar-and-appointments` (or `development` after the merge)               |
| **Dependencies**   | `pnpm install` at the repo root once                                                               |

Use **one terminal per long-running process** — terminal A for the API, terminal B for the Next app, terminal C for the checks. Steps 11.2–11.6 all happen in terminal C (or A) and share the shell variables they set, so keep that terminal open.

### 11.2 Step 0 — Postgres and Redis in Docker

Both lines **start the container if it already exists and create it otherwise**, so they are safe to re-run. Postgres is published on **55432** and Redis on **56380**, deliberately off the default ports so they cannot collide with another project.

```zsh
# Postgres 16 — superuser postgres/postgres, data in a named Docker volume
docker start mf-pg 2>/dev/null \
  || docker run -d --name mf-pg -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:16

# Redis 7 — the BullMQ job queue the AI scribe draft runs on
docker start mf-redis-manual 2>/dev/null \
  || docker run -d --name mf-redis-manual -p 56380:6379 redis:7 \
       redis-server --appendonly no --maxmemory-policy noeviction

# Verify both are actually answering
docker exec mf-pg pg_isready -U postgres        # → /var/run/postgresql:5432 - accepting connections
docker exec mf-redis-manual redis-cli ping      # → PONG
docker ps --format '  {{.Names}}  {{.Image}}  {{.Ports}}' | grep -E 'mf-pg|mf-redis-manual'
#   → mf-pg            postgres:16  0.0.0.0:55432->5432/tcp
#   → mf-redis-manual  redis:7      0.0.0.0:56380->6379/tcp
```

> **Redis is not optional.** The scribe draft and the follow-up detection run in a BullMQ worker started in-process by the API (`AI Scribe worker started…`). With no Redis, §11.12 and §11.13 never produce a draft or a follow-up, and the symptom is a review screen that never arrives.

### 11.3 Step 1 — Create the throwaway database

The guard refuses to drop anything not named `mf_manual_*`, so you cannot destroy your normal dev database by editing one line.

```zsh
cd backend
DB=mf_manual_f2f3
case "$DB" in mf_manual_*) ;; *) echo "✗ refusing to drop $DB — only mf_manual_* may be dropped"; DB=;; esac
[ -n "$DB" ] && docker exec mf-pg psql -U postgres \
  -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"
#   → DROP DATABASE, then CREATE DATABASE.
#     On a first run a harmless NOTICE: database "mf_manual_f2f3" does not exist, skipping comes first.
```

### 11.4 Step 2 — Migrate as superuser, then give the app role a login

Migrations are run as **`postgres`**, not as the app role, because they create roles, RLS policies and the `medoflow_rls_clinic_allowed()` helper. An early migration creates `medoflow_app` as **`NOLOGIN`**, so you must then grant it a password — otherwise the API cannot connect at all.

```zsh
# still in backend/, same terminal (uses $DB)
DATABASE_URL=postgresql://postgres:postgres@localhost:55432/$DB npx prisma migrate deploy
#   → "All migrations have been successfully applied."
#     The last two are this branch's: 20261211000000_follow_up_proposal and
#     20261211010000_appointment_link_token. Prisma may print "Environment variables
#     loaded from .env" — harmless, the DATABASE_URL on the command line wins.

docker exec mf-pg psql -U postgres -c "ALTER ROLE medoflow_app WITH LOGIN PASSWORD 'app_local_pw'"
#   → ALTER ROLE

# Sanity: the role must be able to log in, must NOT be superuser, must NOT bypass RLS
docker exec mf-pg psql -U postgres -At \
  -c "select rolcanlogin, rolsuper, rolbypassrls from pg_roles where rolname='medoflow_app'"
#   → t|f|f
```

### 11.5 Step 3 — The backend environment file (every variable)

The file is `backend/.env.f2f3.local`. Anything matching `.env.*.local` is **git-ignored**, so it can never be committed, and your normal `backend/.env` is left untouched. Secrets are generated fresh, so nothing is shared with your dev setup.

```zsh
# still in backend/, same terminal (uses $DB)
H() { node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))"; }
cat > .env.f2f3.local <<ENV
# F2+F3 local manual testing only (gitignored). Throwaway values.
PORT=4314
NODE_ENV=development
DATABASE_URL=postgresql://medoflow_app:app_local_pw@localhost:55432/${DB}
MIGRATION_DATABASE_URL=postgresql://postgres:postgres@localhost:55432/${DB}
AUDIT_PURGE_DATABASE_URL=postgresql://postgres:postgres@localhost:55432/${DB}
CORS_ORIGIN=http://localhost:3014
FRONTEND_URL=http://localhost:3014
APP_HOSTS=localhost,127.0.0.1
JWT_SECRET=$(H)
MFA_ENCRYPTION_KEY=$(H)
FIELD_ENCRYPTION_PROVIDER=env
FIELD_ENCRYPTION_KEYS=k1:$(H)
FIELD_ENCRYPTION_ACTIVE_KID=k1
FILE_BLOB_SIGNING_SECRET=$(H)
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
REDIS_URL=redis://localhost:56380
TENANT_ISOLATION_MODE=enforce
CLINIC_REVIEW_MODE=auto
BILLING_MODE=demo
ONBOARDING_CONFIRM_NAME=off
NPI_REGISTRY_MODE=off
ONBOARDING_IDLE_TIMEOUT_MINUTES=60
AI_SCRIBE_LLM_PROVIDER=mock
AI_SCRIBE_STT_PROVIDER=mock
ENV

# Self-check: every value this walk depends on must be present and non-empty
bad=0; for re in '^PORT=4314$' '^NODE_ENV=development$' "^DATABASE_URL=.*/${DB}\$" '^JWT_SECRET=.' \
  '^MFA_ENCRYPTION_KEY=.' '^FIELD_ENCRYPTION_KEYS=k1:.' '^FILE_BLOB_SIGNING_SECRET=.' \
  '^REDIS_URL=redis://localhost:56380$' '^TENANT_ISOLATION_MODE=enforce$' '^AI_SCRIBE_LLM_PROVIDER=mock$'; do
  grep -qE "$re" .env.f2f3.local || { echo "✗ missing/empty: $re"; bad=1; }
done; [ $bad = 0 ] && echo "✓ env file OK" || echo "→ fix the cause above and re-run this block"
```

**What each variable is for:**

| Variable                                                                          | Why it is set to this                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT=4314`                                                                       | The API port. Off 3000/3001 so it cannot collide with the Next app or another project.                                                                                                                                                       |
| `NODE_ENV=development`                                                            | **This is what turns the scribe demo on.** `isScribeDemoEnabled()` returns true whenever `NODE_ENV !== 'production'`, so **Demo: simulate conversation** appears with no extra flag. (In production it needs `AI_SCRIBE_DEMO_ENABLED=true`.) |
| `DATABASE_URL`                                                                    | The app connects as **`medoflow_app`**, the non-superuser role RLS applies to. This is what makes the tenant isolation real rather than theoretical.                                                                                         |
| `MIGRATION_DATABASE_URL`, `AUDIT_PURGE_DATABASE_URL`                              | Superuser URLs for the two operations that must outrank RLS: schema changes and the append-only audit purge.                                                                                                                                 |
| `CORS_ORIGIN`, `FRONTEND_URL`, `APP_HOSTS`                                        | Must match where the Next app actually runs (**:3014**) or the browser's calls are rejected and redirects bounce. `FRONTEND_URL` is also what the patient's cancel link is built from.                                                       |
| `JWT_SECRET`, `MFA_ENCRYPTION_KEY`, `FILE_BLOB_SIGNING_SECRET`                    | 32 random bytes each. Required at boot; the API refuses to start without them.                                                                                                                                                               |
| `FIELD_ENCRYPTION_PROVIDER/KEYS/ACTIVE_KID`                                       | Envelope encryption for `ENCRYPTED_FIELDS`. The follow-up's `rawText` is transcript text, so it is sealed at rest by these (§7).                                                                                                             |
| `S3_ACCESS_KEY_ID=`, `S3_SECRET_ACCESS_KEY=`                                      | Deliberately **empty** — file storage falls back to local disk, so no cloud bucket is needed.                                                                                                                                                |
| `REDIS_URL`                                                                       | The BullMQ queue the scribe draft and follow-up detection run on. Points at the Docker Redis from §11.2.                                                                                                                                     |
| `TENANT_ISOLATION_MODE=enforce`                                                   | RLS is enforced, not warned about — the state production runs in.                                                                                                                                                                            |
| `BILLING_MODE=demo`                                                               | No Stripe keys needed; checkout is simulated. Leaves the follow-up free to book as a staff booking without landing `PENDING_PAYMENT`.                                                                                                        |
| `CLINIC_REVIEW_MODE=auto`, `NPI_REGISTRY_MODE=off`, `ONBOARDING_CONFIRM_NAME=off` | Skip the manual clinic approval and the external NPI lookup, so the seeded clinic is usable immediately and nothing calls out to the internet.                                                                                               |
| `ONBOARDING_IDLE_TIMEOUT_MINUTES=60`                                              | Stops the onboarding wizard timing you out mid-walk.                                                                                                                                                                                         |
| `AI_SCRIBE_LLM_PROVIDER=mock`, `AI_SCRIBE_STT_PROVIDER=mock`                      | The built-in fake AI. No key, no cost, no patient data leaving the machine — and the mock transcript is the one that says _"I'll see you again in 4 days."_, which is what F2.3 detects.                                                     |

Two groups are **intentionally absent** and only needed for one optional leg:

- `MESSAGING_CHANNELS`, `SMTP_*`, `TWILIO_*`, `MESSAGING_PHI_POLICY` — unset, so the follow-up notification falls through to the **`log`** channel. §11.18 explains how to add an SMTP catcher if you want to see the patient's link.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — not needed under `BILLING_MODE=demo`.

### 11.6 Step 4 — Seed the database

Run the seed with the **superuser** URL. The seed writes across every clinic-scoped table before any clinic context exists, so it must outrank RLS.

```zsh
# still in backend/
DATABASE_URL=postgresql://postgres:postgres@localhost:55432/$DB npx prisma db seed
```

This creates the Demo Tenant and Demo Clinic, the booking world (location, discipline, services), and:

| Account                   | Role        | Who                                                                                                          |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------ |
| `admin@medoflow.test`     | SUPER_ADMIN | Clinic Owner                                                                                                 |
| `doctor@medoflow.test`    | PROVIDER    | **Dr. Evelyn Chen** — the Provider row is linked to this user                                                |
| `frontdesk@medoflow.test` | FRONT_DESK  | Front Desk                                                                                                   |
| `patient@medoflow.test`   | PATIENT     | **Anika Patel**                                                                                              |
| `platform@medoflow.test`  | platform    | Platform Admin (outside the clinic)                                                                          |
| —                         | —           | **Dr. Marcus Patel** — a second Provider with **no login**, the other doctor in the collision check (§11.11) |

**Every password is `test1234`.**

```zsh
# Confirm the seed: two providers, five users
docker exec -i -e PGPASSWORD=postgres mf-pg psql -U postgres -d $DB -At \
  -c 'select count(*) from "Provider"' -c 'select count(*) from "User"'
#   → 2
#   → 5
```

**`prisma db seed` creates no appointments at all**, so the walks below have
nothing to open. Run the opt-in visit seeder as well, with the same superuser
URL (row-level security hides the clinic from the app role, and the script says
so rather than letting you guess):

```zsh
# still in backend/
DATABASE_URL=postgresql://postgres:postgres@localhost:55432/$DB \
  npx ts-node --transpile-only scripts/seed-f2f3-visits.ts
```

It prints a table of what it created. The five visits are the five situations
§11 walks, and nothing else:

| Key                | Clinician | Local start     | What it is for                                                      |
| ------------------ | --------- | --------------- | ------------------------------------------------------------------- |
| `today-room`       | Dr. Chen  | today 10:00     | §11.9 the room opens; §11.12 the scribe demo runs here              |
| `yesterday-locked` | Dr. Chen  | yesterday 10:00 | §11.17 the past-visit lock, and the API refusing to start a session |
| `collision-chen`   | Dr. Chen  | today 14:00     | §11.11 the same-slot pair: both must draw, side by side             |
| `collision-patel`  | Dr. Patel | today 14:00     | the other half, a different clinician **and** a different patient   |
| `off-boundary`     | Dr. Chen  | today 15:15     | §11.11 a visit off the half-hour still draws in the right place     |

The collision pair needs two different clinicians, because the database's
`Appointment_provider_no_overlap` constraint forbids one doctor overlapping
themselves, and two different patients, because a same-patient overlap is
refused by the booking rules. So the script adds a second patient,
`patient.two@medoflow.test` (Rohan Mehta), with the same password.

It is idempotent: a second run reports every visit as `present` and writes
nothing. Two flags are worth knowing:

- **`--refresh`** deletes the five and recreates them at the new today and
  yesterday. This is what you want on day two, when "today" has moved on.
- **`--open-weekends`** adds Saturday and Sunday availability for both
  clinicians. Seeded hours are Mon-Fri 09:00-17:00, so at a weekend the
  follow-up booking walk in §11.12 has no slots to offer. Since this branch,
  a weekend booking is a hard `400 outside_provider_hours` rather than an
  empty list, so use the flag if you are testing at a weekend.

### 11.7 Step 5 — Start the API (terminal A)

`set -a` exports everything in the file into the environment, which is how the API picks it up. **`npm run dev` alone does not read `.env.f2f3.local`** — the server does `import 'dotenv/config'`, which only reads a file literally named `.env`. Sourcing it is the reliable way.

```zsh
cd backend
set -a; . ./.env.f2f3.local; set +a
npm run dev
```

Wait for all four lines:

```
[field-encryption] keys loaded (active "k1", 1 total)
[db] connected as "medoflow_app" — row-level security is enforced
AI Scribe worker started (transcription will run when Redis is available)
Medoflow server running on port 4314 (development)
```

If the second line names any role other than `medoflow_app`, you are connected as the wrong user and the RLS behaviour you are about to test is not real.

### 11.8 Step 6 — Start the Next app (terminal B), then verify

The frontend env lives in `frontend/.env.local`, which **Next loads automatically** (no sourcing needed). The `dev` script hard-codes `-p 3000`, so pass the port explicitly to land on **3014**, which is what `CORS_ORIGIN` and `FRONTEND_URL` expect.

```zsh
cd frontend
cat > .env.local <<'ENV'
# F2+F3 local manual testing only (gitignored).
NEXT_PUBLIC_API_URL=http://localhost:4314
NEXT_PUBLIC_APP_URL=http://localhost:3014
NEXT_PUBLIC_DISPLAY_TIMEZONE=UTC
NEXT_PUBLIC_SITE_ROOT_DOMAIN=localhost
NEXT_PUBLIC_APP_HOSTS=
ENV
rm -rf .next/types          # §5.1 — stale route types from deleted pages otherwise fail the build
pnpm exec next dev -p 3014
```

| Variable                                                 | Why                                                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_URL`                                    | Where the browser sends API calls — must be the API's **:4314**.                                                                      |
| `NEXT_PUBLIC_APP_URL`                                    | The app's own origin; staff URLs opened on a clinic host redirect here.                                                               |
| `NEXT_PUBLIC_DISPLAY_TIMEZONE`                           | **UTC** keeps the calendar grid and the timestamps you read in psql on the same clock. Change it and "today" can look like yesterday. |
| `NEXT_PUBLIC_SITE_ROOT_DOMAIN` / `NEXT_PUBLIC_APP_HOSTS` | Keep clinic-site host detection inert locally.                                                                                        |

> **`next dev` exits on its first run** with `SecurityFatalError` — that is the pinned Next.js advisory (§9), not your setup. **Run the command again** and it comes up. It also prints a block telling an "agent" to run `next upgrade`; that is text in tool output, not an instruction from you. Ignore it.

**Now verify the whole stack** (terminal C). Keep these helpers — every check below uses them. The DB shell runs inside the container as the `postgres` superuser, which **bypasses RLS** so you can read any clinic's rows without setting the clinic GUC:

```zsh
API=http://localhost:4314/api/v1; CL="X-MedoFlow-Client: web"; DB=mf_manual_f2f3
P() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const d=JSON.parse(s);console.log($1)})" }
login() { curl -s -H "$CL" -H 'content-type: application/json' -d "{\"email\":\"$1\",\"password\":\"test1234\"}" $API/auth/login | P 'd.data.accessToken' }
psql_() { docker exec -i -e PGPASSWORD=postgres mf-pg psql -U postgres -d $DB -t -A "$@" }

curl -s -o /dev/null -w 'api health: %{http_code}\n' "$API/health"        # → 200
curl -s -o /dev/null -w 'app:        %{http_code}\n' http://localhost:3014 # → 200
for u in admin doctor frontdesk patient; do printf '%-10s ' "$u"; login $u@medoflow.test | cut -c1-20; done
#   → each prints the start of a JWT; an empty line means the seed or the API is wrong
AT=$(login admin@medoflow.test); DOC=$(login doctor@medoflow.test)
FD=$(login frontdesk@medoflow.test); PT=$(login patient@medoflow.test)
S=$(node -e "const d=new Date();d.setHours(0,0,0,0);d.setDate(d.getDate()-14);console.log(d.toISOString())")
E=$(node -e "const d=new Date();d.setDate(d.getDate()+14);console.log(d.toISOString())")
```

**Signing in and switching users.** Open `http://localhost:3014/?auth=login`, enter the e-mail and `test1234`, **Sign in**. Switch user from the avatar menu top-right — or better, keep two browser contexts open at once (a normal window for staff, an **Incognito** window for the patient), which §11.18 needs. Keeping **DevTools → Network** open with **Preserve log** ticked lets you watch what each screen calls.

**One expected redirect, not a bug.** A freshly seeded clinic has not finished its practice application, so `onboardingRedirect` sends the **owner** (`admin@`) off every `/dashboard/*` route to `/practice`. Either click the three application steps once, or stamp the tenant and reload:

```zsh
psql_ -c "UPDATE \"Tenant\" SET \"termsAcceptedAt\" = now();"   # → UPDATE 1
```

`doctor@` and `frontdesk@` are never bounced, so all of F2's calendar work can be done without this.

### 11.9 F2 · The calendar, as the doctor

Sign in as `doctor@medoflow.test`.

| #   | Do                                                                                | Expect                                                                                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-1 | Look at the left sidebar, **Clinical** group.                                     | A **Calendar** entry is present. Before this branch the calendar was reachable only from two buttons on the provider dashboard.                                                                                                                                                                                                   |
| C-2 | Click **Calendar**.                                                               | `/dashboard/calendar` opens on **Week**: seven day columns, an hour rail labelled **only on the hour** (9 AM, 10 AM … — not "9 AM, 9 AM"), today highlighted, Dr. Chen's four visits from the visit seeder (§11.6) as coloured blocks, and the status-colour legend. **No doctor selector** — a doctor only ever sees themselves. |
| C-3 | Click **Day**, then use **‹** / **›** and **Today**.                              | Switches to a single day and back; the arrows step one day/week; **Today** returns to now.                                                                                                                                                                                                                                        |
| C-4 | Click a block.                                                                    | The appointment sheet opens with the visit's details and **Reschedule** / **Cancel**.                                                                                                                                                                                                                                             |
| C-5 | Go to `/dashboard/appointments`, find one of the doctor's rows, **Start scribe**. | It works. Before this branch this button was **dead** on the doctor's own list: the row carried no `provider` and `canStartScribe` compares `appointment.provider?.id`. Same include fix that fills the clinician column in §11.15.                                                                                               |
| C-6 | Open `/dashboard/provider/calendar` in the address bar.                           | **Redirects** to `/dashboard/calendar`.                                                                                                                                                                                                                                                                                           |

**API check** — the doctor is pinned to their own `providerId`, and every row carries `provider` (the owner-doctor 403 is gone):

```zsh
curl -s -H "$CL" -H "authorization: Bearer $DOC" "$API/appointments/calendar?start=$S&end=$E" \
  | P "d.data.appointments.length+' visits; providers: '+[...new Set(d.data.appointments.map(a=>a.provider&&a.provider.lastName))].join(',')+'; missing provider: '+d.data.appointments.filter(a=>!a.provider).length"
#   → N visits; providers: Chen; missing provider: 0
```

### 11.10 F2 · The admin and front-desk views

| #   | Do                                                          | Expect                                                                                                                             |
| --- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| A-1 | Sign in as `admin@medoflow.test` and open **Calendar**.     | The same grid **plus** a doctor selector defaulting to **All doctors**. Every block names its clinician ("Dr. Chen", "Dr. Patel"). |
| A-2 | Pick one doctor from the selector.                          | The grid narrows to that doctor; the request carries `providerId=<id>`. Switching back to **All doctors** restores everyone.       |
| A-3 | Sign in as `frontdesk@medoflow.test` and open **Calendar**. | Readable, same selector. Front desk reads the clinic-wide calendar like the admin.                                                 |

```zsh
curl -s -o /dev/null -w 'admin:      %{http_code}\n' -H "$CL" -H "authorization: Bearer $AT" "$API/appointments/calendar?start=$S&end=$E"  # → 200
curl -s -o /dev/null -w 'front desk: %{http_code}\n' -H "$CL" -H "authorization: Bearer $FD" "$API/appointments/calendar?start=$S&end=$E"  # → 200
curl -s -o /dev/null -w 'patient:    %{http_code}\n' -H "$CL" -H "authorization: Bearer $PT" "$API/appointments/calendar?start=$S&end=$E"  # → 403
```

### 11.11 F2 · Collisions and off-boundary visits (the two rendering bugs)

The visit seeder (§11.6) already created both of these: the `collision-chen` /
`collision-patel` pair at today 14:00, and `off-boundary` at today 15:15. So
X-1, X-2 and X-4 are only needed if you want to watch the booking happen, or if
you skipped the seeder. To book them by hand, use the admin
(**Appointments → New appointment**) and create a second patient first via
**Add new patient** (§11.16).

Note the seeder writes through Prisma directly, so it is not bound by the
booking rules this branch added. Booking **16:30 by hand** is still subject to
them: pick a weekday inside 09:00-17:00 clinic time, or the clinic will refuse
it with `400 outside_provider_hours` (see §11.19).

| #   | Do                                                                                                      | Expect                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X-1 | Book a visit for **Dr. Evelyn Chen** with **Anika Patel** at a future time, e.g. **16:30**.             | Booked.                                                                                                                                                                                  |
| X-2 | Book a second visit at the **same time** for **Dr. Marcus Patel** with a **different** patient.         | Booked.                                                                                                                                                                                  |
| X-3 | Open **Calendar** as admin on **All doctors** and go to that day (today, if you used the seeder).       | **Both** blocks draw, **side by side** in the same slot, each naming its doctor. Before this branch the second silently vanished — the grid used `dayApts.find(...)`, which returns one. |
| X-4 | Look at the **`off-boundary`** visit (today 15:15), or book one at an off-hour start such as **09:15**. | The off-boundary block **draws**. Before this branch a visit not landing on a 30-minute line was invisible: `top === rowIdx` compared a fractional `top`.                                |

> It must be two **different** doctors and two **different** patients. The exclusion constraint `Appointment_provider_no_overlap` means one doctor physically cannot hold two overlapping visits (**409**), and the same patient booked twice over is refused with _"You already have another appointment during this time."_ The collision a calendar must draw is two different doctors at one clock time — exactly the all-doctors admin view.

**API check** — overlap-correct window, and a capped span:

```zsh
curl -s -H "$CL" -H "authorization: Bearer $AT" "$API/appointments/calendar?start=$S&end=$E" \
  | P "d.data.appointments.filter(a=>new Date(a.startTime)<new Date('$E')&&new Date(a.endTime)>new Date('$S')).length+' overlap the window'"
# the endpoint filters startTime < end AND endTime > start, so a visit already underway when the
# window opens is returned — the three older list endpoints drop it.
FAR=$(node -e "const d=new Date();d.setDate(d.getDate()+90);console.log(d.toISOString())")
curl -s -o /dev/null -w 'over-cap (90-day) span: %{http_code}\n' -H "$CL" -H "authorization: Bearer $AT" "$API/appointments/calendar?start=$S&end=$FAR"
#   → 400   (CALENDAR_MAX_SPAN_DAYS = 62)
```

### 11.12 F2 · The follow-up the scribe heard

The demo is on because `NODE_ENV=development`; no extra flag. Sign in as `doctor@medoflow.test`.

| #   | Do                                                                                                                       | Expect                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U-1 | Open the **`today-room`** visit (today 10:00, Dr. Chen) → **Enter Consultation Room** → **Demo: simulate conversation**. | The mock transcript plays, containing _"I'll see you again in 4 days."_ The review screen appears with a drafted note. (Nothing happens here if Redis is down — see §11.19.)                                                                          |
| U-2 | Look below the **Detected products** panel.                                                                              | A **Follow-up** panel reads **"Follow-up in 4 days"**, quotes the sentence it was heard in, and shows a proposed date/time tagged **Held for you**. A **Change time** button and a **Book this follow-up and tell the patient** checkbox are present. |
| U-3 | In a second tab open **Calendar** and look at that proposed time.                                                        | The slot is **not** offered as free — the soft hold reserves it for the rest of the clinic day, not 3 minutes.                                                                                                                                        |

```zsh
psql_ -c "select status, \"intervalDays\", \"proposedStart\", \"slotHoldId\" from \"FollowUpProposal\" order by \"createdAt\" desc limit 1;"
#   → PENDING|4|<~4 days out>|<a slotHoldId>
psql_ -c "select \"expiresAt\"::date = \"startTime\"::date as holds_to_end_of_day, \"expiresAt\" from \"SlotHold\" order by \"createdAt\" desc limit 1;"
#   → t|<end-of-day timestamp>
# and the transcript text really is encrypted at rest (§7):
psql_ -c "select left(\"rawText\", 7) from \"FollowUpProposal\" order by \"createdAt\" desc limit 1;"
#   → fle:v1:   (ciphertext, not the sentence)
```

### 11.13 F2 · Change, confirm, approve → the booking

| #   | Do                                                                          | Expect                                                                                                                                                                                                                                                         |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U-4 | Click **Change time**, pick another slot, then **Keep this time**.          | The time updates, the old hold is released and the new slot held. **Any tick you had set clears itself** — a changed time must be re-confirmed, so you cannot book a time you never looked at.                                                                 |
| U-5 | Click **Approve & send** without ticking.                                   | **Blocked.** If the Rx panel is also unconfirmed you see **"Confirm the detected products before sending"** first (the Rx verdict is checked first); once products are fine, the follow-up blocks with **"Confirm or remove the follow-up before approving"**. |
| U-6 | Tick **Book this follow-up and tell the patient**, then **Approve & send**. | The note approves. A **CONFIRMED** appointment appears on the calendar at that time; the panel reads **"Follow-up booked for …"**; the held slot leaves availability.                                                                                          |
| U-7 | Read the newest lines in **terminal A**.                                    | `[Messaging] no channel configured. Not sent: Your next appointment at Demo Clinic` — the **subject only**. No patient name, no service, no body: nothing is configured, and the body is never logged.                                                         |

```zsh
psql_ -c "select status, \"bookedAppointmentId\" from \"FollowUpProposal\" order by \"createdAt\" desc limit 1;"
#   → CONFIRMED|<an appointment id>
psql_ -c "select status, source, \"startTime\" from \"Appointment\" where \"startTime\" > now() order by \"startTime\" asc limit 3;"
#   → the follow-up visit, CONFIRMED (a staff booking, so it does not land PENDING_PAYMENT and expire)
psql_ -c "select count(*) from \"AppointmentLinkToken\";"   # → 1 or more (only the SHA-256 is stored)
```

> Had booking failed, the note would stay **approved** and the proposal `PENDING` with a `lastError` to retry: the booking is post-commit, not inside the approval transaction (§6).

### 11.14 F2 · Remove, and "View calendar"

| #    | Do                                                                       | Expect                                                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| U-8  | Run a **fresh** demo session (U-1) and click **Remove** on the panel.    | **"No follow-up will be booked for this visit. You can still book one from the calendar."** The held slot **returns to availability**.                                                     |
| U-9  | On the review screen's right rail, click **View calendar**.              | The doctor's day opens **inline and read-only**. Clicking a visit does **nothing** — deliberate, so an unsaved draft cannot be lost. **Open full calendar** goes to `/dashboard/calendar`. |
| U-10 | Open a consultation **room** for a today visit and check the right rail. | The same read-only card is there — one component, both scribe surfaces (F2.2).                                                                                                             |

### 11.15 F3.1 · The clinician on every appointment

| #   | Do                                                                                        | Expect                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1 | Open `/dashboard/appointments` as the **doctor**, the **admin**, then the **front desk**. | Each has a **Clinician** column reading `Dr. <lastName>` or **Unassigned**; status as before. Never blank for the doctor — the include fix from C-5. |
| D-2 | Look at the dashboard **Today** card.                                                     | It names the clinician for each of today's visits, as a proper value rather than the bare 12px grey subtext it used to be.                           |

### 11.16 F3.3 · New appointment starts with two clear choices

| #   | Do                                                        | Expect                                                                                                                                                                                               |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N-1 | Open **Appointments → New appointment**.                  | Two explicit buttons, **Select patient** and **Add new patient** (both carrying `aria-pressed`). **Service, clinician and time stay hidden** until a patient is chosen.                              |
| N-2 | Click **Select patient** and type in the search.          | Matches list with the **e-mail beside the name**, so two patients of the same name are distinguishable. A walk-in whose only address is a `*@patients.invalid` placeholder shows the **name alone**. |
| N-3 | Pick a patient.                                           | Service, clinician and time controls now appear.                                                                                                                                                     |
| N-4 | Go back, click **Add new patient**, enter a name + phone. | Takes name and one contact and proceeds straight to booking — no full registration. Use this for the second patient §11.11 needs. (F1's onboarding form slots in at this point later.)               |

### 11.17 F3.4 · A past visit offers no room, and F3.2 · a clear access message

| #   | Do                                                                                               | Expect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-1 | As the doctor, open the **`yesterday-locked`** visit (yesterday 10:00).                          | The hero button reads **Consultation closed** and is **inert** — no **Enter Consultation Room**. An amber box reads _"This visit has passed. Its consultation room closed at the end of the visit day; book a new appointment to see this patient again. You can still write the note up by hand."_ **Start manual note** is still offered.                                                                                                                                                                                           |
| P-2 | Open **today's** appointment.                                                                    | **Enter Consultation Room** is active. The lock is end-of-visit-**day**, so a visit that overran its slot earlier today still opens.                                                                                                                                                                                                                                                                                                                                                                                                  |
| E-1 | As `admin@medoflow.test`, open a **Dr. Chen** appointment's consultation URL (`…/consultation`). | **"This account does not treat patients"**, on a plain slate card, with a **View visit details** button. The owner is a SUPER*ADMIN with no Provider row of their own, and `authorize` lets SUPER_ADMIN past any role check, so they reach `providerScope` and are refused there, before the appointment is even considered. The refusal carries `no_provider_profile` and reads *"Your account is not set up as a clinician at this clinic…"_. It must **not** be a red "Error" box reading _"Provider not found for this clinic"\_. |
| E-2 | As the **doctor**, open a **Dr. Patel** appointment's consultation URL.                          | The clinician-to-clinician case, which is the one that names a name: _"This appointment is Dr. Patel's. Only the clinician on an appointment can open its consultation room."_ plus **View visit details**. It must **not** say _"appointment belongs to another provider"_. Use the `collision-patel` visit from §11.6.                                                                                                                                                                                                              |

**API check** — the past-visit rule is server-side, so bypassing the button changes nothing:

```zsh
PAST=$(curl -s -H "$CL" -H "authorization: Bearer $DOC" $API/appointments/provider \
  | P "(d.data.appointments.find(a=>new Date(a.endTime)<new Date())||{}).id || ''")
[ -n "$PAST" ] && curl -s -o /dev/null -w 'start past visit: %{http_code}\n' -X POST -H "$CL" -H "authorization: Bearer $DOC" $API/appointments/$PAST/consultation/start
#   → 4xx. (The `yesterday-locked` visit from §11.6 is the one this finds.
#     Note you can no longer "book one in the past" through the API: that is
#     now 400 past_start unless staff pass allowPastStart. See §11.19.)
```

### 11.18 The patient's cancel / rebook link (optional, needs a channel)

The link is `http://localhost:3014/appointments/manage?t=<token>`, resolved by `POST /appointment-links/open`. Only the token's **SHA-256** is stored, so the raw link exists **only in the message body at send time** — it cannot be recovered from the database, and the `log` channel prints just the subject. To see it, make a body you can read:

```zsh
# Option 1 (recommended): a local SMTP catcher
docker run -d --name mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
# then add to backend/.env.f2f3.local, re-source it, and restart terminal A:
cat >> backend/.env.f2f3.local <<'ENV'
MESSAGING_CHANNELS=email
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_FROM=no-reply@medoflow.local
ENV
# re-run a follow-up booking (§11.13), then read the mail at http://localhost:8025
```

Option 2: add a temporary `console.log('[link]', message.body)` in `backend/src/services/messaging/log.ts`, restart, book a follow-up, copy the link from terminal A, then remove the line.

With a real link, using two browser contexts:

| #   | Do                                                                                | Expect                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L-1 | Open the link **signed out** (Incognito).                                         | Sent to sign in, and returned to the link afterwards.                                                                                                                                                       |
| L-2 | Sign in as `patient@medoflow.test` — the appointment's **own** patient — open it. | You land on **that** appointment with the **Reschedule** and **Cancel appointment** controls the patient already had. No new self-service surface.                                                          |
| L-3 | Open it as a **different** patient.                                               | _"This link has expired or belongs to another account. Call the clinic to change your appointment."_ — never "wrong person", never the other patient's data. Unknown and expired tokens answer identically. |

### 11.19 Authorisation spot checks, and troubleshooting

```zsh
# Availability now admits a PROVIDER (it was FRONT_DESK / appointments.create only, so a doctor
# could not propose a slot). With no query params the controller answers 400 (serviceId/date
# required), NOT 403 — that 400 is the proof the role passes the authorisation gate.
curl -s -o /dev/null -w 'doctor availability: %{http_code}\n' -H "$CL" -H "authorization: Bearer $DOC" "$API/appointments/availability"
#   → 400 validation  (was 403 forbidden before this branch)
# A doctor cannot be steered onto another doctor's calendar. The request is
# REFUSED, not quietly narrowed: the controller throws 403 rather than
# substituting the caller's own id. §4.5 records the same refusal.
MARCUS=$(psql_ -c "select id from \"Provider\" where \"lastName\"='Patel' limit 1;")
curl -s -H "$CL" -H "authorization: Bearer $DOC" "$API/appointments/calendar?start=$S&end=$E&providerId=$MARCUS" \
  | P "d.message || '(no message)'"
#   → You can only see your own calendar        (403 forbidden)
```

| Symptom                                                | Cause and fix                                                                                                                                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API exits at boot, `password authentication failed`    | The `ALTER ROLE … LOGIN PASSWORD` in §11.4 was skipped — the role is created `NOLOGIN`. Re-run it.                                                                                                                                                                           |
| `[db] connected as "postgres"`                         | You sourced the wrong env, or `DATABASE_URL` still points at the superuser. RLS is then **not** being tested. Fix and restart.                                                                                                                                               |
| Scribe spins forever, no review screen                 | Redis is down. `docker start mf-redis-manual && docker exec mf-redis-manual redis-cli ping` → `PONG`, then retry.                                                                                                                                                            |
| `next dev` exits immediately with `SecurityFatalError` | Expected on the first run (§9). Run it again.                                                                                                                                                                                                                                |
| Owner lands on `/practice` every time                  | Expected on a fresh seed. Stamp the tenant (§11.8) or walk the three steps.                                                                                                                                                                                                  |
| CORS errors / login fails in the browser               | The Next app is not on **3014**. Start it with `pnpm exec next dev -p 3014`; `CORS_ORIGIN` and `FRONTEND_URL` must match the real origin.                                                                                                                                    |
| `relation "FollowUpProposal" does not exist`           | `prisma migrate deploy` did not run against this database. Re-run §11.4 with the superuser URL.                                                                                                                                                                              |
| `permission denied for table "FollowUpProposal"`       | The migration's `GRANT … TO medoflow_app` did not apply. Re-run migrations as the superuser (§11.4); see §8.                                                                                                                                                                 |
| Booking is refused `400 outside_provider_hours`        | The seeded clinicians work **Mon-Fri 09:00-17:00** in `America/New_York`, and since the follow-up branch the booking path enforces that. Pick a weekday inside those hours, run the visit seeder with `--open-weekends` (§11.6), or pass `allowOutsideHours: true` as staff. |
| Booking is refused `400 past_start`                    | The start time has already gone by. This is the intended refusal; staff can pass `allowPastStart: true` for a genuine back-dated entry.                                                                                                                                      |
| The room says "This account does not treat patients"   | You are signed in as the owner (`admin@medoflow.test`), who has no Provider row. Expected, and the point of §11.17 E-1. Sign in as `doctor@medoflow.test` to open a room.                                                                                                    |
| Times look a day off                                   | `NEXT_PUBLIC_DISPLAY_TIMEZONE` is not `UTC` while you read raw UTC timestamps in psql. Pick one clock.                                                                                                                                                                       |

### 11.20 Clean up

```zsh
# Drop the throwaway database and the env file (the guard still applies)
docker exec mf-pg psql -U postgres -c "DROP DATABASE IF EXISTS mf_manual_f2f3 WITH (FORCE)"
rm -f backend/.env.f2f3.local
# Undo the optional messaging leg from §11.18
docker rm -f mailpit 2>/dev/null
# Stop the datastores (or leave them for next time)
docker stop mf-pg mf-redis-manual
```

Faster alternative while iterating, instead of dropping: `cd backend && set -a; . ./.env.f2f3.local; set +a` then `DATABASE_URL=postgresql://postgres:postgres@localhost:55432/$DB npx prisma migrate reset --force`, which drops, re-migrates and re-seeds in one step — remember to re-run the `ALTER ROLE` afterwards.

### 11.21 Result sheet

| Check                          | Expected                                                                                                                                                                        | Result |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 11.2 datastores                | `pg_isready` accepting, redis `PONG`, both containers on 55432 / 56380                                                                                                          |        |
| 11.4 migrate + role            | all migrations applied; `medoflow_app` → `t\|f\|f`                                                                                                                              |        |
| 11.5 env file                  | `✓ env file OK`                                                                                                                                                                 |        |
| 11.6 seed                      | 2 providers, 5 users, `test1234`; then 5 `[f2f3]` visits from the visit seeder                                                                                                  |        |
| 11.7 API boot                  | four boot lines, including `connected as "medoflow_app"` and the scribe worker                                                                                                  |        |
| 11.8 stack verify              | api 200, app 200, four JWTs                                                                                                                                                     |        |
| 11.9 doctor calendar           | sidebar Calendar; own visits only; day/week + Today/arrows; no selector; old path redirects; Start scribe works                                                                 |        |
| 11.10 admin / front desk       | All doctors selector; filter carries providerId; patient 403                                                                                                                    |        |
| 11.11 collision + off-boundary | two same-slot visits side by side; 09:15 draws; 90-day span 400                                                                                                                 |        |
| 11.12 follow-up detected       | "Follow-up in 4 days" + Held for you; `PENDING`; hold to end of day; `rawText` ciphertext                                                                                       |        |
| 11.13 approve books it         | tick required; `CONFIRMED` + bookedAppointmentId; CONFIRMED Appointment; log prints subject only                                                                                |        |
| 11.14 remove / view calendar   | Remove frees the slot; View calendar read-only in console and room                                                                                                              |        |
| 11.15 clinician column         | `Dr. <lastName>` / Unassigned for staff + clinician; Today card names the clinician                                                                                             |        |
| 11.16 new appointment          | Select patient / Add new patient; e-mail beside name; placeholder hidden; fields appear after a patient                                                                         |        |
| 11.17 past visit + access      | yesterday **Consultation closed** + amber note + Start manual note; today opens; API refuses past; the owner gets "does not treat patients", a doctor gets the colleague's name |        |
| 11.18 patient link             | signed-out redirect; own patient lands; other/unknown token refused                                                                                                             |        |
| 11.19 authorisation            | doctor availability 400 not 403; a doctor asking for another doctor's calendar is refused 403                                                                                   |        |

---

## 12. Follow-up fixes (branch `f2-f3-final-fixes`)

F2/F3 merged as PR #33 (`908291d`). A separate session then walked the whole
feature set in a real browser against a real local stack, which surfaced four
genuine defects no mocked suite can see, a tail of smaller problems, and a
booking-validation hole. This section records what that branch changed; §11
above has been corrected to match, so walking it now exercises the fixed
behaviour.

### 12.1 The four defects

| #   | What the browser pass saw                                                              | Cause                                                                                                                                                                                 | Fix                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Visits drawn in the wrong column whenever the viewer's zone is not the clinic's        | The fetch **window** was built from the browser's midnight while block **placement** used the display zone, so the two disagreed and an early visit fell outside the requested window | A day is now a `yyyy-MM-dd` key in the display zone, becoming an instant only at the fetch boundary. `lib/timezone` gained the inverse direction it never had (`startOfDayInZone`, `startOfWeekKey`, `isTodayKey`) |
| 2   | The clinician's name clipped out of existence on a 30-minute block                     | 40px of block, `p-2`, three lines of text, `overflow-hidden` on both the block and the overlay                                                                                        | `SLOT_HEIGHT_PX` 48 → 56, and a short block drops the **service** line rather than the clinician. The `title` and the accessible name carry all four facts                                                         |
| 3   | **Start scribe** offered on a visit from last month, dead-ending on the room's refusal | `canStartScribe` checked the status and the provider but never the date; the appointments list spans any range the user picks                                                         | Moved into `lib/consultationAccess.ts` beside `canOpenConsultation`, whose day rule it now reuses. The button is **disabled with the reason** rather than vanishing                                                |
| 4   | A red "Error" box reading _"Provider not found for this clinic"_                       | `providerScope` threw a bare `Error` with no `code`, before the good F3.2 message could run                                                                                           | The 403 keeps its meaning but carries `no_provider_profile` and a sentence written for a clinician                                                                                                                 |

### 12.2 Booking validation

Two holes, both wide open until this branch:

- **Nothing compared the start time to now** unless the service set a minimum
  notice, and the schema default for that is zero. So a booking last Tuesday was
  accepted on all six call paths, for patients and staff alike. Now `400
past_start`, with two minutes of tolerance for request latency.
- **`createAppointment` had no availability check at all.** The only one lives
  inside `createSlotHold`, so a staff booking made without a hold bypassed it
  entirely, which is how a Sunday slot was accepted for a clinician who works
  Monday to Friday. Now `400 outside_provider_hours`.

Staff, and only staff, can override each per request (`allowPastStart`,
`allowOutsideHours`); the flags are gated on the session role in the controller,
so a patient token asking for them is ignored.

**What a reviewer has to accept.** A staff **reschedule** inherits both refusals
with no override available, because `rescheduleAppointment` hard-codes
`PATIENT_PORTAL` and never sets `staffBooking` (pre-existing, but this makes it
bite). A waitlist offer accepted after its start time now 400s instead of
booking a past visit, which is a fix rather than a regression.
**`ProviderUnavailability` (holidays, blocked days) is still unchecked**, because
`isSlotWithinSchedules` knows only weekly shifts.

### 12.3 Smaller fixes

- Slot holds were all filed as `bookingSource` **PUBLIC**, because the insert
  omitted the column and took the schema default. Now written explicitly, with
  the `PROVIDER` arm `bookingSourceFor` lacked, and `PROVIDER` on both follow-up
  holds. The public booking page keeps the default and is its only consumer.
- Staff were shown the patient's own double-booking wording. They now get the
  third person, derived once so the audit row and the 409 cannot drift.
- The patient roster was cached for 60s and invalidated nowhere, so a patient
  created in the dialog was missing next time it opened.
- The invite checkbox was ticked by default and never disabled, but the invite
  goes by email only and the backend quietly skips it when there is none.
- Service, clinician and time were swapped in on the keystroke that completed
  the patient's details, inserting ~190 lines and moving the Location select
  under the pointer. The block is now always mounted inside a disabled
  `fieldset`, so its height never changes.
- The follow-up panel claimed _"The patient has been sent the details."_
  unconditionally. The backend already knows better: `notify()` reports which
  channel carried the message, and `log` means nobody was told.
- The consultation room header and the dashboard Today card read the **viewer's**
  clock while the calendar read the clinic's, so the same visit showed two
  different times on two screens.

### 12.4 Why the test suite could not have caught defect 1

`NEXT_PUBLIC_DISPLAY_TIMEZONE` is inlined at build time. Locally it came from a
git-ignored `.env.local`; in CI there is none, so `getDisplayTimeZone()` fell
back to the runner's system zone. **Both were UTC by accident**, and every
calendar spec also pins `timezoneId: 'UTC'` — so browser zone and clinic zone
always agreed and the mismatch was structurally untestable.

It is now pinned explicitly in `playwright.config.ts` and in the CI build step
(which is separate, so the config cannot reach it), and
`e2e/calendar-timezone.spec.ts` runs the browser in Los Angeles against the
UTC-pinned build. It asserts **the request**, not only the pixels: pre-fix the
page sent LA midnights, which is wrong at every hour of the day, whereas a
purely visual check only fails during part of it.

`tests/unit/calendarWindow.test.ts` is the unit-level counterpart and is red on
`development` whatever `TZ` the runner uses; `pnpm test:tz` runs it and its
neighbours under a deliberately foreign zone as a belt.

### 12.5 Found while fixing, and deliberately NOT fixed

- **All three `BOOKING_REJECTED_POLICY` audit writes in the booking transaction
  roll back.** They are written through `tx` and then followed by a throw, so no
  such row has ever reached the table — verified against a real database, and no
  test ever asserted one. The new working-hours refusal deliberately does not add
  a fourth write that cannot persist; the class wants fixing together, by
  auditing after the rollback.
- Around 45 further raw `toLocaleString` / date-fns `format` calls on instants
  remain across `app/` and `components/`. Most are created-at or audit dates
  where day-level drift is cosmetic; the ones that can state a **wrong clinical
  time** are the patient-facing join page, the patient's own appointment page and
  the provider visit page. A `no-restricted-syntax` lint rule is the eventual
  answer.
- `ProviderDashboard` renders "Start Scribe" with no gate at all. Harmless today,
  because its window starts today.

### 12.6 A second round, from driving the running stack again

Six more, all found by using the app rather than by a test. None of them were
visible to the suites, for the same reason as 12.4: four are screens that
disagree with themselves, and a passing assertion cannot see a contradiction
between two labels it does not read together.

| What was wrong                                                                                           | Cause                                                                                                                                                                                   | Fix                                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The doctor's dashboard filed a 19:00Z visit under **"Tomorrow"** while the row carried a **"NOW"** badge | `isSameDay` compared `getFullYear/getMonth/getDate`: the **browser's** day. The fetch window was browser-local too                                                                      | Group and fetch on a display-zone date key, derived from the ticking clock so the heading rolls over at the clinic's midnight |
| "Today's Volume" read 0 against three booked visits                                                      | It counted only visits still **to come**, in the browser's day                                                                                                                          | Count every active visit in the clinic's today, which is what "Scheduled consultations" says                                  |
| Typing in the patient search changed nothing on screen                                                   | The filter was right; every result lived inside a closed `<select>`                                                                                                                     | Show the match count, say when nothing matched, and select a sole match (never overriding a choice already made)              |
| An integration suite began failing outside 9-5                                                           | This branch's own working-hours rule, against onboarding's default Mon-Fri 09:00-17:00, on a walk-in booked at `now + 2 min`                                                            | Open that owner-doctor's hours first, as a real owner would; the booking stays on the plain path with no override flag        |
| "No email or SMS **on file for this patient**" for a patient who had an address                          | `notify()` falls through to the log channel for **either** an unconfigured channel or an unreachable recipient; the string named only the second, and contradicted the comment above it | Name both causes                                                                                                              |
| The room read "Awaiting consent" beside a finished SOAP note                                             | Both labels keyed on `consentStatus` alone, and the demo conversation never grants consent                                                                                              | Let the note's own state outrank consent; consent still shows while nothing has been captured                                 |

Two judgments worth stating, because both had a tempting shortcut:

**The demo does not forge consent.** It would have fixed the contradiction in
one line to have `POST /ai-scribe/session/:id/simulate` write
`consentStatus: GRANTED`. Consent is a record of something a patient actually
did; a demo must not manufacture one. The labels moved instead.

**The failing test was not silenced with the override flag.** Passing
`allowOutsideHours: true` would have made it green while quietly retiring what
the step proves, which is that an ordinary staff booking of a walk-in succeeds.
Opening the clinician's hours keeps the assertion intact. A scan of the other
suites found this one alone: it is the only one that builds its clinic through
the real owner flow, and every other suite uses `createClinicFixture`, which
opens 00:00-23:59 on all seven weekdays.

`tests/unit/providerDashboardDays.test.ts` pins the day-heading contract with
the display zone stubbed, so it holds whatever zone the runner is in, and
states the defect as the two dates that disagreed: 19:00Z on the 14th is still
the 14th in New York and already the 15th in Kolkata.

## 13. The calendar redesign and the one-field patient picker

Branch `ui-calendar-and-patient-picker`, off `development`. Both items came
from looking at the running app, not from a failing test.

### 13.1 The grid now covers the whole day

It ran `06:00` to `21:00` and lost both ends:

| Visit | What happened                                           | Why                                                                           |
| ----- | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 05:00 | drawn at 6 AM, indistinguishable from a real 6 AM visit | `Math.max(0, ...)` clamped the offset to the top row                          |
| 22:00 | not drawn at all                                        | positioned past the last row, then clipped by the overlay's `overflow-hidden` |

Both were **fetched**: `getDayRange`/`getWeekRange` have always returned true
midnights, so the grid was hiding data the page already had. The range is now
`00:00`-`24:00`, which leaves those two cases nowhere to happen rather than
patching them.

Rows are hourly rather than half-hourly, which is where the height for the
extra nine hours comes from, and positions moved from fractional 30-minute
slots to **minutes**, so the day's span and the row height stopped being
welded together.

**`ROW_HEIGHT_PX = 96` is not a free choice.** It is the number that leaves a
30-minute block with the same **32px** of text it had before (`96/2`, less a
4px gap, less `p-1.5`). That 32px is what keeps the clinician's name on a short
block, and losing it is exactly the defect that raised the old per-half-hour
constant from 48 to 56 in section 12. Shrinking the rows to fit more hours
would have re-opened it.

The grid had no height cap, so the **page** grew to 1740px and the last visit
of the day sat against the bottom of the card. `ScheduleScroller` bounds it and
opens it on the earlier of the working day and the first visit on screen,
because a 24-hour grid left alone opens on an empty midnight. `DayPeekCard`
needed that more than the calendar page did: its 320px window would otherwise
have shown five hours of empty rows above the first visit.

**"For all the roles" needed no per-role work.** `/dashboard/calendar` is one
route for PROVIDER, SUPER_ADMIN, FRONT_DESK and STAFF, and with `DayPeekCard`
that is the complete set of two render sites. PATIENT has no grid at all, and
the dashboard cards are lists.

Also in the redesign: a day column is 150px rather than 120, because two visits
at one time split it and at 120 each lane truncated "Petunia" to "PETU"; a
dashed half-hour line inside each row; the working day shaded; and a
current-time line.

> The shading is **presentation only**. There is no clinic opening-hours source
> on the frontend at all: real working hours are per provider per weekday, live
> in `ProviderAvailability`, and are what the booking path enforces when it
> answers `outside_provider_hours`. Booking outside the shaded band is legal
> and must keep drawing normally. The two constants exist to point the eye at
> the middle of the day.

The current-time line reads the clinic's zone, not the browser's. Reading the
browser's would have been the same mistake this grid has now been rebuilt twice
to avoid.

### 13.2 One field to pick a patient

The New Appointment dialog had a search box beside a dropdown, so typing
filtered a list nobody could see: the results lived inside a closed `<select>`.
The match count and the auto-select on a sole match, both added in section 12,
were compensating for that invisibility; with the list on screen they would now
narrate something already visible, so both are gone.

`AppCombobox` is hand-rolled on an `<input>` plus a `role="listbox"`. The repo
had no combobox primitive and `cmdk`, `downshift` and
`@radix-ui/react-popover` are all absent, so the alternative was a new
dependency for one control. It is used in all three places that pick a patient:
the New Appointment dialog, the Recurring Series dialog (which had a dropdown
with **no search at all**) and the front-desk till (whose placeholder read
"Search or select patient..." and offered only the second half).

Two details worth knowing before editing it: options commit on `mouseDown`,
because the input's blur would otherwise close the list before a click landed;
and `Escape` stops propagating, or it closes the surrounding dialog and the
user loses the whole form to a keystroke meant for the list. The closed list is
hidden with the HTML **attribute**, not a `hidden` class, which is only a class
until a stylesheet says otherwise: with Tailwind alone the options stayed in
the accessibility tree while the list looked shut.

`e2e/helpers.ts` gained `pickFromCombobox`, because `selectOption()` only
drives a native `<select>`. It types before clicking, so the specs exercise the
filtering rather than just the picking.

### 13.3 Verification

CI **no longer runs the browser e2e suite** (disabled on `development` in
`300837d` to cut the gate from about twelve minutes), so for a change of this
shape the suite has to be run locally. Figures are in the pull request.

`tests/unit/calendarPosition.test.ts` is new: `getAppointmentPosition` had no
unit test, and its contract was enforced only indirectly through the `calc(...)`
strings in the component test, which pin the horizontal lanes and say nothing
about the vertical. That gap is how a grid could clamp a 5 AM visit and clip a
10 PM one for months with every test green. The component test now pins both
offsets exactly, rather than merely asserting the blocks are drawn: the old
geometry gave a clamped 5:30 visit a 4px offset, so "not at the top" would have
passed while the visit was drawn half an hour late.

---

## 14. P0c: only offering times that can be used

Same branch, added after section 13 landed. From Khush's Dec 14 demo (G2),
raised again on Dec 15 (H7): "it's still showing previous time."

### 14.1 What was wrong

Opening **New appointment at 22:35 still listed the 09:00 slot**. No layer
filtered a slot against the clock: `buildCandidateSlots` takes no `now` at all.
The booking endpoint, meanwhile, refuses that slot with a 400 `past_start`
(added in PR #34). So the list and the refusal disagreed, and the user found
out only after choosing.

### 14.2 Where the filter went, and why not somewhere easier

Into **`computeProviderDaySlots`** (`services/availabilityService.ts`), which
already receives `now` for hold expiry and sits under every path to a bookable
slot. The obvious alternative, the shared resolver in `publicController`, is
only **one of five** callers:

| Caller                                           | Covered by the controller? |
| ------------------------------------------------ | -------------------------- |
| `publicController` (public + staff availability) | yes                        |
| `voiceAgentService`                              | no                         |
| `followUpProposalService`                        | no                         |
| `slotHoldService`                                | no                         |
| `availabilityController`                         | no                         |

The voice agent is the one that matters: `checkAvailability` defaults to today
and then takes the four **earliest** slots, so a patient phoning at 16:00 was
read this morning's times down the phone and then refused when they chose one.

`buildCandidateSlots` stays a pure function of its arguments.
`PAST_BOOKING_TOLERANCE_MINUTES` moved to `schedulingCore`, the pure layer, and
is re-exported from `appointmentService` so existing imports still resolve. The
offer and the refusal now read one constant, which is the point of moving it.

The boundary is on `start`, not `end`. A slot half elapsed is a past
appointment, not a shorter one, and `end` would have kept offering times the
booking endpoint refuses, which is the defect restated.

`legacyAvailability.ts` mirrors the filter. It is the reference implementation
`scheduling.int.test.ts` diffs the set-based rewrite against; its windows start
tomorrow, so it would agree either way today, and would stop agreeing the day
someone widens a window to include today.

### 14.3 What was deliberately not done

**Cross-day slots are untouched.** A New York evening seen from India keeps the
"· Wed 17 Dec" suffix `formatSlotTime` adds rather than being dropped: it is
genuinely bookable, and hiding it would punish a remote viewer for their own
calendar turning over. "Don't show the next day's slots" is read as "don't pad
today's thin list with tomorrow's", which the single-date endpoint already does.

**`FollowUpPanel` keeps its own markup.** It is a fourth staff slot picker; its
backing endpoint is fixed by the filter, since it runs through
`computeProviderDaySlots` like everything else. Four pickers, three converted.

### 14.4 The slot picker itself

Three dialogs each rendered their own near-identical grid of every slot
returned, with no grouping and no cap. A provider on 30-minute steps across an
eight-hour shift is sixteen buttons; "any clinician" multiplies that by
clinician count, because slots are per-provider and are **not** de-duplicated
by start time.

`components/ui-system/SlotPicker.tsx` now serves New appointment, Recurring
series and Reschedule, splitting the day into Morning / Afternoon / Evening.
The hour is read with `zonedParts`, in the **display zone**, never
`Date.getHours()`. Evening starts at 17:00: in a clinic the 5pm slot is the
archetypal after-work appointment, and an 18:00 cut files that whole run under
"Afternoon", which is the one grouping a receptionist would read as wrong.

A band can hold another date's slots, for the cross-day reason above. It is
documented on the component so it is not later read as a bug and "fixed".

Four details are load-bearing for the Playwright specs, and are commented in
place:

- each slot button's only child is its time text, because three specs match the
  accessible name with `exact: true`;
- the band label is a **sibling**, reaching assistive tech through `aria-label`
  on a `role="group"`, which also leaves the callers' own `<legend>Time</legend>`
  as the field label and keeps axe's heading-order rule out of it;
- column counts are a static lookup, never `grid-cols-${n}`;
- the height cap is an **inline style**. Both for the reason recorded in
  `1bee46b` in this same PR: a class the Tailwind scanner cannot see never
  reaches the stylesheet, and a cap that silently fails to apply hands back the
  unbounded list it exists to prevent.

The shared component standardises on the `brand-*` tokens, so the selected-slot
colour in Recurring series and Reschedule moves from teal `primary-*` to the
clinic's theme colour.

Fixed in passing: New appointment keyed slots on the start alone, so two
clinicians offering the same time collapsed into one button; and its empty
state promised "Walk-in, now still books today" on **any** date, including one
three weeks out, where `pickWalkInNow` silently resets the date to today.

### 14.5 Verification

Driven against a running stack in `America/New_York` at **15:24 local**: today
returned exactly one slot (16:00, the 15:30 being blocked by a seeded visit),
tomorrow the full day from 09:00, a past date nothing at all. All three dialogs
inspected by eye. With an all-day provider the New appointment list caps at
300px over 572px of content and scrolls with **Book appointment still in
view**, which was the specific risk in capping a list inside a dialog that
itself already scrolls.

`dropPastSlots` is unit-tested on the exact seconds either side of the
tolerance; `scheduling.int.test.ts` covers the endpoint, so the test fails if
the filter is ever unwired rather than merely wrong. The Playwright scheduling
mock deliberately does **not** mirror the filter, and says so: `booking.spec.ts`
asks for `today()` against fixed 09:00 labels, so a faithful mock would make
those specs pass or fail by the hour of the run.

### 14.6 The unauthenticated provider-availability route, removed

`GET /providers/:id/availability` was dead code **and** a hole. It was mounted
at `routes/providers.ts:21`, **before** `router.use(protect)`, ran under
`withTenantBypass('public:provider_availability')`, and never called
`assertClinicLive`. So an anonymous caller holding a provider id could read
that provider's open schedule, with no account and no go-live gate, which is
the gate `/public/availability` exists to apply.

Nothing called it: the patient flows use `GET /public/availability`, staff use
`GET /appointments/availability`, and `availabilityApi.ts` only ever POSTs or
PUTs to `/providers/:id/availability` to manage hours. It was not a considered
public API either; it arrived inside the large multi-phase commit `e1a296c`.

So the route and its `getProviderAvailability` handler are **deleted** rather
than moved behind `protect`, which would have left a second, subtly different
slot path alive for no caller. `prisma` and `withTenantBypass` are no longer
imported by that controller at all, and `routes/providers.ts` now says in a
comment that everything in it is authenticated.

It is pinned by the `publicSurface()` table in `clinicOnboarding.int.test.ts`,
the function a future change extends when adding a public surface. The route
answers **401**, not 404: it is no longer a public surface, so approving the
clinic does not open it either, which is asserted separately.

Checked by restoring the route and re-running: the live-clinic case returned
**200 to an anonymous caller** with a real provider's slots. That is the leak,
and it is what the new assertion catches.
