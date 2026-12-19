import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

interface LeaderboardRow {
  id: string;
  session_id: string;
  team_name: string;
  starting_balance: number;
  current_balance: number;
  is_active: boolean;
  last_seen_at: string | null;
}

interface ScoreTxRow {
  team_id: string;
  question_id: string;
  previous_balance: number;
  investment_adjustment: number;
  accuracy_bonus: number;
  non_submission_penalty: number;
  final_balance: number;
}

export async function GET() {
  try {
    const admin = createSupabaseAdminClient();

    const { data: session, error: sessionErr } = await admin
      .from('game_sessions')
      .select(
        'id, session_name, currency_symbol, starting_balance, non_submission_penalty, stale_correct_bonus, stale_wrong_penalty, game_status'
      )
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (sessionErr || !session) {
      return NextResponse.json(
        { error: 'No active market session found.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    // Trigger server-side auto-close if countdown deadline has passed
    await admin.rpc('close_question_if_expired', { p_session_id: session.id });
    const [{ data: gameState }, { data: teamsRaw }] = await Promise.all([
      admin
        .from('game_state')
        .select('*')
        .eq('session_id', session.id)
        .single(),
      admin
        .from('public_leaderboard_view')
        .select(
          'id, session_id, team_name, starting_balance, current_balance, is_active, last_seen_at'
        )
        .eq('session_id', session.id)
        .eq('is_active', true),
    ]);

    if (!gameState) {
      return NextResponse.json(
        { error: 'Game state is not initialized.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const teams: LeaderboardRow[] = (teamsRaw ?? []).map((t) => ({
      ...t,
      starting_balance: Number(t.starting_balance),
      current_balance: Number(t.current_balance),
    }));

    teams.sort((a, b) => {
      const diff = b.current_balance - a.current_balance;
      if (Math.abs(diff) > 0.001) return diff;
      return a.team_name.localeCompare(b.team_name);
    });

    let question = null;
    let totalClues = 0;
    let releasedClues: {
      id: string;
      question_id: string;
      clue_number: number;
      clue_content: string;
      released_at: string | null;
    }[] = [];
    let submittedCount = 0;
    const latestTxByTeam = new Map<string, ScoreTxRow>();

    if (gameState.current_question_id) {
      const [
        { data: qRow },
        { data: cluesRows },
        { count: totalClueCount },
        { count: subCount },
      ] = await Promise.all([
        admin
          .from('public_questions_view')
          .select('*')
          .eq('id', gameState.current_question_id)
          .maybeSingle(),
        admin
          .from('clues')
          .select('id, question_id, clue_number, clue_content, released_at')
          .eq('question_id', gameState.current_question_id)
          .eq('is_released', true)
          .order('clue_number', { ascending: true }),
        admin
          .from('clues')
          .select('id', { count: 'exact', head: true })
          .eq('question_id', gameState.current_question_id),
        admin
          .from('submissions')
          .select('id', { count: 'exact', head: true })
          .eq('question_id', gameState.current_question_id)
          .eq('status', 'valid'),
      ]);

      if (qRow) {
        const isRevealed = qRow.status === 'revealed';
        // Defense in depth: guarantee answer keys stay stripped before reveal
        question = {
          id: qRow.id,
          session_id: qRow.session_id,
          question_number: qRow.question_number,
          level: qRow.level,
          company_name: qRow.company_name,
          ticker: qRow.ticker,
          storyline: qRow.storyline,
          description: qRow.description,
          opening_price: Number(qRow.opening_price),
          target_period: Number(qRow.target_period),
          time_unit: qRow.time_unit,
          timer_enabled: qRow.timer_enabled,
          timer_duration: qRow.timer_duration,
          display_order: qRow.display_order,
          status: qRow.status,
          actual_function: isRevealed ? qRow.actual_function : null,
          actual_price: isRevealed && qRow.actual_price !== null ? Number(qRow.actual_price) : null,
          correct_classification: isRevealed ? qRow.correct_classification : null,
        };

        // Load team round deltas ONLY after host reveals the answer
        if (isRevealed) {
          const { data: txRows } = await admin
            .from('score_transactions')
            .select(
              'team_id, question_id, previous_balance, investment_adjustment, accuracy_bonus, non_submission_penalty, final_balance'
            )
            .eq('question_id', qRow.id);

          for (const tx of txRows ?? []) {
            latestTxByTeam.set(tx.team_id, {
              ...tx,
              previous_balance: Number(tx.previous_balance),
              investment_adjustment: Number(tx.investment_adjustment),
              accuracy_bonus: Number(tx.accuracy_bonus),
              non_submission_penalty: Number(tx.non_submission_penalty),
              final_balance: Number(tx.final_balance),
            });
          }
        }
      }

      releasedClues = cluesRows ?? [];
      totalClues = totalClueCount ?? releasedClues.length;
      submittedCount = subCount ?? 0;
    }

    // Compute previous rank for accurate ↑/↓ indicators after reveal
    const previousRankByTeam = new Map<string, number>();
    if (latestTxByTeam.size > 0) {
      const prevSorted = [...teams].sort((a, b) => {
        const aPrev = latestTxByTeam.get(a.id)?.previous_balance ?? a.current_balance;
        const bPrev = latestTxByTeam.get(b.id)?.previous_balance ?? b.current_balance;
        const diff = bPrev - aPrev;
        if (Math.abs(diff) > 0.001) return diff;
        return a.team_name.localeCompare(b.team_name);
      });
      prevSorted.forEach((t, idx) => previousRankByTeam.set(t.id, idx + 1));
    }

    const leaderboard = teams.map((team, idx) => {
      const rank = idx + 1;
      const tx = latestTxByTeam.get(team.id);
      const prevRank = previousRankByTeam.get(team.id) ?? rank;
      const rankChange = prevRank - rank; // positive = moved up
      const latestDelta = tx ? tx.final_balance - tx.previous_balance : null;
      const totalPL = team.current_balance - team.starting_balance;
      const roiPercent =
        team.starting_balance !== 0
          ? Math.round(((team.current_balance - team.starting_balance) / team.starting_balance) * 10000) / 100
          : 0;

      return {
        id: team.id,
        team_name: team.team_name,
        starting_balance: team.starting_balance,
        current_balance: team.current_balance,
        rank,
        rank_change: rankChange,
        latest_delta: latestDelta,
        total_pl: totalPL,
        roi_percent: roiPercent,
      };
    });

    const { count: totalQuestionsCount } = await admin
      .from('questions')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', session.id);

    return NextResponse.json(
      {
        serverTime: new Date().toISOString(),
        session,
        gameState,
        question,
        clues: releasedClues,
        totalClues,
        totalQuestions: totalQuestionsCount ?? 0,
        submittedCount,
        leaderboard,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      { error: 'Unexpected error loading presentation state.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}