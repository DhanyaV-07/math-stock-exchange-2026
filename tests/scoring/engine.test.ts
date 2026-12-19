import { describe, expect, it } from 'vitest';
import {
  calculateAccuracyBonus,
  calculateROI,
  calculateTeamRoundScore,
  computeRemainingForClient,
  computeTimerPauseRemaining,
  computeTimerResumeDeadline,
  isSubmissionAllowedByTimer,
  settleRoundBatch,
  type ScoringSessionConfig,
  type ScoringTeamInput,
} from '@/lib/scoring/engine';
import {
  computeMaxShares,
  validateShareAllocation,
} from '@/lib/validation/investment';
import { DEFAULT_ACCURACY_TIERS } from '@/types/game';

const BASE_SESSION: ScoringSessionConfig = {
  nonSubmissionPenalty: 100,
  staleCorrectBonus: 250,
  staleWrongPenalty: 100,
  accuracyTiers: DEFAULT_ACCURACY_TIERS,
};

function makeTeam(balance = 500, id = 'team-1', teamName = 'Alpha'): ScoringTeamInput {
  return {
    id,
    teamName,
    startingBalance: 500,
    currentBalance: balance,
    isActive: true,
  };
}

describe('Mathematical Stock Exchange 2026 — Scoring Engine (24 Required Cases)', () => {
  // 1. Correct BOOM prediction
  it('1. calculates correct BOOM prediction payoff', () => {
    const tx = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q1',
        prediction: 'BOOM',
        predictedPrice: 30, // outside accuracy window
        shares: 10,
        status: 'valid',
      },
    });
    expect(tx.investmentAdjustment).toBe(100);
    expect(tx.accuracyBonus).toBe(0);
    expect(tx.finalBalance).toBe(600);
  });

  // 2. Incorrect BOOM prediction (BOOM round, predicted CRASH or STALE)
  it('2. calculates incorrect prediction on a BOOM round', () => {
    for (const wrongCall of ['CRASH', 'STALE'] as const) {
      const tx = calculateTeamRoundScore({
        team: makeTeam(500),
        question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM' },
        session: BASE_SESSION,
        submission: {
          teamId: 'team-1',
          questionId: 'q1',
          prediction: wrongCall,
          predictedPrice: 30,
          shares: 10,
          status: 'valid',
        },
      });
      expect(tx.investmentAdjustment).toBe(-100);
      expect(tx.finalBalance).toBe(400);
    }
  });

  // 3. Correct CRASH prediction
  it('3. calculates correct CRASH prediction payoff', () => {
    const tx = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q2', openingPrice: 20, actualPrice: 10, correctClassification: 'CRASH' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q2',
        prediction: 'CRASH',
        predictedPrice: 50,
        shares: 10,
        status: 'valid',
      },
    });
    expect(tx.investmentAdjustment).toBe(100);
    expect(tx.finalBalance).toBe(600);
  });

  // 4. Incorrect CRASH prediction (CRASH round, predicted BOOM or STALE)
  it('4. calculates incorrect prediction on a CRASH round (including negative target prices)', () => {
    for (const wrongCall of ['BOOM', 'STALE'] as const) {
      const tx = calculateTeamRoundScore({
        team: makeTeam(500),
        question: { id: 'q2', openingPrice: 20, actualPrice: 10, correctClassification: 'CRASH' },
        session: BASE_SESSION,
        submission: {
          teamId: 'team-1',
          questionId: 'q2',
          prediction: wrongCall,
          predictedPrice: 50,
          shares: 10,
          status: 'valid',
        },
      });
      expect(tx.investmentAdjustment).toBe(-100);
      expect(tx.finalBalance).toBe(400);
    }

    // Deep crash below zero (P0=19 -> Pt=-143 => ΔP=162)
    const deep = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q-rtro', openingPrice: 19, actualPrice: -143, correctClassification: 'CRASH' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q-rtro',
        prediction: 'CRASH',
        predictedPrice: -143,
        shares: 2,
        status: 'valid',
      },
    });
    expect(deep.investmentAdjustment).toBe(324);
    expect(deep.accuracyBonus).toBe(100);
    expect(deep.finalBalance).toBe(924);
  });

  // 5. Correct STALE prediction (independent of shares)
  it('5. awards fixed +250 on correct STALE prediction regardless of share count', () => {
    const tx = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q3', openingPrice: 25, actualPrice: 25, correctClassification: 'STALE' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q3',
        prediction: 'STALE',
        predictedPrice: 100,
        shares: 18,
        status: 'valid',
      },
    });
    expect(tx.investmentAdjustment).toBe(250);
    expect(tx.finalBalance).toBe(750);
  });

  // 6. Incorrect STALE prediction (independent of shares)
  it('6. applies fixed -100 on incorrect STALE prediction regardless of share count', () => {
    for (const wrongCall of ['BOOM', 'CRASH'] as const) {
      const tx = calculateTeamRoundScore({
        team: makeTeam(500),
        question: { id: 'q3', openingPrice: 25, actualPrice: 25, correctClassification: 'STALE' },
        session: BASE_SESSION,
        submission: {
          teamId: 'team-1',
          questionId: 'q3',
          prediction: wrongCall,
          predictedPrice: 100,
          shares: 18,
          status: 'valid',
        },
      });
      expect(tx.investmentAdjustment).toBe(-100);
      expect(tx.finalBalance).toBe(400);
    }
  });

  // 7. Exact stock price prediction (independent of direction accuracy)
  it('7. awards +100 exact price bonus even when direction prediction is wrong', () => {
    const tx = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q1',
        prediction: 'CRASH',
        predictedPrice: 15,
        shares: 10,
        status: 'valid',
      },
    });
    expect(tx.investmentAdjustment).toBe(-100);
    expect(tx.accuracyBonus).toBe(100);
    expect(tx.finalBalance).toBe(500);
  });

  // 8. Prediction within ±1
  it('8. awards +75 for decimal-safe error 0 < E <= 1', () => {
    expect(calculateAccuracyBonus(14.99, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(75);
    expect(calculateAccuracyBonus(14.0, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(75);
    expect(calculateAccuracyBonus(16.0, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(75);
  });

  // 9. Prediction within ±2
  it('9. awards +50 for decimal-safe error 1 < E <= 2', () => {
    expect(calculateAccuracyBonus(15.01, 14.0, DEFAULT_ACCURACY_TIERS)).toBe(50);
    expect(calculateAccuracyBonus(13.0, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(50);
    expect(calculateAccuracyBonus(17.0, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(50);
  });

  // 10. Prediction within ±3
  it('10. awards +25 for decimal-safe error 2 < E <= 3', () => {
    expect(calculateAccuracyBonus(12.99, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(25);
    expect(calculateAccuracyBonus(12.0, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(25);
    expect(calculateAccuracyBonus(18.0, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(25);
  });

  // 11. Prediction outside ±3
  it('11. awards 0 when error exceeds ±3', () => {
    expect(calculateAccuracyBonus(11.99, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(0);
    expect(calculateAccuracyBonus(18.01, 15.0, DEFAULT_ACCURACY_TIERS)).toBe(0);
  });

  // 12. Non-submission penalty (missing or invalid)
  it('12. applies -100 non-submission penalty with no investment or accuracy adjustment', () => {
    const missing = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: null,
    });
    expect(missing.investmentAdjustment).toBe(0);
    expect(missing.accuracyBonus).toBe(0);
    expect(missing.nonSubmissionPenalty).toBe(100);
    expect(missing.finalBalance).toBe(400);

    const invalid = calculateTeamRoundScore({
      team: makeTeam(50),
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q1',
        prediction: 'BOOM',
        predictedPrice: 15,
        shares: 2,
        status: 'invalid',
      },
    });
    expect(invalid.finalBalance).toBe(-50);
  });

  // 13. Negative balance from trading loss
  it('13. allows balance to go negative without floor or reset', () => {
    const tx = calculateTeamRoundScore({
      team: makeTeam(100),
      question: { id: 'q4', openingPrice: 10, actualPrice: 30, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q4',
        prediction: 'CRASH',
        predictedPrice: 0,
        shares: 10,
        status: 'valid',
      },
    });
    expect(tx.finalBalance).toBe(-100);
    expect(calculateROI(500, -100)).toBe(-120);
  });

  // 14. Zero balance
  it('14. computes maxShares = 0 for a zero balance', () => {
    expect(computeMaxShares(0, 10)).toBe(0);
    expect(validateShareAllocation({ balance: 0, openingPrice: 10, shares: 0 }).valid).toBe(true);
    expect(validateShareAllocation({ balance: 0, openingPrice: 10, shares: 1 }).valid).toBe(false);
  });

  // 15. Zero-share submission
  it('15. accepts zero-share submission and awards accuracy bonus', () => {
    expect(validateShareAllocation({ balance: 500, openingPrice: 10, shares: 0 }).valid).toBe(true);
    const tx = calculateTeamRoundScore({
      team: makeTeam(500),
      question: { id: 'q1', openingPrice: 10, actualPrice: 20, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q1',
        prediction: 'BOOM',
        predictedPrice: 20,
        shares: 0,
        status: 'valid',
      },
    });
    expect(tx.investmentAdjustment).toBe(0);
    expect(tx.accuracyBonus).toBe(100);
    expect(tx.finalBalance).toBe(600);
  });

  // 16. Maximum affordable shares
  it('16. computes floor(B / P0) accurately across reference examples', () => {
    expect(computeMaxShares(500, 10)).toBe(50);
    expect(computeMaxShares(500, 20)).toBe(25);
    expect(computeMaxShares(350, 10)).toBe(35);
    expect(computeMaxShares(100, 30)).toBe(3);
    expect(computeMaxShares(-100, 10)).toBe(0);
    expect(computeMaxShares(0.3, 0.1)).toBe(3); // floating-point edge case
  });

  // 17. Investment exceeding available capital
  it('17. rejects share quantities exceeding available capital', () => {
    const check = validateShareAllocation({ balance: 100, openingPrice: 30, shares: 4 });
    expect(check.valid).toBe(false);
    expect(check.maxShares).toBe(3);
  });

  // 18. Negative balance preventing further investment
  it('18. blocks share investment when balance is negative while allowing 0 shares', () => {
    expect(validateShareAllocation({ balance: -100, openingPrice: 10, shares: 1 }).valid).toBe(false);
    expect(validateShareAllocation({ balance: -100, openingPrice: 10, shares: 0 }).valid).toBe(true);
  });

  // 19. Accuracy bonus restoring a negative balance
  it('19. restores a negative balance above zero via accuracy bonus so team can invest again', () => {
    const tx = calculateTeamRoundScore({
      team: makeTeam(-50),
      question: { id: 'q5', openingPrice: 10, actualPrice: 20, correctClassification: 'BOOM' },
      session: BASE_SESSION,
      submission: {
        teamId: 'team-1',
        questionId: 'q5',
        prediction: 'CRASH',
        predictedPrice: 20,
        shares: 0,
        status: 'valid',
      },
    });
    expect(tx.finalBalance).toBe(50);
    expect(computeMaxShares(tx.finalBalance, 10)).toBe(5);
  });

  // 20. Repeated reveal request (idempotency)
  it('20. makes repeated reveal calls strictly idempotent', () => {
    const existingKeys = new Set<string>();
    const teams = [makeTeam(500, 't1', 'Alpha')];
    const submissions = [
      {
        teamId: 't1',
        questionId: 'q1',
        prediction: 'BOOM' as const,
        predictedPrice: 15,
        shares: 10,
        status: 'valid' as const,
      },
    ];

    const first = settleRoundBatch({
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM', status: 'closed' },
      session: BASE_SESSION,
      teams,
      submissions,
      existingTransactionKeys: existingKeys,
    });
    expect(first.alreadyRevealed).toBe(false);
    expect(first.teamsScored).toBe(1);
    expect(first.updatedTeams[0].currentBalance).toBe(700);

    // Repeating after status transitions to 'revealed'
    const second = settleRoundBatch({
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM', status: 'revealed' },
      session: BASE_SESSION,
      teams: first.updatedTeams,
      submissions,
      existingTransactionKeys: existingKeys,
    });
    expect(second.alreadyRevealed).toBe(true);
    expect(second.teamsScored).toBe(0);
    expect(second.updatedTeams[0].currentBalance).toBe(700);

    // Even if status were forced back to 'closed', unique transaction key blocks double scoring
    const third = settleRoundBatch({
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM', status: 'closed' },
      session: BASE_SESSION,
      teams: first.updatedTeams,
      submissions,
      existingTransactionKeys: existingKeys,
    });
    expect(third.teamsScored).toBe(0);
    expect(third.updatedTeams[0].currentBalance).toBe(700);
  });

  // 21. Duplicate submission handling
  it('21. keeps only the first valid submission per team per question', () => {
    const res = settleRoundBatch({
      question: { id: 'q1', openingPrice: 5, actualPrice: 15, correctClassification: 'BOOM', status: 'closed' },
      session: BASE_SESSION,
      teams: [makeTeam(500, 't1', 'Alpha')],
      submissions: [
        { teamId: 't1', questionId: 'q1', prediction: 'BOOM', predictedPrice: 15, shares: 5, status: 'valid' },
        { teamId: 't1', questionId: 'q1', prediction: 'CRASH', predictedPrice: 0, shares: 50, status: 'valid' },
      ],
      existingTransactionKeys: new Set(),
    });
    expect(res.transactions).toHaveLength(1);
    expect(res.transactions[0].finalBalance).toBe(650); // 500 + 5*10 + 100
  });

  // 22. Timer expiration & Clue-4 gate
  it('22. rejects submissions before Clue 4 or after authoritative server deadline', () => {
    const deadline = '2026-12-19T12:00:45.000Z';
    const deadlineMs = new Date(deadline).getTime();

    expect(
      isSubmissionAllowedByTimer({
        phase: 'clue3_released',
        timerEnabled: true,
        isPaused: false,
        timerDeadlineIso: null,
        nowMs: deadlineMs - 10_000,
      }).allowed
    ).toBe(false);

    expect(
      isSubmissionAllowedByTimer({
        phase: 'clue4_released',
        timerEnabled: true,
        isPaused: false,
        timerDeadlineIso: deadline,
        nowMs: deadlineMs,
      }).allowed
    ).toBe(true);

    expect(
      isSubmissionAllowedByTimer({
        phase: 'clue4_released',
        timerEnabled: true,
        isPaused: false,
        timerDeadlineIso: deadline,
        nowMs: deadlineMs + 1,
      }).allowed
    ).toBe(false);
  });

  // 23. Paused timer preserves remaining duration and blocks submissions while paused
  it('23. preserves remaining time when paused and resumes without resetting', () => {
    const startMs = Date.parse('2026-12-19T12:00:00.000Z');
    const initialDeadline = new Date(startMs + 45_000).toISOString();

    const pauseAtMs = startMs + 18_000; // 27s remaining
    const remaining = computeTimerPauseRemaining(initialDeadline, pauseAtMs);
    expect(remaining).toBe(27);

    expect(
      isSubmissionAllowedByTimer({
        phase: 'clue4_released',
        timerEnabled: true,
        isPaused: true,
        timerDeadlineIso: null,
        nowMs: pauseAtMs + 5_000,
      }).allowed
    ).toBe(false);

    const resumeAtMs = pauseAtMs + 30_000;
    const resumedDeadline = computeTimerResumeDeadline(remaining, resumeAtMs);
    expect(Date.parse(resumedDeadline) - resumeAtMs).toBe(27_000);
  });

  // 24. Reconnected participant recovers authoritative game state & remaining time
  it('24. recovers authoritative remaining countdown accurately on reconnect', () => {
    const serverTime = '2026-12-19T12:00:20.000Z';
    const deadline = '2026-12-19T12:00:45.000Z';
    const driftedClientNowMs = Date.parse('2026-12-19T11:55:00.000Z'); // 5 min behind

    const recovered = computeRemainingForClient(
      {
        current_phase: 'clue4_released',
        timer_enabled: true,
        is_paused: false,
        timer_deadline: deadline,
        remaining_seconds: 45,
      },
      serverTime,
      driftedClientNowMs
    );
    expect(recovered).toBe(25);
  });
});