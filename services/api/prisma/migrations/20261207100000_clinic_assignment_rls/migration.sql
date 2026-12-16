-- Helper to verify an active clinic clinician without being blocked by PracticeMembership RLS
CREATE OR REPLACE FUNCTION public.is_active_clinic_doctor(p_doctor TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."PracticeMembership" pm
    JOIN public."User" u ON u.id = pm."userId"
    WHERE pm."userId" = p_doctor
      AND pm."isActive" = true
      AND pm."role" IN ('OWNER', 'DOCTOR')
      AND u."isClinician" = true
      AND u."isActive" = true
  );
$$;
REVOKE ALL ON FUNCTION public.is_active_clinic_doctor(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_clinic_doctor(TEXT) TO aarogyadamu_app;

CREATE OR REPLACE FUNCTION public.is_active_non_clinician_patient(p_patient TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."User" u
    WHERE u.id = p_patient
      AND u."isClinician" = false
      AND u."isActive" = true
  );
$$;
REVOKE ALL ON FUNCTION public.is_active_non_clinician_patient(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_non_clinician_patient(TEXT) TO aarogyadamu_app;

-- Allow INVITATION_WORKER (used strictly by verified clinic PracticeService flows)
-- to read, create, and update DoctorPatientAssignment for active clinic clinicians and non-clinician patients.
DROP POLICY IF EXISTS assignment_clinic_worker_select ON public."DoctorPatientAssignment";
CREATE POLICY assignment_clinic_worker_select ON public."DoctorPatientAssignment"
  FOR SELECT TO aarogyadamu_app
  USING (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_clinic_doctor("doctorId")
  );

DROP POLICY IF EXISTS assignment_clinic_worker_insert ON public."DoctorPatientAssignment";
CREATE POLICY assignment_clinic_worker_insert ON public."DoctorPatientAssignment"
  FOR INSERT TO aarogyadamu_app
  WITH CHECK (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_clinic_doctor("doctorId")
    AND public.is_active_non_clinician_patient("patientId")
  );

DROP POLICY IF EXISTS assignment_clinic_worker_update ON public."DoctorPatientAssignment";
CREATE POLICY assignment_clinic_worker_update ON public."DoctorPatientAssignment"
  FOR UPDATE TO aarogyadamu_app
  USING (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_clinic_doctor("doctorId")
  )
  WITH CHECK (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_clinic_doctor("doctorId")
  );

-- Allow assigned doctors/actors to read back CareNotifications they create for their patients (needed for INSERT RETURNING).
DROP POLICY IF EXISTS care_notification_select_policy ON public."CareNotification";
CREATE POLICY care_notification_select_policy ON public."CareNotification"
  FOR SELECT TO aarogyadamu_app
  USING (
    "userId" = public.current_app_user_id()
    OR "patientId" = public.current_app_user_id()
    OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
  );
