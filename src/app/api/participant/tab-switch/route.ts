import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
// Replace with your repo's actual participant session auth helper:
// e.g. import { getAuthenticatedTeam } from '@/lib/auth/team';

const bodySchema = z.object({
  sessionId: z.string().uuid(),
  questionId: z.string().uuid().nullable().optional(),
  hiddenMs: z.number().int().min(0).max(600000).optional(),
});

export async function POST(request: Request) {
  // Replace with your actual team auth call:
  // const team = await getAuthenticatedTeam();
  // if (!team) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const team = null as null | { id: string; session_id: string };
  if (!team) {
    return NextResponse.json(
      { error: 'Wire getAuthenticatedTeam() in src/app/api/participant/tab-switch/route.ts' },
      { status: 501 }
    );
  }

  const parsed = bodySchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid payload.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('record_tab_switch', {
    p_session_id: team.session_id,
    p_team_id: team.id,
    p_question_id: parsed.data.questionId ?? null,
    p_hidden_ms: parsed.data.hiddenMs ?? null,
  });

  if (error || !data?.ok) {
    return NextResponse.json({ error: error?.message || 'Failed to record.' }, { status: 500 });
  }

  return NextResponse.json(data);
}