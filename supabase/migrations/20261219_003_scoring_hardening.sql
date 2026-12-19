REVOKE EXECUTE ON FUNCTION public.reveal_and_score_question(UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.reveal_and_score_question(UUID) FROM anon;
REVOKE EXECUTE ON FUNCTION public.reveal_and_score_question(UUID) FROM authenticated;

GRANT EXECUTE ON FUNCTION public.reveal_and_score_question(UUID) TO service_role;