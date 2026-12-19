export type QuestionLevel = 'L1' | 'L2' | 'L3';

export type MarketPrediction = 'BOOM' | 'CRASH' | 'STALE';

export type QuestionStatus =
  | 'draft'
  | 'pushed'
  | 'clue2_released'
  | 'clue3_released'
  | 'clue4_released'
  | 'closed'
  | 'revealed';

export type GameStatus = 'setup' | 'live' | 'final_leaderboard' | 'completed';

export interface AccuracyBonusTier {
  maxError: number; // e.g., 0, 1, 2, 3
  bonus: number;    // e.g., 100, 75, 50, 25
}

export interface GameSession {
  id: string;
  session_name: string;
  currency_symbol: string;
  starting_balance: number;
  non_submission_penalty: number;
  stale_correct_bonus: number;
  stale_wrong_penalty: number;
  accuracy_tiers: AccuracyBonusTier[];
  current_question_id: string | null;
  game_status: GameStatus;
  created_at: string;
}

export interface GameState {
  id: string;
  session_id: string;
  current_question_id: string | null;
  current_phase: QuestionStatus | 'lobby' | 'final_leaderboard';
  timer_start_at: string | null;
  timer_deadline: string | null;
  remaining_seconds: number | null;
  timer_enabled: boolean;
  is_paused: boolean;
  locked_submissions_count?: number;
  updated_at: string;
}

export interface Team {
  id: string;
  session_id: string;
  team_name: string;
  starting_balance: number;
  current_balance: number;
  is_active: boolean;
  last_seen_at: string | null;
  created_at: string;
}

export interface Clue {
  id: string;
  question_id: string;
  clue_number: number;
  clue_content: string;
  is_released: boolean;
  released_at: string | null;
}

export interface PublicQuestion {
  id: string;
  session_id: string;
  question_number: number;
  level: QuestionLevel;
  company_name: string;
  ticker: string;
  storyline: string;
  description: string;
  opening_price: number;
  target_period: number;
  time_unit: string;
  timer_enabled: boolean;
  timer_duration: number;
  display_order: number;
  status: QuestionStatus;
  // Populated ONLY when status === 'revealed'
  actual_function?: string | null;
  actual_price?: number | null;
  correct_classification?: MarketPrediction | null;
}

export interface HostQuestion extends PublicQuestion {
  actual_function: string;
  actual_price: number;
  correct_classification: MarketPrediction;
  clues?: Clue[];
}

export interface Submission {
  id: string;
  team_id: string;
  question_id: string;
  prediction: MarketPrediction;
  predicted_price: number;
  shares: number;
  submitted_at: string;
  status: 'valid' | 'invalid';
}

export interface ScoreTransaction {
  id: string;
  team_id: string;
  question_id: string;
  previous_balance: number;
  investment_adjustment: number;
  accuracy_bonus: number;
  non_submission_penalty: number;
  final_balance: number;
  created_at: string;
}

export const LEVEL_DEFAULT_DURATIONS: Record<QuestionLevel, number> = {
  L1: 45,
  L2: 90,
  L3: 120,
};

export const DEFAULT_ACCURACY_TIERS: AccuracyBonusTier[] = [
  { maxError: 0, bonus: 100 },
  { maxError: 1, bonus: 75 },
  { maxError: 2, bonus: 50 },
  { maxError: 3, bonus: 25 },
];