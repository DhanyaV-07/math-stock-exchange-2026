import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) {
    throw new Error('.env.local not found in project root.');
  }
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal();

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.');
}

const admin = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  let sessionId = null;

  try {
    console.log('1. Creating isolated simulation session...');
    const { data: session, error: sErr } = await admin
      .from('game_sessions')
      .insert({
        session_name: `SIM_20_TEAMS_${Date.now()}`,
        currency_symbol: '₹',
        starting_balance: 500.0,
        game_status: 'live',
      })
      .select('*')
      .single();
    if (sErr) throw sErr;
    sessionId = session.id;

    await admin
      .from('game_state')
      .insert({ session_id: sessionId, current_phase: 'lobby' });

    console.log('2. Creating 5-clue BOOM question (P0=15, Pt=25, ΔP=10)...');
    const { data: question, error: qErr } = await admin
      .from('questions')
      .insert({
        session_id: sessionId,
        question_number: 1,
        level: 'L1',
        company_name: 'SimSolar Corp',
        ticker: '$SIMS',
        storyline: 'Simulation test company',
        description: 'Predict $SIMS at Period 10.',
        opening_price: 15.0,
        target_period: 10,
        time_unit: 'Quarter',
        actual_function: '2*t + 5',
        actual_price: 25.0,
        correct_classification: 'BOOM',
        timer_enabled: true,
        timer_duration: 45,
        display_order: 1,
        status: 'draft',
      })
      .select('*')
      .single();
    if (qErr) throw qErr;

    await admin.from('clues').insert([
      { question_id: question.id, clue_number: 1, clue_content: 'Q1: ₹7' },
      { question_id: question.id, clue_number: 2, clue_content: 'Q2: ₹9' },
      { question_id: question.id, clue_number: 3, clue_content: 'Q3: ₹11' },
      { question_id: question.id, clue_number: 4, clue_content: 'Q4: ₹13' },
      { question_id: question.id, clue_number: 5, clue_content: 'Q5 (P0): ₹15' },
    ]);

    // Walk Clue 4 timer start + Clue 5 preserving timer_deadline
    const now = new Date();
    const deadline = new Date(now.getTime() + 45_000).toISOString();
    await admin.from('questions').update({ status: 'clue4_released' }).eq('id', question.id);
    await admin
      .from('game_state')
      .update({
        current_question_id: question.id,
        current_phase: 'clue4_released',
        timer_start_at: now.toISOString(),
        timer_deadline: deadline,
        remaining_seconds: 45,
        timer_enabled: true,
        is_paused: false,
      })
      .eq('session_id', sessionId);

    // Release Clue 5 and verify deadline stays unchanged
    await admin
      .from('clues')
      .update({ is_released: true, released_at: new Date().toISOString() })
      .eq('question_id', question.id);

    const { data: gsAfterClue5 } = await admin
      .from('game_state')
      .select('timer_deadline')
      .eq('session_id', sessionId)
      .single();
    assert(
      Date.parse(gsAfterClue5.timer_deadline) === Date.parse(deadline),
      'Clue 5 release must not alter timer_deadline!'
    );

    console.log('3. Inserting 20 dummy teams...');
    const teamRows = Array.from({ length: 20 }, (_, idx) => {
      const n = idx + 1;
      return {
        session_id: sessionId,
        team_name: `Sim Team ${String(n).padStart(2, '0')}`,
        access_credential_hash: 'sim-unused-hash',
        starting_balance: 500.0,
        current_balance: n === 19 ? -50.0 : n === 20 ? 0.0 : 500.0,
        is_active: true,
      };
    });

    const { data: teams, error: tErr } = await admin
      .from('teams')
      .insert(teamRows)
      .select('id, team_name, current_balance')
      .order('team_name', { ascending: true });
    if (tErr) throw tErr;

    const expectedBalances = new Map();
    const submissionPayloads = [];

    teams.forEach((team, idx) => {
      const n = idx + 1;
      if (n <= 5) {
        submissionPayloads.push({ team_id: team.id, question_id: question.id, prediction: 'BOOM', predicted_price: 25, shares: 10, status: 'valid' });
        expectedBalances.set(team.id, 700);
      } else if (n <= 10) {
        submissionPayloads.push({ team_id: team.id, question_id: question.id, prediction: 'CRASH', predicted_price: 25, shares: 5, status: 'valid' });
        expectedBalances.set(team.id, 550);
      } else if (n <= 14) {
        submissionPayloads.push({ team_id: team.id, question_id: question.id, prediction: 'BOOM', predicted_price: 24, shares: 2, status: 'valid' });
        expectedBalances.set(team.id, 595);
      } else if (n <= 16) {
        submissionPayloads.push({ team_id: team.id, question_id: question.id, prediction: 'STALE', predicted_price: 22.5, shares: 4, status: 'valid' });
        expectedBalances.set(team.id, 485);
      } else if (n <= 18) {
        // Non-submitters
        expectedBalances.set(team.id, 400);
      } else if (n === 19) {
        submissionPayloads.push({ team_id: team.id, question_id: question.id, prediction: 'CRASH', predicted_price: 25, shares: 0, status: 'valid' });
        expectedBalances.set(team.id, 50);
      } else {
        submissionPayloads.push({ team_id: team.id, question_id: question.id, prediction: 'BOOM', predicted_price: 28, shares: 0, status: 'valid' });
        expectedBalances.set(team.id, 25);
      }
    });

    console.log('4. Firing 18 simultaneous submissions + 2 non-submitters...');
    const results = await Promise.allSettled(
      submissionPayloads.map((p) => admin.from('submissions').insert(p))
    );
    const failedInserts = results.filter(
      (r) => r.status === 'rejected' || r.value.error
    );
    assert(failedInserts.length === 0, `Expected 0 failed inserts, got ${failedInserts.length}`);

    // Verify UNIQUE (team_id, question_id) blocks duplicate submission
    const { error: dupErr } = await admin
      .from('submissions')
      .insert(submissionPayloads[0]);
    assert(dupErr && dupErr.code === '23505', 'Duplicate submission was not blocked with code 23505!');

    console.log('5. Closing question and running reveal_and_score_question RPC twice...');
    await admin.from('questions').update({ status: 'closed' }).eq('id', question.id);

    const { data: rpc1, error: r1Err } = await admin.rpc('reveal_and_score_question', {
      p_question_id: question.id,
    });
    if (r1Err) throw r1Err;
    assert(rpc1.already_revealed === false && rpc1.teams_scored === 20, `Unexpected RPC #1 result: ${JSON.stringify(rpc1)}`);

    const { data: rpc2, error: r2Err } = await admin.rpc('reveal_and_score_question', {
      p_question_id: question.id,
    });
    if (r2Err) throw r2Err;
    assert(rpc2.already_revealed === true, `Unexpected RPC #2 result: ${JSON.stringify(rpc2)}`);

    console.log('6. Verifying PostgreSQL balances and score_transactions ledger...');
    const [{ data: finalTeams }, { data: txs }] = await Promise.all([
      admin.from('teams').select('id, team_name, current_balance').eq('session_id', sessionId).order('team_name'),
      admin.from('score_transactions').select('*').eq('question_id', question.id),
    ]);

    assert(txs.length === 20, `Expected 20 transactions, found ${txs.length}`);

    for (const ft of finalTeams) {
      const actual = Number(ft.current_balance);
      const expected = expectedBalances.get(ft.id);
      assert(actual === expected, `${ft.team_name}: expected ₹${expected}, got ₹${actual}`);
    }

    console.log('✅ ALL LIVE SUPABASE 20-TEAM CONCURRENCY & IDEMPOTENCY CHECKS PASSED!');
  } finally {
    if (sessionId) {
      console.log('7. Cleaning up temporary simulation session...');
      await admin.from('game_sessions').delete().eq('id', sessionId);
    }
  }
}

main().catch((err) => {
  console.error('❌ SIMULATION FAILED:', err.message);
  process.exit(1);
});