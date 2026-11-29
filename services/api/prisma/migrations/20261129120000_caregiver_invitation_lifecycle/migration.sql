-- Preserve designated-recipient acceptance metadata while keeping all patient-
-- issued authorization fields immutable to caregivers. No new RLS grant.
CREATE OR REPLACE FUNCTION public.guard_consent_authorization_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor TEXT := public.current_app_user_id();
BEGIN
  IF ROW(NEW."patientId",NEW."caregiverEmail") IS DISTINCT FROM ROW(OLD."patientId",OLD."caregiverEmail") THEN
    RAISE EXCEPTION 'Consent identity is immutable' USING ERRCODE = '42501';
  END IF;
  IF actor IS NULL AND session_user <> 'aarogyadamu_app' THEN RETURN NEW; END IF;
  IF actor = OLD."patientId" THEN RETURN NEW; END IF;
  IF actor IS NULL OR (to_jsonb(NEW) - ARRAY['status','lastAccessedAt','updatedAt','acceptedAt','activeGrantKey','invitationToken'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','lastAccessedAt','updatedAt','acceptedAt','activeGrantKey','invitationToken']) THEN
    RAISE EXCEPTION 'Caregiver cannot change patient-issued consent scopes' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
