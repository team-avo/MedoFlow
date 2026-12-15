# F1 · F2 · F3 — live demo walkthrough for Khush

**For:** the hosted app on `https://medoflow.com`, after `feat/f1-patient-forms` and `f2-f3-final-fixes` are both merged and deployed.
**Format:** manual steps only. Nothing to run, nothing to paste.
**Length:** about 20 minutes of demo, plus 45 minutes of preparation the day before.

The demo is told as **one story** — a new patient walks in, is registered, is seen, and leaves with a follow-up booked — rather than feature by feature. Each step is tagged with the requirement it proves, so when Khush asks "is that the thing I said about X?" you can name it.

---

## Part 0 — Preparation (the day before, not in front of him)

### 0.1 Confirm the deploy

| #   | Check                                                                                                                                                                                                                               | Why                                                                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | Both branches merged. They **conflict** in `NewAppointmentDialog`, the consultation page and `consultationController` — whichever merged second had to be rebased. Click through a booking and a consultation once after the merge. | A bad merge here breaks exactly the screens you are about to demo.                                                      |
| 2   | Migrations ran: `20261214000000_f1_patient_forms`, `20261211000000_follow_up_proposal`, `20261211010000_appointment_link_token`.                                                                                                    | Without them every screen 500s.                                                                                         |
| 3   | `FRONTEND_URL` = `https://medoflow.com`.                                                                                                                                                                                            | Every form link and every patient cancel link is built from it. A stale value hands Khush a link to the old front door. |

### 0.2 Set the three environment values that decide what the demo can show

| Variable                       | Set it to                     | What it changes on stage                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_SCRIBE_DEMO_ENABLED`       | **`true`**                    | **This is the one that matters most.** It enables "Demo: simulate conversation", which fills a consultation with a synthetic transcript, a SOAP draft **and the follow-up proposal**. Without it, the whole of the F2 follow-up demo needs a real recording with real AI provider keys. With it, no microphone, no provider, no patient audio.                                                                                                                  |
| `MESSAGING_*` / `TWILIO_*`     | **Leave unset** (recommended) | With nothing configured, every message falls to the `log` channel and the app **shows the link on screen** in an amber box: "No text or e-mail is set up, so nothing was sent." That is better on stage than a text — you can hold the laptop up, and no real phone number is involved. If you do configure Twilio, you also need `MESSAGING_PHI_POLICY=minimal-no-phi` or **production will refuse to boot**, and you need the BAA conversation settled first. |
| `NEXT_PUBLIC_DISPLAY_TIMEZONE` | the clinic's zone             | Times on screen should read the way Khush expects. Check one appointment reads the time you booked it for.                                                                                                                                                                                                                                                                                                                                                      |

If you would rather show a **real text** arriving, use your own phone number, not a patient's, and say out loud that the BAA is still open. One text to your own phone is the honest version of this.

### 0.3 Make a demo clinic — not a customer's

Sign up a fresh clinic at `medoflow.com`. "Tested on a freshly signed-up clinic" is one of F1's own acceptance criteria, so a fresh clinic is the demo, not a shortcut.

1. **Finish the practice application.** A clinic that hasn't will bounce the **owner** off every `/dashboard/*` page to `/practice` mid-demo. The doctor and front-desk accounts are unaffected, but the owner is the one who opens Settings → Forms in Act 2.
2. Create **two doctors** (you need a second one for the calendar collision step) and **one front desk** user from **Team → Invite Member**. Note: inviting a _staff_ member is blocked until at least one custom role exists — create a role first, or invite both as providers.
3. Give both doctors **availability covering the demo hour**. If the demo hour sits outside their hours, "Walk-in, now" has no slot to offer and Act 2 stalls.
4. Add at least one **service**, or the booking dialog can't go past the first field.
5. Open **Settings → Forms** and, if the card offers **"Add the onboarding form"**, press it. A clinic created before this release has no onboarding template, and Act 2 opens on that card.

### 0.4 Book the appointments you can't create live

Some steps need a visit in the past or two visits at once. Make these the day before:

| Appointment                                                                     | For           | Proves                                                                     |
| ------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------- |
| **Yesterday**, any patient, any doctor                                          | Dr. A         | F3.4, the past-visit lock                                                  |
| **Today, in the demo hour**, a patient who has **already completed onboarding** | Dr. A         | the scribe and follow-up (Act 3) — you don't want to re-do onboarding here |
| **Two at the same time**, two **different** doctors, two **different** patients | Dr. A + Dr. B | F2's collision fix (both must draw side by side)                           |
| **One at 09:15**                                                                | either        | F2's off-boundary fix (a quarter-past visit used not to be drawn at all)   |

Two different doctors and two different patients is not optional: one doctor physically cannot hold two overlapping visits (the database refuses it), and one patient can't either.

### 0.5 Lay out the windows before he sits down

Four browser windows, signed in and parked on the right page. Switching windows is faster and calmer than signing in and out live.

| Window | Signed in as                        | Parked on                           |
| ------ | ----------------------------------- | ----------------------------------- |
| 1      | **Front desk**                      | `/dashboard/appointments`           |
| 2      | **Dr. A**                           | `/dashboard/calendar`               |
| 3      | **Owner**                           | `/dashboard/forms`                  |
| 4      | **Private / incognito**, signed out | blank — this is the patient's phone |

Click through each window once in prep so the product-tour pop-ups ("Your clinic, in your pocket", "Clinic playbook") are dismissed and don't appear on stage.

---

## Part 1 — The demo (about 20 minutes)

### Act 1 — "The three things you showed me on your screen" · F3 · ~4 min

Open with F3, because these are the three defects Khush demonstrated himself on the call. Fixing what someone showed you earns the rest of the time.

| #   | Window     | Do                                  | Say / what he should see                                                                                                                                                                                                                                                                                                                 | Proves                                                                  |
| --- | ---------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | Front desk | Open **Appointments**               | There is now a **Clinician** column — `Dr. <name>`, or **Unassigned**. The Command Center's "Today" card names the clinician too.                                                                                                                                                                                                        | **F3.1** — "nothing shows which doctor the patient is seeing"           |
| 2   | Front desk | **New appointment**                 | It opens on **two choices**: **Select patient** and **Add new patient**. Service, clinician and time don't appear until a patient is chosen. In Select patient, each option shows the e-mail beside the name, so two patients with the same name are distinguishable.                                                                    | **F3.3** — "what am I searching? The starting should be two options"    |
| 3   | Dr. A      | Open **yesterday's** appointment    | The hero button reads **Consultation closed** and does nothing. No "Enter Consultation Room". An amber box says the visit has passed **and that the note can still be written by hand**. Point out the AI Scribe console is still reachable on purpose — a doctor who forgot to write up yesterday is not locked out of their own notes. | **F3.4** — "I could enter a Dec 8 room on Dec 9. It should not happen." |
| 4   | Owner      | Paste Dr. A's consultation-room URL | The message **names the doctor**: "This appointment is Dr. A's. Only the clinician on an appointment can open its consultation room." And it offers **View visit details** rather than a dead end.                                                                                                                                       | **F3.2** — "appointment belongs to another provider" is gone            |

Close Act 1 with: _"All four of those were things you showed me on screen. That's F3 finished."_

### Act 2 — "A walk-in arrives" · F1 · ~8 min

This is the biggest change and the one with the consent story in it. Take your time here.

| #   | Window             | Do                                                                                                        | Say / what he should see                                                                                                                                                                                                                                                                                     | Proves                                                                  |
| --- | ------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 5   | Owner              | **Settings → Forms**, open the **Onboarding form** card                                                   | The **recording-consent question is greyed out with a padlock and has no Remove**: _"Always asked. It can't be changed or removed: the answer decides whether the patient's visits can be recorded."_ Add a question of his choosing — ask him what he'd put on a registration form — and save.              | **F1.3** — the admin edits it, consent can't be removed                 |
| 6   | Owner              | Point at the row below                                                                                    | Every template has a **kind** badge. The onboarding row has **Edit** only — no Disable. The doctor's intake row has Edit **and** Disable, and names the doctor and the lead time.                                                                                                                            | **F1.1** — two kinds of form, one clinic-wide, one per doctor           |
| 7   | Owner              | Point at the tick box, then switch to the front-desk window and open the same page                        | **"Require the onboarding form before a consultation"** is ticked for the owner. On the **front desk's** page the row **isn't there at all** — and the server refuses the change too, not just the screen.                                                                                                   | **F1.6** — "on by default, unless a doctor comes and tells you"         |
| 8   | Front desk         | **New appointment → Add new patient**. Give a name and a **phone only**, no e-mail. Book **Walk-in, now** | After booking, the dialog itself says: _"Onboarding form: a new patient fills it in once, with their recording consent, before the doctor can start the consultation,"_ with **Fill in now** and **Send to patient**. The close button reads **Later** until one is done.                                    | **F1.4** — the walk-in half of registration                             |
| 9   | Dr. A              | Open that visit → **Enter Consultation Room**                                                             | **No room.** A card: **"Onboarding form not completed — the patient needs to fill in the clinic's onboarding form before the consultation. It includes whether they agree to the visit being recorded,"** with **Send to patient**, **Fill in now** and **Check again**.                                     | **F1.6** — the headline ask: the doctor cannot enter                    |
| 10  | Dr. A              | Press **Send to patient**                                                                                 | Amber box: _"No text or e-mail is set up, so nothing was sent. Give the patient this link:"_ with a copy button. Say what a configured clinic does instead — the patient gets a text with the clinic name, the time and the link, **and nothing else**: no patient name, no doctor, no reason for the visit. | **F1.5 / privacy** — the message rule                                   |
| 11  | Window 4 (patient) | Paste the link                                                                                            | **"Hi \<name\> — \<Clinic\> has a registration form for you. First, set up your account so your answers stay private to you and the clinic."** Set an e-mail and a password **in front of him** — this is the moment to say a forwarded link alone cannot write into a medical record.                       | **F1.4** — a walk-in has no password, so the link is where they get one |
| 12  | Window 4           | Fill the form, answer **Yes** to recording, submit                                                        | **"Thank you — your answers are with \<Clinic\>."** Reopen the same link: **"Already done."**                                                                                                                                                                                                                | one-time, and the link can't be replayed                                |
| 13  | Dr. A              | Press **Check again**                                                                                     | The room opens by itself. Badge reads **CONSENT Granted**, and the right rail shows **Patient registration · Onboarding**. Say plainly: _the consent the scribe runs on came from the form the patient filled in, not from a tick box someone else set._                                                     | **F1.6** — the scribe's consent comes from the form                     |

**The "No" case — show it only if he asks, and know the two sharp edges.** Repeat 8–12 with a second walk-in answering **No**. The room **opens** (a patient who declines must still be seen), but **Start recording is greyed out**, there's a red _"The patient declined AI recording — document this visit manually"_ panel, and **there is no way to attest over it**. Two things to avoid: **do not press "Demo: simulate conversation" in that room** — it still produces a draft, which is a bug I've filed and which flatly contradicts what you've just said; and **don't offer to correct the No from the front desk** — the API supports it but there is no button for it anywhere in the UI yet.

### Act 3 — "The doctor's calendar, and the follow-up books itself" · F2 · ~6 min

| #   | Window | Do                                                                                              | Say / what he should see                                                                                                                                                                                                                                                                           | Proves                                                                |
| --- | ------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 14  | Dr. A  | Sidebar → **Calendar**                                                                          | Week view. Switch to **Day**, use **‹ › Today**. **No doctor selector** — a doctor sees only themselves. Click a visit: the appointment sheet opens with reschedule and cancel.                                                                                                                    | **F2.1** — "the doctor can't see their own future appointments today" |
| 15  | Owner  | Open **Calendar**                                                                               | There **is** a doctor selector, defaulting to **All doctors**, and each block names the clinician. Pick one doctor and the blocks narrow. Point at the two same-time visits for two doctors: **both are drawn, side by side**. And the **09:15** one is drawn, which it wouldn't have been before. | **F2.1** — "an admin sees every doctor's calendar"                    |
| 16  | Dr. A  | Open **today's** prepared visit → **Enter Consultation Room** → **Demo: simulate conversation** | A synthetic consultation fills in: transcript, SOAP draft, detected products. Say this is the same path a real recording takes; only the audio is synthetic.                                                                                                                                       | the scribe, end to end                                                |
| 17  | Dr. A  | Go to the review screen, scroll below the detected products                                     | The **Follow-up** panel: **"Follow-up in 4 days"**, **the sentence from the conversation it came from**, and a time marked **Held for you**. This is his exact ask: _"when the doctor says come back in five days, the summary already holds that slot."_                                          | **F2.3 / F2.4** — detection and the soft hold                         |
| 18  | Owner  | Switch to the calendar                                                                          | **That slot is no longer offered.** Nobody else can take it while the summary is open.                                                                                                                                                                                                             | **F2.4** — the hold is real                                           |
| 19  | Dr. A  | Press **Change time**, pick another slot                                                        | The time updates **and the confirmation tick clears itself** — a changed time needs a fresh confirmation. Then try **Approve & send** without ticking: blocked, _"Confirm or remove the follow-up before approving."_                                                                              | the doctor stays in charge of the booking                             |
| 20  | Dr. A  | Tick **Book this follow-up and tell the patient**, then **Approve & send**                      | The panel reads **"Follow-up booked for …"**. Switch to the calendar: the appointment is there, **CONFIRMED**. The patient's message is sent on the same channel as F1 — one sender, not two.                                                                                                      | **F2.5** — approving books it and tells the patient                   |
| 21  | Dr. A  | Back on a review screen, press **View calendar** in the right rail                              | The doctor's day opens **inline, read-only**, without leaving the draft. Clicking a visit deliberately does nothing. **Open full calendar** goes to the full page.                                                                                                                                 | **F2.2** — "a View calendar button in the scribe screen"              |

### Act 4 — "What the patient gets" · ~2 min

| #   | Window   | Do                                      | Say / what he should see                                                                                           |
| --- | -------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 22  | Window 4 | Open the follow-up link as that patient | You land on that appointment with **Reschedule** and **Cancel appointment**.                                       |
| 23  | Window 4 | Open it as a **different** patient      | _"This link has expired or belongs to another account."_ Never "wrong person" — it says nothing about whose it is. |

---

## Part 2 — What to say about what isn't done

Have these ready. They're better said by you than found by him.

- **No real text has gone to a patient yet.** Twilio needs a BAA before a real person is messaged, because the text ties a person to a clinic and an appointment time. Until that's signed, the link is handed to staff on screen and everything else works. **This is his decision to make, and it's the one thing blocking the full flow.**
- **The pre-visit intake is time-based**, so you can't show it in a 20-minute meeting: it goes out at the doctor's own lead time (30 minutes by default, 15 to 120 allowed) before every visit **after the patient's first**. Show the setting instead — Dr. A's sidebar → **Intake form** → the three default questions and the "Send it before the visit" dropdown — and say it's verified: a second visit gets the form, a first visit gets nothing.
- **Web sign-up onboarding** (a patient registering on a clinic's own site answers the onboarding questions during sign-up) is built but is the one path I haven't driven end to end in a browser. Don't demo it cold.
- **Video visits** get the same gate as the room, but video isn't configured on the hosted app, so there's nothing to show.
- **Calendar is week and day only.** No month view — a deliberate call, easy to add if doctors ask.
- If he asks about **existing patients with no onboarding form**: the setting is on by default for every clinic, so on a database that isn't wiped, every existing patient's next visit would be gated. The plan is the wipe. Worth confirming with him out loud.

---

## Part 3 — If something goes wrong on stage

| Symptom                                        | Most likely cause                                 | What to do in the moment                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Demo: simulate conversation" is missing       | `AI_SCRIBE_DEMO_ENABLED` isn't `true` on the API  | You cannot fix this live. Skip to Act 3 step 21 and talk through the follow-up panel from a screenshot.                                                 |
| Owner gets bounced to `/practice`              | The practice application isn't finished           | Carry on from the **front desk** window; it isn't affected. Do the Settings → Forms steps from the doctor's or front desk's view where they're visible. |
| "Walk-in, now" offers no time                  | The doctor has no availability in this hour       | Book an explicit time later today instead. The onboarding gate behaves identically.                                                                     |
| The room says the consultation is closed       | The visit's day has passed — this is F3.4 working | Book a fresh one for now. Say the lock is the feature.                                                                                                  |
| The form link 404s or points at the wrong host | `FRONTEND_URL` is stale                           | Edit the host in the address bar to `medoflow.com` and continue. Fix the variable afterwards.                                                           |

---

## Appendix — the rough edges he may notice, and the honest answer

I found these while verifying F1 and they are cosmetic, not behavioural. If he spots one, name it as known rather than discovering it with him.

| What he may see                                                                                                       | The answer                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| The patient's registration page carries **Features / Pricing / Clinic login / Start free trial** above a medical form | The patient-facing form page is rendering inside the marketing shell. Known, one-line routing fix.                                                  |
| After submitting the form, the page jumps past "Thank you" to a newsletter block                                      | Known scroll bug on the confirmation.                                                                                                               |
| A placeholder e-mail like `walkin+…@patients.invalid` on the doctor's screen                                          | That's how a phone-only walk-in is stored until they set up their account. It disappears the moment they do — which he'll have just watched happen. |
| Adding a question in the form editor looks like nothing happened                                                      | The new question is appended below the fold with no scroll-to. The counter does change. Known.                                                      |
| The scribe console lets you press Start and only then refuses                                                         | The room's gate card is the designed path; the console's refusal is a toast after the fact. Known, same gate underneath.                            |
