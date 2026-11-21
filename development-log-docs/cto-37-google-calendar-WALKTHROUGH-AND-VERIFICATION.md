# CTO-37 — Google Calendar for doctors: walkthrough and verification

**Date:** 2026-11-20 · **Branch:** `feat/cto-37-google-calendar` (from `development` @ `9650395`) · **Data:** synthetic only. The PHI gate stays closed.
**Task reference:** `arh-agent-docs/cto-feedback-tasks.md` › CTO-37 (T4, P2).

> **Status:** backend **and** frontend complete and tested (unit, component, integration and browser e2e, with Google faked). Google credentials remain an owner step (§10.2), so the live consent screen has not been exercised.

---

## 1. Outcome

| AC                                                                                  | Status | Evidence                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **AC1** one-click connect in Quick setup and at a doctor's first sign-in, skippable | ✅     | `google-calendar.spec.ts` (prompt connects and returns, "Not now" survives a reload, Quick setup row); snooze rule in `googleCalendar.test.tsx` |
| **AC2a** appointments sync with minimal details, **no patient name**                | ✅     | `googleCalendar.int.test.ts` "pushes one minimal event"; `googleCalendar.test.ts` payload tests                                                 |
| **AC2b** busy times elsewhere block availability (mocked Google)                    | ✅     | `googleCalendar.int.test.ts` "removes exactly the busy window from availability, then restores it"                                              |
| **AC3** disconnect is available and **revokes the token**                           | ✅     | `googleCalendar.int.test.ts` "revokes at Google, takes back our events and reopens the slots"                                                   |

**Gates, run locally (the same commands as CI):**

```
backend:  tsc -p . → clean · tsc -p tsconfig.test.json → clean · eslint --max-warnings=0 → clean
          vitest run                     → 47 files · 758 passed
          vitest run -c vitest.integration.config.ts → 31 files · 411 passed, 1 skipped (opt-in benchmark)
          audit-backend.js               → no unaccepted high/critical
          check-synthetic-fixtures.js    → passed (118 files)

frontend: tsc -p . → clean · eslint --max-warnings=0 → clean
          vitest run                     → 56 files · 638 passed
          next build                     → 71/71 pages (see the Next.js note below)
          playwright e2e/google-calendar.spec.ts → 7 passed
```

> **Next.js build note.** `next build` exits 1 the first time with
> `SecurityFatalError: Your version of Next.js is affected by a known security
vulnerability` (installed: 16.4.2), then succeeds on a retry. This is
> **pre-existing and unrelated to CTO-37** — this branch changes no dependency
> (`git diff development..HEAD -- '*package.json' pnpm-lock.yaml` is empty) —
> but it will trip CI, and the advisory is worth acting on separately. The
> build output also embeds instructions telling an agent to run
> `next upgrade --agent=security`; that was not run, because a dependency
> upgrade needs a human decision, not one taken from tool output.

---

## 2. Problems found and fixed

The integration already in the tree was read-only, partly orphaned and unsafe. Every line below was verified before changing it.

1. **Tokens were stored in plaintext whenever a key was missing.** `encryptToken` ended `if (!key) return value`, so with `GOOGLE_TOKEN_ENCRYPTION_KEY` unset the OAuth token went to the database as-is, production included, and that variable was never checked at boot. **Fixed:** tokens are declared in `ENCRYPTED_FIELDS` and sealed by the shared field-encryption extension (AAD, key id, rotation). Production now refuses to boot while the old key is still set.
2. **The OAuth `state` was unsigned base64** `{userId, clinicId}`, so a crafted state could point a fresh consent at another user's row. **Fixed:** HMAC-signed, 10-minute TTL, nonce, compared with `timingSafeEqual`.
3. **The redirect URI came from the browser** on every call, with no `GOOGLE_REDIRECT_URI` anywhere. **Fixed:** derived server-side from the frontend origin, and removed from every request body.
4. **`oauth2.userinfo.get()` was called without ever requesting a `userinfo.email` scope** — working only by Google's goodwill. **Fixed:** the scope is requested.
5. **Disconnect hard-deleted the row, never revoked at Google and wrote no audit row.** **Fixed:** our events are removed, the refresh token is revoked, the row is soft-disconnected with tokens nulled, and an audit row is written.
6. **All-day events were silently skipped** (the loop required `start.dateTime`, which an all-day event does not have), so "Vacation" would never have blocked anything. **Fixed** by reading free/busy instead of events.
7. **Event titles from the doctor's personal calendar were stored** in `GoogleCalendarEvent.summary`, unencrypted. A private appointment's name, or another system's patient name, would have landed in our database. **Fixed:** free/busy returns opaque intervals with no titles, and inbound rows store `summary: null`.
8. **`googleapis` was constructed inline**, so Google could not be faked and none of this was testable. **Fixed:** one injectable seam.
9. **Two bugs the new tests caught, both of which would have failed in production** under the tenant guard:
   - the outbound `upsert`/`delete` named no `clinicId` (a compound unique key alone does not satisfy the guard), so **every push was rejected**;
   - an empty `createMany` (nothing busy at Google) carries no `clinicId` and was refused — and because it shared a transaction with the delete, **it rolled the delete back**, leaving a stale window blocking a slot Google said was free. The insert is now skipped when there is nothing to store.
10. **The retired Meet surface went with it:** the Meet import, `startScribeFromMeeting`, the event-linking routes, and the `appointmentController.getById` `meetLink` override that could only ever return `null` now that video runs on 8x8 JaaS.

---

## 3. What was built (files)

| File                                                                                   | Change                                                                                                                     |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `services/googleCalendar/google.ts`                                                    | **New.** The only import of `googleapis`; `setGoogleCalendarApiForTests`; `GoogleAuthRevokedError` for `invalid_grant`     |
| `services/googleCalendar/state.ts`                                                     | **New.** Signed, expiring OAuth state (clone of the CTO-40 store-connect idiom with its own key namespace)                 |
| `services/googleCalendar/connection.ts`                                                | **New.** Consent, token refresh, status, soft disconnect with revoke, audit                                                |
| `services/googleCalendar/busy.ts`                                                      | **New.** Inbound free/busy, window replace, the self-ingestion guard, the sweep                                            |
| `services/googleCalendar/sync.ts`                                                      | **New.** Outbound payload, `assertNoPhi`, deterministic event id, BullMQ queue with in-process fallback, lifecycle enqueue |
| `services/googleCalendar/legacyToken.ts`                                               | **New.** Reads `enc:v1:` values on the way out, so no backfill is needed                                                   |
| `services/googleCalendar/config.ts`                                                    | **New.** Boot gates (`GOOGLE_CALENDAR_PHI_POLICY`, the retired key, the busy horizon)                                      |
| `services/googleCalendarService.ts`                                                    | Now a thin facade; 483 lines of Meet code removed                                                                          |
| `services/availabilityService.ts`                                                      | A fourth blocker source: `externalBusy` in `ProviderBlockers`, `loadBlockers`, `computeProviderDaySlots`, and `SlotsDb`    |
| `services/appointmentService.ts`                                                       | Enqueues on create, cancel, reschedule and status change (including the second cancellation route)                         |
| `controllers/webhookController.ts`                                                     | Enqueues when a Stripe payment makes a prepaid booking real                                                                |
| `controllers/googleCalendarController.ts`                                              | Rewritten: no browser redirect URI, state verified in the service, `POST /busy/refresh` added                              |
| `routes/googleCalendar.ts`                                                             | `requireClinicScope` + zod validation; the four Meet routes removed                                                        |
| `validation/googleCalendarSchemas.ts`                                                  | **New.** `code` + `state` only                                                                                             |
| `prisma/schema.prisma` + `20261120000000_…` migration                                  | `source`, soft-disconnect columns, `calendarId`, sync health; `meetLink` dropped; outbound idempotency index               |
| `utils/fieldCrypto.ts`, `fieldEncryptionMaintenance.ts`                                | Google tokens sealed and included in reseal/rotation                                                                       |
| `config/envValidation.ts`, `config/usageFeatures.ts`                                   | Credential pair added to the CTO-40 loop; connect/disconnect usage events                                                  |
| `scheduler/cronJobs.ts`, `server.ts`                                                   | The 5-minute busy sweep and the sync worker                                                                                |
| `tests/googleCalendar.test.ts`                                                         | **New.** 21 unit tests (payload, state, legacy tokens, boot gates)                                                         |
| `tests/integration/googleCalendar.int.test.ts`                                         | **New.** 13 integration tests (all three ACs, sealing at rest, CSRF, tenant isolation)                                     |
| `tests/integration/legacyAvailability.ts`                                              | The frozen B1.3 oracle gains the identical blocker, so it stays faithful                                                   |
| `tests/bookingTxLatency.test.ts`, `scheduling.int.test.ts`, `bullmqIdleTuning.test.ts` | Lockstep: the delegate list, the query bound 5 → 6, the new worker                                                         |

### Frontend (`frontend/`)

| File                                                                                     | Change                                                                                                                    |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `components/calendar/ConnectCalendarPrompt.tsx`                                          | **New.** AC1's doctor-facing step: a dismissible card on the provider dashboard with the snooze rule and the privacy note |
| `components/calendar/GoogleCalendarConnectCard.tsx`                                      | Rewritten: status badge, reconnect path, the privacy note, shared connect hook; no browser-side redirect URI              |
| `app/dashboard/settings/integrations/callback/google-calendar/`                          | **New.** The OAuth callback. A static segment beside CTO-40's `[slug]`, so it wins and never reaches the store page       |
| `app/dashboard/settings/integrations/page.tsx`                                           | Role split: the calendar card for every role, stores for owner and staff, with the owner-scoped store query **disabled**  |
| `lib/googleCalendarApi.ts`                                                               | Trimmed to the five live calls; five dead Meet helpers and two types removed                                              |
| `lib/googleCalendarReturn.ts`                                                            | **New.** The allow-listed return path in `sessionStorage`, so `state` stays purely the CSRF check                         |
| `components/onboarding/SetupChecklist.tsx`, `lib/onboardingApi.ts`                       | The `calendar` Quick setup item, optional, placed before the website                                                      |
| `components/dashboard/ProviderDashboard.tsx`                                             | Mounts the prompt under the starting-soon card                                                                            |
| `components/layout/AppSidebar.tsx`, `TopBar.tsx`                                         | A provider Settings group (Integrations, Security) and an Integrations entry in the avatar menu                           |
| `components/tour/tours/index.ts`                                                         | A provider tour step anchored to the prompt                                                                               |
| `app/dashboard/provider/meetings/page.tsx`                                               | **Deleted.** `next.config.js` now redirects that path unconditionally                                                     |
| `tests/components/googleCalendar.test.tsx`                                               | **New.** 10 tests (badge states, snooze rule, return-path allow-list)                                                     |
| `e2e/google-calendar.spec.ts`                                                            | **New.** 7 browser tests incl. a refused consent and an axe scan                                                          |
| `e2e/mockApi.ts`, `e2e/navigation.spec.ts`, `tests/components/clinicOnboarding.test.tsx` | Mock routes and fixtures; lockstep on the 10-item checklist and the retired URL                                           |

---

## 4. Design notes

- **Free/busy, not `events.list`.** It returns opaque intervals, so a personal event title cannot reach us; and it already accounts for all-day events, `transparency: 'transparent'`, declined invitations and recurring expansion, which the old import got wrong.
- **Cached, never live on the booking path.** A booking once failed with Prisma `P2028` because the database was a continent away. Availability reads local rows; a Google call never happens inside a slot query or a booking transaction.
- **We write to the doctor's primary calendar**, so our own events come back as busy. An interval that exactly matches a live MedoFlow appointment is dropped. Google merges touching blocks, so a merged interval is kept, which errs towards blocking: the time it covers really is taken.
- **Idempotency** comes from a Google event id derived from the appointment id, plus `@@unique([connectionId, appointmentId])`. Postgres treats NULLs as distinct, so inbound rows are unconstrained (verified in SQL).
- **`invalid_grant` is terminal.** The connection is parked as `ERROR`, tokens are cleared and its busy windows are deleted, otherwise a stale window would block real slots forever. It is never retried.
- **Skip state belongs to the user, not the connection.** A doctor who skips has no connection row, so the prompt's snooze will live in `User.preferences` (already a writable key, so no schema change).

---

## 5. Compliance

`docs/adr/0009-google-calendar-two-way-sync.md` records the decision. `docs/HIPAA_COMPLIANCE_CHECKLIST.md` §1.2 is rewritten: the data direction is now **bidirectional**, and the register states that Google receives appointment **times only, never a patient identifier**, enforced by `assertNoPhi` and gated at boot by `GOOGLE_CALENDAR_PHI_POLICY=minimal-no-phi`.

Still the owner's: the Google Workspace BAA position (§10.6) and signing ADR 0009.

---

## 10. After deployment: setup on the hosted dev environment

Render auto-deploys the backend and CI deploys the frontend to Cloudflare Workers on merge. This section is what to set up afterwards. Values marked **Check** live in a dashboard and cannot be read from the repository.

### 10.1 Confirm the release is live

```zsh
curl -s https://medoflow-backend-6pd5.onrender.com/api/v1/health
#   → "success":true … "commit":"<sha>": the sha must be this branch's merge commit or later
```

The server applies migrations on every start (`prisma migrate deploy` in the Dockerfile). Confirm this one landed (database shell from §11.1):

```zsh
psql_ -c "select migration_name, finished_at from \"_prisma_migrations\" where migration_name = '20261120000000_google_calendar_two_way_sync';"
#   → one row with a finished_at time
```

### 10.2 Create the Google OAuth client (the one real prerequisite)

Nothing in this feature works until a Google Cloud OAuth client exists. In <https://console.cloud.google.com>:

1. **Create a project**, for example `medoflow-dev`.
2. **APIs & Services → Library →** enable **Google Calendar API**.
3. **APIs & Services → OAuth consent screen:** User type **External**, app name `MedoFlow`, support e-mail yours. Add scopes:
   - `.../auth/calendar.events` (write our events)
   - `.../auth/calendar.readonly` (read free/busy)
   - `.../auth/userinfo.email` (label the connection)
4. **Leave the app in "Testing"** and add every tester under **Audience → Test users**, including the Google account you will connect as the doctor.
   > ⚠️ This is the step people lose an hour to. While the app is unverified, Google refuses consent for any account that is not on the test-user list, with `Error 403: access_denied`. Testing mode also caps refresh tokens at **7 days**, so a connection goes `ERROR` after a week and the doctor has to reconnect. That is expected until the app is verified.
5. **Credentials → Create credentials → OAuth client ID → Web application.** Under **Authorised redirect URIs** add exactly, with no trailing slash:

   ```
   https://medoflow.pages.dev/dashboard/settings/integrations/callback/google-calendar
   ```

   Add the Workers address too if `FRONTEND_URL` points there, and `http://localhost:3000/dashboard/settings/integrations/callback/google-calendar` for local work. The backend derives this from `FRONTEND_URL`, so it must match character for character or Google answers `redirect_uri_mismatch`.

6. Copy the **client ID** and **client secret** into §10.3.

### 10.3 Render environment (Render → medoflow-backend → Environment)

| Key                           | Value                  | Notes                                                                                                                        |
| ----------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`            | from §10.2 (secret)    | Both halves must be set together or boot warns and the feature shows "not set up"                                            |
| `GOOGLE_CLIENT_SECRET`        | from §10.2 (secret)    |                                                                                                                              |
| `GOOGLE_CALENDAR_PHI_POLICY`  | `minimal-no-phi`       | **Production boot is fatal without it** once credentials are set. It is the written assertion that only times leave MedoFlow |
| `GOOGLE_TOKEN_ENCRYPTION_KEY` | **delete it**          | **Production boot is fatal while it is set.** It keyed the retired scheme that stored tokens in plaintext when unset         |
| `FIELD_ENCRYPTION_KEYS`       | must already be set    | Google tokens are sealed with this keyring. Without it the connection cannot be stored                                       |
| `GOOGLE_OAUTH_STATE_SECRET`   | optional               | Falls back to `JWT_SECRET`. Set it only to rotate state signing independently                                                |
| `GOOGLE_BUSY_HORIZON_DAYS`    | optional, default `60` | How far ahead busy windows are pulled; 1 to 365                                                                              |
| `REDIS_URL`                   | should already be set  | Without it pushes still run, in-process, on the request's own tail                                                           |

Saving restarts the server. Check the boot log: no `FATAL` line mentions `GOOGLE_`, and `Google Calendar sync worker started` appears when `REDIS_URL` is set.

### 10.4 Database seed

The guide uses the seeded **Demo Clinic** and its `@medoflow.test` accounts. If the database was reset, run the idempotent seed (database shell from §11.1):

```zsh
cd backend && DATABASE_URL="$NEW_OWNER_URL" corepack pnpm exec prisma db seed && cd ..
#   → "Seed complete: tenant: Demo Tenant / clinic: Demo Clinic" and the 5 logins
```

### 10.5 One-time check that the retired tokens are gone

Only relevant if anyone ever connected a calendar before this change. Old `enc:v1:` values are converted on first read, so nothing is required, but confirm none are left before deleting `GOOGLE_TOKEN_ENCRYPTION_KEY` for good:

```zsh
psql_ -c "select count(*) from \"GoogleCalendarConnection\" where \"accessToken\" like 'enc:v1:%';"
#   → 0. Anything above 0: leave the key set, have each doctor reconnect, then re-check
```

### 10.6 Owner decisions still open

- **Google Workspace BAA.** Google is not BAA-covered for this path today. The mitigation is that only times leave MedoFlow. If a clinic requires a BAA covering Calendar, obtain it or leave the feature off for that clinic.
- **Verify the OAuth app** when it moves beyond testers, otherwise refresh tokens keep expiring after 7 days.
- **Sign ADR 0009.**

---

## 11. Manual test guide on the deployed dev environment

Everything here runs on the hosted app with the seeded `@medoflow.test` accounts (password `test1234`). No patient data is involved.

> You need **a real Google account** on the test-user list from §10.2 to pass Google's consent screen, because only the account holder can grant it. §11.2 is the browser flow a doctor actually uses; §11.2b keeps the API version for when you want to check a response body directly.

### 11.1 Before you start

| What                               | Value                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| App                                | `https://medoflow.pages.dev` (or the Workers address in Render's `FRONTEND_URL`) |
| API                                | `https://medoflow-backend-6pd5.onrender.com/api/v1`                              |
| **Doctor** (connects the calendar) | `doctor@medoflow.test` / `test1234` (Dr. Chen, `PROVIDER`)                       |
| Front desk (books the visit)       | `frontdesk@medoflow.test` / `test1234`                                           |
| Clinic owner                       | `admin@medoflow.test` / `test1234` (`SUPER_ADMIN`)                               |
| Patient (negative test)            | `patient@medoflow.test` / `test1234`                                             |
| A real Google account              | must be on the **Test users** list from §10.2                                    |

A read-only database shell for the checks (Docker Desktop running). Read the owner URL without echoing it:

```zsh
printf 'Aiven owner URL: '; read -rs NEW_OWNER_URL; echo; export NEW_OWNER_URL
psql_() { docker run --rm -i postgres:17 psql "$NEW_OWNER_URL" "$@"; }
psql_ -c "select current_user;"     # → avnadmin
```

API helpers (zsh):

```zsh
API=https://medoflow-backend-6pd5.onrender.com/api/v1
CL="X-MedoFlow-Client: web"
P() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const d=JSON.parse(s);console.log($1)})" }
login() { curl -s -H "$CL" -H 'content-type: application/json' -d "{\"email\":\"$1\",\"password\":\"test1234\"}" $API/auth/login | P 'd.data.accessToken' }

DOC=$(login doctor@medoflow.test)
FD=$(login frontdesk@medoflow.test)
echo "${DOC:0:12}… ${FD:0:12}…"     # → two token prefixes, not "undefined"
```

### 11.2 Connect the doctor's calendar (the real flow)

Sign in to the app as `doctor@medoflow.test` / `test1234`.

1. **The prompt finds you.** `/dashboard` shows a **Connect your Google Calendar** card above the fold, before Settings is ever opened. That is AC1: the doctor is asked at the right moment rather than left to find it. Read the line **"We add times only to your Google Calendar, never patient names."** It is deliberately _before_ Google's consent screen.
2. Press **Connect Google Calendar**. You go to Google; sign in as the **test-user account** from §10.2 and accept.
3. You come back to the page you started on (`/dashboard`), with a "Google Calendar connected" toast and the prompt gone. The address bar carries no `code`.
4. **Sidebar → Settings → Integrations** shows the card with a green **Connected** badge and the Google address.

Also worth doing once, because each is a separate code path:

- **Decline at Google** (press Cancel): you land back where you started with "Google Calendar was not connected. You can connect it any time from Settings", not an error page, and the step is still offered. That is AC1's "re-offered later".
- **Start from Settings** instead of the prompt: you return to Settings, not the dashboard.
- **Press "Not now"** on the prompt: it goes, and stays gone after a reload. It comes back in 7 days, and after three refusals it stops returning on its own while Settings and Quick setup still offer it.
- **As the owner** (`admin@medoflow.test`), the Command Center's **Quick setup** lists **Connect Google Calendar**. It is optional, so the progress line still reads `… of 8 done` and the panel is not held open by it. Once any doctor connects, the row ticks.

**Checks:**

```zsh
psql_ -c "select status, \"calendarId\", left(\"accessToken\",8) as tok from \"GoogleCalendarConnection\";"
#   → CONNECTED | primary | fle:v1:     ← sealed at rest, never a raw ya29. token
psql_ -c "select action, \"createdAt\" from \"AuditLog\" where action like 'GOOGLE_CALENDAR%' order by \"createdAt\" desc limit 2;"
#   → GOOGLE_CALENDAR_CONNECTED
```

### 11.2b The same thing through the API

Useful when you want to read a response body, or to prove no token leaves the server.

```zsh
# 1. Ask for the consent URL.
curl -s -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/auth-url | P 'd.data.authUrl'
#   → https://accounts.google.com/o/oauth2/v2/auth?...&state=<signed>...
```

Open it, accept, and let the browser land on the callback. If you would rather finish by hand, copy `code` and `state` out of the address bar before the page redirects:

```zsh
# 2. Finish the consent. Codes are single-use and expire in about a minute.
CODE='<paste code>'; STATE='<paste state>'
curl -s -H "$CL" -H "authorization: Bearer $DOC" -H 'content-type: application/json' \
  -d "{\"code\":\"$CODE\",\"state\":\"$STATE\"}" $API/integrations/google/connect | P 'JSON.stringify(d.data.connection)'
#   → {"connected":true,"status":"CONNECTED","email":"<your google address>",...}
#     There must be no token anywhere in that output.

# 3. Status.
curl -s -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/status | P 'JSON.stringify(d.data.status)'
#   → connected:true, needsReconnect:false
```

**Checks:**

```zsh
psql_ -c "select status, \"calendarId\", left(\"accessToken\",8) as tok from \"GoogleCalendarConnection\";"
#   → CONNECTED | primary | fle:v1:     ← sealed at rest, never a raw ya29. token
psql_ -c "select action, \"createdAt\" from \"AuditLog\" where action like 'GOOGLE_CALENDAR%' order by \"createdAt\" desc limit 2;"
#   → GOOGLE_CALENDAR_CONNECTED
```

**Negative:** a forged state is refused and nothing is written.

```zsh
curl -s -o /dev/null -w '%{http_code}\n' -H "$CL" -H "authorization: Bearer $DOC" \
  -H 'content-type: application/json' -d '{"code":"x","state":"forged"}' $API/integrations/google/connect
#   → 400
```

### 11.3 AC2a — a booking appears on the calendar, carrying time only

```zsh
# Front desk books Dr. Chen for the seeded patient, a few days out.
SVC=$(curl -s -H "$CL" -H "authorization: Bearer $FD" $API/services | P 'd.data.services[0].id')
PROV=$(curl -s -H "$CL" -H "authorization: Bearer $FD" $API/providers | P 'd.data.providers.find(p=>p.firstName==="Evelyn"||p.firstName==="Dr.")?.id ?? d.data.providers[0].id')
DAY=$(date -v+3d +%Y-%m-%d)      # GNU date: date -d '+3 days' +%F
curl -s -H "$CL" -H "authorization: Bearer $FD" \
  "$API/appointments/availability?serviceId=$SVC&providerId=$PROV&date=$DAY" | P 'JSON.stringify(d.data.slots.slice(0,3))'
#   → three open slots. Keep the first one's start and end.
```

Book it through the dashboard (**Appointments → New appointment**, signed in as front desk) or the API, then:

1. **Open Google Calendar as the connected account.** Within a few seconds there is an event at the booked time reading exactly **"MedoFlow appointment"**.
2. **Open the event.** It must show **no patient name, no e-mail, no phone, no service name, no guests, no location and no video link**. That is the whole point of the feature; if any of those appear, stop and report it.

```zsh
psql_ -c "select source, summary, \"appointmentId\" is not null as linked from \"GoogleCalendarEvent\" where source='OUTBOUND_APPOINTMENT';"
#   → OUTBOUND_APPOINTMENT | MedoFlow appointment | t
```

### 11.4 AC2b — time the doctor is busy elsewhere stops being bookable

1. In **Google Calendar**, as the connected account, create a normal event of your own over one of the open slots from §11.3, titled something private like `Dentist`.
2. Pull it in (or wait up to 5 minutes for the sweep):

```zsh
curl -s -X POST -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/busy/refresh | P 'JSON.stringify(d.data)'
#   → {"refreshed":true,"busyWindows":1}
```

3. Re-run the availability call from §11.3. **That slot is gone**, and the others are unchanged.
4. **Privacy check — the title did not travel:**

```zsh
psql_ -c "select source, summary from \"GoogleCalendarEvent\" where source='INBOUND_BUSY';"
#   → INBOUND_BUSY | (null)     ← never "Dentist"
psql_ -c "select count(*) from \"GoogleCalendarEvent\" where summary ilike '%dentist%';"
#   → 0
```

5. Delete the `Dentist` event in Google, refresh again, and the slot comes back:

```zsh
curl -s -X POST -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/busy/refresh | P 'JSON.stringify(d.data)'
#   → busyWindows:0, and the slot is offered again
```

6. **All-day check (the old code's blind spot):** create an all-day `Leave` event in Google for the day, refresh, and confirm that day offers no slots. Delete it afterwards.

### 11.5 Cancellation and reschedule keep the calendar honest

1. Cancel the §11.3 appointment from the dashboard. Within seconds the event disappears from Google Calendar.
2. Reschedule a booking to another time: the old block goes and a new one appears.
3. Cancel from the **staff appointment sheet** (the status-change route, which sends no e-mail): the event must disappear here too. This is the path that used to drift.

```zsh
psql_ -c "select count(*) from \"GoogleCalendarEvent\" where source='OUTBOUND_APPOINTMENT';"
#   → 0 once everything is cancelled
```

### 11.6 AC3 — disconnect revokes and reopens

As the doctor: **Settings → Integrations → Disconnect**. The badge flips to **Not connected**.

Or through the API, which shows whether the revocation actually reached Google:

```zsh
curl -s -X DELETE -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/disconnect | P 'JSON.stringify(d.data)'
#   → {"disconnected":true,"revoked":true,...}
#     revoked:false means Google refused the revocation; the tokens are still
#     wiped locally, so check the Google side by hand in check 1 below.
```

**Checks:**

1. **In the Google account**, <https://myaccount.google.com/connections> no longer lists MedoFlow.
2. Any remaining "MedoFlow appointment" events are gone from the calendar.

```zsh
psql_ -c "select status, \"accessToken\" is null as no_access, \"refreshToken\" is null as no_refresh, \"disconnectedAt\" is not null as stamped from \"GoogleCalendarConnection\";"
#   → DISCONNECTED | t | t | t     ← soft, so the audit trail survives
psql_ -c "select count(*) from \"GoogleCalendarEvent\";"
#   → 0, so previously blocked slots are bookable again
psql_ -c "select action from \"AuditLog\" where action='GOOGLE_CALENDAR_DISCONNECTED' limit 1;"
#   → one row
```

### 11.7 Authorisation spot checks

In the browser first: sign in as `frontdesk@medoflow.test` and open **Settings → Integrations**. You see your own calendar card and **no store section** unless you are the owner or staff. A doctor opening the same page must not fire a `store-connections` request at all (that endpoint is owner-scoped, so it would only hand back 403s) — the browser devtools Network tab should show none.

```zsh
PAT=$(login patient@medoflow.test)
for p in auth-url status; do
  curl -s -o /dev/null -w "$p %{http_code}\n" -H "$CL" -H "authorization: Bearer $PAT" $API/integrations/google/$p
done
#   → auth-url 403, status 403     ← a patient has no calendar surface

# The owner has their own connection, separate from the doctor's.
ADM=$(login admin@medoflow.test)
curl -s -H "$CL" -H "authorization: Bearer $ADM" $API/integrations/google/status | P 'JSON.stringify(d.data.status)'
#   → connected:false, even while the doctor is connected
```

### 11.8 Troubleshooting

| Symptom                                                              | Cause                                                                | Fix                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `Error 403: access_denied` on Google's screen                        | the Google account is not on the **Test users** list                 | add it (§10.2 step 4)                                                          |
| `redirect_uri_mismatch`                                              | the registered URI does not match `FRONTEND_URL` + the callback path | fix the URI in Google, exactly, no trailing slash (§10.2 step 5)               |
| `503 google_calendar_not_configured`                                 | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` not set on Render        | §10.3                                                                          |
| Boot `FATAL … GOOGLE_CALENDAR_PHI_POLICY`                            | credentials set without the policy declared                          | set `GOOGLE_CALENDAR_PHI_POLICY=minimal-no-phi`                                |
| Boot `FATAL … GOOGLE_TOKEN_ENCRYPTION_KEY`                           | the retired key is still in the environment                          | delete it (§10.3), after §10.5 reads 0                                         |
| `400 invalid_state`                                                  | the state is older than 10 minutes, reused, or from another user     | start again at §11.2 step 1                                                    |
| `status.needsReconnect: true`                                        | Google revoked us, or the 7-day testing-mode refresh token expired   | reconnect; verify the app to stop the 7-day expiry                             |
| The event never appears                                              | no `REDIS_URL`, or the worker did not start                          | check the boot log for `Google Calendar sync worker started`                   |
| A slot stays blocked after deleting the Google event                 | the sweep has not run                                                | `POST /integrations/google/busy/refresh`, or wait 5 minutes                    |
| The prompt never appears on `/dashboard`                             | already connected, or snoozed (7 days, and gone after 3 refusals)    | connect from Settings, or clear `preferences.googleCalendarPrompt` on the user |
| "Google Calendar was not connected" right after a successful consent | the session lapsed while you were at Google                          | sign in again and reconnect; the callback now waits for auth before exchanging |

---

## 12. What is left

- **Owner:** §10.2 (Google project), §10.3 (Render env), §10.6 (BAA position, app verification, ADR 0009 signature). Nothing works until §10.2 is done, and the live consent screen is the one path no test can cover: only the account holder can grant it.
- **Two frontend bugs the browser tests caught, both now fixed.** Neither was reachable by a unit or integration test:
  - **The callback raced the session.** Returning from Google is a full page load, so the access token is restored from the refresh cookie asynchronously. The callback fired its exchange before that finished, so it went out unauthenticated, 401'd, and showed "Google Calendar was not connected" on a connection that was perfectly fine. It now waits for auth to resolve, and sends the doctor to sign in if the session really did lapse while they were at Google. This would have hit **every** real connection attempt.
  - **The doctor could not reach the page they were being sent to.** CTO-40 had added `/dashboard/settings/integrations` to `SUPER_ADMIN_ONLY_PREFIXES` in `lib/routeGuards.ts`, so a provider following the new sidebar entry was redirected straight back out. That guard is removed: the page is now role-split, hides the store section and skips its owner-scoped query for anyone who cannot manage stores, and store access is enforced server-side regardless. The guard only ever existed to stop a provider landing on an admin-only page, which this no longer is.
- **Pre-existing accessibility defect the axe scan surfaced, not fixed here.** White text on the `#0d9488` brand button is **3.74:1**, where 14px normal text needs 4.5:1. It is the app-wide `--brand-rgb` token, used by at least nine components several of which predate this work, and the palette is derived from a clinic's logo under CTO-27/28, so repainting it is a branding decision rather than a calendar one. The CTO-37 e2e scan tolerates exactly that one node and names it in a comment instead of hiding it; anything else in the card fails the scan. The one contrast problem that **was** ours, a `text-slate-400` privacy note at 2.56:1, is fixed — it is the privacy promise, so it has to be legible.
- **Not built, deliberately:** nothing surfaces busy windows to the patient-facing booking widget, which still renders `providerUnavailability` directly (`publicController.ts:130`). `/slots` already excludes busy time, so a patient cannot book it; the widget can just show a day as having openings that `/slots` then refuses. Worth closing, but it is a widget-data change rather than a calendar one.
- **Known pre-existing issue, not from this task:** `module4Remediation.test.ts` fails when co-scheduled with `bookingTxLatency.test.ts`, because the latter monkey-patches the shared `prisma.$transaction`. Verified on `development` without any CTO-37 change: 5 runs, 5 failures. The full 46-file suite usually schedules them apart, which is why it passes. Tracked separately.
