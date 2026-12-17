-- F18 + F10: what kind of visit this is, and which visit a follow-up came out of.
--
-- These are one migration because they are one piece of work. F18 wants a
-- visit type for reporting; F10 wants to show that an appointment is a
-- follow-up. The FOLLOW_UP member of the enum answers both, so building them
-- separately would have meant two markers for the same fact.
--
-- Before this, nothing on Appointment said where a follow-up came from. The
-- only trace was FollowUpProposal.bookedAppointmentId, a bare String with no
-- relation, no foreign key and no index, which nothing in the codebase ever
-- read in reverse. bookProposal wrote bookingSource = 'PROVIDER' on the new
-- appointment, which is indistinguishable from any other booking a doctor
-- makes.

CREATE TYPE "VisitType" AS ENUM ('CONSULTATION', 'PROCEDURE', 'FOLLOW_UP');

ALTER TABLE "Appointment"
  ADD COLUMN "visitType" "VisitType" NOT NULL DEFAULT 'CONSULTATION',
  ADD COLUMN "followUpForId" TEXT;

-- One visit can spawn several follow-ups over the course of a course of care,
-- so this is a plain index, not the unique one rescheduledFromId carries.
CREATE INDEX "Appointment_followUpForId_idx" ON "Appointment"("followUpForId");
CREATE INDEX "Appointment_clinicId_visitType_idx" ON "Appointment"("clinicId", "visitType");

-- SET NULL, not CASCADE: losing the originating visit must not delete the
-- follow-up that was booked off it. The appointment stays, it simply stops
-- knowing its origin.
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_followUpForId_fkey"
  FOREIGN KEY ("followUpForId") REFERENCES "Appointment"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- The reverse lookup this migration's backfill needs, and which the proposal
-- table has been missing since it was created.
CREATE INDEX "FollowUpProposal_bookedAppointmentId_idx"
  ON "FollowUpProposal"("bookedAppointmentId");

-- Backfill. Every follow-up already booked through note approval is recorded
-- on the proposal, so those appointments can be labelled now rather than only
-- the ones booked from here on. Without this, a clinic that has been using
-- the follow-up flow would see the badge appear only on new bookings and
-- would reasonably read the older ones as first visits.
--
-- The join is on the proposal's own appointmentId for the origin: that is the
-- visit the follow-up was proposed during.
UPDATE "Appointment" AS a
SET "visitType" = 'FOLLOW_UP',
    "followUpForId" = p."appointmentId"
FROM "FollowUpProposal" AS p
WHERE p."bookedAppointmentId" = a."id"
  AND p."status" = 'CONFIRMED'
  AND p."bookedAppointmentId" IS NOT NULL
  -- Guard against a proposal whose originating visit has since been deleted:
  -- the FK would refuse the row and take the whole migration with it.
  AND EXISTS (SELECT 1 FROM "Appointment" o WHERE o."id" = p."appointmentId")
  -- And against a proposal pointing at itself, which would make a cycle.
  AND p."appointmentId" <> a."id";
