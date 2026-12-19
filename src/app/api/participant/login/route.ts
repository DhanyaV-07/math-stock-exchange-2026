import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { setTeamSessionCookie, verifyPin } from '@/lib/auth/team-session';

const loginSchema = z.object({
  teamName: z.string().trim().min(1),
  pin: z.string().trim().min(4).max(12),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Enter a valid team name and PIN.' },
        { status: 400 }
      );
    }

    const admin = createSupabaseAdminClient();
    const { data: team, error } = await admin
      .from('teams')
      .select('id, session_id, team_name, access_credential_hash, active_session_token, is_active')
      .ilike('team_name', parsed.data.teamName)
      .eq('is_active', true)
      .maybeSingle();

    if (error || !team) {
      return NextResponse.json(
        { error: 'Team not found or inactive.' },
        { status: 401 }
      );
    }

    if (!verifyPin(parsed.data.pin, team.access_credential_hash)) {
      return NextResponse.json(
        { error: 'Invalid team PIN.' },
        { status: 401 }
      );
    }

    if (team.active_session_token) {
      return NextResponse.json(
        {
          error:
            'This team is already logged in on another device. Ask the host to reset your session if needed.',
        },
        { status: 409 }
      );
    }

    const sessionToken = crypto.randomBytes(24).toString('hex');
    const { error: updateErr } = await admin
      .from('teams')
      .update({
        active_session_token: sessionToken,
        last_seen_at: new Date().toISOString(),
      })
      .eq('id', team.id);

    if (updateErr) {
      return NextResponse.json(
        { error: 'Failed to initialize team session.' },
        { status: 500 }
      );
    }

    await setTeamSessionCookie({
      teamId: team.id,
      sessionId: team.session_id,
      sessionToken,
    });

    return NextResponse.json({
      teamId: team.id,
      teamName: team.team_name,
    });
  } catch {
    return NextResponse.json({ error: 'Unexpected login error.' }, { status: 500 });
  }
}