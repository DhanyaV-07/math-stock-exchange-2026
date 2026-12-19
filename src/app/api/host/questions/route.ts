import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedHost } from '@/lib/auth/host';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { validateQuestionConsistency } from '@/lib/validation/question';

const questionPayloadSchema = z.object({
  id: z.string().uuid().optional(),
  session_id: z.string().uuid(),
  question_number: z.number().int().positive(),
  level: z.enum(['L1', 'L2', 'L3']),
  company_name: z.string().trim().min(1),
  ticker: z.string().trim().min(1).max(12),
  storyline: z.string().trim().default(''),
  description: z.string().trim().min(1),
  opening_price: z.number().positive(),
  target_period: z.number(),
  time_unit: z.string().trim().min(1).default('Quarter'),
  actual_function: z.string().trim().min(1),
  actual_price: z.number(),
  correct_classification: z.enum(['BOOM', 'CRASH', 'STALE']),
  timer_enabled: z.boolean().default(true),
  timer_duration: z.number().int().positive(),
  display_order: z.number().int().positive(),
  clues: z
    .array(
      z.object({
        clue_number: z.number().int().positive(),
        clue_content: z.string().trim().min(1),
      })
    )
    .min(4),
});

export async function POST(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = questionPayloadSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please complete all required question fields and at least 4 clues.' },
      { status: 400 }
    );
  }

  const consistencyError = validateQuestionConsistency({
    openingPrice: parsed.data.opening_price,
    actualPrice: parsed.data.actual_price,
    classification: parsed.data.correct_classification,
  });
  if (consistencyError) {
    return NextResponse.json({ error: consistencyError }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { clues, id: _unused, ...qData } = parsed.data;

  const { data: created, error } = await admin
    .from('questions')
    .insert(qData)
    .select('*')
    .single();

  if (error || !created) {
    return NextResponse.json({ error: error?.message ?? 'Failed to create question.' }, { status: 500 });
  }

  const clueRows = clues.map((c) => ({
    question_id: created.id,
    clue_number: c.clue_number,
    clue_content: c.clue_content,
    is_released: false,
  }));

  const { error: clueErr } = await admin.from('clues').insert(clueRows);
  if (clueErr) {
    return NextResponse.json({ error: clueErr.message }, { status: 500 });
  }

  return NextResponse.json({ question: created });
}

export async function PATCH(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = questionPayloadSchema.extend({ id: z.string().uuid() }).safeParse(
    await request.json()
  );
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid question update payload.' }, { status: 400 });
  }

  const consistencyError = validateQuestionConsistency({
    openingPrice: parsed.data.opening_price,
    actualPrice: parsed.data.actual_price,
    classification: parsed.data.correct_classification,
  });
  if (consistencyError) {
    return NextResponse.json({ error: consistencyError }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { id, clues, ...qData } = parsed.data;

  const { data: existing } = await admin
    .from('questions')
    .select('status')
    .eq('id', id)
    .single();

  if (!existing || existing.status !== 'draft') {
    return NextResponse.json(
      { error: 'Only draft questions can be edited.' },
      { status: 409 }
    );
  }

  const { error } = await admin.from('questions').update(qData).eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await admin.from('clues').delete().eq('question_id', id);
  await admin.from('clues').insert(
    clues.map((c) => ({
      question_id: id,
      clue_number: c.clue_number,
      clue_content: c.clue_content,
      is_released: false,
    }))
  );

  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const host = await getAuthenticatedHost();
  if (!host) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const questionId = searchParams.get('questionId');
  if (!questionId) {
    return NextResponse.json({ error: 'Missing questionId.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: q } = await admin
    .from('questions')
    .select('status')
    .eq('id', questionId)
    .single();

  if (!q || q.status !== 'draft') {
    return NextResponse.json(
      { error: 'Cannot delete a question after it has been pushed.' },
      { status: 409 }
    );
  }

  const { error } = await admin.from('questions').delete().eq('id', questionId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}