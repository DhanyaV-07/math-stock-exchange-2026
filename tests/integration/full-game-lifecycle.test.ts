import { describe, expect, it } from 'vitest';
import {
  calculateROI,
  settleRoundBatch,
  type ScoringSessionConfig,
  type ScoringTeamInput,
} from '@/lib/scoring/engine';
import { computeMaxShares, validateShareAllocation } from '@/lib/validation/investment';
import { DEFAULT_ACCURACY_TIERS } from '@/types/game';

const SESSION: ScoringSessionConfig = {
  nonSubmissionPenalty: 100,
  staleCorrectBonus: 250,
  staleWrongPenalty: 100,
  accuracyTiers: DEFAULT_ACCURACY_TIERS,
};

describe('Full 3-Round Market Lifecycle (BOOM → CRASH → STALE) & Final ROI', () => {
  it('carries balances across 3 rounds, reconciles ledger math, and computes accurate final ROI', () => {
    const startTeams: ScoringTeamInput[] = Array.from({ length: 20 }, (_, i) => ({
      id: `t-${i + 1}`,
      teamName: `Team ${String(i + 1).padStart(2, '0')}`,
      startingBalance: 500,
      currentBalance: 500,
      isActive: true,
    }));

    const txKeys = new Set<string>();
    const allTransactions = [];

    // Round 1: BOOM (P0=15, Pt=25, ΔP=10)
    const r1 = settleRoundBatch({
      question: {
        id: 'q1',
        openingPrice: 15,
        actualPrice: 25,
        correctClassification: 'BOOM',
        status: 'closed',
      },
      session: SESSION,
      teams: startTeams,
      submissions: [
        // Team 01: BOOM, exact 25 (+100), 10 sh (+100) => 700
        { teamId: 't-1', questionId: 'q1', prediction: 'BOOM', predictedPrice: 25, shares: 10, status: 'valid' },
        // Team 02: CRASH, price 0 (0), 10 sh (-100) => 400
        { teamId: 't-2', questionId: 'q1', prediction: 'CRASH', predictedPrice: 0, shares: 10, status: 'valid' },
        // Team 03: non-submission => 400
        // Teams 04–20: BOOM, price 24 (+75), 2 sh (+20) => 595
        ...Array.from({ length: 17 }, (_, idx) => ({
          teamId: `t-${idx + 4}`,
          questionId: 'q1',
          prediction: 'BOOM' as const,
          predictedPrice: 24,
          shares: 2,
          status: 'valid' as const,
        })),
      ],
      existingTransactionKeys: txKeys,
    });
    allTransactions.push(...r1.transactions);

    // Round 2: CRASH below zero (P0=20, Pt=-5, ΔP=25)
    const r2 = settleRoundBatch({
      question: {
        id: 'q2',
        openingPrice: 20,
        actualPrice: -5,
        correctClassification: 'CRASH',
        status: 'closed',
      },
      session: SESSION,
      teams: r1.updatedTeams,
      submissions: [
        // Team 01 (700): CRASH, price -4 (+75), 20 sh (+500) => 1275
        { teamId: 't-1', questionId: 'q2', prediction: 'CRASH', predictedPrice: -4, shares: 20, status: 'valid' },
        // Team 02 (400): BOOM, price 40 (0), 20 sh (-500) => -100 (goes negative!)
        { teamId: 't-2', questionId: 'q2', prediction: 'BOOM', predictedPrice: 40, shares: 20, status: 'valid' },
        // Team 03 (400): BOOM, exact -5 (+100), 0 sh (0) => 500
        { teamId: 't-3', questionId: 'q2', prediction: 'BOOM', predictedPrice: -5, shares: 0, status: 'valid' },
        // Teams 04–20 (595): CRASH, price -5 (+100), 0 sh => 695 (tied group)
        ...Array.from({ length: 17 }, (_, idx) => ({
          teamId: `t-${idx + 4}`,
          questionId: 'q2',
          prediction: 'CRASH' as const,
          predictedPrice: -5,
          shares: 0,
          status: 'valid' as const,
        })),
      ],
      existingTransactionKeys: txKeys,
    });
    allTransactions.push(...r2.transactions);

    // Confirm Team 02 is blocked from investing shares on Round 3 while at -100
    const team2AfterR2 = r2.updatedTeams.find((t) => t.id === 't-2')!;
    expect(team2AfterR2.currentBalance).toBe(-100);
    expect(computeMaxShares(team2AfterR2.currentBalance, 25)).toBe(0);
    expect(validateShareAllocation({ balance: -100, openingPrice: 25, shares: 1 }).valid).toBe(false);
    expect(validateShareAllocation({ balance: -100, openingPrice: 25, shares: 0 }).valid).toBe(true);

    // Round 3: THE ONE STALE FUNCTION (P0=25, Pt=25)
    const r3 = settleRoundBatch({
      question: {
        id: 'q3',
        openingPrice: 25,
        actualPrice: 25,
        correctClassification: 'STALE',
        status: 'closed',
      },
      session: SESSION,
      teams: r2.updatedTeams,
      submissions: [
        // Team 01 (1275): STALE (+250 regardless of 5 shares), price 27 (+50) => 1575
        { teamId: 't-1', questionId: 'q3', prediction: 'STALE', predictedPrice: 27, shares: 5, status: 'valid' },
        // Team 02 (-100): STALE (+250), exact 25 (+100), 0 sh => +250 (recovered!)
        { teamId: 't-2', questionId: 'q3', prediction: 'STALE', predictedPrice: 25, shares: 0, status: 'valid' },
        // Team 03 (500): BOOM (-100 regardless of 10 shares), price 28 (+25) => 425
        { teamId: 't-3', questionId: 'q3', prediction: 'BOOM', predictedPrice: 28, shares: 10, status: 'valid' },
        // Teams 04–20 (695): non-submission (-100) => 595
      ],
      existingTransactionKeys: txKeys,
    });
    allTransactions.push(...r3.transactions);

    // 3 rounds × 20 teams = 60 unique immutable ledger records
    expect(allTransactions).toHaveLength(60);

    // Reconcile every team's final balance against startingBalance + sum(ledger deltas)
    for (const finalTeam of r3.updatedTeams) {
      const teamTxs = allTransactions.filter((tx) => tx.teamId === finalTeam.id);
      expect(teamTxs).toHaveLength(3);
      const ledgerSum = teamTxs.reduce(
        (acc, tx) => acc + tx.investmentAdjustment + tx.accuracyBonus - tx.nonSubmissionPenalty,
        0
      );
      expect(finalTeam.startingBalance + ledgerSum).toBe(finalTeam.currentBalance);
    }

    // Final leaderboard & ROI verification
    expect(r3.leaderboard[0].teamId).toBe('t-1');
    expect(r3.leaderboard[0].balance).toBe(1575);
    expect(r3.leaderboard[0].roiPercent).toBe(215);

    const team2Row = r3.leaderboard.find((row) => row.teamId === 't-2')!;
    expect(team2Row.balance).toBe(250);
    expect(team2Row.roiPercent).toBe(-50);

    const team3Row = r3.leaderboard.find((row) => row.teamId === 't-3')!;
    expect(team3Row.balance).toBe(425);
    expect(team3Row.roiPercent).toBe(-15);

    // Tied group stays deterministically sorted by team name
    expect(r3.leaderboard[1].teamName).toBe('Team 04');
    expect(r3.leaderboard[17].teamName).toBe('Team 20');
    expect(r3.leaderboard[17].roiPercent).toBe(19);

    // Configurable starting balance ROI check (1000 -> 1250 = +25%, 1000 -> -200 = -120%)
    expect(calculateROI(1000, 1250)).toBe(25);
    expect(calculateROI(1000, -200)).toBe(-120);
  });
});