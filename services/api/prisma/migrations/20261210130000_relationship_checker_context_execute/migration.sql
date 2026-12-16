-- 1. Allow SECURITY DEFINER relationship helpers owned by aarogyadamu_relationship_checker
-- and migration-owner SECURITY DEFINER helpers/triggers (such as DoctorPatientAssignment
-- and appointment/lifecycle guards) to evaluate the signed transaction-bound context verifier.
-- _verify_and_get_context(TEXT) is owned by aarogyadamu_context_verifier (20261209100000),
-- so non-superuser migration owners temporarily inherit that role via their ADMIN OPTION.
GRANT aarogyadamu_context_verifier TO CURRENT_USER;
GRANT EXECUTE ON FUNCTION public._verify_and_get_context(TEXT) TO CURRENT_USER, aarogyadamu_relationship_checker;
REVOKE aarogyadamu_context_verifier FROM CURRENT_USER;
GRANT EXECUTE ON FUNCTION public.current_app_user_id() TO aarogyadamu_relationship_checker;

-- 2. Extend user_read_policy to include MANAGE_CONSULTATIONS caregiver scope and
-- appointment-addressed participant identity reads without permitting general User enumeration.
DROP POLICY IF EXISTS user_read_policy ON public."User";
CREATE POLICY user_read_policy ON public."User"
FOR SELECT TO aarogyadamu_app
USING (
  id = public.current_app_user_id()
  OR (public.is_system_worker('LOGIN_WORKER') AND email = public.current_app_login_email())
  OR public.is_system_worker('REGISTRATION_WORKER')
  OR public.is_system_worker('INVITATION_WORKER')
  OR public.is_system_worker('SESSION_WORKER')
  OR public.is_system_worker('DEMO_WORKER')
  OR public.is_system_worker('STAGING_BOOTSTRAP_WORKER')
  OR public.is_system_worker('ANALYTICS_WORKER')
  OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), id)
  OR public.is_doctor_assigned_to_patient(id, public.current_app_user_id())
  OR public.has_caregiver_consent(public.current_app_user_id(), id, 'VIEW_HEALTH_SUMMARY')
  OR public.has_caregiver_consent(public.current_app_user_id(), id, 'VIEW_OBSERVATIONS')
  OR public.has_caregiver_consent(public.current_app_user_id(), id, 'VIEW_DOCUMENTS')
  OR public.has_caregiver_consent(public.current_app_user_id(), id, 'VIEW_REPORTS')
  OR public.has_caregiver_consent(public.current_app_user_id(), id, 'VIEW_APPOINTMENTS')
  OR public.has_caregiver_consent(public.current_app_user_id(), id, 'MANAGE_CONSULTATIONS')
  OR (
    public.current_app_user_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public."Appointment" a
      WHERE (
        a."doctorId" = public."User".id
        AND (
          a."patientId" = public.current_app_user_id()
          OR public.has_caregiver_consent(public.current_app_user_id(), a."patientId", 'VIEW_APPOINTMENTS')
          OR public.has_caregiver_consent(public.current_app_user_id(), a."patientId", 'MANAGE_CONSULTATIONS')
        )
      ) OR (
        a."patientId" = public."User".id
        AND a."doctorId" = public.current_app_user_id()
      )
    )
  )
  OR (
    public.current_app_practice_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public."PracticeMembership" target_membership
      JOIN public."PracticeMembership" actor_membership
        ON actor_membership."practiceId" = target_membership."practiceId"
       AND actor_membership."userId" = public.current_app_user_id()
       AND actor_membership."isActive" = TRUE
       AND actor_membership.role IN ('OWNER', 'DOCTOR', 'RECEPTIONIST')
      WHERE target_membership."practiceId" = public.current_app_practice_id()
        AND target_membership."userId" = public."User".id
        AND target_membership."isActive" = TRUE
    )
  )
);
