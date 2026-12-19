-- 1. Update CHECK constraints to support 'clue4_released'
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.questions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%clue3_released%'
  LOOP
    EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.game_state'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%clue3_released%'
  LOOP
    EXECUTE format('ALTER TABLE public.game_state DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.questions
  ADD CONSTRAINT questions_status_check
  CHECK (status IN ('draft', 'pushed', 'clue2_released', 'clue3_released', 'clue4_released', 'closed', 'revealed'));

ALTER TABLE public.game_state
  ADD CONSTRAINT game_state_current_phase_check
  CHECK (current_phase IN ('lobby', 'pushed', 'clue2_released', 'clue3_released', 'clue4_released', 'closed', 'revealed', 'final_leaderboard'));

-- 2. Upgrade seeded questions so Q1 has 5 clues and Q2/Q3 have 4 clues (with matched P₀)
UPDATE public.clues c
SET clue_content = 'Quarter 3: Steady expansion lifts the share price to ₹11.'
FROM public.questions q
WHERE c.question_id = q.id AND q.ticker = '$APEX' AND c.clue_number = 3;

INSERT INTO public.clues (question_id, clue_number, clue_content)
SELECT id, 4, 'Quarter 4: Institutional solar orders lift the share price to ₹13.'
FROM public.questions WHERE ticker = '$APEX'
ON CONFLICT (question_id, clue_number) DO NOTHING;

INSERT INTO public.clues (question_id, clue_number, clue_content)
SELECT id, 5, 'Quarter 5 (Opening Price P₀): Grid integration pushes shares to ₹15.'
FROM public.questions WHERE ticker = '$APEX'
ON CONFLICT (question_id, clue_number) DO NOTHING;

UPDATE public.questions SET opening_price = 15.00 WHERE ticker = '$APEX';

UPDATE public.clues c
SET clue_content = 'Quarter 3: Quarterly cancellations drop the price to ₹31.'
FROM public.questions q
WHERE c.question_id = q.id AND q.ticker = '$DISC' AND c.clue_number = 3;

INSERT INTO public.clues (question_id, clue_number, clue_content)
SELECT id, 4, 'Quarter 4 (Opening Price P₀): Flagship store closures bring shares to ₹28.'
FROM public.questions WHERE ticker = '$DISC'
ON CONFLICT (question_id, clue_number) DO NOTHING;

UPDATE public.questions SET opening_price = 28.00 WHERE ticker = '$DISC';

UPDATE public.clues c
SET clue_content = 'Quarter 3: Mid-year review holds the regulated price at ₹25.'
FROM public.questions q
WHERE c.question_id = q.id AND q.ticker = '$WATR' AND c.clue_number = 3;

INSERT INTO public.clues (question_id, clue_number, clue_content)
SELECT id, 4, 'Quarter 4 (Opening Price P₀): Board audit confirms flat valuation at ₹25.'
FROM public.questions WHERE ticker = '$WATR'
ON CONFLICT (question_id, clue_number) DO NOTHING;

UPDATE public.questions SET opening_price = 25.00 WHERE ticker = '$WATR';