-- F2: the follow-up visit the provider and patient agreed out loud, with the
-- slot held for it until the note is approved.
--
-- The hold itself is a plain SlotHold row, so the existing advisory locks,
-- in-lock availability re-validation and the 5-minute expiry sweep all apply
-- to a follow-up hold unchanged.

CREATE TYPE "FollowUpProposalStatus" AS ENUM ('PENDING', 'CONFIRMED', 'DISMISSED');

CREATE TABLE "FollowUpProposal" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "aiScribeSessionId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "intervalDays" INTEGER NOT NULL,
    -- PHI: sealed by the Prisma field-encryption extension (utils/fieldCrypto).
    "rawText" TEXT,
    "proposedStart" TIMESTAMP(3) NOT NULL,
    "proposedEnd" TIMESTAMP(3) NOT NULL,
    "slotHoldId" TEXT,
    "lastError" TEXT,
    "status" "FollowUpProposalStatus" NOT NULL DEFAULT 'PENDING',
    "bookedAppointmentId" TEXT,
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FollowUpProposal_pkey" PRIMARY KEY ("id")
);

-- One proposal per scribe session: this is what makes the queue step idempotent
-- under retry.
CREATE UNIQUE INDEX "FollowUpProposal_aiScribeSessionId_key" ON "FollowUpProposal"("aiScribeSessionId");
CREATE INDEX "FollowUpProposal_clinicId_idx" ON "FollowUpProposal"("clinicId");
CREATE INDEX "FollowUpProposal_clinicId_status_idx" ON "FollowUpProposal"("clinicId", "status");
CREATE INDEX "FollowUpProposal_patientId_idx" ON "FollowUpProposal"("patientId");

ALTER TABLE "FollowUpProposal" ADD CONSTRAINT "FollowUpProposal_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FollowUpProposal" ADD CONSTRAINT "FollowUpProposal_aiScribeSessionId_fkey" FOREIGN KEY ("aiScribeSessionId") REFERENCES "AIScribeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FollowUpProposal" ADD CONSTRAINT "FollowUpProposal_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FollowUpProposal" ADD CONSTRAINT "FollowUpProposal_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-level security (same policy shape as 20261013020000 / 20261017000000).
ALTER TABLE "FollowUpProposal" ENABLE ROW LEVEL SECURITY;
CREATE POLICY medoflow_clinic_isolation ON "FollowUpProposal"
  USING (medoflow_rls_clinic_allowed("clinicId"))
  WITH CHECK (medoflow_rls_clinic_allowed("clinicId"));

-- Without this the app role cannot touch the table at all.
GRANT SELECT, INSERT, UPDATE, DELETE ON "FollowUpProposal" TO medoflow_app;
