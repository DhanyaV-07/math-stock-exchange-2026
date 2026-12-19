import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedHost } from '@/lib/auth/host';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export async function GET() {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();

  const { data: session, error: sessionErr } = await admin
    .from('game_sessions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1)
    .single();

  if (sessionErr || !session) {
    return NextResponse.json(
      { error: sessionErr?.message || 'No game session found. Run supabase/seed.sql first.' },
      { status: 404 }
    );
  }
  // Auto-close round authoritatively if timer deadline has passed
  await admin.rpc('close_question_if_expired', { p_session_id: session.id });
  const [
    { data: gameState },
    { data: teams },
    { data: questions },
    { data: transactions },
  ] = await Promise.all([
    admin.from('game_state').select('*').eq('session_id', session.id).single(),
    admin
      .from('teams')
      .select('id, session_id, team_name, starting_balance, current_balance, active_session_token, last_seen_at, is_active, created_at')
      .eq('session_id', session.id)
      .eq('is_active', true)
      .order('current_balance', { ascending: false })
      .order('team_name', { ascending: true }),
    admin
      .from('questions')
      .select('*, clues(*)')
      .eq('session_id', session.id)
      .order('display_order', { ascending: true }),
    admin
      .from('score_transactions')
      .select('*')
      .order('created_at', { ascending: false }),
  ]);

  let currentSubmissions: unknown[] = [];
  if (gameState?.current_question_id) {
    const { data: subs } = await admin
      .from('submissions')
      .select('*')
      .eq('question_id', gameState.current_question_id);
    currentSubmissions = subs ?? [];
  }

  const sortedQuestions = (questions ?? []).map((q) => ({
    ...q,
    clues: [...(q.clues ?? [])].sort((a, b) => a.clue_number - b.clue_number),
  }));

  return NextResponse.json({
    serverTime: new Date().toISOString(),
    session,
    gameState,
    teams: (teams ?? []).map((t) => ({
      ...t,
      is_connected: Boolean(t.active_session_token),
    })),
    questions: sortedQuestions,
    submissions: currentSubmissions,
    transactions: transactions ?? [],
  });
}

const sessionUpdateSchema = z.object({
  sessionId: z.string().uuid(),
  starting_balance: z.number().positive().optional(),
  currency_symbol: z.string().trim().min(1).max(4).optional(),
  non_submission_penalty: z.number().min(0).optional(),
});

export async function PATCH(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = sessionUpdateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid session settings.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from('game_sessions')
    .select('game_status')
    .eq('id', parsed.data.sessionId)
    .single();

  if (!existing || existing.game_status !== 'setup') {
    return NextResponse.json(
      { error: 'Session settings can only be changed before the game starts.' },
      { status: 409 }
    );
  }

  const updates: Record<string, unknown> = {};
  if (parsed.data.starting_balance !== undefined) {
    updates.starting_balance = parsed.data.starting_balance;
  }
  if (parsed.data.currency_symbol !== undefined) {
    updates.currency_symbol = parsed.data.currency_symbol;
  }
  if (parsed.data.non_submission_penalty !== undefined) {
    updates.non_submission_penalty = parsed.data.non_submission_penalty;
  }

  const { error } = await admin
    .from('game_sessions')
    .update(updates)
    .eq('id', parsed.data.sessionId);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Sync existing teams' starting/current balance while still in setup
  if (parsed.data.starting_balance !== undefined) {
    await admin
      .from('teams')
      .update({
        starting_balance: parsed.data.starting_balance,
        current_balance: parsed.data.starting_balance,
      })
      .eq('session_id', parsed.data.sessionId);
  }

  return NextResponse.json({ ok: true });
}