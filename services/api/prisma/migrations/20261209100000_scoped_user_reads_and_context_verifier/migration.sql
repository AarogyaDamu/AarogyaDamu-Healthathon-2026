-- Extend the existing transaction-bound verifier with the optional signed login email claim.
-- The current ten-field and audit eleven-field context formats remain accepted.
CREATE OR REPLACE FUNCTION public._verify_and_get_context(p_field TEXT)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, _security_vault, pg_temp
AS $$
DECLARE
  v_payload TEXT;
  v_sig TEXT;
  v_secret TEXT;
  v_expected_sig TEXT;
  v_parts TEXT[];
  v_iat BIGINT;
  v_exp BIGINT;
  v_signed_xid TEXT;
  v_signed_pid INT;
  v_now BIGINT;
  v_audit_event_id TEXT;
BEGIN
  v_payload := NULLIF(current_setting('app.context_payload', true), '');
  v_sig := NULLIF(current_setting('app.context_signature', true), '');
  IF v_payload IS NULL OR v_sig IS NULL THEN RETURN NULL; END IF;

  SELECT secret INTO v_secret FROM _security_vault.rls_signing_key WHERE key_id = 'active-key';
  IF v_secret IS NULL THEN RETURN NULL; END IF;
  v_expected_sig := encode(public.hmac(v_payload::bytea, v_secret::bytea, 'sha256'), 'hex');
  IF v_expected_sig != v_sig THEN RETURN NULL; END IF;

  v_parts := string_to_array(v_payload, '|');
  IF array_length(v_parts, 1) NOT IN (10, 11, 12) OR v_parts[1] != 'v2' THEN RETURN NULL; END IF;
  BEGIN
    v_iat := v_parts[7]::bigint;
    v_exp := v_parts[8]::bigint;
    v_signed_xid := v_parts[9];
    v_signed_pid := v_parts[10]::integer;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
  v_audit_event_id := CASE WHEN array_length(v_parts, 1) >= 11 THEN NULLIF(v_parts[11], '') ELSE NULL END;

  v_now := extract(epoch from clock_timestamp())::bigint;
  IF v_iat > v_now + 10 OR v_exp < v_now THEN RETURN NULL; END IF;
  IF v_signed_xid != pg_current_xact_id()::text OR v_signed_pid != pg_backend_pid() THEN RETURN NULL; END IF;

  IF p_field = 'practice_id' THEN RETURN NULLIF(v_parts[2], '');
  ELSIF p_field = 'user_id' THEN RETURN NULLIF(v_parts[3], '');
  ELSIF p_field = 'role' THEN RETURN NULLIF(v_parts[4], '');
  ELSIF p_field = 'patient_id' THEN RETURN NULLIF(v_parts[5], '');
  ELSIF p_field = 'is_system_worker' THEN RETURN v_parts[6];
  ELSIF p_field = 'audit_event_id' THEN RETURN v_audit_event_id;
  ELSIF p_field = 'login_email' AND array_length(v_parts, 1) = 12 THEN RETURN NULLIF(v_parts[12], '');
  ELSE RETURN NULL;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public._verify_and_get_context(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._verify_and_get_context(TEXT) TO aarogyadamu_app;

-- The verifier reads one signing-key row. Give SECURITY DEFINER only that capability;
-- do not leave its owner as the database superuser/table owner in the proposed release.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'aarogyadamu_context_verifier') THEN
    CREATE ROLE aarogyadamu_context_verifier NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
ALTER ROLE aarogyadamu_context_verifier NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public, _security_vault TO aarogyadamu_context_verifier;
GRANT SELECT ON TABLE _security_vault.rls_signing_key TO aarogyadamu_context_verifier;
GRANT EXECUTE ON FUNCTION public.hmac(BYTEA, BYTEA, TEXT) TO aarogyadamu_context_verifier;
GRANT aarogyadamu_context_verifier TO CURRENT_USER;
GRANT CREATE ON SCHEMA public TO aarogyadamu_context_verifier;
ALTER FUNCTION public._verify_and_get_context(TEXT) OWNER TO aarogyadamu_context_verifier;
REVOKE CREATE ON SCHEMA public FROM aarogyadamu_context_verifier;
REVOKE aarogyadamu_context_verifier FROM CURRENT_USER;

CREATE OR REPLACE FUNCTION public.current_app_login_email()
RETURNS TEXT
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN public._verify_and_get_context('is_system_worker') = 'LOGIN_WORKER'
      THEN public._verify_and_get_context('login_email')
    ELSE NULL
  END;
$$;
REVOKE ALL ON FUNCTION public.current_app_login_email() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_app_login_email() TO aarogyadamu_app;

-- Context extractors and worker checks invoke the restricted verifier and need no elevation.
ALTER FUNCTION public.current_app_user_id() SECURITY INVOKER;
ALTER FUNCTION public.current_app_practice_id() SECURITY INVOKER;
ALTER FUNCTION public.current_app_patient_id() SECURITY INVOKER;
ALTER FUNCTION public.current_app_role() SECURITY INVOKER;
ALTER FUNCTION public.is_system_worker(TEXT) SECURITY INVOKER;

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

-- Relationship predicates need narrowly selected columns. Their non-login owner cannot
-- assume the application role and is granted SELECT only through role-specific RLS policies.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'aarogyadamu_relationship_checker') THEN
    CREATE ROLE aarogyadamu_relationship_checker NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
ALTER ROLE aarogyadamu_relationship_checker NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public TO aarogyadamu_relationship_checker;
REVOKE ALL PRIVILEGES ON TABLE public."User", public."DoctorPatientAssignment", public."CaregiverConsent" FROM aarogyadamu_relationship_checker;
GRANT SELECT (id, email, "isClinician", "isActive") ON TABLE public."User" TO aarogyadamu_relationship_checker;
GRANT SELECT ("doctorId", "patientId", status) ON TABLE public."DoctorPatientAssignment" TO aarogyadamu_relationship_checker;
GRANT SELECT ("patientId", "caregiverEmail", status, "expiresAt", permissions) ON TABLE public."CaregiverConsent" TO aarogyadamu_relationship_checker;

DROP POLICY IF EXISTS user_relationship_checker_select ON public."User";
CREATE POLICY user_relationship_checker_select ON public."User"
  FOR SELECT TO aarogyadamu_relationship_checker USING (true);
DROP POLICY IF EXISTS assignment_relationship_checker_select ON public."DoctorPatientAssignment";
CREATE POLICY assignment_relationship_checker_select ON public."DoctorPatientAssignment"
  FOR SELECT TO aarogyadamu_relationship_checker USING (true);
DROP POLICY IF EXISTS consent_relationship_checker_select ON public."CaregiverConsent";
CREATE POLICY consent_relationship_checker_select ON public."CaregiverConsent"
  FOR SELECT TO aarogyadamu_relationship_checker USING (true);

GRANT aarogyadamu_relationship_checker TO CURRENT_USER;
GRANT CREATE ON SCHEMA public TO aarogyadamu_relationship_checker;
ALTER FUNCTION public.is_doctor_assigned_to_patient(TEXT, TEXT) OWNER TO aarogyadamu_relationship_checker;
ALTER FUNCTION public.has_caregiver_consent(TEXT, TEXT, TEXT) OWNER TO aarogyadamu_relationship_checker;
ALTER FUNCTION public.has_caregiver_consent(TEXT, TEXT) OWNER TO aarogyadamu_relationship_checker;
REVOKE CREATE ON SCHEMA public FROM aarogyadamu_relationship_checker;
REVOKE aarogyadamu_relationship_checker FROM CURRENT_USER;

DO $$
BEGIN
  IF pg_catalog.pg_has_role('aarogyadamu_app', 'aarogyadamu_context_verifier', 'MEMBER')
     OR pg_catalog.pg_has_role('aarogyadamu_app', 'aarogyadamu_relationship_checker', 'MEMBER') THEN
    RAISE EXCEPTION 'Runtime app role must not be a member of RLS helper roles';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname IN ('aarogyadamu_context_verifier', 'aarogyadamu_relationship_checker')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)
  ) THEN
    RAISE EXCEPTION 'RLS helper roles must remain non-login and unprivileged';
  END IF;
END
$$;