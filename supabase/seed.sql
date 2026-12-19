DO $$
DECLARE
  v_session_id UUID;
  v_q1 UUID;
  v_q2 UUID;
  v_q3 UUID;
BEGIN
  INSERT INTO public.game_sessions (session_name, currency_symbol, starting_balance)
  VALUES ('MATHEMATICAL STOCK EXCHANGE 2026', '₹', 500.00)
  RETURNING id INTO v_session_id;

  INSERT INTO public.game_state (session_id, current_phase)
  VALUES (v_session_id, 'lobby');

  -- Q1 (L1, 45s, BOOM): P(t) = 2t + 5, Clue 3 at t=3 => P0 = 11, Target t=8 => Pt = 21
  INSERT INTO public.questions (
    session_id, question_number, level, company_name, ticker, storyline, description,
    opening_price, target_period, time_unit, actual_function, actual_price,
    correct_classification, timer_enabled, timer_duration, display_order
  ) VALUES (
    v_session_id, 1, 'L1', 'Apex Solar Grid', '$APEX',
    'A clean-energy microgrid startup expanding steadily across campus towns.',
    'Predict whether $APEX will BOOM, CRASH, or stay STALE by Quarter 8, and estimate its exact share price.',
    11.00, 8, 'Quarter', '2*t + 5', 21.00, 'BOOM', TRUE, 45, 1
  ) RETURNING id INTO v_q1;

  INSERT INTO public.clues (question_id, clue_number, clue_content) VALUES
    (v_q1, 1, 'Quarter 1: Apex Solar Grid debuts at ₹7 per share.'),
    (v_q1, 2, 'Quarter 2: New rooftop contracts lift the share price to ₹9.'),
    (v_q1, 3, 'Quarter 3 (Opening Price P₀): Steady expansion brings the share price to ₹11.');

  -- Q2 (L2, 90s, CRASH): P(t) = 40 - 3t, Clue 3 at t=3 => P0 = 31, Target t=8 => Pt = 16
  INSERT INTO public.questions (
    session_id, question_number, level, company_name, ticker, storyline, description,
    opening_price, target_period, time_unit, actual_function, actual_price,
    correct_classification, timer_enabled, timer_duration, display_order
  ) VALUES (
    v_session_id, 2, 'L2', 'RetroDisc Rentals', '$DISC',
    'A legacy physical media chain facing rapid streaming competition.',
    'Determine $DISC''s trajectory and exact share price at Quarter 8.',
    31.00, 8, 'Quarter', '40 - 3*t', 16.00, 'CRASH', TRUE, 90, 2
  ) RETURNING id INTO v_q2;

  INSERT INTO public.clues (question_id, clue_number, clue_content) VALUES
    (v_q2, 1, 'Quarter 1: RetroDisc opens the fiscal year at ₹37 per share.'),
    (v_q2, 2, 'Quarter 2: Store footfall slips, pulling the stock down to ₹34.'),
    (v_q2, 3, 'Quarter 3 (Opening Price P₀): Quarterly cancellations drop the price to ₹31.');

  -- Q3 (L3, 120s, THE ONE STALE FUNCTION): P(t) = 25, Clue 3 => P0 = 25, Target t=10 => Pt = 25
  INSERT INTO public.questions (
    session_id, question_number, level, company_name, ticker, storyline, description,
    opening_price, target_period, time_unit, actual_function, actual_price,
    correct_classification, timer_enabled, timer_duration, display_order
  ) VALUES (
    v_session_id, 3, 'L3', 'MetroWater Utility', '$WATR',
    'A regulated municipal water board operating under a strict fixed-tariff charter.',
    'Analyze $WATR''s behavior and predict its exact share price at Quarter 10.',
    25.00, 10, 'Quarter', '25', 25.00, 'STALE', TRUE, 120, 3
  ) RETURNING id INTO v_q3;

  INSERT INTO public.clues (question_id, clue_number, clue_content) VALUES
    (v_q3, 1, 'Quarter 1: MetroWater Utility trades at ₹25 under fixed municipal pricing.'),
    (v_q3, 2, 'Quarter 2: Despite seasonal demand shifts, regulated shares remain at ₹25.'),
    (v_q3, 3, 'Quarter 3 (Opening Price P₀): Board audit confirms flat valuation at ₹25.');
END $$;
