import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedHost } from '@/lib/auth/host';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { generateTeamPin, hashPin } from '@/lib/auth/team-session';

const bulkImportSchema = z.object({
  sessionId: z.string().uuid(),
  teamNames: z.array(z.string().trim().min(1).max(60)).min(1).max(200),
});

export async function POST(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = bulkImportSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: 'Provide at least one valid team name.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: session } = await admin
    .from('game_sessions')
    .select('id, starting_balance, game_status')
    .eq('id', parsed.data.sessionId)
    .single();

  if (!session) {
    return NextResponse.json({ error: 'Session not found.' }, { status: 404 });
  }

  // Deduplicate incoming list (case-insensitive)
  const seen = new Set<string>();
  const uniqueNames: string[] = [];
  for (const raw of parsed.data.teamNames) {
    const clean = raw.trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      uniqueNames.push(clean);
    }
  }

  // Check existing team names in DB
  const { data: existingTeams } = await admin
    .from('teams')
    .select('team_name')
    .eq('session_id', session.id);

  const existingSet = new Set(
    (existingTeams ?? []).map((t) => t.team_name.trim().toLowerCase())
  );

  const toInsertNames = uniqueNames.filter((n) => !existingSet.has(n.toLowerCase()));
  const skippedDuplicates = uniqueNames.filter((n) => existingSet.has(n.toLowerCase()));

  if (toInsertNames.length === 0) {
    return NextResponse.json(
      { error: 'All provided team names already exist.', skippedDuplicates },
      { status: 409 }
    );
  }

  const generatedCredentials: { team_name: string; pin: string }[] = [];
  const rows = toInsertNames.map((name) => {
    const pin = generateTeamPin();
    generatedCredentials.push({ team_name: name, pin });
    return {
      session_id: session.id,
      team_name: name,
      access_credential_hash: hashPin(pin),
      starting_balance: session.starting_balance,
      current_balance: session.starting_balance,
      is_active: true,
    };
  });

  const { data: inserted, error } = await admin
    .from('teams')
    .insert(rows)
    .select('id, team_name, starting_balance, current_balance');

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    imported: inserted ?? [],
    credentials: generatedCredentials,
    skippedDuplicates,
  });
}

const patchTeamSchema = z.object({
  teamId: z.string().uuid(),
  action: z.enum(['rename', 'reset_session', 'regenerate_pin']),
  teamName: z.string().trim().min(1).max(60).optional(),
});

export async function PATCH(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = patchTeamSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid team update payload.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { teamId, action, teamName } = parsed.data;

  if (action === 'reset_session') {
    const { error } = await admin
      .from('teams')
      .update({ active_session_token: null })
      .eq('id', teamId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (action === 'regenerate_pin') {
    const newPin = generateTeamPin();
    const { error } = await admin
      .from('teams')
      .update({
        access_credential_hash: hashPin(newPin),
        active_session_token: null,
      })
      .eq('id', teamId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, newPin });
  }

  if (action === 'rename' && teamName) {
    const { error } = await admin
      .from('teams')
      .update({ team_name: teamName })
      .eq('id', teamId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unsupported action.' }, { status: 400 });
}

export async function DELETE(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const teamId = searchParams.get('teamId');
  if (!teamId) {
    return NextResponse.json({ error: 'Missing teamId.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: team } = await admin
    .from('teams')
    .select('session_id')
    .eq('id', teamId)
    .single();

  if (!team) {
    return NextResponse.json({ error: 'Team not found.' }, { status: 404 });
  }

  const { data: session } = await admin
    .from('game_sessions')
    .select('game_status')
    .eq('id', team.session_id)
    .single();

  if (session?.game_status !== 'setup') {
    return NextResponse.json(
      { error: 'Cannot delete teams after the game has started.' },
      { status: 409 }
    );
  }

  const { error } = await admin.from('teams').delete().eq('id', teamId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}