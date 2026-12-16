# F6 · F7 · F9 — consultation layout, silent-recording auto-end, clinic-owned consent

**Date:** 2026-12-16 · **Branch:** `feat/f6-f7-f9-consult-ux` (from `development` at `8abbfbb`) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** F6, F7 and F9 in [medoflow-feature-list-2026-12-15.md](../arh-agent-docs/kush-notes/medoflow-feature-list-2026-12-15.md), from Khush's 2026-12-15 review.

**Owner decisions taken while building:**

- **F7 fires after 1 minute of silence, with a 20-second countdown**, and a dismissal buys 10 minutes. The feature list proposed "roughly two minutes"; 1 minute was chosen in review. See the caveat in §8.
- **F9 stores the consent wording per response**, rather than keeping a revision history of the template.
- **F6 collapses entitlements into a badge with a popover**, applies to both the appointment page and the consultation room, and the summary shown is this visit's assessment and plan.
- **Three commits, one PR**, so each feature can be reviewed on its own.

---

## 1. Outcome

| AC   | What                                                                          | Status    | Evidence                                                                                                                            |
| ---- | ----------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| F6.1 | Summary and intake answers top right; no invoice panel above either           | ✅        | Rail order in `appointments/[id]/page.tsx`; invoice moved to the foot of the main column                                            |
| F6.2 | The two actions on the left; only the manual note when recording was declined | ⚠️ varied | Declined consent leads with "Start manual note"; the room link is hidden only for an in-person visit. See §5.1                      |
| F6.3 | Membership as a badge beside the patient's name, not a panel                  | ✅        | `components/patient/EntitlementsBadge.tsx`, 7 tests in `entitlementsBadge.test.tsx`                                                 |
| F6.4 | The clinical-integrity line moves down                                        | ✅        | Last in the rail, content unchanged                                                                                                 |
| F7.1 | A silent recording prompts, counts down, ends itself and produces a note      | ✅        | `consultation-room.spec.ts` asserts all four calls fire: `recording/auto-ended`, `recording/stop`, `recording/upload`, `transcribe` |
| F7.2 | A doctor who dismisses it is not asked again straight away                    | ✅        | 10-minute snooze; `idleRecording.test.ts` and an e2e case covering 9:50 silent then a fresh prompt                                  |
| F7.3 | Silence only, no AI judgement of social talk                                  | ✅        | Web Audio RMS on the recorder's own stream; no model is consulted                                                                   |
| F9.1 | The consent wording is the clinic's to edit; the question stays mandatory     | ✅        | `consentFieldProblem` relaxed; 3 unit tests, 1 integration test proving the update path                                             |
| F9.2 | A terms block the patient reads and does not answer                           | ✅        | New `terms` type; `f9TermsAndConsent.test.tsx`, 14 shared validation cases                                                          |
| F9.3 | The consent question is legible in the builder                                | ✅        | `ConsentFieldRow` replaces `LockedFieldRow`                                                                                         |

**Universal standard:**

- Backend: typecheck clean (`tsc` + `tsconfig.test.json`), lint zero-warnings, **913 unit tests green** (55 files), **542 integration tests green** (37 files, 2 benchmark files skipped).
- Frontend: typecheck clean, lint zero-warnings, **874 unit and component tests green** (74 files).
- e2e: **13 passed, 6 skipped** across `consultation-room`, `past-visit-lock`, `start-scribe` and `live-patient-forms` (the 6 skipped are the pre-existing live-backend cases in `live-patient-forms`).
- CTO-11 em-dash guard: clean, 971 files.
- No new vendor, no new PHI path, no Prisma migration, no change to `ENCRYPTED_FIELDS`. ADR 0006 unchanged.
- **Still open:** peer review and merge; the owner steps in §6.

---

## 2. Problems found before building

1. **F6's panels are not in the consultation room.** The feature list calls it "rework the consultation-room layout", but every panel it itemises (invoice, entitlements, clinical integrity) lives on the appointment **detail** page. Both screens were brought into scope rather than guessing.

2. **"Only the manual note when the patient declined recording" would break telehealth.** For a virtual visit the consultation room is also where the video call lives, so hiding its link on a declined recording would remove the appointment's only way to meet. Resolved as §5.1.

3. **The caption stream is unusable as a silence signal.** It is gated on `consentStatus === 'GRANTED' && caps?.liveTranscription !== false`, the caption recorder's mime chain omits `audio/mp4` so it throws in Safari, and a missing caption line cannot be told apart from a dropped backlog segment or a vendor 429. A safety feature cannot rest on any of that.

4. **The planned `dismiss()` fix for the snooze was wrong, and the unit test caught it.** Setting `lastActivity` alongside `dismissedAt` does not stop the prompt re-firing when the snooze lapses; it makes it worse, because `quietFor` is then a full snooze window wide and the phase goes straight to `end`, skipping the prompt and stopping the recording with no warning. The fix is a floor in `quietSince`: the end of the snooze window is the earliest the clock may count from.

5. **With no Web Audio the hook ended every recording.** `supported` was false but the phase ticker kept running, and since nothing ever marked activity the clock ran uninterrupted to `end` after 80 seconds. Caught by `useSilentRecordingPrompt.test.ts`; the ticker is now gated on `supported` too.

6. **A caption line counts as activity, which broke the e2e before it was realistic.** The e2e mock captioned a silent room, so the clock reset every few seconds. The mock now returns empty text for the silence cases, which is what a real STT provider does.

7. **An effect depending on the whole hook result would have disabled F7 in production.** `silence` is a fresh object every render and the consultation page re-renders once a second while recording, so `useEffect(..., [captionCount, silence])` would have marked activity every second and the room would never have fallen silent. The effect depends on `captionCount` and the stable `note` callback.

8. **"An answer to a terms block" cannot be a shared validation case.** The backend rejects the key by name; the frontend resolver never sees unknown keys at all, because react-hook-form cannot produce one. The case lives in the backend unit tests, and `$comment` in the shared fixture says why.

---

## 3. What changed (files)

### F6 — layout (commit `f08e70c`)

| File                                                                      | Change                                                                                                                                             |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend/app/dashboard/provider/appointments/[id]/page.tsx`              | Rail becomes summary → intake → integrity; invoice to the foot of the main column; entitlements badge beside the `<h1>`; declined-consent handling |
| `frontend/app/dashboard/provider/appointments/[id]/consultation/page.tsx` | Intake answers above Patient Context; the same badge in the hero                                                                                   |
| `frontend/components/patient/EntitlementsBadge.tsx`                       | **New.** Badge plus a hand-rolled anchored panel carrying the membership and the wellness packages                                                 |
| `frontend/tests/components/entitlementsBadge.test.tsx`                    | **New**, 7 tests                                                                                                                                   |

### F7 — silent-recording auto-end (commit `44dcf06`)

| File                                                         | Change                                                                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend/lib/idleRecording.ts`                              | **New**, pure. Phase, countdown, dismissal, and the snooze floor                                                                              |
| `frontend/hooks/useSilentRecordingPrompt.ts`                 | **New.** Web Audio analyser, activity sources, the phase ticker                                                                               |
| `frontend/components/consultation/SilentRecordingPrompt.tsx` | **New.** `role="alertdialog"` card with both answers                                                                                          |
| `frontend/app/.../consultation/page.tsx`                     | Wires the hook to `handleCallEnded` through a render-assigned ref; gated off during a video call                                              |
| `backend/src/controllers/consultationController.ts`          | `recordingAutoEnded`, modelled on `videoAutoEnded`                                                                                            |
| `backend/src/routes/consultations.ts`                        | `POST /:id/recording/auto-ended`, `authorize(Role.PROVIDER)` only                                                                             |
| `backend/src/config/usageFeatures.ts`                        | `scribe.auto_ended`                                                                                                                           |
| `frontend/lib/consultationApi.ts`                            | `recordingAutoEnded(sessionId, afterSeconds)`                                                                                                 |
| Tests                                                        | `idleRecording.test.ts` (10), `useSilentRecordingPrompt.test.ts` (11), `silentRecordingPrompt.test.tsx` (5), 4 e2e cases, 3 integration tests |

### F9 — consent wording and terms blocks (commit `11d470b`)

| File                                                | Change                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/validation/clinicalRecordsSchemas.ts`  | Relaxed `consentKey`; distinct-label refine; `CONSENT_SNAPSHOT_SUFFIX`, `ConsentSnapshot`, `stampConsentWording`; the `terms` type, `content`, its three refines, the at-least-one-question rule, and the terms skip in `answerProblems` |
| `frontend/lib/schemas/clinicalRecords.ts`           | The same, mirrored, plus the terms skip in `buildAnswersSchema`                                                                                                                                                                          |
| `frontend/lib/formsApi.ts`                          | `terms` and `content` on the hand-written union                                                                                                                                                                                          |
| `backend/src/services/formService.ts`               | One call to `stampConsentWording` in `submitResponse`, covering all three submit paths                                                                                                                                                   |
| `frontend/components/forms/FormFieldsEditor.tsx`    | `LockedFieldRow` → editable `ConsentFieldRow`; the terms type, its body textarea, and type-change clearing                                                                                                                               |
| `frontend/components/forms/DynamicFormRenderer.tsx` | A `terms` render branch and no default value for one                                                                                                                                                                                     |
| `frontend/components/intake/IntakeFormsSection.tsx` | Prefers the stored wording, and skips the snapshot key as a row                                                                                                                                                                          |
| `shared/validation-cases/clinical-records.json`     | 1 case flipped to valid, 3 new valid, 10 new invalid                                                                                                                                                                                     |
| Copy                                                | `defaultPatientForms.ts`, `formService.ts`, `dashboard/forms/page.tsx` all said the question was fixed                                                                                                                                   |

---

## 4. Verification: commands and results

```
$ node scripts/check-no-em-dash.js
No em dashes in 971 files.

$ cd backend && pnpm run typecheck && pnpm run lint
(clean)

$ pnpm test
Test Files  55 passed (55)
     Tests  913 passed (913)

$ INTEGRATION_DATABASE_URL=... INTEGRATION_ADMIN_DATABASE_URL=... pnpm run test:integration
Test Files  37 passed | 2 skipped (39)
     Tests  542 passed | 2 skipped (544)

$ cd ../frontend && pnpm run typecheck && pnpm run lint
(clean)

$ pnpm test
Test Files  74 passed (74)
     Tests  874 passed (874)

$ npx playwright test e2e/consultation-room.spec.ts e2e/past-visit-lock.spec.ts \
                      e2e/start-scribe.spec.ts e2e/live-patient-forms.spec.ts
6 skipped
13 passed (2.6m)
```

The two skipped integration files are the pre-existing opt-in benchmarks (`availability.bench`, `liveCaption.bench`). The six skipped e2e are the pre-existing live-backend cases in `live-patient-forms.spec.ts`.

**No pre-existing assertion was weakened.** Three were deliberately flipped, each because the behaviour they pinned is exactly what F9 changes:

- `f1PatientForms.test.ts` — rewording the consent label was `not.toBeNull()`, now `toBeNull()`.
- `f1PatientForms.int.test.ts` — the reworded `PUT` was 400, now 200. This is the assertion that proves the **update path** relaxed, whose only consent check is `assertKindRules` in the service.
- `clinical-records.json` — "onboarding with the consent question reworded" moved from `invalid` to `valid`.

The undeletability assertion (`f1PatientForms.test.tsx`: one Remove button, and clicking it leaves the consent field) is **unchanged**.

---

## 5. Design notes

### 5.1 Why a declined recording does not hide the consultation room outright

Taken literally, "when the patient declined recording, only the manual note" removes the room link in every case. For a virtual visit that cancels the appointment's only way to meet, since the room hosts the video call and a declined recording does not affect it. Implemented as: the manual note becomes the primary action and an amber line explains why, the room link is demoted to secondary, and it is hidden **only** when `mode === 'IN_PERSON'`, where the room really does offer nothing but recording. Flagged for the owner in §6.

### 5.2 Why the snooze is a floor on the clock, not just a flag

`quietSince` takes the maximum of the recording start, the last activity, and `dismissedAt + snoozeMs`. Without that last term, the ten minutes of held-off quiet count as silence, so the moment the snooze lapses `quietFor` is already past the `end` threshold and the recording stops with no prompt at all. Pinned by the "still needs a fresh minute" test, which asserts `ok` at the lapse, `ok` at +59.999 s, and `prompt` only at +60 s.

### 5.3 Why every uncertainty leaves the recording running

No `AudioContext`, a hidden tab, a suspended context, a context that will not resume: each is treated as activity. A minimised tab therefore never auto-ends. The cost of never prompting is a long recording; the cost of a wrong auto-end is a consultation nobody wrote down.

### 5.4 Why F7 is off during a video call

On a video visit the patient reaches the microphone only as speaker bleed, so a provider wearing headphones produces none and a perfectly normal consultation reads as silence throughout. Jitsi participant presence is the honest signal there and CTO-35 already watches it. F7 owns in-person and audio-only. If F7 is ever wanted on video calls, the right input is `audioLevelsChanged` fed into the same state, not the microphone.

### 5.5 Why the snapshot is a sibling key and not a column

`FormResponse.responses` is already `Json` and `fieldCrypto` seals the whole document as one value, so a new key inside it needs no migration, no new encrypted column and no change to the model lists in `config/prisma.ts`. A dedicated column would have needed a second column for the option labels, or a `Json` column, which is a sibling key with extra steps.

### 5.6 The one asymmetry worth knowing about

The snapshot key is deliberately **not** in `answerProblems`' `known` set, so a client that forges it gets a 400 at every entry point. The server stamps it **after** validation, so a stored response legitimately carries a key the validator would reject. That is safe only because nothing ever re-validates a stored `FormResponse`. Anyone adding a re-validation job will fail every onboarding response ever submitted. There are loud comments at both sites.

---

## 6. What you must do manually

1. **Decide whether a clinic may reword the two consent answers.** Shipped as editable, with values, order and count frozen, both labels required and required to differ, and the per-response snapshot as the compensating control. The residual risk is in §8.1. Freezing them again is a two-line change to `consentKey` plus the `ConsentFieldRow` inputs.
2. **Retune the silence window.** 1 minute is short for an in-person exam (§8.2). `NEXT_PUBLIC_SCRIBE_SILENCE_SECONDS` sets it with no code change; `..._PROMPT_SECONDS` and `..._SNOOZE_SECONDS` set the countdown and the snooze.
3. **Confirm whether `recording/start` refuses a second recording per session.** If it does, an auto-end mid-visit leaves the rest of the consultation undocumented (§8.3). Not verified in this change.
4. **Walk the three features once in a real browser** (§9), including a Safari pass: the badge popover and the prompt card are both hand-rolled.
5. **Tell clinics that the consent wording is now theirs**, and that the wording each patient agreed to is kept with their answer.

---

## 7. HIPAA / review checklist

- **No new vendor, no new egress.** F7 calls our own API; F9 adds no network call at all.
- **No new PHI path.** The consent snapshot lives inside `FormResponse.responses`, which is already field-encrypted as a whole document; the envelope covers the new key with no change to `ENCRYPTED_FIELDS`.
- **The audit row carries no clinical content.** `RECORDING_AUTO_ENDED` stores `{ reason: 'silence', afterSeconds }` and nothing else. A loudness timeline of a consultation was considered and deliberately omitted: it is PHI-adjacent and tells an auditor nothing. Asserted: `Object.keys(newValue)` has length 2 and `oldValue` is null.
- **`afterSeconds` is clamped** to `[1, 3600]` server-side, so a client cannot write an arbitrary value into the log.
- **Tenant scope and ownership** are checked exactly as `videoAutoEnded` does: `clinicScope()` plus an ownership test, 404 otherwise. The new endpoint is **provider-only**, which is stricter than the video one.
- **No migration**, so no RLS policy or grant to review.
- **ADR 0006 unchanged.**

---

## 8. Known limits

1. **A clinic can invert the consent answers.** Because the option labels are the clinic's, `{value:'yes'}` can be labelled "No, do not record". A patient clicking what reads as a refusal stores `'yes'`, and nothing downstream can detect it. The snapshot makes it provable afterwards; nothing prevents it. The same inversion is writable into the question text in any case, which is why this was judged acceptable, but it is the owner's call (§6.1).
2. **One minute of silence is short for an in-person exam.** Palpation, otoscopy, a blood-pressure reading and writing are all ordinary minute-long silences. Typing and clicking count as activity, and one dismissal buys ten minutes, so the worst case is one interruption per ten minutes; but the base rate is unchanged. 3 to 5 minutes matches clinical reality better.
3. **An auto-end is a one-way door in the UI.** `recordingStatus` becomes `STORED` and `recordingBlockedReason` then reads "This visit's recording has already finished", so the provider cannot restart. If the visit was still going, the rest of it goes undocumented.
4. **An upload that fails after an auto-end is only shown in the dismissible banner.** F7 fires exactly when nobody is watching, and the blob lives in memory only, so the audio can die with the tab. A persistent failure state for the auto-end case is the right follow-up; persisting the blob to IndexedDB before the first attempt is the real fix.
5. **A minimised tab never auto-ends** (§5.3). Deliberate.
6. **A rewording does not re-ask anybody.** Every already-onboarded patient keeps a `'yes'` given against the old text. After this change that fact is provable, but nothing surfaces it. The follow-up is to compare the stored snapshot's label with the template's current label in the room's onboarding card and show "consent given under earlier wording".
7. **Rolling back leaves templates the old code refuses.** A clinic that reworded and then hit a rollback could not **save** its onboarding form until it restored the built-in wording. The blast radius is "edit refused", not "consent breaks".
8. **A stale browser tab does not know the `terms` type** and draws nothing for it, so a patient on one could submit without seeing the notice. This is the pre-existing no-fallback behaviour of the renderer, not new.
9. **The RMS threshold (0.02) has not been measured against real clinic hardware.** `NEXT_PUBLIC_SCRIBE_SPEAKING_RMS` overrides it. The semantics forgive a low value, since silence must hold for the whole window.
10. **F6's visit summary shows the assessment and plan only.** The subjective and objective sections stay in the main column's note card.

---

## 9. Manual local testing guide

```bash
cd .claude/worktrees/f6-f7-f9
pnpm install && pnpm -C backend exec prisma generate
pnpm -C backend run dev     # and the frontend in another shell
pnpm -C frontend run dev
```

**F6.** Open an appointment for a patient with a membership and a wellness package.

- The right rail reads **Visit Summary → the intake accordion → Clinical Integrity**, in that order.
- The invoice card is at the **foot of the main column**, below the intake section.
- A badge sits beside the patient's name. Click it: the panel shows the membership with its discount **and** every package with its remaining sessions. Press Escape, then click outside: both close it. Tab to it and press Enter: it opens.
- Open the consultation room: the same badge is beside the patient's name in the hero, and the intake accordion sits above Patient Context with the live transcript still pinned to the top.

**F7.** Start an **in-person** consultation with consent granted, press **Start recording**, and say nothing.

- At about a minute an amber card asks "It doesn't seem like you're saying anything. Do you want to end the recording?" with a countdown from 20.
- Leave it: the recording ends, the note is written up, and `AuditLog` has one `RECORDING_AUTO_ENDED` row with `{ reason: 'silence', afterSeconds: 60 }`.
- Repeat and press **Keep recording**: nothing for ten minutes, then one more prompt after a further minute of silence, not a silent auto-end.
- Repeat and talk: no prompt at all.
- Join a **video** call and record: no prompt, ever. That case belongs to CTO-35's "Are you still there?".
- Minimise the tab mid-recording for three minutes: no auto-end, and a fresh minute is required on return.

**F9.** Settings → Forms → Onboarding form.

- The consent row now has a textarea for the question and an input per answer, each showing its frozen value (`yes`, `no`) beside it. There is no type picker, no Required box and no Remove button.
- Reword the question and both answers, add an **Information / terms (no answer)** block above it with a paragraph of text, and save.
- Open the form as a patient: the terms block renders as read-only text with no control and no asterisk, and the consent question shows the new wording. Submit it.
- Reword the question again and save. Open the patient's answers on the appointment page: the consent row still reads **the wording they actually saw**, with the answer label they saw, not today's.
- Check the room still opens with consent granted, and the scribe's consent reads `GRANTED / ONBOARDING_FORM`.
- Try each of these and confirm a legible refusal: change an answer's value, reorder the two answers, add a third, untick required, change the type to text, or word both answers the same.
