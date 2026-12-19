-- 1. Zero-leakage aggregate submission counter on game_state (broadcast via Realtime)
ALTER TABLE public.game_state
  ADD COLUMN IF NOT EXISTS locked_submissions_count INTEGER NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.sync_locked_submissions_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q_id UUID;
  v_count INTEGER;
BEGIN
  v_q_id := COALESCE(NEW.question_id, OLD.question_id);

  SELECT COUNT(*)::INTEGER INTO v_count
  FROM public.submissions
  WHERE question_id = v_q_id
    AND status = 'valid';

  UPDATE public.game_state
  SET locked_submissions_count = v_count,
      updated_at = NOW()
  WHERE current_question_id = v_q_id;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_locked_submissions_count ON public.submissions;
CREATE TRIGGER trg_sync_locked_submissions_count
AFTER INSERT OR UPDATE OR DELETE ON public.submissions
FOR EACH ROW
EXECUTE FUNCTION public.sync_locked_submissions_count();

-- Backfill current count safely
UPDATE public.game_state gs
SET locked_submissions_count = COALESCE((
  SELECT COUNT(*)::INTEGER
  FROM public.submissions s
  WHERE s.question_id = gs.current_question_id
    AND s.status = 'valid'
), 0);

-- 2. Atomic, idempotent server-side auto-close when authoritative timer expires
CREATE OR REPLACE FUNCTION public.close_question_if_expired(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_gs RECORD;
BEGIN
  SELECT * INTO v_gs
  FROM public.game_state
  WHERE session_id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('closed', FALSE, 'reason', 'not_found');
  END IF;

  IF v_gs.current_phase = 'clue4_released'
     AND v_gs.timer_enabled = TRUE
     AND v_gs.is_paused = FALSE
     AND v_gs.timer_deadline IS NOT NULL
     AND NOW() >= v_gs.timer_deadline THEN

    IF v_gs.current_question_id IS NOT NULL THEN
      UPDATE public.questions
      SET status = 'closed'
      WHERE id = v_gs.current_question_id
        AND status = 'clue4_released';
    END IF;

    UPDATE public.game_state
    SET current_phase = 'closed',
        is_paused = FALSE,
        timer_deadline = NULL,
        remaining_seconds = 0,
        updated_at = NOW()
    WHERE session_id = p_session_id;

    RETURN jsonb_build_object(
      'closed', TRUE,
      'question_id', v_gs.current_question_id
    );
  END IF;

  RETURN jsonb_build_object('closed', FALSE, 'phase', v_gs.current_phase);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.close_question_if_expired(UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.close_question_if_expired(UUID) FROM anon;
REVOKE EXECUTE ON FUNCTION public.close_question_if_expired(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.close_question_if_expired(UUID) TO service_role;