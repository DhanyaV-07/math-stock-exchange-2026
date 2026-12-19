import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getTeamSessionFromCookie } from '@/lib/auth/team-session';
import { validateShareAllocation } from '@/lib/validation/investment';

const submitSchema = z.object({
  questionId: z.string().uuid(),
  prediction: z.enum(['BOOM', 'CRASH', 'STALE']),
  predictedPrice: z.number().refine(Number.isFinite, 'Must be a finite number'),
  shares: z.number().int().min(0),
});

// Best-effort per-instance cooldown against double-tap bursts.
// PostgreSQL UNIQUE (team_id, question_id) remains the authoritative lock.
const teamCooldownMs = new Map<string, number>();
const BURST_WINDOW_MS = 1000;

export async function POST(request: Request) {
  try {
    const cookiePayload = await getTeamSessionFromCookie();
    if (!cookiePayload) {
      return NextResponse.json(
        { error: 'Please sign in with your team PIN first.' },
        { status: 401 }
      );
    }

    const nowMs = Date.now();
    const lastAttempt = teamCooldownMs.get(cookiePayload.teamId) ?? 0;
    if (nowMs - lastAttempt < BURST_WINDOW_MS) {
      return NextResponse.json(
        { error: 'Submission already in progress. Please wait a moment.' },
        { status: 429 }
      );
    }
    teamCooldownMs.set(cookiePayload.teamId, nowMs);

    const parsed = submitSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            'Enter a valid prediction (BOOM/CRASH/STALE), numeric target price, and non-negative whole shares.',
        },
        { status: 400 }
      );
    }

    const admin = createSupabaseAdminClient();

    // 1. Validate active team session
    const { data: team } = await admin
      .from('teams')
      .select('id, session_id, current_balance, active_session_token, is_active')
      .eq('id', cookiePayload.teamId)
      .maybeSingle();

    if (
      !team ||
      !team.is_active ||
      team.active_session_token !== cookiePayload.sessionToken
    ) {
      return NextResponse.json(
        { error: 'Team session is no longer active. Please sign in again.' },
        { status: 401 }
      );
    }

    // 2. Validate authoritative game state & question status
    const [{ data: gs }, { data: question }] = await Promise.all([
      admin
        .from('game_state')
        .select('*')
        .eq('session_id', team.session_id)
        .single(),
      admin
        .from('questions')
        .select('id, session_id, opening_price, status, timer_enabled')
        .eq('id', parsed.data.questionId)
        .single(),
    ]);

    if (!gs || !question || question.session_id !== team.session_id) {
      return NextResponse.json({ error: 'Question not found.' }, { status: 404 });
    }

    if (
      gs.current_question_id !== question.id ||
      gs.current_phase !== 'clue4_released' ||
      question.status !== 'clue4_released'
    ) {
      return NextResponse.json(
        {
          error:
            'Trading is currently closed. Submissions are only accepted after Clue 4 is released and before the round ends.',
        },
        { status: 409 }
      );
    }

    // 3. Enforce authoritative server timer & auto-close if expired
    const checkMs = Date.now();
    if (gs.timer_enabled) {
      if (gs.is_paused) {
        return NextResponse.json(
          { error: 'The timer is paused by the host. Wait for it to resume.' },
          { status: 409 }
        );
      }
      if (gs.timer_deadline && checkMs > new Date(gs.timer_deadline).getTime()) {
        await admin.rpc('close_question_if_expired', {
          p_session_id: team.session_id,
        });
        return NextResponse.json(
          { error: 'Time has expired. Submissions are closed.' },
          { status: 409 }
        );
      }
    }

    // 4. Decimal-safe backend investment limit check
    const shareCheck = validateShareAllocation({
      balance: Number(team.current_balance),
      openingPrice: Number(question.opening_price),
      shares: parsed.data.shares,
    });

    if (!shareCheck.valid) {
      return NextResponse.json({ error: shareCheck.error }, { status: 400 });
    }

    // 5. Insert locked submission (UNIQUE constraint prevents duplicates)
    const roundedPrice = Math.round(parsed.data.predictedPrice * 100) / 100;
    const { data: created, error: insertErr } = await admin
      .from('submissions')
      .insert({
        team_id: team.id,
        question_id: question.id,
        prediction: parsed.data.prediction,
        predicted_price: roundedPrice,
        shares: parsed.data.shares,
        submitted_at: new Date(checkMs).toISOString(),
        status: 'valid',
      })
      .select(
        'id, team_id, question_id, prediction, predicted_price, shares, submitted_at, status'
      )
      .single();

    if (insertErr) {
      if (insertErr.code === '23505') {
        return NextResponse.json(
          {
            error:
              'Your team has already submitted a locked prediction for this question.',
          },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: 'Could not save your submission.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ submission: created });
  } catch {
    return NextResponse.json(
      { error: 'Unexpected submission error.' },
      { status: 500 }
    );
  }
}