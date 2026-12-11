-- F2: the patient's own link to cancel or rebook a booked follow-up.
-- Only a SHA-256 hash of the token is stored; the opener must be the patient
-- the appointment belongs to.
CREATE TABLE "AppointmentLinkToken" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppointmentLinkToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppointmentLinkToken_tokenHash_key" ON "AppointmentLinkToken"("tokenHash");
CREATE INDEX "AppointmentLinkToken_clinicId_idx" ON "AppointmentLinkToken"("clinicId");
CREATE INDEX "AppointmentLinkToken_appointmentId_idx" ON "AppointmentLinkToken"("appointmentId");

ALTER TABLE "AppointmentLinkToken" ADD CONSTRAINT "AppointmentLinkToken_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppointmentLinkToken" ENABLE ROW LEVEL SECURITY;
CREATE POLICY medoflow_clinic_isolation ON "AppointmentLinkToken"
  USING (medoflow_rls_clinic_allowed("clinicId"))
  WITH CHECK (medoflow_rls_clinic_allowed("clinicId"));

GRANT SELECT, INSERT, UPDATE, DELETE ON "AppointmentLinkToken" TO medoflow_app;
