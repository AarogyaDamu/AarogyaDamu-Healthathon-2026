-- Keep the legacy COMPLETE_TASKS consent alias aligned with the API permission
-- evaluator so the explicitly granted caregiver task action is usable under RLS.
-- The write remains limited to task completion; clinical task fields are still
-- protected by the existing column-level guard trigger.
DROP POLICY IF EXISTS task_update_policy ON public."CareTask";

CREATE POLICY task_update_policy ON public."CareTask"
  FOR UPDATE TO aarogyadamu_app
  USING (
    "userId" = public.current_app_user_id()
    OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
    OR (
      "userId" = public.current_app_patient_id()
      AND (
        public.has_caregiver_consent(public.current_app_user_id(), "userId", 'COMPLETE_TASKS_ON_BEHALF')
        OR public.has_caregiver_consent(public.current_app_user_id(), "userId", 'COMPLETE_TASKS')
        OR public.has_caregiver_consent(public.current_app_user_id(), "userId", 'MANAGE_TASKS')
      )
    )
  )
  WITH CHECK (
    "userId" = public.current_app_user_id()
    OR public.is_doctor_assigned_to_patient(public.current_app_user_id(), "userId")
    OR (
      "userId" = public.current_app_patient_id()
      AND (
        public.has_caregiver_consent(public.current_app_user_id(), "userId", 'COMPLETE_TASKS_ON_BEHALF')
        OR public.has_caregiver_consent(public.current_app_user_id(), "userId", 'COMPLETE_TASKS')
        OR public.has_caregiver_consent(public.current_app_user_id(), "userId", 'MANAGE_TASKS')
      )
    )
  );
