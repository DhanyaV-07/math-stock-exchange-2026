import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  clearTeamSessionCookie,
  getTeamSessionFromCookie,
} from '@/lib/auth/team-session';

export async function POST() {
  const cookiePayload = await getTeamSessionFromCookie();
  if (cookiePayload) {
    const admin = createSupabaseAdminClient();
    await admin
      .from('teams')
      .update({ active_session_token: null })
      .eq('id', cookiePayload.teamId)
      .eq('active_session_token', cookiePayload.sessionToken);
  }
  await clearTeamSessionCookie();
  return NextResponse.json({ ok: true });
}