# CTO-37 — Google Calendar for doctors: walkthrough and verification

**Date:** 2026-11-20 · **Branch:** `feat/cto-37-google-calendar` (from `development` @ `9650395`) · **Data:** synthetic only. The PHI gate stays closed.
**Task reference:** `arh-agent-docs/cto-feedback-tasks.md` › CTO-37 (T4, P2).

> **Status:** backend complete and tested (unit + integration, Google faked). The frontend surfaces (Quick setup step, the doctor's first-sign-in prompt, the Settings card) are **not built yet**, so the manual guide in §11 drives the API directly. Google credentials are an owner step (§10.2).

---

## 1. Outcome

| AC                                                                                  | Status | Evidence                                                                                             |
| ----------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------- |
| **AC1** one-click connect in Quick setup and at a doctor's first sign-in, skippable | 🟨     | Backend ready (`GET /onboarding/status` gains `checklist.calendar`); the two UI surfaces are pending |
| **AC2a** appointments sync with minimal details, **no patient name**                | ✅     | `googleCalendar.int.test.ts` "pushes one minimal event"; `googleCalendar.test.ts` payload tests      |
| **AC2b** busy times elsewhere block availability (mocked Google)                    | ✅     | `googleCalendar.int.test.ts` "removes exactly the busy window from availability, then restores it"   |
| **AC3** disconnect is available and **revokes the token**                           | ✅     | `googleCalendar.int.test.ts` "revokes at Google, takes back our events and reopens the slots"        |

**Gates, run locally (the same commands as CI):**

```
backend: tsc -p . → clean · tsc -p tsconfig.test.json → clean · eslint --max-warnings=0 → clean
         vitest run                     → 47 files · 758 passed
         vitest run -c vitest.integration.config.ts → 31 files · 411 passed, 1 skipped (opt-in benchmark)
         audit-backend.js               → no unaccepted high/critical
         check-synthetic-fixtures.js    → passed (118 files)
```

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

> The UI surfaces are not built yet, so the connect step is driven through the API. You still need **a real Google account** (on the test-user list from §10.2) to pass Google's consent screen, because only the account holder can grant it.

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

### 11.2 Connect the doctor's calendar

```zsh
# 1. Ask for the consent URL.
curl -s -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/auth-url | P 'd.data.authUrl'
#   → https://accounts.google.com/o/oauth2/v2/auth?...&state=<signed>...
```

Open that URL in a browser, sign in as the **test-user Google account**, and accept. Google returns to
`…/dashboard/settings/integrations/callback/google-calendar?code=<code>&state=<state>`.
The page does not exist yet, so the browser shows a 404 — **that is expected**. Copy `code` and `state` out of the address bar.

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

```zsh
curl -s -X DELETE -H "$CL" -H "authorization: Bearer $DOC" $API/integrations/google/disconnect | P 'JSON.stringify(d.data)'
#   → {"disconnected":true,"revoked":true,...}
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

| Symptom                                              | Cause                                                                | Fix                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `Error 403: access_denied` on Google's screen        | the Google account is not on the **Test users** list                 | add it (§10.2 step 4)                                            |
| `redirect_uri_mismatch`                              | the registered URI does not match `FRONTEND_URL` + the callback path | fix the URI in Google, exactly, no trailing slash (§10.2 step 5) |
| `503 google_calendar_not_configured`                 | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` not set on Render        | §10.3                                                            |
| Boot `FATAL … GOOGLE_CALENDAR_PHI_POLICY`            | credentials set without the policy declared                          | set `GOOGLE_CALENDAR_PHI_POLICY=minimal-no-phi`                  |
| Boot `FATAL … GOOGLE_TOKEN_ENCRYPTION_KEY`           | the retired key is still in the environment                          | delete it (§10.3), after §10.5 reads 0                           |
| `400 invalid_state`                                  | the state is older than 10 minutes, reused, or from another user     | start again at §11.2 step 1                                      |
| `status.needsReconnect: true`                        | Google revoked us, or the 7-day testing-mode refresh token expired   | reconnect; verify the app to stop the 7-day expiry               |
| The event never appears                              | no `REDIS_URL`, or the worker did not start                          | check the boot log for `Google Calendar sync worker started`     |
| A slot stays blocked after deleting the Google event | the sweep has not run                                                | `POST /integrations/google/busy/refresh`, or wait 5 minutes      |

---

## 12. What is left

- **Frontend (AC1 and the Settings surface):** the Quick setup step, the doctor's first-sign-in prompt with snooze, the Settings card with badges, the OAuth callback page, and the provider nav entries. Once they land, §11.2's curl dance becomes "Settings → Integrations → Connect Google Calendar", and §11 gains the browser steps.
- **Owner:** §10.2 (Google project), §10.3 (Render env), §10.6 (BAA position, app verification, ADR 0009 signature).
- **Known pre-existing issue, not from this task:** `module4Remediation.test.ts` fails when co-scheduled with `bookingTxLatency.test.ts`, because the latter monkey-patches the shared `prisma.$transaction`. Verified on `development` without any CTO-37 change: 5 runs, 5 failures. The full 46-file suite usually schedules them apart, which is why it passes. Tracked separately.
