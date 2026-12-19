import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedHost } from '@/lib/auth/host';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

const controlSchema = z.object({
  sessionId: z.string().uuid(),
  questionId: z.string().uuid().optional(),
  action: z.enum([
    'PUSH_QUESTION',
    'RELEASE_CLUE_2',
    'RELEASE_CLUE_3',
    'RELEASE_CLUE_4',
    'RELEASE_NEXT_CLUE',
    'PAUSE_TIMER',
    'RESUME_TIMER',
    'END_QUESTION',
    'REVEAL_ANSWER',
    'NEXT_QUESTION',
    'FINAL_LEADERBOARD',
    'RESET_KEEP_TEAMS',
    'RESET_CLEAR_TEAMS',
  ]),
});

export async function POST(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = controlSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid control action.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { sessionId, questionId, action } = parsed.data;

  const { data: gs } = await admin
    .from('game_state')
    .select('*')
    .eq('session_id', sessionId)
    .single();

  if (!gs) {
    return NextResponse.json({ error: 'Game state not found.' }, { status: 404 });
  }

  // Handle full session resets before timer reconciliation so any phase resets cleanly
  if (action === 'RESET_KEEP_TEAMS' || action === 'RESET_CLEAR_TEAMS') {
    const { data: resetResult, error: resetErr } = await admin.rpc(
      'reset_game_session',
      {
        p_session_id: sessionId,
        p_clear_teams: action === 'RESET_CLEAR_TEAMS',
      }
    );

    if (resetErr || !resetResult?.ok) {
      return NextResponse.json(
        { error: resetErr?.message || 'Failed to reset game session.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true, result: resetResult });
  }

  // Reconcile expired timer before validating control transitions
  if (
    gs.current_phase === 'clue4_released' &&
    gs.timer_enabled &&
    !gs.is_paused &&
    gs.timer_deadline &&
    Date.now() >= new Date(gs.timer_deadline).getTime()
  ) {
    await admin.rpc('close_question_if_expired', { p_session_id: sessionId });
    const { data: refreshed } = await admin
      .from('game_state')
      .select('*')
      .eq('session_id', sessionId)
      .single();
    if (refreshed) {
      Object.assign(gs, refreshed);
    }
  }

  const now = new Date();

  if (action === 'PUSH_QUESTION') {
    if (!questionId) {
      return NextResponse.json({ error: 'questionId is required.' }, { status: 400 });
    }
    if (gs.current_question_id && !['lobby', 'revealed'].includes(gs.current_phase)) {
      return NextResponse.json(
        { error: 'Resolve the current question before pushing a new one.' },
        { status: 409 }
      );
    }

    const { data: q } = await admin
      .from('questions')
      .select('*')
      .eq('id', questionId)
      .single();

    if (!q || q.status !== 'draft') {
      return NextResponse.json({ error: 'Only draft questions can be pushed.' }, { status: 409 });
    }

    // Release Clue 1 ONLY; do NOT start timer
    await admin
      .from('clues')
      .update({ is_released: true, released_at: now.toISOString() })
      .eq('question_id', q.id)
      .eq('clue_number', 1);

    await admin.from('questions').update({ status: 'pushed' }).eq('id', q.id);

    await admin
      .from('game_sessions')
      .update({ game_status: 'live', current_question_id: q.id })
      .eq('id', sessionId);

    await admin
      .from('game_state')
      .update({
        current_question_id: q.id,
        current_phase: 'pushed',
        timer_start_at: null,
        timer_deadline: null,
        remaining_seconds: q.timer_duration,
        timer_enabled: q.timer_enabled,
        is_paused: false,
        locked_submissions_count: 0,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  if (action === 'RELEASE_CLUE_2') {
    if (gs.current_phase !== 'pushed' || !gs.current_question_id) {
      return NextResponse.json(
        { error: 'Clue 2 can only be released after the question is pushed.' },
        { status: 409 }
      );
    }

    await admin
      .from('clues')
      .update({ is_released: true, released_at: now.toISOString() })
      .eq('question_id', gs.current_question_id)
      .eq('clue_number', 2);

    await admin
      .from('questions')
      .update({ status: 'clue2_released' })
      .eq('id', gs.current_question_id);

    await admin
      .from('game_state')
      .update({
        current_phase: 'clue2_released',
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  if (action === 'RELEASE_CLUE_3') {
    if (gs.current_phase !== 'clue2_released' || !gs.current_question_id) {
      return NextResponse.json(
        { error: 'Clue 3 can only be released after Clue 2.' },
        { status: 409 }
      );
    }

    // Release Clue 3 ONLY; timer does NOT start yet
    await admin
      .from('clues')
      .update({ is_released: true, released_at: now.toISOString() })
      .eq('question_id', gs.current_question_id)
      .eq('clue_number', 3);

    await admin
      .from('questions')
      .update({ status: 'clue3_released' })
      .eq('id', gs.current_question_id);

    await admin
      .from('game_state')
      .update({
        current_phase: 'clue3_released',
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  if (action === 'RELEASE_CLUE_4') {
    if (gs.current_phase !== 'clue3_released' || !gs.current_question_id) {
      return NextResponse.json(
        { error: 'Clue 4 can only be released after Clue 3.' },
        { status: 409 }
      );
    }

    const { data: clue4 } = await admin
      .from('clues')
      .select('id')
      .eq('question_id', gs.current_question_id)
      .eq('clue_number', 4)
      .maybeSingle();

    if (!clue4) {
      return NextResponse.json(
        { error: 'Clue 4 is missing for this question. Add at least 4 clues first.' },
        { status: 409 }
      );
    }

    const { data: q } = await admin
      .from('questions')
      .select('timer_enabled, timer_duration')
      .eq('id', gs.current_question_id)
      .single();

    if (!q) return NextResponse.json({ error: 'Question not found.' }, { status: 404 });

    // Release Clue 4 ONLY (extra clues 5+ are released separately while timer runs)
    await admin
      .from('clues')
      .update({ is_released: true, released_at: now.toISOString() })
      .eq('question_id', gs.current_question_id)
      .eq('clue_number', 4);

    await admin
      .from('questions')
      .update({ status: 'clue4_released' })
      .eq('id', gs.current_question_id);

    // Timer starts automatically at Clue 4 regardless of whether Clue 5+ exists
    const deadline = q.timer_enabled
      ? new Date(now.getTime() + q.timer_duration * 1000).toISOString()
      : null;

    await admin
      .from('game_state')
      .update({
        current_phase: 'clue4_released',
        timer_start_at: q.timer_enabled ? now.toISOString() : null,
        timer_deadline: deadline,
        remaining_seconds: q.timer_enabled ? q.timer_duration : null,
        timer_enabled: q.timer_enabled,
        is_paused: false,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  if (action === 'RELEASE_NEXT_CLUE') {
    if (gs.current_phase !== 'clue4_released' || !gs.current_question_id) {
      return NextResponse.json(
        { error: 'Extra clues (5+) can only be released after Clue 4.' },
        { status: 409 }
      );
    }

    const { data: nextClue } = await admin
      .from('clues')
      .select('id, clue_number')
      .eq('question_id', gs.current_question_id)
      .gte('clue_number', 5)
      .eq('is_released', false)
      .order('clue_number', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!nextClue) {
      return NextResponse.json(
        { error: 'All clues for this question have already been released.' },
        { status: 409 }
      );
    }

    await admin
      .from('clues')
      .update({ is_released: true, released_at: now.toISOString() })
      .eq('id', nextClue.id);

    // Touch updated_at only — timer_deadline, remaining_seconds, and is_paused stay untouched
    await admin
      .from('game_state')
      .update({ updated_at: now.toISOString() })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true, releasedClueNumber: nextClue.clue_number });
  }

  if (action === 'PAUSE_TIMER') {
    if (
      gs.current_phase !== 'clue4_released' ||
      !gs.timer_enabled ||
      gs.is_paused ||
      !gs.timer_deadline
    ) {
      return NextResponse.json({ error: 'Timer is not currently running.' }, { status: 409 });
    }

    const remaining = Math.max(
      0,
      Math.ceil((new Date(gs.timer_deadline).getTime() - now.getTime()) / 1000)
    );

    await admin
      .from('game_state')
      .update({
        is_paused: true,
        remaining_seconds: remaining,
        timer_deadline: null,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true, remaining });
  }

  if (action === 'RESUME_TIMER') {
    if (gs.current_phase !== 'clue4_released' || !gs.timer_enabled || !gs.is_paused) {
      return NextResponse.json({ error: 'Timer is not paused.' }, { status: 409 });
    }

    const remaining = Math.max(0, gs.remaining_seconds ?? 0);
    const newDeadline = new Date(now.getTime() + remaining * 1000).toISOString();

    await admin
      .from('game_state')
      .update({
        is_paused: false,
        timer_deadline: newDeadline,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  if (action === 'END_QUESTION') {
    if (
      !gs.current_question_id ||
      !['pushed', 'clue2_released', 'clue3_released', 'clue4_released'].includes(gs.current_phase)
    ) {
      return NextResponse.json({ error: 'No active open question to end.' }, { status: 409 });
    }

    await admin
      .from('questions')
      .update({ status: 'closed' })
      .eq('id', gs.current_question_id);

    await admin
      .from('game_state')
      .update({
        current_phase: 'closed',
        is_paused: false,
        timer_deadline: null,
        remaining_seconds: 0,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  if (action === 'REVEAL_ANSWER') {
    if (!gs.current_question_id || gs.current_phase !== 'closed') {
      return NextResponse.json(
        { error: 'End the question before revealing the answer.' },
        { status: 409 }
      );
    }

    const { data: rpcResult, error: rpcErr } = await admin.rpc(
      'reveal_and_score_question',
      { p_question_id: gs.current_question_id }
    );

    if (rpcErr) {
      return NextResponse.json({ error: rpcErr.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, result: rpcResult });
  }

  if (action === 'NEXT_QUESTION') {
    const { data: nextDraft } = await admin
      .from('questions')
      .select('id')
      .eq('session_id', sessionId)
      .eq('status', 'draft')
      .order('display_order', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!nextDraft) {
      return NextResponse.json(
        { error: 'No remaining draft questions. Switch to Final Leaderboard.' },
        { status: 409 }
      );
    }

    await admin
      .from('game_state')
      .update({
        current_question_id: null,
        current_phase: 'lobby',
        timer_start_at: null,
        timer_deadline: null,
        remaining_seconds: null,
        is_paused: false,
        locked_submissions_count: 0,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true, nextQuestionId: nextDraft.id });
  }

  if (action === 'FINAL_LEADERBOARD') {
    await admin
      .from('game_sessions')
      .update({ game_status: 'final_leaderboard' })
      .eq('id', sessionId);

    await admin
      .from('game_state')
      .update({
        current_phase: 'final_leaderboard',
        is_paused: false,
        timer_deadline: null,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}