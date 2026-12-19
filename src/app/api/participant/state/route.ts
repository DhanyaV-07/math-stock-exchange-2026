import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  clearTeamSessionCookie,
  getTeamSessionFromCookie,
} from '@/lib/auth/team-session';

export async function GET() {
  try {
    const cookiePayload = await getTeamSessionFromCookie();
    if (!cookiePayload) {
      return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    const admin = createSupabaseAdminClient();
    const { data: team, error: teamErr } = await admin
      .from('teams')
      .select(
        'id, session_id, team_name, starting_balance, current_balance, active_session_token, is_active'
      )
      .eq('id', cookiePayload.teamId)
      .maybeSingle();

    if (
      teamErr ||
      !team ||
      !team.is_active ||
      team.active_session_token !== cookiePayload.sessionToken
    ) {
      await clearTeamSessionCookie();
      return NextResponse.json(
        {
          authenticated: false,
          error: 'Session expired or reset by host. Please sign in again.',
        },
        { status: 401 }
      );
    }

    await admin
      .from('teams')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', team.id);
    // Ensure expired rounds auto-close in PostgreSQL before returning state
    await admin.rpc('close_question_if_expired', { p_session_id: team.session_id });
    const [{ data: session }, { data: gameState }] = await Promise.all([
      admin
        .from('game_sessions')
        .select(
          'id, session_name, currency_symbol, starting_balance, non_submission_penalty, stale_correct_bonus, stale_wrong_penalty, game_status'
        )
        .eq('id', team.session_id)
        .single(),
      admin
        .from('game_state')
        .select('*')
        .eq('session_id', team.session_id)
        .single(),
    ]);

    if (!session || !gameState) {
      return NextResponse.json(
        { error: 'Game session is not initialized.' },
        { status: 404 }
      );
    }

    let question = null;
    let releasedClues: {
      id: string;
      question_id: string;
      clue_number: number;
      clue_content: string;
      released_at: string | null;
    }[] = [];
    let submission = null;
    let transaction = null;

    if (gameState.current_question_id) {
      const [{ data: qRow }, { data: cluesRows }, { data: subRow }] =
        await Promise.all([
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
            .from('submissions')
            .select(
              'id, team_id, question_id, prediction, predicted_price, shares, submitted_at, status'
            )
            .eq('team_id', team.id)
            .eq('question_id', gameState.current_question_id)
            .maybeSingle(),
        ]);

      question = qRow ?? null;
      releasedClues = cluesRows ?? [];
      submission = subRow ?? null;

      if (qRow?.status === 'revealed') {
        const { data: txRow } = await admin
          .from('score_transactions')
          .select('*')
          .eq('team_id', team.id)
          .eq('question_id', qRow.id)
          .maybeSingle();
        transaction = txRow ?? null;
      }
    }

    let finalSummary: { rank: number; totalTeams: number; roiPercent: number } | null =
      null;
    if (gameState.current_phase === 'final_leaderboard') {
      const { data: standings } = await admin
        .from('teams')
        .select('id, current_balance')
        .eq('session_id', team.session_id)
        .eq('is_active', true)
        .order('current_balance', { ascending: false })
        .order('team_name', { ascending: true });

      const list = standings ?? [];
      const idx = list.findIndex((row) => row.id === team.id);
      const start = Number(team.starting_balance);
      const current = Number(team.current_balance);
      const roi = start !== 0 ? ((current - start) / start) * 100 : 0;

      finalSummary = {
        rank: idx >= 0 ? idx + 1 : list.length,
        totalTeams: list.length,
        roiPercent: Math.round(roi * 100) / 100,
      };
    }

    return NextResponse.json({
      authenticated: true,
      serverTime: new Date().toISOString(),
      team: {
        id: team.id,
        team_name: team.team_name,
        starting_balance: Number(team.starting_balance),
        current_balance: Number(team.current_balance),
      },
      session,
      gameState,
      question,
      clues: releasedClues,
      submission,
      transaction,
      finalSummary,
    });
  } catch {
    return NextResponse.json(
      { error: 'Unexpected error loading participant state.' },
      { status: 500 }
    );
  }
}