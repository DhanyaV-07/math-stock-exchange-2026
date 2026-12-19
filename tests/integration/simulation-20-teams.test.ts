import { describe, expect, it } from 'vitest';
import {
  settleRoundBatch,
  type ScoringSessionConfig,
  type ScoringSubmissionInput,
  type ScoringTeamInput,
} from '@/lib/scoring/engine';
import { validateShareAllocation } from '@/lib/validation/investment';
import { DEFAULT_ACCURACY_TIERS } from '@/types/game';

const SESSION: ScoringSessionConfig = {
  nonSubmissionPenalty: 100,
  staleCorrectBonus: 250,
  staleWrongPenalty: 100,
  accuracyTiers: DEFAULT_ACCURACY_TIERS,
};

describe('20-Team Concurrent Submission & Settlement Simulation', () => {
  it('handles 20 simultaneous submissions, rejects duplicates & over-limits, and scores consistently', async () => {
    const teams: ScoringTeamInput[] = Array.from({ length: 20 }, (_, i) => ({
      id: `team-${i + 1}`,
      teamName: `Team ${String(i + 1).padStart(2, '0')}`,
      startingBalance: 500,
      currentBalance: i === 18 ? -50 : i === 19 ? 0 : 500,
      isActive: true,
    }));

    const question = {
      id: 'sim-q1',
      openingPrice: 15,
      actualPrice: 25,
      correctClassification: 'BOOM' as const,
      status: 'closed' as const,
    };

    // Simulate UNIQUE (team_id, question_id) storage guard
    const storedByTeam = new Map<string, ScoringSubmissionInput>();
    const accepted: string[] = [];
    const rejected: string[] = [];

    async function submitOrder(sub: ScoringSubmissionInput) {
      await Promise.resolve(); // async microtask hop to simulate concurrency
      const team = teams.find((t) => t.id === sub.teamId);
      if (!team) {
        rejected.push(`${sub.teamId}:missing`);
        return;
      }
      const shareCheck = validateShareAllocation({
        balance: team.currentBalance,
        openingPrice: question.openingPrice,
        shares: sub.shares,
      });
      if (!shareCheck.valid) {
        rejected.push(`${sub.teamId}:over-limit`);
        return;
      }
      if (storedByTeam.has(sub.teamId)) {
        rejected.push(`${sub.teamId}:duplicate`);
        return;
      }
      storedByTeam.set(sub.teamId, sub);
      accepted.push(sub.teamId);
    }

    const attempts: ScoringSubmissionInput[] = [];
    // Teams 1–5: BOOM, exact 25, 10 sh => 500 + 100 + 100 = 700
    for (let i = 1; i <= 5; i++) {
      attempts.push({ teamId: `team-${i}`, questionId: 'sim-q1', prediction: 'BOOM', predictedPrice: 25, shares: 10, status: 'valid' });
    }
    // Teams 6–10: CRASH, exact 25, 5 sh => 500 - 50 + 100 = 550
    for (let i = 6; i <= 10; i++) {
      attempts.push({ teamId: `team-${i}`, questionId: 'sim-q1', prediction: 'CRASH', predictedPrice: 25, shares: 5, status: 'valid' });
    }
    // Teams 11–14: BOOM, 24 (E=1 -> +75), 2 sh => 500 + 20 + 75 = 595
    for (let i = 11; i <= 14; i++) {
      attempts.push({ teamId: `team-${i}`, questionId: 'sim-q1', prediction: 'BOOM', predictedPrice: 24, shares: 2, status: 'valid' });
    }
    // Teams 15–16: STALE, 22.5 (E=2.5 -> +25), 4 sh => 500 - 40 + 25 = 485
    for (let i = 15; i <= 16; i++) {
      attempts.push({ teamId: `team-${i}`, questionId: 'sim-q1', prediction: 'STALE', predictedPrice: 22.5, shares: 4, status: 'valid' });
    }
    // Teams 17–18: Non-submitters => 500 - 100 = 400
    // Team 19 (balance -50): 0 shares, CRASH, exact 25 => -50 + 0 + 100 = +50
    attempts.push({ teamId: 'team-19', questionId: 'sim-q1', prediction: 'CRASH', predictedPrice: 25, shares: 0, status: 'valid' });
    // Team 20 (balance 0): 0 shares, BOOM, 28 (E=3 -> +25) => 0 + 0 + 25 = 25
    attempts.push({ teamId: 'team-20', questionId: 'sim-q1', prediction: 'BOOM', predictedPrice: 28, shares: 0, status: 'valid' });

    // Extra bad attempts: duplicate for team-1 and over-limit for team-19 (negative balance)
    attempts.push({ teamId: 'team-1', questionId: 'sim-q1', prediction: 'CRASH', predictedPrice: 0, shares: 1, status: 'valid' });
    attempts.push({ teamId: 'team-19', questionId: 'sim-q1', prediction: 'BOOM', predictedPrice: 25, shares: 1, status: 'valid' });

    await Promise.all(attempts.map(submitOrder));

    expect(accepted).toHaveLength(18);
    expect(storedByTeam.size).toBe(18);
    expect(rejected).toContain('team-1:duplicate');
    expect(rejected).toContain('team-19:over-limit');

    const txKeys = new Set<string>();
    const settled = settleRoundBatch({
      question,
      session: SESSION,
      teams,
      submissions: Array.from(storedByTeam.values()),
      existingTransactionKeys: txKeys,
    });

    expect(settled.teamsScored).toBe(20);
    expect(settled.transactions).toHaveLength(20);

    const byId = new Map(settled.updatedTeams.map((t) => [t.id, t.currentBalance]));
    expect(byId.get('team-1')).toBe(700);
    expect(byId.get('team-6')).toBe(550);
    expect(byId.get('team-11')).toBe(595);
    expect(byId.get('team-15')).toBe(485);
    expect(byId.get('team-17')).toBe(400);
    expect(byId.get('team-18')).toBe(400);
    expect(byId.get('team-19')).toBe(50);
    expect(byId.get('team-20')).toBe(25);

    // Repeat reveal check
    const repeat = settleRoundBatch({
      question: { ...question, status: 'revealed' },
      session: SESSION,
      teams: settled.updatedTeams,
      submissions: Array.from(storedByTeam.values()),
      existingTransactionKeys: txKeys,
    });
    expect(repeat.alreadyRevealed).toBe(true);
    expect(repeat.teamsScored).toBe(0);

    // Host, presentation, and participant views all derive the same top/bottom rankings
    expect(settled.leaderboard[0].balance).toBe(700);
    expect(settled.leaderboard[19].teamId).toBe('team-20');
    expect(settled.leaderboard[19].balance).toBe(25);
  });
});