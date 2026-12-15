-- Appointment scheduledAt has historically represented a UTC instant in a
-- PostgreSQL timestamp-without-time-zone column. Preserve that interpretation
-- while changing the storage type to timestamptz.
ALTER TABLE "Appointment"
  ALTER COLUMN "scheduledAt" TYPE TIMESTAMPTZ(3)
  USING "scheduledAt" AT TIME ZONE 'UTC';

ALTER TABLE "Appointment"
  ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'Asia/Kolkata';

ALTER TABLE "DoctorAvailability"
  ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'Asia/Kolkata';
