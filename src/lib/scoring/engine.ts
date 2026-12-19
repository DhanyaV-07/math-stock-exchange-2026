import type {
  AccuracyBonusTier,
  GameState,
  MarketPrediction,
  QuestionStatus,
} from '@/types/game';

/**
 * Pure, decimal-safe scoring & timer engine mirroring the PostgreSQL RPC
 * `public.reveal_and_score_question`. Used strictly for automated tests and
 * simulations—authoritative live event scoring always executes in PostgreSQL.
 */

export function toMinorUnits(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric amount: ${value}`);
  }
  const scaled = Math.round(Math.abs(value) * 100 + 1e-9);
  if (scaled === 0) return 0;
  return value < 0 ? -scaled : scaled;
}

export function fromMinorUnits(units: number): number {
  return units === 0 ? 0 : units / 100;
}

export interface ScoringQuestionConfig {
  id: string;
  openingPrice: number;
  actualPrice: number;
  correctClassification: MarketPrediction;
}

export interface ScoringSessionConfig {
  nonSubmissionPenalty: number;
  staleCorrectBonus: number;
  staleWrongPenalty: number;
  accuracyTiers: AccuracyBonusTier[];
}

export interface ScoringTeamInput {
  id: string;
  teamName: string;
  startingBalance: number;
  currentBalance: number;
  isActive: boolean;
}

export interface ScoringSubmissionInput {
  teamId: string;
  questionId: string;
  prediction: MarketPrediction;
  predictedPrice: number;
  shares: number;
  status: 'valid' | 'invalid';
}

export interface CalculatedTransaction {
  teamId: string;
  questionId: string;
  previousBalance: number;
  investmentAdjustment: number;
  accuracyBonus: number;
  nonSubmissionPenalty: number;
  finalBalance: number;
}

export function calculateAccuracyBonus(
  predictedPrice: number,
  actualPrice: number,
  tiers: AccuracyBonusTier[]
): number {
  const errorUnits = Math.abs(
    toMinorUnits(predictedPrice) - toMinorUnits(actualPrice)
  );
  const sorted = [...tiers].sort(
    (a, b) => toMinorUnits(a.maxError) - toMinorUnits(b.maxError)
  );

  for (const tier of sorted) {
    if (errorUnits <= toMinorUnits(tier.maxError)) {
      return fromMinorUnits(toMinorUnits(tier.bonus));
    }
  }
  return 0;
}

export function calculateInvestmentAdjustment(params: {
  correctClassification: MarketPrediction;
  openingPrice: number;
  actualPrice: number;
  prediction: MarketPrediction;
  shares: number;
  staleCorrectBonus: number;
  staleWrongPenalty: number;
}): number {
  const {
    correctClassification,
    openingPrice,
    actualPrice,
    prediction,
    shares,
    staleCorrectBonus,
    staleWrongPenalty,
  } = params;

  if (!Number.isInteger(shares) || shares < 0) {
    throw new Error('Shares must be a non-negative integer.');
  }

  // Special STALE rule overrides share-multiplied returns completely
  if (correctClassification === 'STALE') {
    if (prediction === 'STALE') {
      return fromMinorUnits(toMinorUnits(staleCorrectBonus));
    }
    return fromMinorUnits(-toMinorUnits(staleWrongPenalty));
  }

  const deltaPUnits = Math.abs(
    toMinorUnits(actualPrice) - toMinorUnits(openingPrice)
  );
  const moveUnits = shares * deltaPUnits;

  if (prediction === correctClassification) {
    return fromMinorUnits(moveUnits);
  }
  return fromMinorUnits(-moveUnits);
}

export function calculateTeamRoundScore(params: {
  team: ScoringTeamInput;
  question: ScoringQuestionConfig;
  session: ScoringSessionConfig;
  submission: ScoringSubmissionInput | null | undefined;
}): CalculatedTransaction {
  const { team, question, session, submission } = params;

  const prevUnits = toMinorUnits(team.currentBalance);
  let invAdjUnits = 0;
  let accBonusUnits = 0;
  let penaltyUnits = 0;

  if (!submission || submission.status !== 'valid') {
    penaltyUnits = toMinorUnits(session.nonSubmissionPenalty);
  } else {
    invAdjUnits = toMinorUnits(
      calculateInvestmentAdjustment({
        correctClassification: question.correctClassification,
        openingPrice: question.openingPrice,
        actualPrice: question.actualPrice,
        prediction: submission.prediction,
        shares: submission.shares,
        staleCorrectBonus: session.staleCorrectBonus,
        staleWrongPenalty: session.staleWrongPenalty,
      })
    );

    accBonusUnits = toMinorUnits(
      calculateAccuracyBonus(
        submission.predictedPrice,
        question.actualPrice,
        session.accuracyTiers
      )
    );
  }

  const finalUnits = prevUnits + invAdjUnits + accBonusUnits - penaltyUnits;

  return {
    teamId: team.id,
    questionId: question.id,
    previousBalance: fromMinorUnits(prevUnits),
    investmentAdjustment: fromMinorUnits(invAdjUnits),
    accuracyBonus: fromMinorUnits(accBonusUnits),
    nonSubmissionPenalty: fromMinorUnits(penaltyUnits),
    finalBalance: fromMinorUnits(finalUnits),
  };
}

export interface BatchSettlementResult {
  alreadyRevealed: boolean;
  questionId: string;
  teamsScored: number;
  transactions: CalculatedTransaction[];
  updatedTeams: ScoringTeamInput[];
  leaderboard: Array<{
    rank: number;
    teamId: string;
    teamName: string;
    balance: number;
    startingBalance: number;
    roiPercent: number;
  }>;
}

export function calculateROI(
  startingBalance: number,
  finalBalance: number
): number {
  const startUnits = toMinorUnits(startingBalance);
  const finalUnits = toMinorUnits(finalBalance);
  if (startUnits === 0) return 0;
  const pct = ((finalUnits - startUnits) / startUnits) * 100;
  return Math.round(pct * 100) / 100;
}

export function rankTeams(teams: ScoringTeamInput[]) {
  return [...teams]
    .filter((t) => t.isActive)
    .sort((a, b) => {
      const diff = toMinorUnits(b.currentBalance) - toMinorUnits(a.currentBalance);
      if (diff !== 0) return diff;
      return a.teamName.localeCompare(b.teamName);
    })
    .map((t, index) => ({
      rank: index + 1,
      teamId: t.id,
      teamName: t.teamName,
      balance: fromMinorUnits(toMinorUnits(t.currentBalance)),
      startingBalance: fromMinorUnits(toMinorUnits(t.startingBalance)),
      roiPercent: calculateROI(t.startingBalance, t.currentBalance),
    }));
}

/**
 * Idempotent batch round settlement enforcing:
 * - Question must be 'closed' before reveal (already 'revealed' returns no-op).
 * - One scoring transaction per (teamId, questionId).
 */
export function settleRoundBatch(params: {
  question: ScoringQuestionConfig & { status: QuestionStatus };
  session: ScoringSessionConfig;
  teams: ScoringTeamInput[];
  submissions: ScoringSubmissionInput[];
  existingTransactionKeys: Set<string>;
}): BatchSettlementResult {
  const { question, session, teams, submissions, existingTransactionKeys } = params;

  if (question.status === 'revealed') {
    return {
      alreadyRevealed: true,
      questionId: question.id,
      teamsScored: 0,
      transactions: [],
      updatedTeams: teams.map((t) => ({ ...t })),
      leaderboard: rankTeams(teams),
    };
  }

  if (question.status !== 'closed') {
    throw new Error(
      `Question must be closed before revealing (current status: ${question.status}).`
    );
  }

  const subByTeam = new Map<string, ScoringSubmissionInput>();
  for (const sub of submissions) {
    if (sub.questionId === question.id && sub.status === 'valid' && !subByTeam.has(sub.teamId)) {
      subByTeam.set(sub.teamId, sub);
    }
  }

  const transactions: CalculatedTransaction[] = [];
  const updatedTeams = teams.map((team) => {
    if (!team.isActive) return { ...team };

    const key = `${team.id}:${question.id}`;
    if (existingTransactionKeys.has(key)) {
      return { ...team };
    }

    const tx = calculateTeamRoundScore({
      team,
      question,
      session,
      submission: subByTeam.get(team.id) ?? null,
    });

    existingTransactionKeys.add(key);
    transactions.push(tx);

    return {
      ...team,
      currentBalance: tx.finalBalance,
    };
  });

  return {
    alreadyRevealed: false,
    questionId: question.id,
    teamsScored: transactions.length,
    transactions,
    updatedTeams,
    leaderboard: rankTeams(updatedTeams),
  };
}

// ============================================================================
// AUTHORITATIVE CLUE-4 TIMER HELPERS (MIRROR /api/host/control & /submit)
// ============================================================================

export function computeTimerPauseRemaining(
  timerDeadlineIso: string,
  nowMs: number
): number {
  return Math.max(
    0,
    Math.ceil((new Date(timerDeadlineIso).getTime() - nowMs) / 1000)
  );
}

export function computeTimerResumeDeadline(
  remainingSeconds: number,
  nowMs: number
): string {
  const safeRemaining = Math.max(0, remainingSeconds);
  return new Date(nowMs + safeRemaining * 1000).toISOString();
}

export function computeRemainingForClient(
  gameState: Pick<
    GameState,
    'current_phase' | 'timer_enabled' | 'is_paused' | 'timer_deadline' | 'remaining_seconds'
  >,
  serverTimeIso: string,
  clientNowMs: number
): number | null {
  if (gameState.current_phase !== 'clue4_released' || !gameState.timer_enabled) {
    return gameState.remaining_seconds;
  }
  if (gameState.is_paused) {
    return gameState.remaining_seconds;
  }
  if (!gameState.timer_deadline) return 0;

  const clockOffsetMs = new Date(serverTimeIso).getTime() - clientNowMs;
  const authoritativeNowMs = clientNowMs + clockOffsetMs;
  return Math.max(
    0,
    Math.ceil(
      (new Date(gameState.timer_deadline).getTime() - authoritativeNowMs) / 1000
    )
  );
}

export function isSubmissionAllowedByTimer(params: {
  phase: GameState['current_phase'];
  timerEnabled: boolean;
  isPaused: boolean;
  timerDeadlineIso: string | null;
  nowMs: number;
}): { allowed: boolean; reason?: string } {
  const { phase, timerEnabled, isPaused, timerDeadlineIso, nowMs } = params;

  if (phase !== 'clue4_released') {
    return {
      allowed: false,
      reason: 'Trading is only open after Clue 4 is released and before the round ends.',
    };
  }

  if (timerEnabled) {
    if (isPaused) {
      return { allowed: false, reason: 'The timer is paused by the host.' };
    }
    if (timerDeadlineIso && nowMs > new Date(timerDeadlineIso).getTime()) {
      return { allowed: false, reason: 'Time has expired. Submissions are closed.' };
    }
  }

  return { allowed: true };
}