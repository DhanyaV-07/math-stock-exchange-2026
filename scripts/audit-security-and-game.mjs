import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) {
    throw new Error('.env.local not found in project root.');
  }
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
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
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !anonKey || !serviceKey) {
  throw new Error('Missing Supabase env vars in .env.local.');
}

const admin = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const anon = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function assert(cond, msg) {
  if (!cond) throw new Error(`AUDIT FAILED: ${msg}`);
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function runStaticSecurityScan() {
  console.log('1. Scanning src/ for client secret leaks & unsafe eval()...');
  const files = walkFiles(path.resolve(process.cwd(), 'src'));
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const code = stripComments(raw);
    const rel = path.relative(process.cwd(), file);
    const isClient = /^\s*['"]use client['"]/.test(raw);

    if (isClient) {
      assert(
        !code.includes('SUPABASE_SERVICE_ROLE_KEY'),
        `Service role env referenced in client component: ${rel}`
      );
      assert(
        !code.includes('createSupabaseAdminClient'),
        `Admin client imported in client component: ${rel}`
      );
    }

    assert(!/\beval\s*\(/.test(code), `Unsafe eval() found in ${rel}`);
    assert(!/\bnew\s+Function\s*\(/.test(code), `Unsafe new Function() found in ${rel}`);
  }
  console.log(`   Scanned ${files.length} files — no client secret leaks or eval().`);
}

async function runRlsAndRpcChecks(sessionId, q1Id) {
  console.log('2. Verifying RLS & RPC restrictions as anonymous client...');

  // Direct private tables must fail OR return 0 rows
  for (const table of ['questions', 'teams', 'submissions', 'score_transactions']) {
    const { data, error } = await anon.from(table).select('*').limit(1);
    assert(
      Boolean(error) || (Array.isArray(data) && data.length === 0),
      `anon client was able to read rows from protected table "${table}"!`
    );
  }

  // Unreleased clues must not be visible to anon
  const { data: leakedClues } = await anon
    .from('clues')
    .select('id, clue_number, is_released')
    .eq('question_id', q1Id)
    .eq('is_released', false);
  assert(
    !leakedClues || leakedClues.length === 0,
    'anon client saw unreleased clues!'
  );

  // Public questions view must strip answer keys before reveal
  const { data: pubQ, error: pubQErr } = await anon
    .from('public_questions_view')
    .select('id, status, actual_function, actual_price, correct_classification')
    .eq('id', q1Id)
    .single();
  assert(!pubQErr && pubQ, `anon could not read public_questions_view: ${pubQErr?.message}`);
  assert(pubQ.actual_function === null, 'public_questions_view leaked actual_function before reveal!');
  assert(pubQ.actual_price === null, 'public_questions_view leaked actual_price before reveal!');
  assert(pubQ.correct_classification === null, 'public_questions_view leaked correct_classification before reveal!');

  // Public leaderboard view must omit sensitive columns
  const { data: lbRows, error: lbErr } = await anon
    .from('public_leaderboard_view')
    .select('*')
    .eq('session_id', sessionId);
  assert(
    !lbErr && lbRows && lbRows.length === 3,
    `public_leaderboard_view failed for anon: ${lbErr?.message ?? 'unexpected row count'}`
  );
  for (const row of lbRows) {
    assert(!('access_credential_hash' in row), 'public_leaderboard_view exposed access_credential_hash!');
    assert(!('active_session_token' in row), 'public_leaderboard_view exposed active_session_token!');
  }

  // Critical RPCs must reject anon execution (and must actually exist)
  const { error: revealErr } = await anon.rpc('reveal_and_score_question', {
    p_question_id: q1Id,
  });
  assert(Boolean(revealErr), 'anon was allowed to execute reveal_and_score_question!');
  assert(
    !/could not find the function/i.test(revealErr.message),
    `reveal_and_score_question is missing or stale: ${revealErr.message}`
  );

  const { error: closeErr } = await anon.rpc('close_question_if_expired', {
    p_session_id: sessionId,
  });
  assert(Boolean(closeErr), 'anon was allowed to execute close_question_if_expired!');
  assert(
    !/could not find the function/i.test(closeErr.message),
    `close_question_if_expired is missing or stale: ${closeErr.message}`
  );

  console.log('   RLS, safe views, and RPC execution locks verified.');
}

async function main() {
  runStaticSecurityScan();

  let sessionId = null;
  try {
    console.log('3. Creating isolated 3-round live audit session...');
    const { data: session, error: sErr } = await admin
      .from('game_sessions')
      .insert({
        session_name: `AUDIT_STAGE8_${Date.now()}`,
        currency_symbol: '₹',
        starting_balance: 500.0,
        game_status: 'live',
      })
      .select('*')
      .single();
    if (sErr) throw sErr;
    sessionId = session.id;

    const { error: gsInitErr } = await admin
      .from('game_state')
      .insert({ session_id: sessionId, current_phase: 'lobby' });
    if (gsInitErr) throw gsInitErr;

    const { data: teams, error: tErr } = await admin
      .from('teams')
      .insert([
        { session_id: sessionId, team_name: 'Audit Alpha', access_credential_hash: 'h1', starting_balance: 500, current_balance: 500 },
        { session_id: sessionId, team_name: 'Audit Beta', access_credential_hash: 'h2', starting_balance: 500, current_balance: 500 },
        { session_id: sessionId, team_name: 'Audit Gamma', access_credential_hash: 'h3', starting_balance: 500, current_balance: 500 },
      ])
      .select('*')
      .order('team_name', { ascending: true });
    if (tErr) throw tErr;
    const [alpha, beta, gamma] = teams;

    // Insert Q1 (BOOM, 5 clues), Q2 (CRASH below zero), Q3 (STALE)
    const { data: questions, error: qErr } = await admin
      .from('questions')
      .insert([
        {
          session_id: sessionId, question_number: 1, level: 'L1', company_name: 'Audit Solar', ticker: '$ASOL',
          storyline: 's', description: 'd', opening_price: 15, target_period: 10, time_unit: 'Quarter',
          actual_function: '2*t + 5', actual_price: 25, correct_classification: 'BOOM',
          timer_enabled: true, timer_duration: 45, display_order: 1, status: 'clue4_released',
        },
        {
          session_id: sessionId, question_number: 2, level: 'L2', company_name: 'Audit Crash', ticker: '$ACRS',
          storyline: 's', description: 'd', opening_price: 20, target_period: 5, time_unit: 'Year',
          actual_function: '20 - 5*t', actual_price: -5, correct_classification: 'CRASH',
          timer_enabled: true, timer_duration: 90, display_order: 2, status: 'draft',
        },
        {
          session_id: sessionId, question_number: 3, level: 'L3', company_name: 'Audit Flat', ticker: '$AFLT',
          storyline: 's', description: 'd', opening_price: 25, target_period: 8, time_unit: 'Quarter',
          actual_function: '25', actual_price: 25, correct_classification: 'STALE',
          timer_enabled: true, timer_duration: 120, display_order: 3, status: 'draft',
        },
      ])
      .select('*')
      .order('question_number', { ascending: true });
    if (qErr) throw qErr;
    const [q1, q2, q3] = questions;

    const { error: cluesErr } = await admin.from('clues').insert([
      { question_id: q1.id, clue_number: 1, clue_content: 'c1', is_released: true },
      { question_id: q1.id, clue_number: 2, clue_content: 'c2', is_released: true },
      { question_id: q1.id, clue_number: 3, clue_content: 'c3', is_released: true },
      { question_id: q1.id, clue_number: 4, clue_content: 'c4', is_released: true },
      { question_id: q1.id, clue_number: 5, clue_content: 'c5 secret', is_released: false },
    ]);
    if (cluesErr) throw cluesErr;

    const expiredDeadline = new Date(Date.now() - 2000).toISOString();
    const { error: gsUpdateErr } = await admin
      .from('game_state')
      .update({
        current_question_id: q1.id,
        current_phase: 'clue4_released',
        timer_enabled: true,
        is_paused: false,
        timer_deadline: expiredDeadline,
      })
      .eq('session_id', sessionId);
    if (gsUpdateErr) throw gsUpdateErr;

    // Run RLS & view audit while Q1 is live and Clue 5 is unreleased
    await runRlsAndRpcChecks(sessionId, q1.id);

    console.log('4. Testing locked_submissions_count trigger & auto-close RPC...');
    const { error: sub1Err } = await admin.from('submissions').insert([
      { team_id: alpha.id, question_id: q1.id, prediction: 'BOOM', predicted_price: 25, shares: 10, status: 'valid' },
      { team_id: beta.id, question_id: q1.id, prediction: 'CRASH', predicted_price: 0, shares: 10, status: 'valid' },
      // gamma omits Q1
    ]);
    if (sub1Err) throw sub1Err;

    const { data: gsCount, error: gsCountErr } = await admin
      .from('game_state')
      .select('locked_submissions_count')
      .eq('session_id', sessionId)
      .single();
    assert(!gsCountErr && gsCount, `game_state query failed: ${gsCountErr?.message}`);
    assert(
      gsCount.locked_submissions_count === 2,
      `Expected locked_submissions_count=2, got ${gsCount.locked_submissions_count}`
    );

    const { data: autoClose, error: autoCloseErr } = await admin.rpc(
      'close_question_if_expired',
      { p_session_id: sessionId }
    );
    assert(!autoCloseErr && autoClose, `close_question_if_expired failed: ${autoCloseErr?.message}`);
    assert(
      autoClose.closed === true,
      `Expected close_question_if_expired closed=true, got ${JSON.stringify(autoClose)}`
    );

    // Reveal Q1 twice (idempotency check)
    const { error: q1RevErr } = await admin.rpc('reveal_and_score_question', {
      p_question_id: q1.id,
    });
    assert(!q1RevErr, `Q1 reveal failed: ${q1RevErr?.message}`);

    const { data: q1Repeat, error: q1RepeatErr } = await admin.rpc(
      'reveal_and_score_question',
      { p_question_id: q1.id }
    );
    assert(!q1RepeatErr && q1Repeat, `Q1 repeat reveal failed: ${q1RepeatErr?.message}`);
    assert(q1Repeat.already_revealed === true, 'Q1 repeat reveal was not idempotent!');

    // Q2: CRASH (beta goes to -100)
    const { error: sub2Err } = await admin.from('submissions').insert([
      { team_id: alpha.id, question_id: q2.id, prediction: 'CRASH', predicted_price: -4, shares: 20, status: 'valid' },
      { team_id: beta.id, question_id: q2.id, prediction: 'BOOM', predicted_price: 40, shares: 20, status: 'valid' },
      { team_id: gamma.id, question_id: q2.id, prediction: 'BOOM', predicted_price: -5, shares: 0, status: 'valid' },
    ]);
    if (sub2Err) throw sub2Err;
    const { error: q2CloseErr } = await admin
      .from('questions')
      .update({ status: 'closed' })
      .eq('id', q2.id);
    if (q2CloseErr) throw q2CloseErr;
    const { error: q2RevErr } = await admin.rpc('reveal_and_score_question', {
      p_question_id: q2.id,
    });
    assert(!q2RevErr, `Q2 reveal failed: ${q2RevErr?.message}`);

    // Q3: STALE (beta recovers from -100 to +250 with 0 shares)
    const { error: sub3Err } = await admin.from('submissions').insert([
      { team_id: alpha.id, question_id: q3.id, prediction: 'STALE', predicted_price: 27, shares: 5, status: 'valid' },
      { team_id: beta.id, question_id: q3.id, prediction: 'STALE', predicted_price: 25, shares: 0, status: 'valid' },
      { team_id: gamma.id, question_id: q3.id, prediction: 'BOOM', predicted_price: 28, shares: 10, status: 'valid' },
    ]);
    if (sub3Err) throw sub3Err;
    const { error: q3CloseErr } = await admin
      .from('questions')
      .update({ status: 'closed' })
      .eq('id', q3.id);
    if (q3CloseErr) throw q3CloseErr;
    const { error: q3RevErr } = await admin.rpc('reveal_and_score_question', {
      p_question_id: q3.id,
    });
    assert(!q3RevErr, `Q3 reveal failed: ${q3RevErr?.message}`);

    console.log('5. Verifying final balances, ledger count, and ROI...');
    const [
      { data: finalTeams, error: ftErr },
      { data: allTx, error: txErr },
    ] = await Promise.all([
      admin
        .from('teams')
        .select('team_name, starting_balance, current_balance')
        .eq('session_id', sessionId)
        .order('team_name'),
      admin
        .from('score_transactions')
        .select('*')
        .in('question_id', [q1.id, q2.id, q3.id]),
    ]);
    assert(!ftErr && finalTeams, `Failed loading final teams: ${ftErr?.message}`);
    assert(!txErr && allTx, `Failed loading score_transactions: ${txErr?.message}`);
    assert(allTx.length === 9, `Expected 9 ledger rows, found ${allTx.length}`);

    const expected = {
      'Audit Alpha': { balance: 1575, roi: 215 },
      'Audit Beta': { balance: 250, roi: -50 },
      'Audit Gamma': { balance: 425, roi: -15 },
    };

    for (const row of finalTeams) {
      const exp = expected[row.team_name];
      const bal = Number(row.current_balance);
      const roi = Math.round(((bal - Number(row.starting_balance)) / Number(row.starting_balance)) * 10000) / 100;
      assert(bal === exp.balance, `${row.team_name}: expected ₹${exp.balance}, got ₹${bal}`);
      assert(roi === exp.roi, `${row.team_name}: expected ROI ${exp.roi}%, got ${roi}%`);
    }

    console.log('✅ STAGE 8 SECURITY, RLS, TRIGGER & 3-ROUND LIFECYCLE AUDIT PASSED!');
  } finally {
    if (sessionId) {
      console.log('6. Cleaning up temporary audit session...');
      await admin.from('game_sessions').delete().eq('id', sessionId);
    }
  }
}

main().catch((err) => {
  console.error('❌ AUDIT FAILED:', err.message);
  process.exit(1);
});