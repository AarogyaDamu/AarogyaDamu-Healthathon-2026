-- Missing clinical history must remain unknown instead of receiving a
-- fabricated diagnosis year during profile creation.
ALTER TABLE public."PatientProfile"
  ALTER COLUMN "diabetesType" SET DEFAULT 'UNKNOWN',
  ALTER COLUMN "diagnosisYear" DROP DEFAULT;