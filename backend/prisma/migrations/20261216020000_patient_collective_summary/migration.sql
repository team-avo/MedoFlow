-- F12: one rolling AI summary of a patient's whole history with this clinic,
-- with a record of exactly which visits it was built from.
--
-- There was no patient-level AI record anywhere in the schema: AIScribeSession
-- is per visit, and nothing persisted which visits a piece of generated text
-- had seen (timeline.continuity is free text with no visit ids). The
-- provenance this feature needs therefore has to be stored, not derived.

CREATE TYPE "PatientSummaryStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

CREATE TABLE "PatientCollectiveSummary" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    -- PHI: sealed by the Prisma field-encryption extension (utils/fieldCrypto).
    "summary" TEXT,
    -- Deliberately NOT encrypted: an encrypted column cannot be filtered on,
    -- and the point of the provenance is that it can be checked against the
    -- visits it names.
    "coveredVisitIds" TEXT[],
    "coveredFrom" TIMESTAMP(3),
    "coveredTo" TIMESTAMP(3),
    "visitCount" INTEGER NOT NULL DEFAULT 0,
    "aiProvider" TEXT,
    "aiModel" TEXT,
    "generatedAt" TIMESTAMP(3),
    "status" "PatientSummaryStatus" NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientCollectiveSummary_pkey" PRIMARY KEY ("id")
);

-- One per patient per clinic: the regeneration is an upsert on this, which is
-- what makes a repeated approval idempotent rather than piling up summaries.
CREATE UNIQUE INDEX "PatientCollectiveSummary_patientId_clinicId_key"
  ON "PatientCollectiveSummary"("patientId", "clinicId");
CREATE INDEX "PatientCollectiveSummary_clinicId_idx" ON "PatientCollectiveSummary"("clinicId");

ALTER TABLE "PatientCollectiveSummary" ADD CONSTRAINT "PatientCollectiveSummary_clinicId_fkey"
  FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PatientCollectiveSummary" ADD CONSTRAINT "PatientCollectiveSummary_patientId_fkey"
  FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (same policy shape as every other clinic-scoped table).
ALTER TABLE "PatientCollectiveSummary" ENABLE ROW LEVEL SECURITY;
CREATE POLICY medoflow_clinic_isolation ON "PatientCollectiveSummary"
  USING (medoflow_rls_clinic_allowed("clinicId"))
  WITH CHECK (medoflow_rls_clinic_allowed("clinicId"));

-- Without this the app role cannot touch the table at all.
GRANT SELECT, INSERT, UPDATE, DELETE ON "PatientCollectiveSummary" TO medoflow_app;
