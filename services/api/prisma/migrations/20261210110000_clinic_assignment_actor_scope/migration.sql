-- Permit a signed clinic OWNER or DOCTOR to assign to an active clinician in
-- that same clinic, without allowing cross-practice assignment workers.
CREATE OR REPLACE FUNCTION public.is_active_doctor_in_current_practice(p_doctor TEXT)
RETURNS BOOLEAN AS $$
  SELECT p_doctor IS NOT NULL
    AND public.current_app_practice_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public."PracticeMembership" actor_pm
      JOIN public."User" actor_user ON actor_user.id = actor_pm."userId"
      WHERE actor_pm."practiceId" = public.current_app_practice_id()
        AND actor_pm."userId" = public.current_app_user_id()
        AND actor_pm."isActive" = true
        AND actor_pm."role" IN ('OWNER', 'DOCTOR')
        AND actor_user."isClinician" = true
        AND actor_user."isActive" = true
    )
    AND EXISTS (
      SELECT 1
      FROM public."PracticeMembership" target_pm
      JOIN public."User" target_user ON target_user.id = target_pm."userId"
      WHERE target_pm."practiceId" = public.current_app_practice_id()
        AND target_pm."userId" = p_doctor
        AND target_pm."isActive" = true
        AND target_pm."role" IN ('OWNER', 'DOCTOR')
        AND target_user."isClinician" = true
        AND target_user."isActive" = true
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.is_active_doctor_in_current_practice(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_doctor_in_current_practice(TEXT) TO aarogyadamu_app;