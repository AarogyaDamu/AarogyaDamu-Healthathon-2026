-- Bind clinic assignment workers to the signed practice context and allow a
-- patient-created appointment request to notify only its target doctor.
CREATE OR REPLACE FUNCTION public.is_active_doctor_in_current_practice(p_doctor TEXT)
RETURNS BOOLEAN AS $$
  SELECT p_doctor IS NOT NULL
    AND p_doctor = public.current_app_user_id()
    AND public.current_app_practice_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public."PracticeMembership" pm
      JOIN public."User" u ON u.id = pm."userId"
      WHERE pm."practiceId" = public.current_app_practice_id()
        AND pm."userId" = p_doctor
        AND pm."isActive" = true
        AND pm."role" IN ('OWNER', 'DOCTOR')
        AND u."isClinician" = true
        AND u."isActive" = true
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.is_active_doctor_in_current_practice(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_doctor_in_current_practice(TEXT) TO aarogyadamu_app;

DROP POLICY IF EXISTS assignment_clinic_worker_select ON public."DoctorPatientAssignment";
CREATE POLICY assignment_clinic_worker_select ON public."DoctorPatientAssignment"
  FOR SELECT TO aarogyadamu_app
  USING (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_doctor_in_current_practice("doctorId")
  );

DROP POLICY IF EXISTS assignment_clinic_worker_insert ON public."DoctorPatientAssignment";
CREATE POLICY assignment_clinic_worker_insert ON public."DoctorPatientAssignment"
  FOR INSERT TO aarogyadamu_app
  WITH CHECK (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_doctor_in_current_practice("doctorId")
    AND public.is_active_non_clinician_patient("patientId")
  );

DROP POLICY IF EXISTS assignment_clinic_worker_update ON public."DoctorPatientAssignment";
CREATE POLICY assignment_clinic_worker_update ON public."DoctorPatientAssignment"
  FOR UPDATE TO aarogyadamu_app
  USING (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_doctor_in_current_practice("doctorId")
  )
  WITH CHECK (
    public.is_system_worker('INVITATION_WORKER')
    AND public.is_active_doctor_in_current_practice("doctorId")
    AND public.is_active_non_clinician_patient("patientId")
  );

DROP POLICY IF EXISTS care_notification_insert_policy ON public."CareNotification";
CREATE POLICY care_notification_insert_policy ON public."CareNotification"
  FOR INSERT TO aarogyadamu_app
  WITH CHECK (
    "userId" = public.current_app_user_id()
    OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "patientId")
    OR "patientId" = public.current_app_patient_id()
    OR (
      public.is_system_worker('NOTIFICATION_WORKER')
      AND "actorId" = public.current_app_user_id()
      AND "patientId" = public.current_app_patient_id()
      AND "type" = 'APPOINTMENT_REQUEST'
      AND "category" = 'APPOINTMENT'
      AND CASE
        WHEN "metadata" IS NOT NULL AND pg_input_is_valid("metadata", 'jsonb') THEN EXISTS (
          SELECT 1
          FROM public."Appointment" a
          WHERE a."id" = ("metadata"::jsonb ->> 'appointmentId')
            AND a."patientId" = "CareNotification"."patientId"
            AND a."doctorId" = "CareNotification"."userId"
            AND a."bookedById" = public.current_app_user_id()
            AND a."status" = 'REQUESTED'
        )
        ELSE FALSE
      END
    )
  );