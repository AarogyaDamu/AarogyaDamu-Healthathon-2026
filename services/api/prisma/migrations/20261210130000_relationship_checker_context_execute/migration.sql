-- Allow SECURITY DEFINER relationship helpers owned by aarogyadamu_relationship_checker
-- to read the signed transaction-bound actor context while preserving NOLOGIN/NOBYPASSRLS.
GRANT EXECUTE ON FUNCTION public._verify_and_get_context(TEXT) TO aarogyadamu_relationship_checker;
GRANT EXECUTE ON FUNCTION public.current_app_user_id() TO aarogyadamu_relationship_checker;

