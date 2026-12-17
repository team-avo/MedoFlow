-- F11: a payment link that rides along with an automatically booked follow-up,
-- plus the two clinic settings that decide whether and when it is sent.
--
-- collectPaymentBeforeVisit defaults to false, so every existing clinic keeps
-- behaving exactly as it does now: payment is taken at the desk. The setting
-- never blocks the appointment; a follow-up stays CONFIRMED whether or not the
-- patient pays, which is what the clinic asked for.
ALTER TABLE "Clinic" ADD COLUMN "collectPaymentBeforeVisit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Clinic" ADD COLUMN "paymentLinkLeadHours" INTEGER;

-- What an appointment link lets the patient do. Defaulted to MANAGE so every
-- cancel or rebook link minted by F2 keeps its current meaning.
CREATE TYPE "AppointmentLinkKind" AS ENUM ('MANAGE', 'PAY');

ALTER TABLE "AppointmentLinkToken"
  ADD COLUMN "kind" "AppointmentLinkKind" NOT NULL DEFAULT 'MANAGE';

-- AppointmentLinkToken.appointmentId has never had a foreign key, only an
-- index. The payment-link sweep pre-filters on the appointment's tokens, so
-- the relation has to exist. Drop any orphan first, or the constraint cannot
-- be added: a token whose appointment is gone is dead weight anyway.
DELETE FROM "AppointmentLinkToken" t
  WHERE NOT EXISTS (SELECT 1 FROM "Appointment" a WHERE a."id" = t."appointmentId");

ALTER TABLE "AppointmentLinkToken"
  ADD CONSTRAINT "AppointmentLinkToken_appointmentId_fkey"
  FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
