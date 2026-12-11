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

| #        | Requirement                                                                       | Status | Evidence                                                                                                                                                          |
| -------- | --------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F2.1** | Calendar page in the sidebar; day and week; doctor sees own, admin sees all       | ✅     | `/dashboard/calendar`, `ScheduleGrid`. `calendar.spec.ts` (4), `scheduleGrid.test.tsx` (8), `calendarLayout.test.ts` (12), `appointmentCalendar.int.test.ts` (10) |
| **F2.2** | "View calendar" inside the scribe screen                                          | ✅     | `DayPeekCard` in the scribe right rail, read-only (no `onSelect`)                                                                                                 |
| **F2.3** | The scribe detects an agreed follow-up and proposes a slot from real availability | ✅     | `followUpParse.ts` + `followUpProposalService.findFollowUpSlot`. `followUpParse.test.ts` (11), `followUpBooking.int.test.ts` (14)                                 |
| **F2.4** | A soft hold on that slot, lasting the clinic day                                  | ✅     | `resolveHoldExpiry` + `followUpHoldExpiry`. `slotHoldExpiry.test.ts` (13), `staffSlotHold.int.test.ts` (8)                                                        |
| **F2.5** | On approval the hold becomes a confirmed appointment                              | ✅     | `bookProposal`, post-commit. `followUpBooking.int.test.ts`                                                                                                        |
| **F2.6** | The patient is messaged with a cancel / rebook link                               | ✅     | `services/messaging/` + `followUpLinkService`. `messaging.test.ts` (18), `followUpBooking.int.test.ts`                                                            |
| **F3.1** | Doctor and status on every appointment                                            | ✅     | Clinician column on `/dashboard/appointments`; `TodayAppointmentsCard`                                                                                            |
| **F3.2** | A clear access message instead of "appointment belongs to another provider"       | ✅     | `consultationService` names the clinician. `consultationPastVisit.int.test.ts` (7)                                                                                |
| **F3.3** | New appointment starts with "Select patient" / "Add new patient"                  | ✅     | `NewAppointmentDialog`. `new-appointment.spec.ts`, `live-fresh-clinic.spec.ts`                                                                                    |
| **F3.4** | Past appointments must not open the consultation room                             | ✅     | `consultationAccess.ts` enforced in **four** places. `consultationAccess.test.ts` (17 backend, 11 frontend), `past-visit-lock.spec.ts` (3)                        |

**Universal standard:**

- Backend: typecheck clean (`src` + `tsconfig.test.json`), lint zero-warnings, **845 unit tests green** (52 files), **449 integration tests green** (34 files, 2 benchmark files skipped).
- Frontend: typecheck clean (after `rm -rf .next/types`, see §5.1), lint zero-warnings, **747 unit/component tests green** (63 files), **118 e2e tests green** (16 skipped: the `live-fresh-clinic` suite needs a live stack).
- No regressions: every pre-existing assertion in a touched test file still passes, except the three recorded in §4.3, each of which asserted behaviour this change deliberately replaces.
- **Still open:** peer review and merge; the owner steps in §10; the manual browser pass in §11.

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

| File                                                | Change                                                                                                                                                                                                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/dashboard/calendar/page.tsx`                   | **New**, replacing `app/dashboard/provider/calendar/`. Day / Week switcher, Today, prev / next, doctor and facility selectors. A doctor gets **no** doctor selector.                                                                                |
| `components/calendar/ScheduleGrid.tsx`              | **New**, extracted and rebuilt. Appointments render in **one absolutely-positioned overlay per day** rather than into the slot cell they start in — which is what fixes both rendering bugs. Blocks are interactive only when `onSelect` is passed. |
| `lib/calendarUtils.ts`                              | `getDayRange`, `getNextDay`, `getPrevDay`, `formatDayLabel`, and `layoutOverlaps` — the lane assignment that puts two same-slot visits side by side.                                                                                                |
| `components/followUp/FollowUpPanel.tsx`             | **New**, modelled on `rxCart/DetectedProductsPanel.tsx`, with the matching exported `followUpApproval(selection)`.                                                                                                                                  |
| `components/calendar/DayPeekCard.tsx`               | **New.** "View calendar" in the scribe right rail, read-only, with a link to the full calendar.                                                                                                                                                     |
| `components/aiScribe/ScribeReviewPanel.tsx`         | Mounts `FollowUpPanel` beside `DetectedProductsPanel`; `approveBlockedReason` takes the follow-up verdict as an **optional** fourth argument, so existing callers and tests are unaffected.                                                         |
| `lib/consultationAccess.ts`                         | **New.** The browser mirror of the backend rule, so the UI never offers a button that can only fail.                                                                                                                                                |
| `app/dashboard/provider/appointments/[id]/page.tsx` | All three consultation links gated; an amber box says why. **The AI Scribe console is deliberately not gated** — see §7.                                                                                                                            |
| `app/(public)/appointments/manage/page.tsx`         | **New.** Resolves the patient's token and lands them on the appointment page they already have, with its existing cancel and reschedule controls. No new self-service surface.                                                                      |
| `components/appointments/NewAppointmentDialog.tsx`  | A two-button group: **"Select patient" / "Add new patient"**, both with `aria-pressed`. Options show the email beside the name. Service, clinician and time appear only once a patient is chosen.                                                   |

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
#   Test Files  63 passed (63)
#        Tests  747 passed (747)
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
| `frontend/scheduleGrid.test.tsx`            | 8     | Positioning, lanes, and that blocks are inert without `onSelect`                                                                                        |
| `frontend/consultationAccess.test.ts`       | 11    | The browser mirror, with the display zone pinned                                                                                                        |
| `frontend/followUpPanel.test.tsx`           | 11    | The tick is required; changing the time withdraws it; removing books nothing                                                                            |
| `frontend/calendar.spec.ts`                 | 4     | The sidebar route, **two same-slot visits both rendering side by side**, a 09:15 visit drawn, the admin filter                                          |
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

### 4.5 A note on this machine's test timings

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
- **Next.js has an open security advisory** on the pinned version. Pre-existing, unrelated to this branch, and worth its own change — `next build` prints it on every first run.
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

---

## 11. Manual test guide

Local stack, seeded `@medoflow.test` accounts, password `test1234`.

### F2 — the calendar

1. Sign in as **`doctor@medoflow.test`**. The sidebar has **Calendar** under Clinical. Open it.
2. You land on **Week**. Switch to **Day**, use **‹** / **›** and **Today**. There is **no doctor selector** — a doctor only sees themselves.
3. Click a visit. The appointment sheet opens, with reschedule and cancel as before.
4. Sign in as **`admin@medoflow.test`** and open Calendar. There **is** a doctor selector, defaulting to **All doctors**, and each block names the clinician. Pick one doctor: the blocks narrow and the request carries `providerId`.
5. Same as **`frontdesk@medoflow.test`**: the calendar is readable.
6. **The collision check.** As admin, book two visits for the same doctor at the same time (the second needs a different patient). Open the calendar: **both** must be drawn, side by side. Before this branch the second disappeared.
7. **The off-boundary check.** Book one at **09:15**. It must be visible. Before this branch it was not drawn at all.
8. Visit `/dashboard/provider/calendar` directly: it should redirect to `/dashboard/calendar`.

### F2 — the follow-up

9. As the doctor, open a **today** appointment → **Enter Consultation Room** → run a **demo scribe session** (the demo transcript agrees "I'll see you again in 4 days").
10. On the review screen, below the detected products, the **Follow-up** panel shows **"Follow-up in 4 days"**, the sentence it came from, and a held time marked **Held for you**.
11. Open the calendar in another tab: **that slot is no longer offered**, because it is held.
12. Back on the review screen, press **Change time**, pick another slot. The time updates and **the confirmation tick clears itself** — a changed time needs a fresh confirmation.
13. Try **Approve & send** without ticking: it is blocked, and says _"Confirm or remove the follow-up before approving"_.
14. Tick **Book this follow-up and tell the patient**, then **Approve & send**.
15. Check: the appointment exists on the calendar at that time, **CONFIRMED**; the panel now reads **"Follow-up booked for …"**; and the slot is no longer offered.
16. With nothing configured, the message goes to the **`log` channel** — the API log shows `[Messaging] no channel configured. Not sent: Your next appointment at …`. **The body is never logged**, only the subject.
17. **Remove instead.** On another session, press **Remove**. The panel says no follow-up will be booked, and the held slot **is offered again**.
18. **"View calendar".** On the review screen's right rail, press **View calendar**: your day opens inline, read-only. Clicking a visit does nothing — deliberately, so you do not lose the draft. **Open full calendar** goes to `/dashboard/calendar`.

### F3 — the four things

19. **F3.1.** `/dashboard/appointments` as the doctor, admin or front desk: there is a **Clinician** column reading `Dr. <lastname>` or **Unassigned**. The dashboard's "Today" card names the clinician too.
20. **F3.3.** **New appointment**: it opens on two clear choices, **Select patient** and **Add new patient**. Service, clinician and time appear **only after** a patient is chosen. In Select patient, options show the email beside the name, so two patients with the same name are distinguishable. **Add new patient** takes a name and a contact and goes straight on.
21. **F3.4.** Open **yesterday's** appointment as the doctor. The hero button reads **Consultation closed** and is inert; there is no "Enter Consultation Room"; an amber box says the visit has passed **and that you can still write the note up by hand**. Confirm the **AI Scribe** console is still reachable — that is deliberate.
22. Open **today's** appointment: the room opens normally.
23. **F3.2.** As **`admin@medoflow.test`**, try to open another doctor's consultation room by URL. The message **names the doctor** — _"This appointment is Dr. X's. Only the clinician on an appointment can open its consultation room."_ — and offers **View visit details** instead of a dead end. It must **not** say "appointment belongs to another provider".

### The patient's link

24. Take the link from the logged message in step 16 and open it signed out: you are sent to sign in, and back again afterwards.
25. Open it as **`patient@medoflow.test`** (the appointment's own patient): you land on that appointment with **Reschedule** and **Cancel appointment**.
26. Open it as a **different** patient: _"This link has expired or belongs to another account."_ — never "wrong person".
