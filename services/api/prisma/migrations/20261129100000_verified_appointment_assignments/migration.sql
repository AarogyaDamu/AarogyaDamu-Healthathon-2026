-- Forward-only. Existing appointments have no proven consent and remain UNVERIFIED.
DO $$ BEGIN
  IF current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION 'This release requires PostgreSQL 16 or later';
  END IF;
END $$;

ALTER TABLE public."Appointment"
  ADD COLUMN "authorizationKind" TEXT NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN "initiatedById" TEXT,
  ADD COLUMN "authorizationConsentId" TEXT,
  ADD COLUMN "authorizedAt" TIMESTAMP(3);

-- Remove every effective legacy policy for these authorization roots, including
-- names from older installations. Permissive policies combine with OR.
DO $$ DECLARE p RECORD; BEGIN
  FOR p IN SELECT tablename, policyname FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename IN ('DoctorPatientAssignment','Appointment','PatientProfile')
  LOOP EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename); END LOOP;
END $$;

CREATE POLICY assignment_read ON public."DoctorPatientAssignment" FOR SELECT TO aarogyadamu_app
USING ("doctorId" = public.current_app_user_id() OR "patientId" = public.current_app_user_id());
-- No runtime INSERT/UPDATE/DELETE policy. Only the two trusted operations below write assignments.

CREATE FUNCTION public.guard_appointment_authorization() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor TEXT := public.current_app_user_id(); c public."CaregiverConsent"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW."patientId", NEW."doctorId", NEW."bookedById", NEW."authorizationKind", NEW."initiatedById", NEW."authorizationConsentId", NEW."authorizedAt")
       IS DISTINCT FROM ROW(OLD."patientId", OLD."doctorId", OLD."bookedById", OLD."authorizationKind", OLD."initiatedById", OLD."authorizationConsentId", OLD."authorizedAt") THEN
      RAISE EXCEPTION 'Appointment identity and authorization provenance are immutable' USING ERRCODE = '42501';
    END IF;
    IF actor IS NULL AND session_user <> 'aarogyadamu_app' THEN RETURN NEW; END IF;
    IF actor IS NULL THEN RAISE EXCEPTION 'Verified appointment actor required' USING ERRCODE = '42501'; END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF actor = OLD."doctorId" AND EXISTS (SELECT 1 FROM public."User" WHERE id = actor AND "isClinician" AND "isActive") THEN
        IF NOT ((NEW.status = 'CONFIRMED' AND OLD.status IN ('REQUESTED','RESCHEDULED'))
          OR (NEW.status = 'DECLINED' AND OLD.status = 'REQUESTED')
          OR (NEW.status IN ('COMPLETED','MISSED') AND OLD.status = 'CONFIRMED')
          OR (NEW.status IN ('RESCHEDULED','CANCELLED') AND OLD.status IN ('REQUESTED','CONFIRMED','RESCHEDULED'))) THEN
          RAISE EXCEPTION 'Invalid clinician appointment transition' USING ERRCODE = '42501';
        END IF;
      ELSIF (actor = OLD."patientId" OR public.has_caregiver_consent(actor, OLD."patientId", 'MANAGE_CONSULTATIONS'))
        AND NEW.status IN ('CANCELLED','RESCHEDULED') AND OLD.status IN ('REQUESTED','CONFIRMED','RESCHEDULED') THEN
        NULL;
      ELSE RAISE EXCEPTION 'Appointment transition is not authorized' USING ERRCODE = '42501'; END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Never infer provenance for historical/admin fixture inserts. A caller cannot
  -- provide its own proof, even if it can INSERT an appointment through SQL.
  NEW."authorizationKind" := 'UNVERIFIED'; NEW."initiatedById" := NULL;
  NEW."authorizationConsentId" := NULL; NEW."authorizedAt" := NULL;
  IF actor IS NULL AND session_user <> 'aarogyadamu_app' THEN RETURN NEW; END IF;
  IF actor IS NULL OR NEW."bookedById" IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Appointment booker must be the verified actor' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."User" WHERE id = NEW."doctorId" AND "isClinician" AND "isActive") THEN
    RAISE EXCEPTION 'Active target clinician required' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public."User" WHERE id = actor AND "isClinician") THEN
    IF actor <> NEW."doctorId" OR NOT public.is_doctor_assigned_to_patient(actor, NEW."patientId") THEN
      RAISE EXCEPTION 'Clinician scheduling requires their own existing assignment' USING ERRCODE = '42501';
    END IF;
    NEW."authorizationKind" := 'CLINICIAN';
    IF NEW.status <> 'CONFIRMED' THEN RAISE EXCEPTION 'Invalid clinician booking status' USING ERRCODE = '42501'; END IF;
  ELSIF actor = NEW."patientId" THEN
    NEW."authorizationKind" := 'PATIENT';
    IF NEW.status <> 'REQUESTED' THEN RAISE EXCEPTION 'Patient request requires clinician acceptance' USING ERRCODE = '42501'; END IF;
  ELSE
    SELECT cc.* INTO c FROM public."CaregiverConsent" cc JOIN public."User" u ON u.email = cc."caregiverEmail"
      WHERE u.id = actor AND u."isActive" AND cc."patientId" = NEW."patientId" AND cc.status = 'ACTIVE'
      AND (cc."expiresAt" IS NULL OR cc."expiresAt" > CURRENT_TIMESTAMP)
      AND CASE WHEN pg_input_is_valid(cc.permissions, 'jsonb') THEN
        jsonb_typeof(cc.permissions::jsonb) = 'array' AND cc.permissions::jsonb ? 'MANAGE_CONSULTATIONS' ELSE false END
      ORDER BY cc.id LIMIT 1 FOR SHARE OF cc;
    IF c.id IS NULL OR NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION 'Active appointment scheduling consent required' USING ERRCODE = '42501';
    END IF;
    NEW."authorizationKind" := 'CAREGIVER'; NEW."authorizationConsentId" := c.id;
  END IF;
  NEW."initiatedById" := actor; NEW."authorizedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_appointment_authorization() FROM PUBLIC, aarogyadamu_app;
CREATE TRIGGER guard_appointment_authorization BEFORE INSERT OR UPDATE ON public."Appointment"
  FOR EACH ROW EXECUTE FUNCTION public.guard_appointment_authorization();

CREATE FUNCTION public.activate_assignment_on_acceptance() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor TEXT := public.current_app_user_id(); c public."CaregiverConsent"%ROWTYPE;
BEGIN
  IF NEW.status <> 'CONFIRMED' OR OLD.status NOT IN ('REQUESTED','RESCHEDULED') THEN RETURN NEW; END IF;
  IF actor IS NULL AND session_user <> 'aarogyadamu_app' THEN RETURN NEW; END IF;
  IF actor IS DISTINCT FROM NEW."doctorId" OR NOT EXISTS (
    SELECT 1 FROM public."User" WHERE id = actor AND "isClinician" AND "isActive"
  ) THEN RAISE EXCEPTION 'Only the target clinician may accept' USING ERRCODE = '42501'; END IF;
  -- Clinician-created visits can use, but cannot create or reactivate, a relationship.
  IF NEW."authorizationKind" = 'CLINICIAN' AND public.is_doctor_assigned_to_patient(actor, NEW."patientId") THEN RETURN NEW; END IF;
  IF NEW."authorizedAt" IS NULL OR NEW."initiatedById" IS DISTINCT FROM NEW."bookedById" THEN
    RAISE EXCEPTION 'Unverified appointment cannot activate an assignment' USING ERRCODE = '42501';
  END IF;
  IF NEW."authorizationKind" = 'PATIENT' AND NEW."initiatedById" = NEW."patientId" THEN
    IF NOT EXISTS (SELECT 1 FROM public."User" WHERE id = NEW."patientId" AND "isActive" AND NOT "isClinician") THEN
      RAISE EXCEPTION 'Patient authorization is no longer valid' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW."authorizationKind" = 'CAREGIVER' THEN
    SELECT cc.* INTO c FROM public."CaregiverConsent" cc JOIN public."User" u ON u.email = cc."caregiverEmail"
      WHERE cc.id = NEW."authorizationConsentId" AND cc."patientId" = NEW."patientId"
      AND u.id = NEW."initiatedById" AND u."isActive" AND cc.status = 'ACTIVE'
      AND (cc."expiresAt" IS NULL OR cc."expiresAt" > CURRENT_TIMESTAMP)
      AND CASE WHEN pg_input_is_valid(cc.permissions, 'jsonb') THEN
        jsonb_typeof(cc.permissions::jsonb) = 'array' AND cc.permissions::jsonb ? 'MANAGE_CONSULTATIONS' ELSE false END
      FOR SHARE OF cc;
    IF c.id IS NULL THEN RAISE EXCEPTION 'Original caregiver scheduling consent is no longer valid' USING ERRCODE = '42501'; END IF;
  ELSE RAISE EXCEPTION 'Patient-authorized appointment required' USING ERRCODE = '42501'; END IF;
  INSERT INTO public."DoctorPatientAssignment" (id,"doctorId","patientId",status,"activatedAt","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text, NEW."doctorId", NEW."patientId", 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT ("doctorId","patientId") DO UPDATE SET status='ACTIVE', "activatedAt"=CURRENT_TIMESTAMP, "endedAt"=NULL, "updatedAt"=CURRENT_TIMESTAMP;
  INSERT INTO public."AuditLog" (id,"userId","actorId",action,"entityType","entityId",metadata,"createdAt")
    VALUES (gen_random_uuid()::text,NEW."patientId",actor,'ASSIGNMENT_ACTIVATED','Appointment',NEW.id,
      jsonb_build_object('authorizationKind',NEW."authorizationKind",'initiatedById',NEW."initiatedById",'consentId',NEW."authorizationConsentId")::text,CURRENT_TIMESTAMP);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.activate_assignment_on_acceptance() FROM PUBLIC, aarogyadamu_app;
CREATE TRIGGER activate_assignment_on_acceptance AFTER UPDATE OF status ON public."Appointment"
  FOR EACH ROW EXECUTE FUNCTION public.activate_assignment_on_acceptance();

CREATE POLICY appointment_read ON public."Appointment" FOR SELECT TO aarogyadamu_app USING (
  "patientId" = public.current_app_user_id() OR "doctorId" = public.current_app_user_id()
  OR public.has_caregiver_consent(public.current_app_user_id(),"patientId",'VIEW_APPOINTMENTS')
  OR public.has_caregiver_consent(public.current_app_user_id(),"patientId",'MANAGE_CONSULTATIONS'));
CREATE POLICY appointment_insert ON public."Appointment" FOR INSERT TO aarogyadamu_app WITH CHECK (
  "bookedById" = public.current_app_user_id() AND "initiatedById" = public.current_app_user_id()
  AND "authorizationKind" IN ('PATIENT','CAREGIVER','CLINICIAN'));
CREATE POLICY appointment_update ON public."Appointment" FOR UPDATE TO aarogyadamu_app
USING ("patientId" = public.current_app_user_id() OR "doctorId" = public.current_app_user_id()
  OR public.has_caregiver_consent(public.current_app_user_id(),"patientId",'MANAGE_CONSULTATIONS'))
WITH CHECK ("patientId" = public.current_app_user_id() OR "doctorId" = public.current_app_user_id()
  OR public.has_caregiver_consent(public.current_app_user_id(),"patientId",'MANAGE_CONSULTATIONS'));

-- A single narrow operator operation; signed worker claims cannot be minted by SQL clients.
CREATE FUNCTION public.provision_staging_assignment(p_doctor TEXT, p_patient TEXT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT public.is_system_worker('STAGING_BOOTSTRAP_WORKER')
    OR public.current_app_patient_id() IS DISTINCT FROM p_patient
    OR NOT EXISTS (SELECT 1 FROM public."User" WHERE id=p_doctor AND email='dr.rc@aarogyadamu.local' AND "isClinician" AND "isActive")
    OR NOT EXISTS (SELECT 1 FROM public."User" WHERE id=p_patient AND "isActive" AND NOT "isClinician"
      AND (email='pmirge@aarogyadamu.com' OR ("isSyntheticDemo" AND email IN ('demo.patient1@aarogyadamu.local','demo.patient2@aarogyadamu.local','demo.patient3@aarogyadamu.local')))) THEN
    RAISE EXCEPTION 'Staging provisioning is not authorized' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public."DoctorPatientAssignment" (id,"doctorId","patientId",status,"activatedAt","createdAt","updatedAt")
    VALUES (gen_random_uuid()::text,p_doctor,p_patient,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
    ON CONFLICT ("doctorId","patientId") DO UPDATE SET status='ACTIVE',"endedAt"=NULL,"updatedAt"=CURRENT_TIMESTAMP;
  INSERT INTO public."AuditLog" (id,"userId","actorId",action,"entityType","entityId","createdAt")
    VALUES (gen_random_uuid()::text,p_patient,public.current_app_user_id(),'STAGING_ASSIGNMENT_PROVISIONED','DoctorPatientAssignment',p_doctor,CURRENT_TIMESTAMP);
END $$;
REVOKE ALL ON FUNCTION public.provision_staging_assignment(TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.provision_staging_assignment(TEXT,TEXT) TO aarogyadamu_app;

CREATE POLICY profile_read ON public."PatientProfile" FOR SELECT TO aarogyadamu_app USING (
  "userId"=public.current_app_user_id() OR public.is_doctor_assigned_to_patient(public.current_app_user_id(),"userId")
  OR EXISTS (SELECT 1 FROM unnest(ARRAY['VIEW_HEALTH_SUMMARY','VIEW_OBSERVATIONS','VIEW_DOCUMENTS','VIEW_REPORTS','MANAGE_DOCUMENTS','VIEW_APPOINTMENTS','MANAGE_CONSULTATIONS','VIEW_TASKS','MANAGE_TASKS','VIEW_MEDICATIONS','MANAGE_MEDICATIONS']) scope
    WHERE public.has_caregiver_consent(public.current_app_user_id(),"userId",scope))
  OR public.is_system_worker('REGISTRATION_WORKER') OR public.is_system_worker('INVITATION_WORKER')
  OR (public.is_system_worker('DEMO_WORKER') AND "userId"=public.current_app_patient_id()));
CREATE POLICY profile_insert ON public."PatientProfile" FOR INSERT TO aarogyadamu_app WITH CHECK (
  "userId"=public.current_app_user_id() OR public.is_system_worker('REGISTRATION_WORKER') OR public.is_system_worker('INVITATION_WORKER')
  OR (public.is_system_worker('DEMO_WORKER') AND "userId"=public.current_app_patient_id()));
CREATE POLICY profile_update ON public."PatientProfile" FOR UPDATE TO aarogyadamu_app
USING ("userId"=public.current_app_user_id() OR public.is_system_worker('REGISTRATION_WORKER') OR public.is_system_worker('INVITATION_WORKER')
  OR (public.is_system_worker('DEMO_WORKER') AND "userId"=public.current_app_patient_id()))
WITH CHECK ("userId"=public.current_app_user_id() OR public.is_system_worker('REGISTRATION_WORKER') OR public.is_system_worker('INVITATION_WORKER')
  OR (public.is_system_worker('DEMO_WORKER') AND "userId"=public.current_app_patient_id()));
