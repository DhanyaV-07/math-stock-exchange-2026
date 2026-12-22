import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedHost } from '@/lib/auth/host';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

const FIXED_TIMER_SECONDS = 45;

const controlSchema = z.object({
  sessionId: z.string().uuid(),
  questionId: z.string().uuid().optional(),
  startTimer: z.boolean().optional(),
  batchCode: z.enum(['A', 'B', 'C']).optional(),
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
    'TRIGGER_CRASH',
    'LOAD_BATCH',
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
  const { sessionId, questionId, action, startTimer, batchCode } = parsed.data;

  // Fast single-round-trip RPC path for pushing questions & releasing clues
  if (
    action === 'PUSH_QUESTION' ||
    action === 'RELEASE_CLUE_2' ||
    action === 'RELEASE_CLUE_3' ||
    action === 'RELEASE_CLUE_4' ||
    action === 'RELEASE_NEXT_CLUE'
  ) {
    const { data: fastRes, error: fastErr } = await admin.rpc('host_advance_step', {
      p_session_id: sessionId,
      p_action: action,
      p_question_id: questionId ?? null,
      p_start_timer: startTimer ?? true,
      p_timer_seconds: FIXED_TIMER_SECONDS,
    });

    if (fastErr) {
      return NextResponse.json({ error: fastErr.message }, { status: 500 });
    }
    if (!fastRes?.ok) {
      return NextResponse.json(
        { error: fastRes?.error || 'Control transition failed.' },
        { status: Number(fastRes?.status) || 409 }
      );
    }
    return NextResponse.json(fastRes, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (action === 'RESET_KEEP_TEAMS' || action === 'RESET_CLEAR_TEAMS') {
    const { data: resetResult, error: resetErr } = await admin.rpc('reset_game_session', {
      p_session_id: sessionId,
      p_clear_teams: action === 'RESET_CLEAR_TEAMS',
    });

    if (resetErr || !resetResult?.ok) {
      return NextResponse.json(
        { error: resetErr?.message || 'Failed to reset game session.' },
        { status: 500 }
      );
    }
    return NextResponse.json({ ok: true, result: resetResult });
  }

  if (action === 'TRIGGER_CRASH') {
    const { data: crashRes, error: crashErr } = await admin.rpc('trigger_market_crash', {
      p_session_id: sessionId,
      p_percent: 10,
    });
    if (crashErr || !crashRes?.ok) {
      return NextResponse.json(
        { error: crashErr?.message || crashRes?.error || 'Crash trigger failed.' },
        { status: crashRes?.error?.includes('already') ? 409 : 500 }
      );
    }
    return NextResponse.json(crashRes);
  }

  if (action === 'LOAD_BATCH') {
    if (!batchCode) {
      return NextResponse.json({ error: 'batchCode (A, B, or C) is required.' }, { status: 400 });
    }
    const { data: batchRes, error: batchErr } = await admin.rpc('load_question_batch', {
      p_session_id: sessionId,
      p_batch_code: batchCode,
    });
    if (batchErr || !batchRes?.ok) {
      return NextResponse.json(
        { error: batchErr?.message || batchRes?.error || 'Failed to load batch.' },
        { status: 500 }
      );
    }
    return NextResponse.json(batchRes);
  }

  const { data: gs } = await admin
    .from('game_state')
    .select('*')
    .eq('session_id', sessionId)
    .single();

  if (!gs) {
    return NextResponse.json({ error: 'Game state not found.' }, { status: 404 });
  }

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
    if (refreshed) Object.assign(gs, refreshed);
  }

  const now = new Date();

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

    await Promise.all([
      admin.from('questions').update({ status: 'closed' }).eq('id', gs.current_question_id),
      admin
        .from('game_state')
        .update({
          current_phase: 'closed',
          is_paused: false,
          timer_deadline: null,
          remaining_seconds: 0,
          updated_at: now.toISOString(),
        })
        .eq('session_id', sessionId),
    ]);

    return NextResponse.json({ ok: true });
  }

  if (action === 'REVEAL_ANSWER') {
    if (!gs.current_question_id || gs.current_phase !== 'closed') {
      return NextResponse.json(
        { error: 'End the question before revealing the answer.' },
        { status: 409 }
      );
    }

    const { data: rpcResult, error: rpcErr } = await admin.rpc('reveal_and_score_question', {
      p_question_id: gs.current_question_id,
    });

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
        remaining_seconds: FIXED_TIMER_SECONDS,
        is_paused: false,
        locked_submissions_count: 0,
        updated_at: now.toISOString(),
      })
      .eq('session_id', sessionId);

    return NextResponse.json({ ok: true, nextQuestionId: nextDraft.id });
  }

  if (action === 'FINAL_LEADERBOARD') {
    await Promise.all([
      admin.from('game_sessions').update({ game_status: 'final_leaderboard' }).eq('id', sessionId),
      admin
        .from('game_state')
        .update({
          current_phase: 'final_leaderboard',
          is_paused: false,
          timer_deadline: null,
          updated_at: now.toISOString(),
        })
        .eq('session_id', sessionId),
    ]);

    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}