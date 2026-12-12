-- CTO-37: Google Calendar becomes two-way. MedoFlow writes minimal-detail
-- appointment events to the doctor's calendar and reads opaque busy windows
-- back to block availability. See docs/adr/0009-google-calendar-two-way-sync.md.

-- GoogleCalendarEvent gains `source` so inbound busy windows and the events we
-- wrote are told apart, and loses `meetLink` with the retired Meet surface.
--
-- The existing rows are a cache of Google Meet events built by the old
-- read-only sync. Nothing consumes them any more (the Meet import, the
-- start-scribe-from-meeting path and the appointment meetLink override all go
-- in this change), and `meetLink` is the only column that gave them meaning.
-- They MUST be removed rather than defaulted: a leftover row would land with
-- source = 'INBOUND_BUSY' and start blocking real booking slots that were
-- never actually busy.
DELETE FROM "GoogleCalendarEvent";

ALTER TABLE "GoogleCalendarEvent" DROP COLUMN "meetLink",
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'INBOUND_BUSY';

-- One event per appointment per connection: this is what makes an outbound
-- push idempotent under retry. Postgres treats NULLs as distinct, so the
-- inbound rows (appointmentId IS NULL) are unconstrained.
CREATE UNIQUE INDEX "GoogleCalendarEvent_connectionId_appointmentId_key" ON "GoogleCalendarEvent"("connectionId", "appointmentId");
CREATE INDEX "GoogleCalendarEvent_providerId_source_startTime_idx" ON "GoogleCalendarEvent"("providerId", "source", "startTime");
CREATE INDEX "GoogleCalendarEvent_clinicId_appointmentId_idx" ON "GoogleCalendarEvent"("clinicId", "appointmentId");

-- GoogleCalendarConnection: soft disconnect plus sync health.
--
-- `accessToken` becomes nullable because disconnect now wipes the tokens in
-- place instead of deleting the row, so the connection history and its audit
-- trail survive. Tokens are sealed by the Prisma field-encryption extension
-- (utils/fieldCrypto) from this change on; the previous bespoke `enc:v1:`
-- values are converted on first read.
ALTER TABLE "GoogleCalendarConnection" ALTER COLUMN "accessToken" DROP NOT NULL;

ALTER TABLE "GoogleCalendarConnection" ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'CONNECTED',
ADD COLUMN     "calendarId" TEXT NOT NULL DEFAULT 'primary',
ADD COLUMN     "lastBusySyncAt" TIMESTAMP(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "disconnectedAt" TIMESTAMP(3);

CREATE INDEX "GoogleCalendarConnection_clinicId_status_idx" ON "GoogleCalendarConnection"("clinicId", "status");
