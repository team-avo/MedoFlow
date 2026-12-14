-- F1: patient forms. Onboarding (once per clinic, carries recording consent),
-- per-doctor intake forms sent before visits, the link that carries them, and
-- the clinic setting that locks the consultation room until onboarding is done.

-- CreateEnum
CREATE TYPE "FormKind" AS ENUM ('GENERAL', 'ONBOARDING', 'INTAKE');

-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN     "requireOnboardingForm" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "FormTemplate" ADD COLUMN     "kind" "FormKind" NOT NULL DEFAULT 'GENERAL',
ADD COLUMN     "leadMinutes" INTEGER,
ADD COLUMN     "providerId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mustSetPassword" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "FormRequest" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "kind" "FormKind" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "channel" TEXT,
    "sentAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "responseId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FormRequest_tokenHash_key" ON "FormRequest"("tokenHash");

-- CreateIndex
CREATE INDEX "FormRequest_clinicId_idx" ON "FormRequest"("clinicId");

-- CreateIndex
CREATE INDEX "FormRequest_patientId_idx" ON "FormRequest"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "FormRequest_appointmentId_templateId_key" ON "FormRequest"("appointmentId", "templateId");

-- CreateIndex
CREATE INDEX "FormTemplate_providerId_idx" ON "FormTemplate"("providerId");

-- AddForeignKey
ALTER TABLE "FormTemplate" ADD CONSTRAINT "FormTemplate_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormRequest" ADD CONSTRAINT "FormRequest_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormRequest" ADD CONSTRAINT "FormRequest_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormRequest" ADD CONSTRAINT "FormRequest_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "FormTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormRequest" ADD CONSTRAINT "FormRequest_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One active onboarding form per clinic, and one active intake form per
-- doctor. Partial, so a disabled form never blocks its replacement.
CREATE UNIQUE INDEX "FormTemplate_one_active_onboarding_per_clinic"
  ON "FormTemplate"("clinicId") WHERE "kind" = 'ONBOARDING' AND "isActive";
CREATE UNIQUE INDEX "FormTemplate_one_active_intake_per_provider"
  ON "FormTemplate"("providerId") WHERE "kind" = 'INTAKE' AND "isActive";

-- An intake form names its doctor and lead time; no other kind does.
ALTER TABLE "FormTemplate" ADD CONSTRAINT "FormTemplate_intake_shape_check" CHECK (
  ("kind" = 'INTAKE' AND "providerId" IS NOT NULL AND "leadMinutes" BETWEEN 15 AND 120)
  OR ("kind" <> 'INTAKE' AND "providerId" IS NULL AND "leadMinutes" IS NULL)
);

ALTER TABLE "FormRequest" ENABLE ROW LEVEL SECURITY;
CREATE POLICY medoflow_clinic_isolation ON "FormRequest"
  USING (medoflow_rls_clinic_allowed("clinicId"))
  WITH CHECK (medoflow_rls_clinic_allowed("clinicId"));

GRANT SELECT, INSERT, UPDATE, DELETE ON "FormRequest" TO medoflow_app;
