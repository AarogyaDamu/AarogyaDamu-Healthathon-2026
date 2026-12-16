-- Add idempotencyKey to CareNotification
ALTER TABLE "CareNotification" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "CareNotification_idempotencyKey_key" ON "CareNotification"("idempotencyKey");

-- Create Prescription table
CREATE TABLE IF NOT EXISTS "Prescription" (
  "id" TEXT NOT NULL,
  "prescriptionNumber" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "doctorId" TEXT NOT NULL,
  "practiceId" TEXT,
  "consultationNoteId" TEXT,
  "healthDocumentId" TEXT,
  "clinicName" TEXT,
  "facilityName" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "itemsJson" TEXT NOT NULL,
  "notes" TEXT,
  "reasonForChange" TEXT,
  "supersedesId" TEXT,
  "issuedAt" TIMESTAMP(3),
  "approvedAt" TIMESTAMP(3),
  "approvedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Prescription_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Prescription_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Prescription_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "Prescription_prescriptionNumber_key" ON "Prescription"("prescriptionNumber");
CREATE INDEX IF NOT EXISTS "Prescription_patientId_status_issuedAt_idx" ON "Prescription"("patientId", "status", "issuedAt");
CREATE INDEX IF NOT EXISTS "Prescription_doctorId_createdAt_idx" ON "Prescription"("doctorId", "createdAt");
CREATE INDEX IF NOT EXISTS "Prescription_consultationNoteId_idx" ON "Prescription"("consultationNoteId");
CREATE INDEX IF NOT EXISTS "Prescription_healthDocumentId_idx" ON "Prescription"("healthDocumentId");

-- Create NotificationOutbox table
CREATE TABLE IF NOT EXISTS "NotificationOutbox" (
  "id" TEXT NOT NULL,
  "notificationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "providerTicketId" TEXT,
  "receiptStatus" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NotificationOutbox_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "CareNotification"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "NotificationOutbox_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "NotificationOutbox_status_nextAttemptAt_idx" ON "NotificationOutbox"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "NotificationOutbox_userId_status_idx" ON "NotificationOutbox"("userId", "status");
CREATE INDEX IF NOT EXISTS "NotificationOutbox_notificationId_idx" ON "NotificationOutbox"("notificationId");

-- Grants to restricted runtime role
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."Prescription" TO aarogyadamu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."NotificationOutbox" TO aarogyadamu_app;

-- Enable & Force RLS on Prescription
ALTER TABLE public."Prescription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Prescription" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS prescription_select_policy ON public."Prescription";
CREATE POLICY prescription_select_policy ON public."Prescription"
  FOR SELECT TO aarogyadamu_app
  USING (
    ("doctorId" = public.current_app_user_id())
    OR (
      "status" <> 'DRAFT'
      AND (
        "patientId" = public.current_app_user_id()
        OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
        OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_MEDICATIONS')
      )
    )
  );

DROP POLICY IF EXISTS prescription_insert_policy ON public."Prescription";
CREATE POLICY prescription_insert_policy ON public."Prescription"
  FOR INSERT TO aarogyadamu_app
  WITH CHECK (
    "doctorId" = public.current_app_user_id()
    AND public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
  );

DROP POLICY IF EXISTS prescription_update_policy ON public."Prescription";
CREATE POLICY prescription_update_policy ON public."Prescription"
  FOR UPDATE TO aarogyadamu_app
  USING ("doctorId" = public.current_app_user_id())
  WITH CHECK ("doctorId" = public.current_app_user_id());

-- Enable & Force RLS on NotificationOutbox
ALTER TABLE public."NotificationOutbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."NotificationOutbox" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_outbox_select_policy ON public."NotificationOutbox";
CREATE POLICY notification_outbox_select_policy ON public."NotificationOutbox"
  FOR SELECT TO aarogyadamu_app
  USING (
    "userId" = public.current_app_user_id()
    OR public.is_system_worker('NOTIFICATION_WORKER')
  );

DROP POLICY IF EXISTS notification_outbox_insert_policy ON public."NotificationOutbox";
CREATE POLICY notification_outbox_insert_policy ON public."NotificationOutbox"
  FOR INSERT TO aarogyadamu_app
  WITH CHECK (
    "userId" = public.current_app_user_id()
    OR public.is_system_worker('NOTIFICATION_WORKER')
    OR public.is_system_worker('AUDIT_RECORDER')
  );

DROP POLICY IF EXISTS notification_outbox_update_policy ON public."NotificationOutbox";
CREATE POLICY notification_outbox_update_policy ON public."NotificationOutbox"
  FOR UPDATE TO aarogyadamu_app
  USING (
    "userId" = public.current_app_user_id()
    OR public.is_system_worker('NOTIFICATION_WORKER')
  )
  WITH CHECK (
    "userId" = public.current_app_user_id()
    OR public.is_system_worker('NOTIFICATION_WORKER')
  );

