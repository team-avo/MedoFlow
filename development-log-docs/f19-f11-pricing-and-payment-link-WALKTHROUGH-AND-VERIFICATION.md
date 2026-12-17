# F19 + F11 · A follow-up price, and a payment link with the follow-up — walkthrough and verification

**Date:** 2026-12-17 · **Branch:** `feat/c4-followup-pricing-and-payment-link` (from `development` at `d292210`, merged up to `ee8a53b` after PR #39) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** Khush's 2026-12-16 review, [medoflow-feature-list-2026-12-16.md](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-16.md) §F19 and §F11. Both belong to Component 4, billing and payments.

- **F19** (priority 5, from feedback I9): "give them the option of choosing if the follow-up consultation's pricing will be lower than the main consultation pricing ... by default it will be the same."
- **F11** (priority 9, from feedback H14): when a follow-up is booked from the consultation the patient's message carries a payment link, with clinic settings for whether payment is taken before the visit and when the link goes out. His constraint, verbatim: "even if they don't pay, they can come to the clinic and they can be reminded by either the doctor or the receptionist."

**The owner's own framing, taken as the brief:**

- F19: "This has been already made when a provider or owner sets up in Discipline / Service / Packages. But the user experience and interface is not very intuitive so fix this and make it more accessible for the provider to edit or view this information on the go."
- F11: "When confirming a followup, a payment link is generated that expires until the 12hrs after the appointment time. After the payment link is generated, Doctor can send notification to user (on user's portal) through a button 'remind patient' only visible on appointment page if payment has not been done."

**Decisions taken with the owner before building:**

| Question                      | Decision                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| F19 scope                     | Interface work **plus** a new follow-up price on `Service`                                            |
| How a follow-up is recognised | On the booking path, as one isolated check. `Appointment.visitType` (F18) is not on `development` yet |
| Who may edit a price          | A provider may edit **their own** rates. The clinic's prices stay owner-only                          |
| F19 breadth                   | Services, provider overrides and Packages. Memberships and product prices unchanged                   |
| F11 settings                  | Full H14: the clinic settings **and** the manual button                                               |
| Link expiry                   | 12 hours after the appointment start time                                                             |
| Delivery                      | The patient's portal **and** e-mail or SMS where configured                                           |
| Patient portal surface        | A notifications list under `/account`, with a nav entry. No bell in the public nav                    |
| Price precedence              | The doctor's own follow-up rate wins over the clinic's                                                |

---

## 1. Outcome

### 1.1 Against F19's "Done when"

> a clinic sets a lower follow-up price, a follow-up booking charges that, a first visit charges the full price, and a clinic that sets nothing sees no change.

| Criterion                                 | Where it is met                                                          | Proof                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| A clinic sets a lower follow-up price     | `Service.followUpPrice`, set on the owner's Services screen              | `followUpPricing.int.test.ts`                                                       |
| A follow-up booking charges it            | `resolveVisitPrice` at the one price site in `appointmentService`        | `followUpPricing.test.ts` (15 cases), `followUpPricing.int.test.ts`                 |
| A first visit charges the full price      | The follow-up branch is only entered when the booking path says so       | `followUpPricing.test.ts`, "a follow-up price set but the visit is not a follow-up" |
| A clinic that sets nothing sees no change | Both columns are nullable; null falls through to today's rule, unchanged | `followUpPricing.test.ts`, "no follow-up price anywhere"                            |

Plus the owner's framing: a doctor now reads and changes their own rates at **My services and prices** in their own sidebar, without going through the owner.

### 1.2 Against F11's "Done when"

> a clinic set to pay-before sees the link in the message, a clinic set to pay-after does not, and an unpaid follow-up still lets the patient be seen.

| Criterion                                          | Where it is met                                                                            | Proof                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Pay-before: the link is in the message             | `tellPatient` mints a PAY link and passes it to `followUpBooked`                           | `messaging.test.ts`, `paymentLink.int.test.ts`                                    |
| Pay-after: no link                                 | `collectPaymentBeforeVisit` defaults to false; the sweep and the button both refuse        | `paymentLink.int.test.ts`, "leaves a clinic that takes payment at the desk alone" |
| An unpaid follow-up still lets the patient be seen | The visit stays CONFIRMED with no hold, so `releaseExpiredPendingPayments` cannot reach it | `paymentLink.int.test.ts`, the test titled **REGRESSION**                         |
| The doctor can remind                              | `POST /appointments/:id/remind` and the button in the billing block                        | `remindToPayButton.test.tsx`, `paymentLink.int.test.ts`                           |
| The link dies 12 hours after the visit             | `payLinkExpiry(startTime)`                                                                 | `paymentLinkDue.test.ts`, `paymentLink.int.test.ts`                               |

---

## 2. Problems found before and while building

Six, in the order they were found. Three were found by reading the code before writing any, three by the tests.

1. **A follow-up could not be paid for online at all.** `bookProposal` passes `collectAtDesk: true`, which makes the appointment CONFIRMED with `PaymentRequirementType.NONE`, no hold and no `paymentDueAt`. `ensurePaymentIntent` hard-rejected anything that was not `PENDING_PAYMENT`. So the feature's whole premise, a link on a confirmed follow-up, was refused by the money path. Fixed by widening the guard through one pure predicate rather than by changing how the appointment is created. See §6.1.

2. **A part-paid visit was a real double-charge path.** `recordInvoiceManualPayment` sets `Appointment.paymentStatus` to PAID only when the invoice is fully settled, and to PENDING otherwise. A patient who part-paid at the desk therefore still read as unpaid, and the pay link would have charged the **full** `priceAtBooking` on top. Closed by the `invoice_partially_paid` branch, computed from the existing `computeInvoiceFinancials`. This was fixed in the same PR deliberately: it is the one way this feature could take money twice.

3. **The price audit could not be trusted.** `serviceService.updateService` compared `String(service.defaultPrice) !== String(data.defaultPrice)`, so a body sending `100.00` against a stored `Decimal(100)` compared `'100'` with `'100.00'` and wrote an audit row for a price change that never happened. Fixed numerically in `utils/money.ts`, for `defaultPrice` as well as the new field, and pinned by a test. A price audit nobody can trust is worse than none, and F19 is the change that makes people read it.

4. **Package writes went to Prisma whole.** `PUT /packages/:id` had no zod, and `updatePackage` did `prisma.package.update({ data: input })` with the raw body. A body carrying `clinicId` would have tried to reparent the package to another tenant and the application layer would have sent it. **Postgres refuses it** (`Package` carries `WITH CHECK (medoflow_rls_clinic_allowed("clinicId"))`), so this was never a live cross-tenant hole, but RLS was the only thing stopping it. Now validated with `.strict()`, whitelisted field by field, clinic-scoped in all four `where` clauses, and audited.

5. **`updateProviderService` had replace semantics.** `priceOverride ?? null` meant a save naming only the follow-up price would wipe the standard one. Found while adding the second price field. Both are now patch semantics: a key left out is left alone.

6. **A 500 on Remind patient, found by the integration suite.** `sendPaymentLink`'s notification upsert named only the unique key, so the tenant guard read a `where` with no `clinicId` and refused it. The cron never hit this because it runs inside `withTenantBypass`; a doctor pressing the button in a request context got a 500. Fixed in `bb08038`, with `clinicId` in the `where`, the same shape `ensureStripeCustomer` uses. This is the clearest argument for the integration tier: no unit test with Prisma mocked could have seen it.

7. **A unit test was reaching a real database, and my own `.env` hid it.** `isInvoicePartiallyPaid` added a `prisma.invoice.findFirst` inside `ensurePaymentIntent`, and two tests in `criticalRemediation.test.ts` stub Prisma by monkey-patching only the methods they expect to be called. The new lookup was unstubbed, so with a `DATABASE_URL` present it silently connected and answered; CI has none, and failed with `Environment variable not found: DATABASE_URL`. Both tests now stub `invoice.findFirst`. Worth knowing about that file's style: an unstubbed Prisma call there does not fail loudly, it reaches for a connection, so the unit suite is only honest when it is run with no `.env` at all (§5).

Also corrected, two things the plan had assumed wrongly:

- **`confirmPayment` does not raise an invoice.** It links one that already exists. For a follow-up there is none, so the invoice comes from the Stripe webhook. There is now a test for that path, and §9 records what it means on a machine with no webhook.
- **The expired-booking sweep is global** over a database that outlives a test run, so the regression test drains it before asserting zero.

---

## 3. What changed, by layer

Nine commits, oldest first, plus the docs commit and the merge of PR #39 (§6.5).

| SHA       | Commit                                                                                   |
| --------- | ---------------------------------------------------------------------------------------- |
| `8cd78f9` | feat(pricing): columns for a follow-up price and a payment link (F19, F11)               |
| `a478bee` | feat(pricing): charge the follow-up price when a follow-up is booked (F19)               |
| `6167b3a` | test(pricing): prove the follow-up price, and who may change it (F19)                    |
| `3c121dd` | feat(pricing): show and edit follow-up prices where they are set (F19)                   |
| `3d82fb8` | feat(payments): let a confirmed visit be paid for online (F11)                           |
| `5942b6e` | feat(payments): send a payment link with a booked follow-up (F11)                        |
| `cdc87f1` | feat(payments): a payment link the patient can act on, and a nudge from the doctor (F11) |
| `bb08038` | test(payments): pin the payment link end to end, and fix the 500 it found (F11)          |
| `8b97dc4` | test(e2e): the doctor's own prices, and the owner's payment settings (F19, F11)          |
| `98e42f3` | docs(dev-log): walkthrough and verification for F19 and F11                              |

68 files, 5517 insertions, 319 deletions, before the merge.

### 3.1 Data (`8cd78f9`)

Two migrations, stamped `20261217...` so they apply after the scheduling branch's `20261216000000_visit_type_and_follow_up_link` whichever lands first.

| Migration                                                 | What it adds                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261217000000_follow_up_pricing`                        | `Service.followUpPrice Decimal?`, `ProviderService.followUpPriceOverride Decimal?`                                                                                                                                                                                     |
| `20261217010000_payment_link_and_clinic_payment_settings` | `Clinic.collectPaymentBeforeVisit Boolean @default(false)`, `Clinic.paymentLinkLeadHours Int?`, `AppointmentLinkToken.kind` with `enum AppointmentLinkKind { MANAGE PAY }`, and the `AppointmentLinkToken → Appointment` relation and FK (orphan tokens deleted first) |

Every new price column is **nullable, not defaulted**. A default would make "this clinic has not decided" indistinguishable from "this clinic chose the same price", and the fallback chain needs that distinction.

### 3.2 Backend, F19

| File                                  | What it does                                                                                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/pricing.ts` (new)           | `resolveVisitPrice`, the whole of F19's rule in one pure function                                                                                                          |
| `utils/money.ts` (new)                | `priceChanged` / `priceAuditValue`, numeric comparison with null as its own value                                                                                          |
| `services/appointmentService.ts`      | The one price site calls `resolveVisitPrice`. `followUp` arrives on the booking **context**, never on `CreateAppointmentData`, so a patient booking online cannot claim it |
| `services/followUpProposalService.ts` | `followUp: true` beside the existing `collectAtDesk: true`                                                                                                                 |
| `validation/module1Schemas.ts`        | `MAX_PRICE`, `priceAmount`, `clearablePrice`                                                                                                                               |
| `validation/packageSchemas.ts` (new)  | `.strict()` create / update / id schemas                                                                                                                                   |
| `services/serviceService.ts`          | Writes `followUpPrice`, and fixes the string price comparison                                                                                                              |
| `services/packageService.ts`          | Clinic-scoped `where`, per-field spread guards, four audit actions                                                                                                         |
| `services/providerService.ts`         | Patch semantics and per-field price audits                                                                                                                                 |
| `routes/providers.ts`                 | `GET` and `PUT /providers/me/services[/:serviceId]`, `PROVIDER` and `SUPER_ADMIN`                                                                                          |

**The precedence rule**, and the one judgement call in it:

| `followUpPriceOverride` | `priceOverride` | `service.followUpPrice` | follow-up? | charged |
| ----------------------- | --------------- | ----------------------- | ---------- | ------- |
| 50                      | 200             | 60                      | yes        | **50**  |
| null                    | 200             | 60                      | yes        | **60**  |
| null                    | 200             | null                    | yes        | 200     |
| null                    | 200             | 60                      | no         | 200     |
| null                    | null            | 60                      | yes        | **60**  |
| 0                       | 200             | 60                      | yes        | **0**   |

Row 2 is the contested one: a doctor with a £200 personal rate, at a clinic that sets a £60 follow-up price, charges £60. The alternative is that the personal override wins and the clinic's follow-up price is ignored for exactly the doctors who have custom rates, which makes the feature look broken to the clinic that just used it. A doctor who wants their own follow-up rate sets `followUpPriceOverride`, which is what row 1 exists for.

`!= null` throughout, never truthiness: a `Decimal(0)` is a real decision ("this clinician does this one free") and must not fall through.

**Why `/providers/me` and not a relaxed admin route:** `PUT /providers/:id/services/:serviceId` carries a provider id in the URL, so "their own" would rest on an ownership check a later edit could drop, and `authorize()` short-circuits for `SUPER_ADMIN` and `PLATFORM_ADMIN`, so such a check would have to re-admit them itself. With `/me` there is nothing to tamper with. There is deliberately **no** `POST /me/services` and **no** `DELETE`: which services a clinician offers is the clinic's call.

### 3.3 Backend, F11

| File                                   | What it does                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `services/schedulingCore.ts`           | `canTakePaymentNow`, pure, table-tested before it was wired to the money path                      |
| `services/paymentService.ts`           | Both `ensurePaymentIntent` and `confirmPayment` call it; `isInvoicePartiallyPaid` exported         |
| `services/followUpLinkService.ts`      | `kind` on the token, `payLinkExpiry` (start + 12h), and a token whose kind does not match is a 404 |
| `services/paymentLinkService.ts` (new) | `sendPaymentLink`, `sendDuePaymentLinks`, `remindPatientToPay`, `isPaymentLinkDue`                 |
| `services/messaging/templates.ts`      | An optional `payLink` on `followUpBooked`, plus `paymentDue` and the notification title            |
| `scheduler/cronJobs.ts`                | `cron:payment-link`, a minute interval under `withTenantBypass`                                    |
| `middleware/rateLimit.ts`              | `paymentReminderRateLimit`, keyed on the staff member **and** the appointment, 3 per 10 minutes    |
| `routes/appointments.ts`               | `POST /:id/remind`, for `PROVIDER`, `FRONT_DESK` and `SUPER_ADMIN`                                 |
| `routes/notifications.ts`              | `requireClinic` dropped; `clinicScope()` carries the scope at the query layer                      |
| `services/clinicService.ts`            | The two settings through all seven layers, including the `auditFields` list                        |

**At booking, one message, not two.** `followUpBooked` gained an _optional_ `payLink` and appends a single sentence when it is present, so a pay-before clinic's patient gets one message carrying both the time and the link. With no `payLink` the body is byte-identical to before, which is why the existing exact-body privacy test passes unmodified.

**The amount appears nowhere** in the SMS, the e-mail or the stored notification title. A price is not PHI in itself, but a clinic with a published price list makes a figure on a lock screen a usable proxy for which service was booked. The amount is shown only on the pay page, behind sign-in. This is asserted, not merely intended: the privacy test now scans every template for a currency amount.

**Why patient notifications stopped requiring a clinic.** A patient's clinic is not a column on their user row, it is their memberships. `requireClinic` would have 403'd them. Dropping it and letting `clinicScope()` carry the scope gives staff `{ clinicId: '<their clinic>' }`, byte-identical to before; a patient `{ clinicId: { in: [...] } }` from the memberships `protect` already resolves; and a patient with no clinic at all `{ clinicId: { in: [] } }`, which matches nothing and fails closed without throwing.

### 3.4 Frontend

| File                                                        | What it does                                                                                                                                                                                        |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/common/PriceControl.tsx` (new)                  | One inline price editor, copied from `StockControl` prop for prop. String-held value, regex plus range mirroring the server's zod, `aria-invalid`, disabled Save, invalidate rather than optimistic |
| `app/dashboard/provider/services/page.tsx` (new)            | The doctor's own prices, four columns: clinic price, clinic follow-up, my price, my follow-up                                                                                                       |
| `components/layout/AppSidebar.tsx`                          | "My services and prices" in the provider's Settings section                                                                                                                                         |
| `app/dashboard/services/page.tsx`                           | The follow-up price field and column, the owner's Payments card, and the ungated row actions fixed                                                                                                  |
| `components/dashboard/PaymentsSettingsCard.tsx` (new)       | The two clinic settings, beside the prices they govern                                                                                                                                              |
| `app/dashboard/packages/page.tsx`                           | Three "managed by your account administrator" dead ends replaced with a working add, edit and withdraw                                                                                              |
| `components/booking/AppointmentPayment.tsx`                 | A `variant` of `'due'`: no countdown, no Cancel payment, and "Pay any time before ... Your appointment is confirmed either way"                                                                     |
| `app/(public)/appointments/pay/page.tsx` (new)              | Opens a PAY token and redirects into the portal                                                                                                                                                     |
| `app/(public)/account/appointments/[id]/pay/page.tsx` (new) | The pay page, inside the portal shell and its existing gate                                                                                                                                         |
| `app/(public)/account/notifications/page.tsx` (new)         | The patient's notification list, with a nav entry                                                                                                                                                   |
| `app/(public)/account/appointments/[id]/page.tsx`           | The payment row reads the real status, and an unpaid visit has a Pay now button                                                                                                                     |
| `components/appointments/RemindToPayButton.tsx` (new)       | In the billing block, with the copy-link fallback                                                                                                                                                   |

**The single most likely bug in this work, said out loud because it is easy to write by accident:** a `collectAtDesk` follow-up has `paymentStatus: 'NONE'`, not `'PENDING'`. Every unpaid check here is `!== 'PAID'`, never `=== 'PENDING'`. `canRemindToPay` is tested against all five payment statuses for exactly this reason.

Two things the patient's page was getting wrong and no longer does: its payment row read **"Paid"** for every visit whatever had happened, and an unpaid visit had nowhere to pay from, so a reminder in the portal would have led nowhere.

The button sits in the **billing block at the foot of the main column**, not in the hero. It belongs with the money, it keeps the hero's two clinical actions intact, and it avoids the area the scheduling branch is editing.

---

## 4. Verification

All re-run from the worktree after the PR #39 merge. Backend integration ran against a local Postgres (`mf_f19f11` on port 55432) built from migrations only, with the app connected as the non-owner `medoflow_app` role so the tenant guard and RLS are both live.

```
# ── Backend ──────────────────────────────────────────────────────────
pnpm run typecheck                                      clean
pnpm run lint                                           clean (--max-warnings=0)
pnpm run test:coverage
#   Test Files  58 passed (58)
#        Tests  954 passed (954)      (962 before the merge: PR #39 retired the
#                                      editable terms blocks and their tests)
#    All files  33.97% lines   (ratchet: 17)
pnpm run test:integration:coverage
#   Test Files  43 passed | 2 skipped (45)
#        Tests  622 passed | 2 skipped (624)    (both branches' suites)
#   Statements : 70.07% ( 32292/46083 )     (ratchet: 33)
#   Branches   : 71.21% ( 5000/7021 )       (ratchet: 59)
#   Functions  : 72.38% ( 1190/1644 )       (ratchet: 31)
#   Lines      : 70.07% ( 32292/46083 )     (ratchet: 33)
node scripts/check-synthetic-fixtures.js
#   ✓ synthetic-fixture check passed (144 files scanned)
node scripts/audit-backend.js
#   ✓ no unaccepted high/critical advisories in backend production dependencies
pnpm exec prisma migrate deploy      # onto an empty database, as CI does
#   44 migrations found in prisma/migrations
#   All migrations have been successfully applied.

# ── Frontend ─────────────────────────────────────────────────────────
pnpm run typecheck                                      clean
pnpm run lint                                           clean (--max-warnings=0)
pnpm run test:coverage
#   Test Files  91 passed (91)
#        Tests  992 passed (992)
#   Statements : 63.58% ( 5973/9394 )
#   Branches   : 85% ( 1712/2014 )
#   Functions  : 56.95% ( 352/618 )
#   Lines      : 63.58% ( 5973/9394 )       (ratchet: 19)
pnpm run build
#   ✓ Compiled successfully in 33.9s

# ── Repo-wide ────────────────────────────────────────────────────────
pnpm check:em-dash
#   No em dashes in 1025 files.
pnpm format:check
#   73 pre-existing files fail. None of them is a file this branch changed
#   (checked by intersecting the warn list with git diff --name-only).
#   The frontend lib/* files use semicolons against the repo's semi: false.
#   Not reformatted here: it would bury this change under 73 unrelated files.
```

### 4.1 Browser end-to-end

CI has not run Playwright since `300837d`, so these were run locally.

```
npx playwright test follow-up-pricing-and-payment-link.spec.ts navigation.spec.ts
#   10 passed (11.4s)

npx playwright test                 # the whole suite, twice
#   run 1:  118 passed, 22 skipped, 1 failed   (google-calendar)
#   run 2:  117 passed, 22 skipped, 2 failed   (cancel-reschedule, clinic-onboarding)
```

The three failures are **different specs on each run**, all pass in isolation, and none of them touches this branch's code. They are parallel-load flake at `workers: '50%'`:

```
npx playwright test google-calendar.spec.ts                      7 passed
npx playwright test cancel-reschedule.spec.ts clinic-onboarding.spec.ts   9 passed
```

### 4.2 Tests added

| Tier                | File                                         | Count         |
| ------------------- | -------------------------------------------- | ------------- |
| Backend unit        | `followUpPricing.test.ts`                    | 15            |
| Backend unit        | `paymentReadiness.test.ts`                   | 15            |
| Backend unit        | `paymentLinkDue.test.ts`                     | 5             |
| Backend unit        | `messaging.test.ts`                          | +5 (23 total) |
| Backend integration | `followUpPricing.int.test.ts`                | 18            |
| Backend integration | `paymentLink.int.test.ts`                    | 26            |
| Frontend component  | `priceControl.test.tsx`                      | 7             |
| Frontend component  | `remindToPayButton.test.tsx`                 | 3             |
| Frontend component  | `paymentsSettingsCard.test.tsx`              | 5             |
| Frontend unit       | `providerPricingApi.test.ts`                 | 3             |
| Frontend unit       | `paymentReminderApi.test.ts`                 | 9             |
| E2E                 | `follow-up-pricing-and-payment-link.spec.ts` | 6             |

**The two worth reading before merge:**

- `paymentLink.int.test.ts`, the test titled **REGRESSION: never touches a confirmed follow-up, paid for or not**. It is what stops someone folding the follow-up back into `PENDING_PAYMENT` later, which would cancel the visit the feature exists to protect.
- `followUpPricing.int.test.ts`, the authz negatives: a `PROVIDER` is refused `PUT /services/:id`, a provider setting their own override cannot reach another provider's row, and a `FRONT_DESK` is refused both. None of these existed before this branch.

---

## 5. How to run this locally

```bash
git fetch origin
git worktree add ../MedoFlow-f19-f11 feat/c4-followup-pricing-and-payment-link
cd ../MedoFlow-f19-f11 && pnpm install
cd backend && pnpm exec prisma generate
# env files are gitignored: copy backend/.env and frontend/.env.local across

# integration database, from migrations only (never a blanket GRANT: AuditLog
# and ClinicAgreement are append-only by migration)
createdb -h localhost -p 55432 -U postgres mf_f19f11
DATABASE_URL=postgresql://postgres:postgres@localhost:55432/mf_f19f11 pnpm exec prisma migrate deploy

INTEGRATION_DATABASE_URL=postgresql://medoflow_app:app_local_pw@localhost:55432/mf_f19f11 \
INTEGRATION_ADMIN_DATABASE_URL=postgresql://postgres:postgres@localhost:55432/mf_f19f11 \
FRONTEND_URL=http://localhost:3000 pnpm run test:integration
```

**One trap worth knowing, and it cost a red CI run here.** A local `backend/.env` is read through dotenv by the test runner, and it changes the unit suite in two ways:

- three of its values change what the suites assert (`BILLING_MODE`, `CLINIC_REVIEW_MODE`, `ONBOARDING_CONFIRM_NAME`): with a demo-shaped `.env`, 8 integration tests and 1 unit test fail in files this branch never touches;
- `DATABASE_URL` lets an **unstubbed Prisma call in a unit test silently connect to a real database** instead of failing. That is how problem 7 in §2 passed locally and failed in CI.

So the honest way to reproduce CI's unit run is with no `.env` present at all, not merely with the right values:

```bash
mv .env .env.off
BILLING_MODE=trial CLINIC_REVIEW_MODE=manual ONBOARDING_CONFIRM_NAME=on pnpm run test
mv .env.off .env
#   Test Files  58 passed (58)
#        Tests  954 passed (954)
```

---

## 6. Design notes

### 6.1 Why the follow-up stays CONFIRMED

The obvious shape is to put a pay-before follow-up into `PENDING_PAYMENT`, which works with today's payment code untouched. It was rejected because `releaseExpiredPendingPayments` would then cancel the visit when the hold lapsed, which is precisely the outcome Khush ruled out.

Instead the appointment is created exactly as before (`collectAtDesk: true`, so CONFIRMED, no requirement, no hold), the new setting decides only whether a link is sent and when, and payment becomes an obligation hanging off a confirmed visit. The sweep selects strictly `status: 'PENDING_PAYMENT'` with an expired `bookingHoldExpiresAt`; a CONFIRMED follow-up matches neither clause, so "even if they don't pay, they can come to the clinic" is true **by construction**, not by convention.

### 6.2 Why one pure predicate

`canTakePaymentNow` lives in `schedulingCore.ts` beside `resolveAppointmentLifecycle`, takes a plain object and a clock, and returns a reason code. It was written and table-tested before it was wired into `ensurePaymentIntent` or `confirmPayment`. Widening a money guard is the kind of change where "it looked right" is not good enough, and a pure function is the only version of it that can be read in full in one screen.

The same predicate answers the UI: `remindPatientToPay` refuses from it, so the button can never be offered where it would only fail, and the client-side `canRemindToPay` mirrors its cheap half.

### 6.3 Why the settings sit on the Services screen

The house pattern puts a setting next to what it governs. `requireOnboardingForm` lives on the Forms page, not in `/dashboard/settings`, which is a 32-line MFA page. Pricing and "when we take the money" are read together, so they are shown together.

### 6.4 Two levels of idempotency on the cron

The cheap pre-filter is `linkTokens: { none: { kind: 'PAY' } }`, the exact analogue of `preVisitIntakeService`'s `formRequests: { none: { kind: 'INTAKE' } }`. The race-proof gate is the existing `Notification` unique key on `(userId, kind, appointmentId)`, written with `createMany({ skipDuplicates: true })` **before** the message goes out: a count of 0 means another tick, or another API instance, got there first. No new flag column.

### 6.5 The merge with the scheduling branch, and the F18 switch

Component 1 scheduling landed on `development` as **PR #39** (`ee8a53b`) while this branch was finishing, and was merged up on 2026-12-17. 115 files on their side, 12 overlapping with this branch, **4 textual conflicts**, every one additive on both sides: `Clinic` gained `timezone` beside the two payment settings, `clinicService` and `clinicUpdateSchema` the same, and `bookProposal`'s context object gained `followUpForId` beside the follow-up flag. The other 8 overlapping files auto-merged.

Merged rather than rebased, following the repo's own precedent (`2c67a8d`, `development` merged into `feat/f1-patient-forms`): one resolution pass instead of up to ten, and PRs are squashed into `development` anyway, so the branch's own shape never reaches it.

The mitigations held. Migrations stamped `20261217...`, renamed on merge to `...020000` and `...030000` so they sort after their same-day `20261217000000_drop_form_terms_blocks` rather than tying with it; the button in the billing foot, away from the hero they were rewriting; `providerPricingApi.ts` as a new file rather than an edit to `availabilityApi.ts`, which they rewrote wholesale; the new types in `patientApi.ts` rather than `types.ts`.

**The F18 switch is taken.** `Appointment.visitType` now exists, so the one-line change the plan promised is made:

```ts
const isFollowUp = data.visitType === 'FOLLOW_UP' // was: context?.followUp === true
```

and the `followUp` context option is gone. So is F19's own `getMyProviderId` / `resolveMyProviderId` pair: F16 landed `requireMyProviderId` with identical scoping and the identical 404, so that merge was the delete it was written to be rather than a rename.

**One thing the switch changes about the threat model, and the test that now covers it.** `followUp` lived on the context precisely because `CreateAppointmentData` is filled from request bodies. `visitType` _is_ in the request body, so the price now depends on the controller's guard, `...(staffBooking && visitType ? { visitType } : {})`. That guard was already there, written with the same reasoning, and their `visitTypeAndFollowUp.int.test.ts` asserts the label it produces. What nothing asserted was the money, so `followUpPricing.int.test.ts` gained **"refuses a patient who labels their own first visit a follow-up"**: a patient self-booking with `visitType: 'FOLLOW_UP'` is charged 100, not 60. The guard and the price can now only be broken together.

---

## 7. Privacy and HIPAA

| Rule                                         | How it is kept                                                                                                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No PHI in a patient message                  | The new `paymentDue` template and the `payLink` sentence carry the clinic name, the time and the link, nothing else. Asserted over the serialized body, as F2 established |
| No amount in a message or notification title | Asserted, not intended: the privacy test now scans every template for a currency amount. The amount appears only on the pay page, behind sign-in                          |
| No link in the audit trail                   | `PAYMENT_LINK_SENT` records `{ channel, sent, trigger }` and ids. The token is a bearer credential until the patient signs in, and `AuditLog` is append-only              |
| Tokens are not readable at rest              | SHA-256 only, as `followUpLinkService` already did. Every failure to open collapses to one generic 404                                                                    |
| A token cannot be repurposed                 | A `kind` mismatch is a 404, so a cancel link cannot be replayed as a pay link                                                                                             |
| Only the owning patient may open a link      | Unchanged from F2, and pinned by a new test using a second clinic's patient                                                                                               |
| Tenant scope                                 | `Notification` is clinic-scoped, the Prisma guard and RLS both apply, and a patient with no clinic fails closed to an empty list                                          |
| Cron logs ids only                           | Per-row try/catch logging the appointment id and nothing else                                                                                                             |
| Synthetic data only                          | `check-synthetic-fixtures.js` passes over 140 files                                                                                                                       |

---

## 8. What you must do manually

1. **Nothing is configured for messaging.** Twilio and SMTP are unset on Render, so `notify()` returns the `log` channel and the UI falls back to the copy-link path. That is the expected behaviour to demonstrate, not a bug to fix here. Until a transport is configured, the in-portal notification is the only delivery channel.
2. **Turn the setting on per clinic.** `collectPaymentBeforeVisit` defaults to **false**, so every existing clinic keeps behaving exactly as it does now, which is pay-at-desk. Nothing changes for anyone until an owner turns it on.
3. **Check the Stripe webhook is configured** on any environment where patients will pay. Without it a paid follow-up gets a Payment row and no invoice; see §9.1.
4. **Decide the default lead.** The UI offers "as soon as it is booked" (null) or a number of hours, 1 to 336. Nothing is pre-set.

---

## 9. Known limits

1. **A paid follow-up has no invoice unless the webhook runs.** `confirmPayment` links an invoice that already exists; it does not raise one. A follow-up booked at a consultation has none, so the invoice comes from `payment_intent.succeeded`. Pinned by a test, and worth knowing on a dev machine where webhooks do not reach.
2. **A notified-but-undelivered link is never retried.** The notification row is written before the message is sent, so a transport failure is not picked up again by the sweep. This is the same trade-off `providerReminderService` already makes, and it is softer here: the in-portal notification is itself a channel, and Remind patient is the recovery path. The service header says so.
3. **`confirmPayment` still does not retrieve the intent from Stripe** before marking a payment PAID. That is a known Component 4 gap (F4.2) and was deliberately left alone: this branch widened the guard, it did not change what the guard trusts.
4. **`GET /providers/:id/services` already admits `Role.PROVIDER`**, so a doctor can read a colleague's overrides. The new screen reads `/me/services` and does not widen this, but the existing route is worth narrowing separately.
5. ~~The follow-up signal is a booking-context flag, not `visitType`.~~ **Resolved on the merge with PR #39:** it now reads `data.visitType === 'FOLLOW_UP'`. See §6.5.
6. **The lead is clinic-wide**, not per service or per provider. Khush asked for a clinic setting, and that is what this is.
7. **No partial payments through the link.** A part-paid visit is refused and sent to the desk or the invoice, which is correct but is a dead end for a patient who wants to pay the rest online.

---

## 10. Manual test guide

Against the real stack, with a Stripe test key.

**F19, as the owner**

1. Services → pick a service → Edit → set **Follow-up price** to 60 against a 120 default → save. The table shows both.
2. Leave another service's follow-up price blank. It reads "Same as first visit", not a blank.
3. Sign in as a doctor → **My services and prices** in the sidebar. Four columns: the clinic's two prices and your own two.
4. Set your own follow-up price to 45, save. It reads `$45`. Clear it: it reads the clinic's follow-up price again, as inherited.
5. Try `-1`, `abc`, `1.234`: the Save button is disabled and nothing is sent.
6. Finish a consultation and approve a summary with a follow-up. The new appointment is priced at 45, not 120.

**F11, as the owner then the patient**

7. Services → **Payments** → tick "Ask patients to pay before the visit" → leave the timing at "As soon as the follow-up is booked".
8. Approve a scribe summary with a follow-up. The patient's message carries the time, the cancel link and the pay link; **no amount appears in it**.
9. Open the pay link as that patient. It lands on the portal pay page: no countdown, and "Your appointment is confirmed either way".
10. Pay with `4242 4242 4242 4242`. The appointment reads PAID and stays CONFIRMED. Check the `Payment` row, the audit trail, and the invoice if the webhook is configured.
11. Repeat without paying. Wait past any hold you like: the appointment is still CONFIRMED and uncancelled.
12. As the doctor, open that appointment → the billing block at the foot → **Remind patient**. With no SMS or e-mail configured it shows the link in a read-only field with a copy button. The patient's portal shows the notification, unread, at the top of **Notifications**.
13. Press it again. One notification, resurfaced unread, not two. Two audit rows.
14. Pay, then look again: the button is gone.
15. Turn the setting off. The button is gone on a new follow-up, and the booking message carries no pay link.
16. Set the timing to "4 hours before the visit" and book a follow-up tomorrow. No link at booking. The cron sends one when the visit is 4 hours away.

---

## 11. Proposed plan IDs

To add to [development-plan.md](../arh-agent-docs/development-plan.md) under Component 4, at the next free ids, never renumbering:

| Proposed | Task                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------- |
| B4.x     | A follow-up price on a service, and a per-clinician follow-up rate, with the precedence rule (F19)    |
| B4.x     | `/providers/me/services`: a clinician reads and sets their own rates (F19)                            |
| B4.x     | Package writes validated, scoped and audited (F19, found while building)                              |
| B4.x     | `canTakePaymentNow`: a confirmed visit can be paid for, a part-paid one cannot be charged twice (F11) |
| B4.x     | The payment link, its clinic settings, the cron and Remind patient (F11)                              |
| F4.x     | The doctor's own prices screen, and the owner's Payments card (F19, F11)                              |
| F4.x     | The patient's pay page and notifications list (F11)                                                   |

The Khush feature-list rows for **F19** and **F11** should move to done, and the tracker artifact republished from `arh-agent-docs/development-plan-artifact.html`.
