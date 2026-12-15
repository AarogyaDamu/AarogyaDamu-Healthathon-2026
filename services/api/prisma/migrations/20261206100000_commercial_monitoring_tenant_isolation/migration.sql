-- Commercial multi-tenant monitoring isolation:
-- 1. Restrict UsageAnalyticsEvent SELECT policy strictly to the OWNER's own non-null practiceId.
-- 2. Allow read-only ANALYTICS_WORKER lookups on PracticeMembership and DoctorPatientAssignment
--    strictly to attribute authenticated events and count tenant-scoped practitioners/patients.

DROP POLICY IF EXISTS usage_event_owner_select_policy ON public."UsageAnalyticsEvent";

CREATE POLICY usage_event_owner_select_policy ON public."UsageAnalyticsEvent"
  FOR SELECT TO aarogyadamu_app
  USING (
    public.is_system_worker('ANALYTICS_WORKER')
    OR EXISTS (
      SELECT 1
      FROM public."PracticeMembership" pm
      WHERE pm."userId" = public.current_app_user_id()
        AND pm."role" = 'OWNER'
        AND pm."isActive" = true
        AND public."UsageAnalyticsEvent"."practiceId" IS NOT NULL
        AND pm."practiceId" = public."UsageAnalyticsEvent"."practiceId"
    )
  );

DROP POLICY IF EXISTS membership_analytics_select_policy ON public."PracticeMembership";
CREATE POLICY membership_analytics_select_policy ON public."PracticeMembership"
  FOR SELECT TO aarogyadamu_app
  USING (
    public.is_system_worker('ANALYTICS_WORKER')
  );

DROP POLICY IF EXISTS assignment_read ON public."DoctorPatientAssignment";
DROP POLICY IF EXISTS doctor_patient_assignment_analytics_select_policy ON public."DoctorPatientAssignment";
CREATE POLICY assignment_read ON public."DoctorPatientAssignment"
  FOR SELECT TO aarogyadamu_app
  USING (
    "doctorId" = public.current_app_user_id()
    OR "patientId" = public.current_app_user_id()
    OR public.is_system_worker('ANALYTICS_WORKER')
  );

