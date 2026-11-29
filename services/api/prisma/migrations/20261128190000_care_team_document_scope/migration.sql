-- Forward-only care-team authorization hardening. Replace the existing
-- permissive policies themselves: a second permissive policy would OR with them.
ALTER TABLE public."PatientCareTeamMember" ADD COLUMN "expiresAt" TIMESTAMP(3);

-- Match the evaluator's array-only consent semantics. JSON objects also support
-- the jsonb '?' operator, so containment alone is not a valid scope check.
CREATE OR REPLACE FUNCTION public.has_caregiver_consent(p_caregiver_user TEXT, p_patient TEXT, p_permission TEXT)
RETURNS BOOLEAN AS $$
DECLARE v_caller TEXT;
BEGIN
  IF p_permission IS NULL OR trim(p_permission) = '' OR p_permission = '%' OR p_permission = '_'
     OR p_permission LIKE '%\%%' THEN RETURN FALSE; END IF;
  v_caller := public.current_app_user_id();
  IF v_caller IS NULL OR v_caller = '' OR (p_caregiver_user IS NOT NULL AND p_caregiver_user <> v_caller) THEN RETURN FALSE; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public."CaregiverConsent" cc JOIN public."User" u ON u.email = cc."caregiverEmail"
    WHERE u.id = v_caller AND cc."patientId" = p_patient AND cc."status" = 'ACTIVE'
      AND (cc."expiresAt" IS NULL OR cc."expiresAt" > CURRENT_TIMESTAMP)
      AND CASE WHEN cc."permissions" IS NULL OR cc."permissions" = '' OR NOT pg_input_is_valid(cc."permissions", 'jsonb') THEN FALSE
        ELSE jsonb_typeof(cc."permissions"::jsonb) = 'array' AND (cc."permissions"::jsonb ? p_permission) END
  );
EXCEPTION WHEN OTHERS THEN RETURN FALSE;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp;

-- A signed patient context identifies a target; it is not itself a consent.
DROP POLICY IF EXISTS cgm_device_select_policy ON public."CgmDeviceConnection";
CREATE POLICY cgm_device_select_policy ON public."CgmDeviceConnection" FOR SELECT TO aarogyadamu_app
USING (
  "patientId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
  OR ("patientId" = public.current_app_patient_id() AND (
    public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_OBSERVATIONS')
    OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_HEALTH_SUMMARY')
    OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'MANAGE_OBSERVATIONS')
  ))
);
DROP POLICY IF EXISTS cgm_reading_select_policy ON public."CgmGlucoseReading";
CREATE POLICY cgm_reading_select_policy ON public."CgmGlucoseReading" FOR SELECT TO aarogyadamu_app
USING (
  "patientId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
  OR ("patientId" = public.current_app_patient_id() AND (
    public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_OBSERVATIONS')
    OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_HEALTH_SUMMARY')
    OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'MANAGE_OBSERVATIONS')
  ))
);

-- OCR jobs inherit visibility from the matching patient document, rather than
-- treating a signed target identifier as an authorization grant.
DROP POLICY IF EXISTS ocr_job_select_policy ON public."OcrProcessingJob";
CREATE POLICY ocr_job_select_policy ON public."OcrProcessingJob" FOR SELECT TO aarogyadamu_app
USING (EXISTS (
  SELECT 1 FROM public."HealthDocument" d
  WHERE d.id = "OcrProcessingJob"."documentId" AND d."userId" = "OcrProcessingJob"."patientId"
));

DROP POLICY IF EXISTS clinical_review_select_policy ON public."ClinicalReviewEncounter";
CREATE POLICY clinical_review_select_policy ON public."ClinicalReviewEncounter" FOR SELECT TO aarogyadamu_app
USING (
  "patientId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
  OR ("patientId" = public.current_app_patient_id() AND (
    public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_CONSULTATIONS')
    OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'VIEW_APPOINTMENTS')
    OR public.has_caregiver_consent(public.current_app_user_id(), "patientId", 'MANAGE_CONSULTATIONS')
  ))
);
DROP POLICY IF EXISTS doc_insert_policy ON public."HealthDocument";
CREATE POLICY doc_insert_policy ON public."HealthDocument" FOR INSERT TO aarogyadamu_app
WITH CHECK (
  "userId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
  OR (("userId" = public.current_app_patient_id() OR public.current_app_patient_id() IS NULL)
      AND public.has_caregiver_consent(public.current_app_user_id(), "userId", 'MANAGE_DOCUMENTS'))
  OR (public.is_system_worker('DEMO_WORKER') AND "userId" = public.current_app_patient_id()
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id = "userId" AND u."isSyntheticDemo" = true))
  OR public.is_patient_in_bulk_allowlist("userId")
);

DROP POLICY IF EXISTS doc_select_policy ON public."HealthDocument";
CREATE POLICY doc_select_policy ON public."HealthDocument" FOR SELECT TO aarogyadamu_app
USING (
  "userId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
  OR EXISTS (
    SELECT 1 FROM public."PatientCareTeamMember" m
    JOIN public."User" u ON u.id = m."userId" AND u."isClinician" = true
    WHERE m."userId" = public.current_app_user_id() AND m."patientId" = "HealthDocument"."userId"
      AND m."status" = 'ACTIVE' AND (m."expiresAt" IS NULL OR m."expiresAt" > CURRENT_TIMESTAMP)
      AND m."role" IN ('DOCTOR', 'NURSE', 'DIABETES_EDUCATOR', 'CARE_COORDINATOR')
  )
  OR (("userId" = public.current_app_patient_id() OR public.current_app_patient_id() IS NULL)
      AND (public.has_caregiver_consent(public.current_app_user_id(), "userId", 'VIEW_DOCUMENTS')
        OR public.has_caregiver_consent(public.current_app_user_id(), "userId", 'VIEW_REPORTS')
        OR public.has_caregiver_consent(public.current_app_user_id(), "userId", 'MANAGE_DOCUMENTS')))
  OR (public.is_system_worker('DEMO_WORKER') AND "userId" = public.current_app_patient_id()
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id = "userId" AND u."isSyntheticDemo" = true))
  OR public.is_patient_in_bulk_allowlist("userId")
);

DROP POLICY IF EXISTS doc_update_policy ON public."HealthDocument";
CREATE POLICY doc_update_policy ON public."HealthDocument" FOR UPDATE TO aarogyadamu_app
USING (
  "userId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
  OR (public.is_system_worker('DEMO_WORKER') AND "userId" = public.current_app_patient_id()
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id = "userId" AND u."isSyntheticDemo" = true))
)
WITH CHECK (
  "userId" = public.current_app_user_id()
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
  OR (public.is_system_worker('DEMO_WORKER') AND "userId" = public.current_app_patient_id()
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id = "userId" AND u."isSyntheticDemo" = true))
);

-- The audit read branch must not turn document viewing into audit-history access.
DROP POLICY IF EXISTS audit_log_read_policy ON public."AuditLog";
CREATE POLICY audit_log_read_policy ON public."AuditLog" FOR SELECT TO aarogyadamu_app
USING (
  "userId" = public.current_app_user_id()
  OR (public.current_app_audit_event_id() IS NOT NULL AND "id" = public.current_app_audit_event_id()
      AND ((public.current_app_user_id() IS NOT NULL AND "actorId" = public.current_app_user_id())
        OR (public.is_system_worker('AUDIT_RECORDER') AND "actorId" = 'SYSTEM_AUDIT_RECORDER'
            AND public.current_app_patient_id() IS NOT NULL AND "userId" = public.current_app_patient_id())))
  OR ("userId" IS NOT NULL AND public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId"))
  OR (public.is_system_worker('DEMO_WORKER') AND "userId" = public.current_app_patient_id()
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id = "userId" AND u."isSyntheticDemo" = true))
  OR public.is_patient_in_bulk_allowlist("userId")
);

-- Preserve actor-bound audit recording while rejecting unsupported care-team
-- roles. A signed audit worker remains able to record scoped events.
DROP POLICY IF EXISTS audit_log_insert_policy ON public."AuditLog";
CREATE POLICY audit_log_insert_policy ON public."AuditLog" FOR INSERT TO aarogyadamu_app
WITH CHECK (
  ("actorId" = public.current_app_user_id() AND (
    "userId" = public.current_app_user_id()
    OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
    OR EXISTS (SELECT 1 FROM public."PatientCareTeamMember" m JOIN public."User" u ON u.id = m."userId" AND u."isClinician" = true
      WHERE m."userId" = public.current_app_user_id() AND m."patientId" = "AuditLog"."userId" AND m."status" = 'ACTIVE'
        AND (m."expiresAt" IS NULL OR m."expiresAt" > CURRENT_TIMESTAMP)
        AND m."role" IN ('DOCTOR', 'NURSE', 'DIABETES_EDUCATOR', 'CARE_COORDINATOR'))
    OR (("userId" = public.current_app_patient_id() OR public.current_app_patient_id() IS NULL)
      AND EXISTS (SELECT 1 FROM public."CaregiverConsent" cc JOIN public."User" u ON u.email = cc."caregiverEmail"
        WHERE u.id = public.current_app_user_id() AND cc."patientId" = "AuditLog"."userId"
          AND cc."status" = 'ACTIVE' AND (cc."expiresAt" IS NULL OR cc."expiresAt" > CURRENT_TIMESTAMP)
          AND CASE WHEN pg_input_is_valid(cc."permissions", 'jsonb') THEN jsonb_typeof(cc."permissions"::jsonb) = 'array' ELSE false END)
      AND EXISTS (SELECT 1 FROM unnest(ARRAY[
        'VIEW_OBSERVATIONS','VIEW_HEALTH_SUMMARY','MANAGE_OBSERVATIONS','VIEW_TASKS','MANAGE_TASKS',
        'COMPLETE_TASKS_ON_BEHALF','VIEW_CONSULTATIONS','VIEW_APPOINTMENTS','MANAGE_CONSULTATIONS',
        'VIEW_DOCUMENTS','VIEW_REPORTS','MANAGE_DOCUMENTS','SHARE_RECORDS','VIEW_CARE_PLAN',
        'VIEW_HEALTH_TIMELINE','MANAGE_CARE_PLAN','VIEW_MEDICATIONS','VIEW_MEDICATION_ADHERENCE',
        'MANAGE_MEDICATIONS','LOG_ADHERENCE','VIEW_LIFESTYLE','MANAGE_LIFESTYLE','VIEW_NOTIFICATIONS',
        'VIEW_REMINDERS','MANAGE_REMINDERS','VIEW_EMERGENCY','MANAGE_EMERGENCY','RECEIVE_ALERTS','LOG_ON_BEHALF'
      ]::text[]) p(permission) WHERE public.has_caregiver_consent(public.current_app_user_id(), "AuditLog"."userId", p.permission)))
  ))
  OR (public.is_system_worker('AUDIT_RECORDER')
    AND ((public.current_app_user_id() IS NOT NULL AND "actorId" = public.current_app_user_id())
      OR (public.current_app_user_id() IS NULL AND "actorId" = 'SYSTEM_AUDIT_RECORDER'
        AND public.current_app_patient_id() IS NOT NULL AND "userId" = public.current_app_patient_id()))
    AND ("userId" = public.current_app_user_id()
      OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
      OR EXISTS (SELECT 1 FROM public."PatientCareTeamMember" m JOIN public."User" u ON u.id = m."userId" AND u."isClinician" = true
        WHERE m."userId" = public.current_app_user_id() AND m."patientId" = "AuditLog"."userId" AND m."status" = 'ACTIVE'
          AND (m."expiresAt" IS NULL OR m."expiresAt" > CURRENT_TIMESTAMP)
          AND m."role" IN ('DOCTOR', 'NURSE', 'DIABETES_EDUCATOR', 'CARE_COORDINATOR'))
      OR (EXISTS (SELECT 1 FROM public."CaregiverConsent" cc JOIN public."User" u ON u.email = cc."caregiverEmail"
        WHERE u.id = public.current_app_user_id() AND cc."patientId" = "AuditLog"."userId"
          AND cc."status" = 'ACTIVE' AND (cc."expiresAt" IS NULL OR cc."expiresAt" > CURRENT_TIMESTAMP)
          AND CASE WHEN pg_input_is_valid(cc."permissions", 'jsonb') THEN jsonb_typeof(cc."permissions"::jsonb) = 'array' ELSE false END)
      AND EXISTS (SELECT 1 FROM unnest(ARRAY[
        'VIEW_OBSERVATIONS','VIEW_HEALTH_SUMMARY','MANAGE_OBSERVATIONS','VIEW_TASKS','MANAGE_TASKS',
        'COMPLETE_TASKS_ON_BEHALF','VIEW_CONSULTATIONS','VIEW_APPOINTMENTS','MANAGE_CONSULTATIONS',
        'VIEW_DOCUMENTS','VIEW_REPORTS','MANAGE_DOCUMENTS','SHARE_RECORDS','VIEW_CARE_PLAN',
        'VIEW_HEALTH_TIMELINE','MANAGE_CARE_PLAN','VIEW_MEDICATIONS','VIEW_MEDICATION_ADHERENCE',
        'MANAGE_MEDICATIONS','LOG_ADHERENCE','VIEW_LIFESTYLE','MANAGE_LIFESTYLE','VIEW_NOTIFICATIONS',
        'VIEW_REMINDERS','MANAGE_REMINDERS','VIEW_EMERGENCY','MANAGE_EMERGENCY','RECEIVE_ALERTS','LOG_ON_BEHALF'
      ]::text[]) p(permission) WHERE public.has_caregiver_consent(public.current_app_user_id(), "AuditLog"."userId", p.permission)))
      OR (public.current_app_patient_id() IS NOT NULL AND "userId" = public.current_app_patient_id())))
  OR (((public.is_system_worker('DEMO_WORKER') AND "userId" = public.current_app_patient_id()
      AND EXISTS (SELECT 1 FROM public."User" u WHERE u.id = "AuditLog"."userId" AND u."isSyntheticDemo" = true))
      OR public.is_patient_in_bulk_allowlist("userId"))
    AND ((public.current_app_user_id() IS NOT NULL AND "actorId" = public.current_app_user_id())
      OR (public.current_app_user_id() IS NULL AND "actorId" = 'DEMO_WORKER')))
);
