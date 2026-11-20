# ADR 0009 — Two-way Google Calendar sync for doctors

**Status:** Accepted by engineering, implemented · 2026-11-20 · **Deciders:** CTO (Khush), Security Officer · **Signature:** pending (below) · **Related:** [ADR 0002](0002-field-level-encryption.md), [ADR 0007](0007-video-consultations-jaas.md), HIPAA checklist §1.2, CTO-37

## Context

Doctors keep their life in Google Calendar. Two things follow: a MedoFlow appointment they cannot see there gets double-booked, and time they are committed elsewhere keeps being offered to patients. CTO-37 asks for the connection to be prompted at the right moment rather than left for a non-technical doctor to find.

MedoFlow already had a Google Calendar integration, and it was not fit to build on:

- OAuth tokens fell back to **plaintext in the database** whenever `GOOGLE_TOKEN_ENCRYPTION_KEY` was unset, production included, and that variable was never checked at boot;
- the OAuth `state` was unsigned base64 `{userId, clinicId}`, so a crafted state could point a fresh consent at another user's row;
- the redirect URI was supplied by the browser on every call;
- it **stored event titles from the doctor's personal calendar** in an unencrypted column, so a private appointment's name, or another clinical system's patient name, could land in our database;
- disconnect hard-deleted the row and never revoked anything at Google, so our access survived the user's "disconnect";
- it read only Google Meet events, ignored all-day events entirely, and nothing consumed the result after the Meet surface was retired in CTO-02.

The compliance position is the crux. **Google is not BAA-covered for this path.** The HIPAA register previously recorded this integration as read-only, with the note that MedoFlow "does not write PHI into Google events". CTO-37 reverses the data direction, so that claim has to be re-earned by construction rather than asserted.

## Decision

1. **Outbound events carry time and nothing else.** The body is the fixed summary `"MedoFlow appointment"`, the start and end with the provider's timezone, `visibility: private`, `transparency: opaque`, and reminders off. There is **no** description, attendees, location or conferencing field, and the **service name is excluded too**, because a service name can imply a condition. The appointment id travels only in `extendedProperties.private`, which Google does not render as event text and only our OAuth client can read.
2. **The privacy contract is enforced in code, not documentation.** `assertNoPhi` serializes the whole payload before every push and refuses it if the patient's name, e-mail or the service name appears. A field added to the payload later cannot leak quietly, because the check is on the serialization rather than a field list.
3. **Inbound is free/busy only, never `events.list`.** Google's free/busy API returns opaque `{start, end}` intervals with **no titles**, so a personal event's name structurally cannot reach us; inbound rows store `summary: null`. It also handles all-day events, `transparency: transparent`, declined invitations and recurring expansion correctly, which the previous import did not.
4. **Busy windows are cached, never read on the booking path.** A background sweep writes local rows every five minutes; availability reads them as one more blocker. No Google call happens inside a slot query or a booking transaction. This is a direct consequence of the Prisma `P2028` outage caused by a remote dependency inside the booking transaction.
5. **Tokens use the shared field-encryption keyring** (ADR 0002): declared in `ENCRYPTED_FIELDS`, sealed with AAD and a key id, and covered by reseal and rotation. The retired `enc:v1:` scheme is deleted; old values are converted on first read, so no backfill is required.
6. **The OAuth state is signed and expiring** (HMAC-SHA256, 10-minute TTL, nonce, `timingSafeEqual`), and the **redirect URI is derived server-side** from the frontend origin.
7. **Production refuses to boot unless the policy is declared.** `GOOGLE_CALENDAR_PHI_POLICY=minimal-no-phi` is required when credentials are present, and a lingering `GOOGLE_TOKEN_ENCRYPTION_KEY` is fatal because it means the deploy was never migrated. This is the ADR 0007 gate pattern: an operator asserts the posture rather than inheriting it silently.
8. **Disconnect is a real revocation.** The events we wrote are deleted from the doctor's calendar, the refresh token is revoked at Google, the row is soft-disconnected with tokens nulled so the audit trail survives, and the busy windows are dropped so availability reopens at once.
9. **One connection per user per clinic.** Google grants consent per Google account, so the owner and each doctor hold their own. A doctor practising at two clinics has two rows; each clinic pushes only its own appointments.
10. **`invalid_grant` is terminal.** The connection is parked as `ERROR`, tokens cleared and its busy windows deleted, and it is never retried. Leaving the windows would block real slots forever.

## Consequences

- A doctor sees their MedoFlow day in their own calendar, and time they are busy elsewhere stops being bookable, without anyone typing availability twice.
- **Google learns that an appointment exists at a time, for the account that consented.** It learns no patient identifier, no service and no clinical detail. That residual metadata is the accepted exposure, and it is why the boot gate makes an operator declare the posture.
- We write into the doctor's **primary** calendar, so our own events return to us as busy. An interval that exactly matches a live MedoFlow appointment is dropped; a merged interval is kept, which errs towards blocking, and blocking is the safe direction.
- Busy windows can be up to five minutes stale, so a slot booked in Google seconds earlier may still be offered. The MedoFlow overlap constraint still prevents double-booking MedoFlow's own appointments.
- Google's testing-mode refresh tokens expire after seven days until the OAuth app is verified, so early testers will reconnect weekly.
- A clinic that requires a BAA covering Calendar must leave the feature off until Google Workspace BAA coverage is obtained.

## Alternatives considered

- **A dedicated "MedoFlow" secondary calendar** instead of the primary one. Cleaner to remove and narrower in scope, and it was the engineering recommendation; the product decision was the primary calendar, so cleanup on disconnect deletes the events we created instead.
- **`events.list` for inbound**, which would give richer context. Rejected: it hands us event titles we must then be trusted to discard, and it needs its own all-day and transparency handling. Free/busy removes the risk by construction.
- **A live free/busy call during availability** for perfect freshness. Rejected: it puts a third-party round trip on the booking hot path, which is exactly the P2028 failure mode.
- **Keeping the bespoke token crypto.** Rejected: no key id, no AAD, no rotation, and a plaintext fallback.
- **CalDAV or an ICS feed.** Rejected: no revocation story, and ICS is one-way and cached unpredictably by clients.

## Signatures

| Role             | Name | Date | Signature |
| ---------------- | ---- | ---- | --------- |
| CTO              |      |      |           |
| Security Officer |      |      |           |
