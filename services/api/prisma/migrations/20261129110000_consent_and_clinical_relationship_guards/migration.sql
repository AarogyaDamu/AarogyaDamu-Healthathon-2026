-- Consent acceptance must not let a caregiver expand the patient-issued scopes.
CREATE FUNCTION public.guard_consent_authorization_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor TEXT := public.current_app_user_id();
BEGIN
  IF ROW(NEW."patientId",NEW."caregiverEmail") IS DISTINCT FROM ROW(OLD."patientId",OLD."caregiverEmail") THEN
    RAISE EXCEPTION 'Consent identity is immutable' USING ERRCODE = '42501';
  END IF;
  IF actor IS NULL AND session_user <> 'aarogyadamu_app' THEN RETURN NEW; END IF;
  IF actor = OLD."patientId" THEN RETURN NEW; END IF;
  IF actor IS NULL OR (to_jsonb(NEW) - ARRAY['status','lastAccessedAt','updatedAt'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','lastAccessedAt','updatedAt']) THEN
    RAISE EXCEPTION 'Caregiver cannot change patient-issued consent scopes' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_consent_authorization_fields() FROM PUBLIC, aarogyadamu_app;
CREATE TRIGGER guard_consent_authorization_fields BEFORE UPDATE ON public."CaregiverConsent"
  FOR EACH ROW EXECUTE FUNCTION public.guard_consent_authorization_fields();

-- Historic note guards accepted an appointment as a treatment relationship.
-- Require the clinician's own verified assignment even for legacy appointments.
CREATE FUNCTION public.guard_consultation_treating_relationship() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor TEXT := public.current_app_user_id();
BEGIN
  IF actor IS NULL AND session_user <> 'aarogyadamu_app' THEN RETURN NEW; END IF;
  IF NEW."clinicianId" IS NOT NULL AND actor = NEW."clinicianId"
    AND NEW."userId" IS DISTINCT FROM actor
    AND NOT public.is_doctor_assigned_to_patient(actor,NEW."userId") THEN
    RAISE EXCEPTION 'Consultation requires the treating clinician own active assignment' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_consultation_treating_relationship() FROM PUBLIC, aarogyadamu_app;
CREATE TRIGGER guard_consultation_treating_relationship BEFORE INSERT OR UPDATE ON public."ConsultationNote"
  FOR EACH ROW EXECUTE FUNCTION public.guard_consultation_treating_relationship();
