-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. CORE TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.game_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_name TEXT NOT NULL DEFAULT 'MATHEMATICAL STOCK EXCHANGE 2026',
  currency_symbol TEXT NOT NULL DEFAULT '₹',
  starting_balance NUMERIC(12,2) NOT NULL DEFAULT 500.00,
  non_submission_penalty NUMERIC(12,2) NOT NULL DEFAULT 100.00,
  stale_correct_bonus NUMERIC(12,2) NOT NULL DEFAULT 250.00,
  stale_wrong_penalty NUMERIC(12,2) NOT NULL DEFAULT 100.00,
  accuracy_tiers JSONB NOT NULL DEFAULT '[
    {"maxError": 0, "bonus": 100},
    {"maxError": 1, "bonus": 75},
    {"maxError": 2, "bonus": 50},
    {"maxError": 3, "bonus": 25}
  ]'::jsonb,
  current_question_id UUID NULL,
  game_status TEXT NOT NULL DEFAULT 'setup'
    CHECK (game_status IN ('setup', 'live', 'final_leaderboard', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.game_sessions(id) ON DELETE CASCADE,
  team_name TEXT NOT NULL,
  access_credential_hash TEXT NOT NULL,
  starting_balance NUMERIC(12,2) NOT NULL DEFAULT 500.00,
  current_balance NUMERIC(12,2) NOT NULL DEFAULT 500.00,
  active_session_token TEXT NULL,
  last_seen_at TIMESTAMPTZ NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS teams_session_name_unique_idx
  ON public.teams (session_id, LOWER(TRIM(team_name)));

CREATE TABLE IF NOT EXISTS public.questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.game_sessions(id) ON DELETE CASCADE,
  question_number INTEGER NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('L1', 'L2', 'L3')),
  company_name TEXT NOT NULL,
  ticker TEXT NOT NULL,
  storyline TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  opening_price NUMERIC(12,2) NOT NULL CHECK (opening_price > 0),
  target_period NUMERIC(12,2) NOT NULL,
  time_unit TEXT NOT NULL DEFAULT 'Quarter',
  actual_function TEXT NOT NULL,
  actual_price NUMERIC(12,2) NOT NULL,
  correct_classification TEXT NOT NULL CHECK (correct_classification IN ('BOOM', 'CRASH', 'STALE')),
  timer_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  timer_duration INTEGER NOT NULL DEFAULT 45 CHECK (timer_duration > 0),
  display_order INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pushed', 'clue2_released', 'clue3_released', 'closed', 'revealed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS questions_session_order_idx
  ON public.questions (session_id, display_order);

CREATE TABLE IF NOT EXISTS public.clues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  clue_number INTEGER NOT NULL CHECK (clue_number >= 1),
  clue_content TEXT NOT NULL,
  is_released BOOLEAN NOT NULL DEFAULT FALSE,
  released_at TIMESTAMPTZ NULL,
  UNIQUE (question_id, clue_number)
);

CREATE TABLE IF NOT EXISTS public.game_state (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL UNIQUE REFERENCES public.game_sessions(id) ON DELETE CASCADE,
  current_question_id UUID NULL REFERENCES public.questions(id) ON DELETE SET NULL,
  current_phase TEXT NOT NULL DEFAULT 'lobby'
    CHECK (current_phase IN ('lobby', 'pushed', 'clue2_released', 'clue3_released', 'closed', 'revealed', 'final_leaderboard')),
  timer_start_at TIMESTAMPTZ NULL,
  timer_deadline TIMESTAMPTZ NULL,
  remaining_seconds INTEGER NULL,
  timer_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_paused BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  prediction TEXT NOT NULL CHECK (prediction IN ('BOOM', 'CRASH', 'STALE')),
  predicted_price NUMERIC(12,2) NOT NULL,
  shares INTEGER NOT NULL CHECK (shares >= 0),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'invalid')),
  UNIQUE (team_id, question_id)
);

CREATE INDEX IF NOT EXISTS submissions_question_idx ON public.submissions (question_id);

CREATE TABLE IF NOT EXISTS public.score_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  previous_balance NUMERIC(12,2) NOT NULL,
  investment_adjustment NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  accuracy_bonus NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  non_submission_penalty NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  final_balance NUMERIC(12,2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (team_id, question_id)
);

CREATE INDEX IF NOT EXISTS score_transactions_question_idx
  ON public.score_transactions (question_id);

-- ============================================================================
-- 2. SAFE PUBLIC VIEWS (ZERO ANSWER OR CREDENTIAL LEAKAGE)
-- ============================================================================

CREATE OR REPLACE VIEW public.public_questions_view AS
SELECT
  id,
  session_id,
  question_number,
  level,
  company_name,
  ticker,
  storyline,
  description,
  opening_price,
  target_period,
  time_unit,
  timer_enabled,
  timer_duration,
  display_order,
  status,
  CASE WHEN status = 'revealed' THEN actual_function ELSE NULL END AS actual_function,
  CASE WHEN status = 'revealed' THEN actual_price ELSE NULL END AS actual_price,
  CASE WHEN status = 'revealed' THEN correct_classification ELSE NULL END AS correct_classification
FROM public.questions;

CREATE OR REPLACE VIEW public.public_leaderboard_view AS
SELECT
  id,
  session_id,
  team_name,
  starting_balance,
  current_balance,
  is_active,
  last_seen_at
FROM public.teams
WHERE is_active = TRUE;

-- ============================================================================
-- 3. ROW LEVEL SECURITY (RLS)
-- ============================================================================

ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_transactions ENABLE ROW LEVEL SECURITY;

-- Public read for session metadata and live state
CREATE POLICY "Public read game_sessions" ON public.game_sessions
  FOR SELECT USING (TRUE);
CREATE POLICY "Host manage game_sessions" ON public.game_sessions
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

CREATE POLICY "Public read game_state" ON public.game_state
  FOR SELECT USING (TRUE);
CREATE POLICY "Host manage game_state" ON public.game_state
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

-- Clues: non-hosts can ONLY see released clues
CREATE POLICY "Public read released clues" ON public.clues
  FOR SELECT TO anon USING (is_released = TRUE);
CREATE POLICY "Host manage clues" ON public.clues
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

-- Questions: direct table restricted to authenticated host (public uses API/view)
CREATE POLICY "Host manage questions" ON public.questions
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

-- Teams: direct table restricted to authenticated host (hides PIN hashes & session tokens)
CREATE POLICY "Host manage teams" ON public.teams
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

-- Submissions & score ledger: host-only direct access (participants use verified API routes)
CREATE POLICY "Host manage submissions" ON public.submissions
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

CREATE POLICY "Host manage score_transactions" ON public.score_transactions
  FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

-- ============================================================================
-- 4. ATOMIC, IDEMPOTENT SCORING ENGINE RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reveal_and_score_question(p_question_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q RECORD;
  v_session RECORD;
  v_team RECORD;
  v_sub RECORD;
  v_delta_p NUMERIC(12,2);
  v_inv_adj NUMERIC(12,2);
  v_acc_bonus NUMERIC(12,2);
  v_penalty NUMERIC(12,2);
  v_err NUMERIC(12,2);
  v_final_bal NUMERIC(12,2);
  v_tier JSONB;
  v_processed INTEGER := 0;
BEGIN
  -- 1. Lock question row
  SELECT * INTO v_q FROM public.questions WHERE id = p_question_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question not found: %', p_question_id;
  END IF;

  -- 2. Idempotency check: if already revealed, return existing status without re-scoring
  IF v_q.status = 'revealed' THEN
    RETURN jsonb_build_object(
      'already_revealed', TRUE,
      'question_id', p_question_id
    );
  END IF;

  -- 3. Enforce valid state transition (must be closed first)
  IF v_q.status <> 'closed' THEN
    RAISE EXCEPTION 'Question must be closed before revealing (current status: %)', v_q.status;
  END IF;

  SELECT * INTO v_session FROM public.game_sessions WHERE id = v_q.session_id;
  v_delta_p := ABS(v_q.actual_price - v_q.opening_price);

  -- 4. Score every active team atomically
  FOR v_team IN
    SELECT * FROM public.teams
    WHERE session_id = v_q.session_id AND is_active = TRUE
    ORDER BY id
    FOR UPDATE
  LOOP
    -- Skip if transaction already exists (extra idempotency guard)
    IF EXISTS (
      SELECT 1 FROM public.score_transactions
      WHERE team_id = v_team.id AND question_id = p_question_id
    ) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_sub
    FROM public.submissions
    WHERE team_id = v_team.id
      AND question_id = p_question_id
      AND status = 'valid';

    v_inv_adj := 0.00;
    v_acc_bonus := 0.00;
    v_penalty := 0.00;

    IF NOT FOUND THEN
      -- Non-submission penalty (no investment return, no accuracy bonus)
      v_penalty := v_session.non_submission_penalty;
    ELSE
      -- Investment adjustment
      IF v_q.correct_classification = 'STALE' THEN
        IF v_sub.prediction = 'STALE' THEN
          v_inv_adj := v_session.stale_correct_bonus;
        ELSE
          v_inv_adj := -v_session.stale_wrong_penalty;
        END IF;
      ELSE
        IF v_sub.prediction = v_q.correct_classification THEN
          v_inv_adj := v_sub.shares * v_delta_p;
        ELSE
          v_inv_adj := -(v_sub.shares * v_delta_p);
        END IF;
      END IF;

      -- Mathematical accuracy bonus (independent of direction & balance)
      v_err := ABS(v_sub.predicted_price - v_q.actual_price);
      FOR v_tier IN
        SELECT value FROM jsonb_array_elements(v_session.accuracy_tiers) AS value
        ORDER BY (value->>'maxError')::NUMERIC ASC
      LOOP
        IF v_err <= (v_tier->>'maxError')::NUMERIC THEN
          v_acc_bonus := (v_tier->>'bonus')::NUMERIC(12,2);
          EXIT;
        END IF;
      END LOOP;
    END IF;

    v_final_bal := v_team.current_balance + v_inv_adj + v_acc_bonus - v_penalty;

    INSERT INTO public.score_transactions (
      team_id,
      question_id,
      previous_balance,
      investment_adjustment,
      accuracy_bonus,
      non_submission_penalty,
      final_balance
    ) VALUES (
      v_team.id,
      p_question_id,
      v_team.current_balance,
      v_inv_adj,
      v_acc_bonus,
      v_penalty,
      v_final_bal
    );

    UPDATE public.teams
    SET current_balance = v_final_bal
    WHERE id = v_team.id;

    v_processed := v_processed + 1;
  END LOOP;

  -- 5. Mark question revealed & broadcast game_state update
  UPDATE public.questions SET status = 'revealed' WHERE id = p_question_id;

  UPDATE public.game_state
  SET current_phase = 'revealed',
      is_paused = FALSE,
      updated_at = NOW()
  WHERE session_id = v_q.session_id;

  RETURN jsonb_build_object(
    'already_revealed', FALSE,
    'question_id', p_question_id,
    'teams_scored', v_processed
  );
END;
$$;

-- ============================================================================
-- 5. ENABLE SUPABASE REALTIME
-- ============================================================================

ALTER PUBLICATION supabase_realtime ADD TABLE public.game_sessions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.game_state;
ALTER PUBLICATION supabase_realtime ADD TABLE public.clues;
ALTER PUBLICATION supabase_realtime ADD TABLE public.teams;
ALTER PUBLICATION supabase_realtime ADD TABLE public.questions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.submissions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.score_transactions;