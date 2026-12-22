'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { createBrowserClient } from '@supabase/ssr';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  ListChecks,
  LogOut,
  Pause,
  Play,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingDown,
  Trophy,
  Upload,
  Users,
} from 'lucide-react';
import { useAuthoritativeSync } from '@/lib/realtime/useAuthoritativeSync';
import ConnectionBadge from '@/components/ui/ConnectionBadge';
import ScoreLedgerPanel from '@/components/host/ScoreLedgerPanel';
import { evaluateStockFunction } from '@/lib/validation/question';
import {
  type GameSession,
  type GameState,
  type HostQuestion,
  type MarketPrediction,
  type QuestionLevel,
  type ScoreTransaction,
  type Submission,
  type Team,
} from '@/types/game';

const FIXED_TIMER_SECONDS = 45;

interface HostSession extends GameSession {
  crash_triggered_at?: string | null;
  crash_percentage?: number | null;
  active_batch?: 'A' | 'B' | 'C' | string | null;
}

interface HostTeam extends Team {
  is_connected?: boolean;
  tab_switch_count?: number;
  tab_switch_penalty_total?: number;
}

interface HostStateResponse {
  serverTime: string;
  session: HostSession;
  gameState: GameState;
  teams: HostTeam[];
  questions: HostQuestion[];
  submissions: Submission[];
  transactions: ScoreTransaction[];
}

export default function HostDashboardClient({ hostEmail }: { hostEmail: string }) {
  const [data, setData] = useState<HostStateResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'control' | 'teams' | 'questions' | 'ledger'>('control');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [liveCountdown, setLiveCountdown] = useState<number | null>(null);

  // Team bulk import state
  const [bulkText, setBulkText] = useState('');
  const [startingBalanceInput, setStartingBalanceInput] = useState('1000');
  const [currencyInput, setCurrencyInput] = useState('$');
  const [generatedPins, setGeneratedPins] = useState<{ team_name: string; pin: string }[]>([]);

  // Question editor state
  const [editingQId, setEditingQId] = useState<string | null>(null);
  const [qForm, setQForm] = useState({
    company_name: '',
    ticker: '',
    level: 'L1' as QuestionLevel,
    storyline: '',
    description: '',
    opening_price: '10',
    target_period: '7',
    time_unit: 'Quarter',
    actual_function: '2*t + 5',
    actual_price: '19',
    correct_classification: 'BOOM' as MarketPrediction,
    timer_enabled: true,
    timer_duration: FIXED_TIMER_SECONDS,
    clue1: '',
    clue2: '',
    clue3: '',
    clue4: '',
    clue5: '',
    clue6: '',
  });

  const inFlightRef = useRef(false);
  const pendingSyncRef = useRef(false);

  const fetchState = useCallback(async () => {
    if (inFlightRef.current) {
      pendingSyncRef.current = true;
      return;
    }

    inFlightRef.current = true;
    try {
      do {
        pendingSyncRef.current = false;
        try {
          const res = await fetch('/api/host/state', { cache: 'no-store' });
          const raw = await res.text();
          let json: Record<string, unknown> | null = null;
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              json =
                parsed && typeof parsed === 'object'
                  ? (parsed as Record<string, unknown>)
                  : null;
            } catch {
              json = null;
            }
          }

          if (!res.ok) {
            if (res.status === 401) {
              setBanner({
                type: 'err',
                text: 'Host session expired (401). Please sign in again at /login.',
              });
              continue;
            }
            const msg =
              typeof json?.error === 'string'
                ? json.error
                : `Failed to load host state (HTTP ${res.status}).`;
            setBanner({ type: 'err', text: msg });
            continue;
          }

          const payload = json as unknown as HostStateResponse | null;
          if (!payload?.session || !payload?.gameState) {
            setBanner({
              type: 'err',
              text: 'Invalid response received from /api/host/state.',
            });
            continue;
          }

          setData(payload);
          setClockOffsetMs(new Date(payload.serverTime).getTime() - Date.now());
          setStartingBalanceInput(String(payload.session.starting_balance));
          setCurrencyInput(payload.session.currency_symbol);

          // Clear stale /api/host/state errors once a sync succeeds
          setBanner((prev) =>
            prev &&
            prev.type === 'err' &&
            (prev.text.includes('/api/host/state') ||
              prev.text.startsWith('Failed to load host state'))
              ? null
              : prev
          );
        } catch (err) {
          const detail = err instanceof Error ? err.message : 'Unknown error';
          setBanner({
            type: 'err',
            text: `Network error while reaching /api/host/state: ${detail}`,
          });
        } finally {
          setLoading(false);
        }
      } while (pendingSyncRef.current);
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  async function handleSignOut() {
    setBusyAction('SIGN_OUT');
    try {
      const supabase = createBrowserClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
      );
      const { error } = await supabase.auth.signOut();
      if (error) {
        setBanner({ type: 'err', text: `Sign out failed: ${error.message}` });
        setBusyAction(null);
        return;
      }
      window.location.href = '/login';
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      setBanner({ type: 'err', text: `Sign out failed: ${detail}` });
      setBusyAction(null);
    }
  }

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  // Realtime subscription for host live monitor
  const syncStatus = useAuthoritativeSync({
    channelName: 'host-live-sync',
    tables: ['game_state', 'submissions', 'teams', 'questions', 'clues', 'game_sessions'],
    onSync: fetchState,
    enabled: true,
  });

  // Authoritative countdown tick (handles Clue 4 released with timer paused/deferred for Clue 5)
  useEffect(() => {
    const gs = data?.gameState;
    if (!gs) return;

    if (
      gs.current_phase !== 'clue4_released' ||
      !gs.timer_enabled ||
      gs.is_paused ||
      !gs.timer_deadline
    ) {
      setLiveCountdown(gs.remaining_seconds ?? FIXED_TIMER_SECONDS);
      return;
    }

    const tick = () => {
      if (!gs.timer_deadline) return;
      const nowServer = Date.now() + clockOffsetMs;
      const rem = Math.max(0, Math.ceil((new Date(gs.timer_deadline).getTime() - nowServer) / 1000));
      setLiveCountdown(rem);
    };

    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [data?.gameState, clockOffsetMs]);

  // Ping backend automatically when a running countdown hits 0 to seal the round in PostgreSQL
  useEffect(() => {
    const gs = data?.gameState;
    if (
      gs?.current_phase !== 'clue4_released' ||
      !gs.timer_enabled ||
      !gs.timer_deadline ||
      gs.is_paused ||
      liveCountdown !== 0
    ) {
      return;
    }
    const id = setTimeout(() => {
      void fetchState();
    }, 600);
    return () => clearTimeout(id);
  }, [data?.gameState, liveCountdown, fetchState]);

  const activeQuestion = useMemo(() => {
    if (!data?.gameState.current_question_id) return null;
    return data.questions.find((q) => q.id === data.gameState.current_question_id) ?? null;
  }, [data]);

  const nextDraftQuestion = useMemo(() => {
    if (!data) return null;
    return (
      [...data.questions]
        .filter((q) => q.status === 'draft')
        .sort((a, b) => a.question_number - b.question_number)[0] ?? null
    );
  }, [data]);

  const nextExtraClue = useMemo(() => {
    return (
      activeQuestion?.clues?.find((c) => c.clue_number >= 5 && !c.is_released) ?? null
    );
  }, [activeQuestion]);

  const releasedClueCount = useMemo(() => {
    return activeQuestion?.clues?.filter((c) => c.is_released).length ?? 0;
  }, [activeQuestion]);

  async function runControl(
    action: string,
    questionId?: string,
    extra?: { startTimer?: boolean; batchCode?: 'A' | 'B' | 'C' }
  ): Promise<boolean> {
    if (!data) return false;
    setBusyAction(action);
    setBanner(null);
    try {
      const res = await fetch('/api/host/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: data.session.id,
          questionId,
          action,
          ...(extra ?? {}),
        }),
      });
      const raw = await res.text();
      let json: Record<string, unknown> | null = null;
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          json =
            parsed && typeof parsed === 'object'
              ? (parsed as Record<string, unknown>)
              : null;
        } catch {
          json = null;
        }
      }
      if (!res.ok) {
        const msg =
          typeof json?.error === 'string'
            ? json.error
            : `Action failed (HTTP ${res.status}).`;
        setBanner({ type: 'err', text: msg });
        return false;
      }

      let okMsg = `Action completed: ${action.replaceAll('_', ' ')}`;
      if (action === 'TRIGGER_CRASH') {
        const pct = json?.crash_percentage ?? 10;
        const count = json?.affected_teams ?? 0;
        okMsg = `Market crash triggered! -${pct}% applied to ${count} team(s).`;
      } else if (action === 'LOAD_BATCH') {
        okMsg = `Loaded Batch ${json?.batch ?? extra?.batchCode} (${json?.questions_loaded ?? 10} questions, 45s timer, 1,000 base capital).`;
      } else if (action === 'RELEASE_CLUE_4') {
        okMsg =
          json?.timerStarted === false
            ? 'Clue 4 released (waiting for Clue 5 to start 45s timer).'
            : 'Clue 4 released — 45s timer started!';
      } else if (action === 'RELEASE_NEXT_CLUE') {
        const n = json?.releasedClueNumber ?? '';
        okMsg = json?.timerStarted
          ? `Clue ${n} released — 45s timer started!`
          : `Clue ${n} released (timer keeps running).`;
      }

      setBanner({ type: 'ok', text: okMsg });
      await fetchState();
      return true;
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      setBanner({
        type: 'err',
        text: `Network error while reaching /api/host/control: ${detail}`,
      });
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveSessionConfig() {
    if (!data) return;
    setBusyAction('SAVE_CONFIG');
    const res = await fetch('/api/host/state', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: data.session.id,
        starting_balance: Number(startingBalanceInput),
        currency_symbol: currencyInput,
      }),
    });
    const json = await res.json();
    setBusyAction(null);
    if (!res.ok) {
      setBanner({ type: 'err', text: json.error });
    } else {
      setBanner({ type: 'ok', text: 'Starting balance & currency updated.' });
      fetchState();
    }
  }

  async function handleBulkImport() {
    if (!data) return;
    const names = bulkText
      .split(/\r?\n/)
      .map((line) => line.split(',')[0].trim())
      .filter(Boolean);

    if (names.length === 0) {
      setBanner({ type: 'err', text: 'Paste at least one team name.' });
      return;
    }

    setBusyAction('IMPORT_TEAMS');
    const res = await fetch('/api/host/teams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: data.session.id, teamNames: names }),
    });
    const json = await res.json();
    setBusyAction(null);

    if (!res.ok) {
      setBanner({ type: 'err', text: json.error });
    } else {
      setGeneratedPins((prev) => [...json.credentials, ...prev]);
      setBulkText('');
      setBanner({
        type: 'ok',
        text: `Imported ${json.imported.length} team(s). Print or copy their PINs below!`,
      });
      fetchState();
    }
  }

  function handleCsvUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.split(',')[0].trim())
        .filter((l) => l && l.toLowerCase() !== 'team_name' && l.toLowerCase() !== 'team');
      setBulkText(lines.join('\n'));
    };
    reader.readAsText(file);
  }

  async function handleTeamAction(
    teamId: string,
    action: 'reset_session' | 'regenerate_pin',
    teamName: string
  ) {
    const res = await fetch('/api/host/teams', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId, action }),
    });
    const json = await res.json();
    if (!res.ok) {
      setBanner({ type: 'err', text: json.error });
    } else {
      if (json.newPin) {
        setGeneratedPins((prev) => [{ team_name: teamName, pin: json.newPin }, ...prev]);
        setBanner({ type: 'ok', text: `New PIN for ${teamName}: ${json.newPin}` });
      } else {
        setBanner({ type: 'ok', text: `Session reset for ${teamName}.` });
      }
      fetchState();
    }
  }

  async function handleDeleteTeam(teamId: string) {
    const res = await fetch(`/api/host/teams?teamId=${teamId}`, { method: 'DELETE' });
    const json = await res.json();
    if (!res.ok) setBanner({ type: 'err', text: json.error });
    else fetchState();
  }

  async function handleSaveQuestion(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;

    const nextNum = editingQId
      ? data.questions.find((q) => q.id === editingQId)?.question_number ?? 1
      : data.questions.length + 1;

    const clues = [
      { clue_number: 1, clue_content: qForm.clue1 },
      { clue_number: 2, clue_content: qForm.clue2 },
      { clue_number: 3, clue_content: qForm.clue3 },
      { clue_number: 4, clue_content: qForm.clue4 },
    ];
    if (qForm.clue5.trim()) {
      clues.push({ clue_number: 5, clue_content: qForm.clue5.trim() });
    }
    if (qForm.clue6.trim()) {
      clues.push({ clue_number: 6, clue_content: qForm.clue6.trim() });
    }

    const payload = {
      id: editingQId ?? undefined,
      session_id: data.session.id,
      question_number: nextNum,
      display_order: nextNum,
      level: qForm.level,
      company_name: qForm.company_name,
      ticker: qForm.ticker.startsWith('$') ? qForm.ticker : `$${qForm.ticker}`,
      storyline: qForm.storyline,
      description: qForm.description,
      opening_price: Number(qForm.opening_price),
      target_period: Number(qForm.target_period),
      time_unit: qForm.time_unit,
      actual_function: qForm.actual_function,
      actual_price: Number(qForm.actual_price),
      correct_classification: qForm.correct_classification,
      timer_enabled: qForm.timer_enabled,
      timer_duration: FIXED_TIMER_SECONDS,
      clues,
    };

    const res = await fetch('/api/host/questions', {
      method: editingQId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) {
      setBanner({ type: 'err', text: json.error });
    } else {
      setBanner({ type: 'ok', text: editingQId ? 'Question updated.' : 'Question created.' });
      setEditingQId(null);
      setQForm({
        company_name: '',
        ticker: '',
        level: 'L1',
        storyline: '',
        description: '',
        opening_price: '10',
        target_period: '7',
        time_unit: 'Quarter',
        actual_function: '2*t + 5',
        actual_price: '19',
        correct_classification: 'BOOM',
        timer_enabled: true,
        timer_duration: FIXED_TIMER_SECONDS,
        clue1: '',
        clue2: '',
        clue3: '',
        clue4: '',
        clue5: '',
        clue6: '',
      });
      fetchState();
    }
  }

  function handleAutoEvaluate() {
    const res = evaluateStockFunction(qForm.actual_function, Number(qForm.target_period));
    if (!res.valid || res.evaluatedPrice === null) {
      setBanner({ type: 'err', text: res.error ?? 'Evaluation failed.' });
      return;
    }
    const p0 = Number(qForm.opening_price);
    const cls: MarketPrediction =
      Math.abs(res.evaluatedPrice - p0) < 0.001
        ? 'STALE'
        : res.evaluatedPrice > p0
        ? 'BOOM'
        : 'CRASH';
    setQForm((prev) => ({
      ...prev,
      actual_price: String(res.evaluatedPrice),
      correct_classification: cls,
    }));
    setBanner({
      type: 'ok',
      text: `Evaluated P(${qForm.target_period}) = ${res.evaluatedPrice} (${cls})`,
    });
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-slate-300">
        Loading Host Control Desk...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="market-card max-w-md p-6">
          <p className="font-mono text-xs font-bold uppercase text-rose-400">
            Failed to Load Host Desk
          </p>
          <p className="mt-2 text-sm text-slate-300">
            {banner?.text || 'Could not reach /api/host/state. Check your VS Code terminal for details.'}
          </p>
          <button
            onClick={() => {
              setLoading(true);
              fetchState();
            }}
            className="mt-4 rounded-xl bg-amber-400 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-amber-300"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { session, gameState, teams, questions, submissions, transactions } = data;
  const currency = session.currency_symbol;
  const phase = gameState.current_phase;
  const crashTriggered = Boolean(session.crash_triggered_at);
  const crashPercent = session.crash_percentage ?? 10;
  const activeBatch = session.active_batch ?? 'A';
  const hasClue5OrMore = Boolean(activeQuestion?.clues?.some((c) => c.clue_number >= 5));
  const timerNotStartedYet = !gameState.timer_start_at && !gameState.timer_deadline;
  const q5Revealed = questions.some((q) => q.question_number === 5 && q.status === 'revealed');

  // Map latest transaction per team for bottom leaderboard deltas
  const latestTxByTeam = new Map<string, ScoreTransaction>();
  for (const tx of transactions) {
    if (!latestTxByTeam.has(tx.team_id)) {
      latestTxByTeam.set(tx.team_id, tx);
    }
  }

  const subByTeam = new Map<string, Submission>();
  for (const s of submissions) {
    subByTeam.set(s.team_id, s);
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      {/* SIDEBAR */}
      <aside className="w-full lg:w-64 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0c1229] p-5 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-2 text-amber-400">
            <ShieldCheck className="h-6 w-6" />
            <span className="font-mono text-xs font-bold uppercase tracking-wider">
              Host Desk • v4
            </span>
          </div>
          <h1 className="mt-1 text-lg font-extrabold text-white leading-tight">
            MATH STOCK EXCHANGE
          </h1>
          <p className="mt-1 truncate text-xs text-slate-400">{hostEmail}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <ConnectionBadge status={syncStatus} />
            <span className="rounded-full border border-sky-400/40 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-sky-300">
              Batch {activeBatch}
            </span>
          </div>

          <nav className="mt-6 space-y-1.5">
            <button
              onClick={() => setActiveTab('control')}
              className={`w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition ${
                activeTab === 'control'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <Play className="h-4 w-4" />
              Live Pacing Control
            </button>
            <button
              onClick={() => setActiveTab('teams')}
              className={`w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition ${
                activeTab === 'teams'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <Users className="h-4 w-4" />
              Teams ({teams.length})
            </button>
            <button
              onClick={() => setActiveTab('questions')}
              className={`w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition ${
                activeTab === 'questions'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <ListChecks className="h-4 w-4" />
              Questions ({questions.length})
            </button>
            <button
              onClick={() => setActiveTab('ledger')}
              className={`w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition ${
                activeTab === 'ledger'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <ReceiptText className="h-4 w-4" />
              Ledger & Export ({transactions.length})
            </button>
          </nav>
        </div>

        <div className="mt-6 space-y-2 border-t border-slate-800 pt-4">
          <Link
            href="/presentation"
            target="_blank"
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/20"
          >
            Open Stage Projector <ExternalLink className="h-3.5 w-3.5" />
          </Link>
          <button
            onClick={fetchState}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync Now
          </button>
          <button
            disabled={busyAction !== null}
            onClick={async () => {
              if (
                window.confirm(
                  'Reset to Q1 (Lobby)? Clears all scores/submissions, tab switches, and crash state, and logs out active phones, while keeping registered teams & PINs.'
                )
              ) {
                const ok = await runControl('RESET_KEEP_TEAMS');
                if (ok) setActiveTab('control');
              }
            }}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-amber-400/20 disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset to Q1 (Keep Teams)
          </button>
          <button
            disabled={busyAction !== null}
            onClick={async () => {
              if (
                window.confirm(
                  'FRESH START: Reset to Q1 (Lobby) AND delete all teams, PINs, scores, tab switches, and submissions?'
                )
              ) {
                const ok = await runControl('RESET_CLEAR_TEAMS');
                if (ok) {
                  setGeneratedPins([]);
                  setActiveTab('control');
                }
              }
            }}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" /> Fresh Start (Clear Teams)
          </button>
          <button
            disabled={busyAction !== null}
            onClick={handleSignOut}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      {/* MAIN WORKSPACE */}
      <main className="flex-1 p-5 lg:p-8 space-y-6 overflow-y-auto">
        {banner && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm font-medium ${
              banner.type === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-red-500/40 bg-red-500/10 text-red-300'
            }`}
          >
            {banner.text}
          </div>
        )}

        {/* TAB 1: LIVE CONTROL PANEL */}
        {activeTab === 'control' && (
          <div className="space-y-6">
            <div className="market-card p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <span className="font-mono text-xs font-bold uppercase tracking-wider text-amber-400">
                    Phase: {phase.replaceAll('_', ' ')}
                    {activeQuestion?.clues?.length
                      ? ` • Clues: ${releasedClueCount}/${activeQuestion.clues.length}`
                      : ''}
                    {crashTriggered ? ` • Crash Applied (-${crashPercent}%)` : ''}
                  </span>
                  <h2 className="mt-1 text-2xl font-extrabold text-white">
                    {activeQuestion
                      ? `Q${activeQuestion.question_number}: ${activeQuestion.company_name} (${activeQuestion.ticker})`
                      : 'Market Lobby — Ready to Push Next Question'}
                  </h2>
                </div>

                <div className="flex items-center gap-3 rounded-xl border border-amber-400/30 bg-slate-950/60 px-4 py-2.5">
                  <Clock className="h-5 w-5 text-amber-400" />
                  <div className="flex flex-col items-end leading-none">
                    <span className="font-mono text-2xl font-extrabold text-white">
                      {phase === 'lobby'
                        ? '--'
                        : liveCountdown !== null
                        ? `${liveCountdown}s`
                        : `${FIXED_TIMER_SECONDS}s`}
                    </span>
                    {phase === 'clue4_released' &&
                      timerNotStartedYet &&
                      !gameState.is_paused && (
                        <span className="mt-1 font-mono text-[9px] font-bold uppercase text-amber-300">
                          Ready (Clue 5)
                        </span>
                      )}
                  </div>
                </div>
              </div>

              {/* POST-Q5 MARKET CRASH CALLOUT */}
              {q5Revealed && !crashTriggered && phase === 'revealed' && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/60 bg-rose-600/15 p-4">
                  <div>
                    <p className="font-mono text-xs font-black uppercase text-rose-300">
                      Post-Q5 Event Ready
                    </p>
                    <p className="text-xs text-slate-200">
                      Q5 is revealed. Trigger the dramatic circuit-breaker crash now to deduct {crashPercent}% from every team before pushing Q6.
                    </p>
                  </div>
                  <button
                    disabled={busyAction !== null}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Trigger DRAMATIC MARKET CRASH (-${crashPercent}% from everyone)? This can only run once per session.`
                        )
                      ) {
                        void runControl('TRIGGER_CRASH');
                      }
                    }}
                    className="flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-black uppercase text-white hover:bg-rose-500 disabled:opacity-40"
                  >
                    <TrendingDown className="h-4 w-4" /> Trigger Q5 Crash (-{crashPercent}%)
                  </button>
                </div>
              )}

              {/* ALL QUESTIONS COMPLETE BANNER */}
              {((phase === 'revealed' && !nextDraftQuestion) ||
                phase === 'final_leaderboard') && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-400/10 p-4">
                  <div>
                    <p className="font-mono text-xs font-bold uppercase text-amber-300">
                      All {questions.length} Questions Complete
                    </p>
                    <p className="text-xs text-slate-300">
                      Export the ledger CSV first if you want a record, then reset to Q1 to start a new game.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      disabled={busyAction !== null}
                      onClick={async () => {
                        if (window.confirm('Reset to Q1 (Keep Teams & PINs)?')) {
                          await runControl('RESET_KEEP_TEAMS');
                        }
                      }}
                      className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
                    >
                      New Game (Keep Teams)
                    </button>
                    <button
                      disabled={busyAction !== null}
                      onClick={async () => {
                        if (
                          window.confirm(
                            'FRESH START: Reset to Q1 AND delete all teams, PINs, scores, and submissions?'
                          )
                        ) {
                          const ok = await runControl('RESET_CLEAR_TEAMS');
                          if (ok) setGeneratedPins([]);
                        }
                      }}
                      className="rounded-lg border border-rose-400/50 bg-rose-500/15 px-3 py-1.5 text-xs font-bold text-rose-300 hover:bg-rose-500/25 disabled:opacity-40"
                    >
                      Fresh Start (Clear Teams)
                    </button>
                  </div>
                </div>
              )}

              {/* SEQUENTIAL PACING BUTTONS */}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <button
                  disabled={
                    busyAction !== null ||
                    !nextDraftQuestion ||
                    !['lobby', 'revealed'].includes(phase)
                  }
                  onClick={() => nextDraftQuestion && runControl('PUSH_QUESTION', nextDraftQuestion.id)}
                  className="flex items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
                >
                  <Send className="h-4 w-4" />
                  {nextDraftQuestion
                    ? `PUSH Q${nextDraftQuestion.question_number}`
                    : 'ALL PUSHED'}
                </button>

                <button
                  disabled={busyAction !== null || phase !== 'pushed'}
                  onClick={() => runControl('RELEASE_CLUE_2')}
                  className="rounded-xl bg-sky-500 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
                >
                  RELEASE CLUE 2
                </button>

                <button
                  disabled={busyAction !== null || phase !== 'clue2_released'}
                  onClick={() => runControl('RELEASE_CLUE_3')}
                  className="rounded-xl bg-sky-600 px-4 py-3 text-sm font-bold text-white hover:bg-sky-500 disabled:opacity-40"
                >
                  RELEASE CLUE 3
                </button>

                <button
                  disabled={busyAction !== null || phase !== 'clue3_released'}
                  onClick={() => runControl('RELEASE_CLUE_4', undefined, { startTimer: true })}
                  className="rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                >
                  RELEASE CLUE 4 + 45s
                </button>

                <button
                  disabled={busyAction !== null || phase !== 'clue3_released' || !hasClue5OrMore}
                  onClick={() => runControl('RELEASE_CLUE_4', undefined, { startTimer: false })}
                  className="rounded-xl border border-teal-400/50 bg-teal-500/15 px-4 py-3 text-sm font-bold text-teal-200 hover:bg-teal-500/25 disabled:opacity-40"
                >
                  CLUE 4 (WAIT FOR Q5)
                </button>

                {hasClue5OrMore && (
                  <button
                    disabled={
                      busyAction !== null ||
                      phase !== 'clue4_released' ||
                      !nextExtraClue
                    }
                    onClick={() =>
                      runControl('RELEASE_NEXT_CLUE', undefined, {
                        startTimer: Boolean(nextExtraClue?.clue_number === 5 && timerNotStartedYet),
                      })
                    }
                    className={`rounded-xl px-4 py-3 text-sm font-bold disabled:opacity-40 ${
                      nextExtraClue?.clue_number === 5 && timerNotStartedYet
                        ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                        : 'bg-teal-400 text-slate-950 hover:bg-teal-300'
                    }`}
                  >
                    {nextExtraClue
                      ? nextExtraClue.clue_number === 5 && timerNotStartedYet
                        ? 'RELEASE CLUE 5 + 45s TIMER'
                        : `RELEASE CLUE ${nextExtraClue.clue_number} (Timer Runs)`
                      : 'ALL CLUES RELEASED'}
                  </button>
                )}

                {gameState.is_paused ? (
                  <button
                    disabled={busyAction !== null || phase !== 'clue4_released'}
                    onClick={() => runControl('RESUME_TIMER')}
                    className="flex items-center justify-center gap-2 rounded-xl border border-amber-400/50 bg-amber-400/15 px-4 py-3 text-sm font-bold text-amber-300 disabled:opacity-40"
                  >
                    <Play className="h-4 w-4" /> RESUME TIMER
                  </button>
                ) : (
                  <button
                    disabled={
                      busyAction !== null ||
                      phase !== 'clue4_released' ||
                      !gameState.timer_enabled ||
                      !gameState.timer_deadline
                    }
                    onClick={() => runControl('PAUSE_TIMER')}
                    className="flex items-center justify-center gap-2 rounded-xl border border-slate-600 bg-slate-800 px-4 py-3 text-sm font-bold text-white disabled:opacity-40"
                  >
                    <Pause className="h-4 w-4" /> PAUSE TIMER
                  </button>
                )}

                <button
                  disabled={
                    busyAction !== null ||
                    !['pushed', 'clue2_released', 'clue3_released', 'clue4_released'].includes(phase)
                  }
                  onClick={() => runControl('END_QUESTION')}
                  className="rounded-xl bg-rose-500 px-4 py-3 text-sm font-bold text-white hover:bg-rose-400 disabled:opacity-40"
                >
                  END QUESTION
                </button>

                <button
                  disabled={busyAction !== null || phase !== 'closed'}
                  onClick={() => runControl('REVEAL_ANSWER')}
                  className="flex items-center justify-center gap-2 rounded-xl bg-indigo-500 px-4 py-3 text-sm font-bold text-white hover:bg-indigo-400 disabled:opacity-40"
                >
                  <Sparkles className="h-4 w-4" /> REVEAL ANSWER
                </button>

                <button
                  disabled={busyAction !== null || phase !== 'revealed' || !nextDraftQuestion}
                  onClick={() => runControl('NEXT_QUESTION')}
                  className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-3 text-sm font-bold text-white hover:bg-slate-700 disabled:opacity-40"
                >
                  NEXT QUESTION
                </button>

                <button
                  disabled={busyAction !== null || phase === 'final_leaderboard'}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Switch all screens to Final Market Results? Do this only after the last question is revealed.'
                      )
                    ) {
                      void runControl('FINAL_LEADERBOARD');
                    }
                  }}
                  className="flex items-center justify-center gap-2 rounded-xl border border-amber-400/50 bg-amber-400/10 px-4 py-3 text-sm font-bold text-amber-300 hover:bg-amber-400/20 disabled:opacity-40"
                >
                  <Trophy className="h-4 w-4" /> FINAL BOARD
                </button>

                <button
                  disabled={busyAction !== null}
                  onClick={async () => {
                    if (
                      window.confirm(
                        'Go back to Q1 (Lobby)? Clears all scores/submissions, tab switches, and crash state, and logs out active phones, while keeping registered teams & PINs. Export Ledger CSV first if you need records.'
                      )
                    ) {
                      await runControl('RESET_KEEP_TEAMS');
                    }
                  }}
                  className="flex items-center justify-center gap-2 rounded-xl border border-amber-400/50 bg-amber-400/15 px-4 py-3 text-sm font-bold text-amber-300 hover:bg-amber-400/25 disabled:opacity-40"
                >
                  <RotateCcw className="h-4 w-4" /> GO TO Q1
                </button>

                <button
                  disabled={busyAction !== null || crashTriggered}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Trigger DRAMATIC MARKET CRASH (-${crashPercent}% from everyone)? This can only run once per session.`
                      )
                    ) {
                      void runControl('TRIGGER_CRASH');
                    }
                  }}
                  className="flex items-center justify-center gap-2 rounded-xl border border-rose-400 bg-rose-600/20 px-4 py-3 text-sm font-black text-rose-300 hover:bg-rose-600/35 disabled:opacity-40"
                >
                  <TrendingDown className="h-4 w-4" />
                  {crashTriggered
                    ? `CRASH TRIGGERED (-${crashPercent}%)`
                    : `TRIGGER Q5 CRASH (-${crashPercent}%)`}
                </button>
              </div>
            </div>

            {/* LIVE SUBMISSION MONITOR */}
            <div className="market-card p-6">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="font-mono text-sm font-bold uppercase tracking-wider text-amber-400">
                  Live Submission Monitor ({submissions.length} / {teams.length} Submitted)
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-800 font-mono text-xs uppercase text-slate-400">
                    <tr>
                      <th className="py-2.5 pr-4">Team</th>
                      <th className="py-2.5 pr-4">Submitted?</th>
                      <th className="py-2.5 pr-4">Prediction</th>
                      <th className="py-2.5 pr-4">Stock Value</th>
                      <th className="py-2.5 pr-4">Shares</th>
                      <th className="py-2.5">Switches / Penalty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {teams.map((t) => {
                      const sub = subByTeam.get(t.id);
                      const switches = Number(t.tab_switch_count ?? 0);
                      const penalty = Number(t.tab_switch_penalty_total ?? 0);
                      return (
                        <tr key={t.id}>
                          <td className="py-2.5 pr-4 font-semibold text-white">{t.team_name}</td>
                          <td className="py-2.5 pr-4">
                            {sub ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-bold text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Yes
                              </span>
                            ) : (
                              <span className="text-xs text-slate-500">No</span>
                            )}
                          </td>
                          <td className="py-2.5 pr-4 font-mono font-bold text-slate-200">
                            {sub ? sub.prediction : '—'}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-slate-200">
                            {sub ? `${currency}${sub.predicted_price}` : '—'}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-slate-200">
                            {sub ? sub.shares : '—'}
                          </td>
                          <td className="py-2.5 font-mono text-xs">
                            {switches === 0 ? (
                              <span className="text-slate-500">0</span>
                            ) : switches === 1 ? (
                              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-bold text-amber-300">
                                1 (Warned)
                              </span>
                            ) : (
                              <span className="rounded-full bg-rose-500/15 px-2 py-0.5 font-bold text-rose-300">
                                {switches} (−{currency}
                                {penalty.toFixed(0)})
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {teams.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-500">
                          No teams yet. Add teams in the Teams tab.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* BOTTOM HOST LEADERBOARD */}
            <div className="market-card p-6">
              <h3 className="mb-4 font-mono text-sm font-bold uppercase tracking-wider text-sky-400">
                Live Host Leaderboard
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-800 font-mono text-xs uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-4">Rank</th>
                      <th className="py-2 pr-4">Team</th>
                      <th className="py-2 pr-4">Current Balance</th>
                      <th className="py-2 pr-4">Previous</th>
                      <th className="py-2 pr-4">Latest Change</th>
                      <th className="py-2 pr-4">Total P/L</th>
                      <th className="py-2">Switches</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono">
                    {teams.map((t, idx) => {
                      const tx = latestTxByTeam.get(t.id);
                      const latestDelta = tx ? tx.final_balance - tx.previous_balance : 0;
                      const totalPL = t.current_balance - t.starting_balance;
                      const switches = Number(t.tab_switch_count ?? 0);
                      const penalty = Number(t.tab_switch_penalty_total ?? 0);
                      return (
                        <tr key={t.id}>
                          <td className="py-2.5 pr-4 font-bold text-amber-400">#{idx + 1}</td>
                          <td className="py-2.5 pr-4 font-sans font-semibold text-white">
                            {t.team_name}
                          </td>
                          <td className="py-2.5 pr-4 font-bold text-white">
                            {currency}
                            {Number(t.current_balance).toFixed(2)}
                          </td>
                          <td className="py-2.5 pr-4 text-slate-400">
                            {currency}
                            {Number(tx ? tx.previous_balance : t.starting_balance).toFixed(2)}
                          </td>
                          <td
                            className={`py-2.5 pr-4 font-bold ${
                              latestDelta > 0
                                ? 'text-emerald-400'
                                : latestDelta < 0
                                ? 'text-rose-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {latestDelta >= 0 ? '+' : ''}
                            {latestDelta.toFixed(2)}
                          </td>
                          <td
                            className={`py-2.5 pr-4 font-bold ${
                              totalPL > 0
                                ? 'text-emerald-400'
                                : totalPL < 0
                                ? 'text-rose-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {totalPL >= 0 ? '+' : ''}
                            {totalPL.toFixed(2)}
                          </td>
                          <td className="py-2.5 text-xs">
                            {switches === 0 ? (
                              <span className="text-slate-500">0</span>
                            ) : switches === 1 ? (
                              <span className="text-amber-300 font-bold">1 (Warn)</span>
                            ) : (
                              <span className="text-rose-300 font-bold">
                                {switches} (−{currency}
                                {penalty.toFixed(0)})
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: TEAM MANAGEMENT */}
        {activeTab === 'teams' && (
          <div className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="market-card p-6 space-y-4">
                <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-amber-400">
                  Bulk Team Import (Paste or CSV)
                </h2>
                <textarea
                  rows={6}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder={'Team Alpha\nTeam Beta\nTeam Gamma'}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/70 p-3 font-mono text-sm text-white focus:border-amber-400 focus:outline-none"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={handleBulkImport}
                    disabled={busyAction !== null}
                    className="rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-300"
                  >
                    Import Teams & Generate PINs
                  </button>
                  <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-700 px-3.5 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-800">
                    <Upload className="h-4 w-4" /> Upload CSV
                    <input type="file" accept=".csv,.txt" onChange={handleCsvUpload} className="hidden" />
                  </label>
                </div>
              </div>

              <div className="market-card p-6 space-y-4">
                <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-sky-400">
                  Pre-Game Capital Configuration
                </h2>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Starting Balance</label>
                    <input
                      type="number"
                      value={startingBalanceInput}
                      disabled={session.game_status !== 'setup'}
                      onChange={(e) => setStartingBalanceInput(e.target.value)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Currency Symbol</label>
                    <input
                      type="text"
                      value={currencyInput}
                      disabled={session.game_status !== 'setup'}
                      onChange={(e) => setCurrencyInput(e.target.value)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white disabled:opacity-50"
                    />
                  </div>
                </div>
                <button
                  onClick={handleSaveSessionConfig}
                  disabled={session.game_status !== 'setup' || busyAction !== null}
                  className="rounded-xl bg-sky-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
                >
                  Save Capital Settings
                </button>

                <div className="border-t border-slate-800 pt-4">
                  <p className="mb-2 font-mono text-xs font-bold uppercase tracking-wider text-amber-300">
                    Question Batch Switcher (Active: Batch {activeBatch})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {(['A', 'B', 'C'] as const).map((b) => (
                      <button
                        key={b}
                        disabled={busyAction !== null}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Load Batch ${b} (10 companies, 45s timers, 1,000 starting capital)? This resets current game progress.`
                            )
                          ) {
                            void runControl('LOAD_BATCH', undefined, { batchCode: b });
                          }
                        }}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-bold disabled:opacity-40 ${
                          activeBatch === b
                            ? 'border-sky-300 bg-sky-400 text-slate-950'
                            : 'border-sky-400/50 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                        }`}
                      >
                        Load Batch {b}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {generatedPins.length > 0 && (
              <div className="market-card border-amber-400/40 p-6">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-mono text-sm font-bold uppercase text-amber-400">
                    Generated Team Login Sheet (Save or Print Now)
                  </h3>
                  <button
                    onClick={() => window.print()}
                    className="flex items-center gap-1.5 rounded-lg border border-amber-400/40 px-3 py-1.5 text-xs font-bold text-amber-300"
                  >
                    <Printer className="h-3.5 w-3.5" /> Print Sheet
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {generatedPins.map((item, i) => (
                    <div
                      key={`${item.team_name}-${i}`}
                      className="flex items-center justify-between rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-2 font-mono text-sm"
                    >
                      <span className="font-sans font-semibold text-white">{item.team_name}</span>
                      <span className="font-bold text-amber-400">{item.pin}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="market-card p-6">
              <h3 className="mb-4 font-mono text-sm font-bold uppercase text-slate-300">
                Registered Teams ({teams.length})
              </h3>
              <div className="space-y-2">
                {teams.map((t) => {
                  const switches = Number(t.tab_switch_count ?? 0);
                  const penalty = Number(t.tab_switch_penalty_total ?? 0);
                  return (
                    <div
                      key={t.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/40 px-4 py-3"
                    >
                      <div>
                        <p className="font-semibold text-white">{t.team_name}</p>
                        <p className="font-mono text-xs text-slate-400">
                          Balance: {currency}
                          {Number(t.current_balance).toFixed(2)} •{' '}
                          {t.is_connected ? (
                            <span className="text-emerald-400">Active Session</span>
                          ) : (
                            <span>Not Logged In</span>
                          )}
                          {switches > 0 && (
                            <span className={switches === 1 ? ' text-amber-300' : ' text-rose-300'}>
                              {' '}
                              • Switches: {switches}
                              {penalty > 0 ? ` (−${currency}${penalty.toFixed(0)})` : ' (Warned)'}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleTeamAction(t.id, 'reset_session', t.team_name)}
                          className="flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> Reset Session
                        </button>
                        <button
                          onClick={() => handleTeamAction(t.id, 'regenerate_pin', t.team_name)}
                          className="rounded-lg border border-amber-400/40 px-2.5 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-400/10"
                        >
                          New PIN
                        </button>
                        {session.game_status === 'setup' && (
                          <button
                            onClick={() => handleDeleteTeam(t.id)}
                            className="rounded-lg border border-rose-500/40 p-1.5 text-rose-400 hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: QUESTION EDITOR */}
        {activeTab === 'questions' && (
          <div className="grid gap-6 lg:grid-cols-12">
            <form onSubmit={handleSaveQuestion} className="market-card p-6 lg:col-span-7 space-y-4">
              <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-amber-400">
                {editingQId ? 'Edit Question' : 'Create New Question'}
              </h2>

              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  required
                  placeholder="Company Name"
                  value={qForm.company_name}
                  onChange={(e) => setQForm({ ...qForm, company_name: e.target.value })}
                  className="rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                />
                <input
                  required
                  placeholder="Ticker (e.g. $APEX)"
                  value={qForm.ticker}
                  onChange={(e) => setQForm({ ...qForm, ticker: e.target.value.toUpperCase() })}
                  className="rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white"
                />
                <select
                  value={qForm.level}
                  onChange={(e) => {
                    const lvl = e.target.value as QuestionLevel;
                    setQForm({
                      ...qForm,
                      level: lvl,
                      timer_duration: FIXED_TIMER_SECONDS,
                    });
                  }}
                  className="rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                >
                  <option value="L1">L1 (45s)</option>
                  <option value="L2">L2 (45s)</option>
                  <option value="L3">L3 (45s)</option>
                </select>
              </div>

              <input
                placeholder="Company Storyline"
                value={qForm.storyline}
                onChange={(e) => setQForm({ ...qForm, storyline: e.target.value })}
                className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
              />
              <textarea
                required
                rows={2}
                placeholder="Question Description"
                value={qForm.description}
                onChange={(e) => setQForm({ ...qForm, description: e.target.value })}
                className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
              />

              <div className="space-y-2">
                <input
                  required
                  placeholder="Clue 1 (Shown when question is pushed)"
                  value={qForm.clue1}
                  onChange={(e) => setQForm({ ...qForm, clue1: e.target.value })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                />
                <input
                  required
                  placeholder="Clue 2"
                  value={qForm.clue2}
                  onChange={(e) => setQForm({ ...qForm, clue2: e.target.value })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                />
                <input
                  required
                  placeholder="Clue 3 (Timer does NOT start yet)"
                  value={qForm.clue3}
                  onChange={(e) => setQForm({ ...qForm, clue3: e.target.value })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                />
                <input
                  required
                  placeholder="Clue 4 (Start 45s timer here or wait for Clue 5)"
                  value={qForm.clue4}
                  onChange={(e) => setQForm({ ...qForm, clue4: e.target.value })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                />
                <input
                  placeholder="Clue 5 (Optional — can start 45s timer here)"
                  value={qForm.clue5}
                  onChange={(e) => setQForm({ ...qForm, clue5: e.target.value })}
                  className="w-full rounded-xl border border-slate-700/70 bg-slate-950/40 px-3 py-2 text-sm text-slate-200"
                />
                <input
                  placeholder="Clue 6 (Optional — released while timer keeps running)"
                  value={qForm.clue6}
                  onChange={(e) => setQForm({ ...qForm, clue6: e.target.value })}
                  className="w-full rounded-xl border border-slate-700/70 bg-slate-950/40 px-3 py-2 text-sm text-slate-200"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="text-xs text-slate-400">Opening Price (P₀)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={qForm.opening_price}
                    onChange={(e) => setQForm({ ...qForm, opening_price: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-400">Target Period (t)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={qForm.target_period}
                    onChange={(e) => setQForm({ ...qForm, target_period: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-400">Time Unit</label>
                  <input
                    required
                    value={qForm.time_unit}
                    onChange={(e) => setQForm({ ...qForm, time_unit: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="text-xs text-slate-400">Hidden Function P(t) (mathjs)</label>
                  <div className="mt-1 flex gap-2">
                    <input
                      required
                      value={qForm.actual_function}
                      onChange={(e) => setQForm({ ...qForm, actual_function: e.target.value })}
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white"
                    />
                    <button
                      type="button"
                      onClick={handleAutoEvaluate}
                      className="rounded-xl border border-sky-400/50 bg-sky-500/15 px-3 text-xs font-bold text-sky-300"
                    >
                      Verify
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-xs text-slate-400">Actual Price (Pₜ)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={qForm.actual_price}
                    onChange={(e) => setQForm({ ...qForm, actual_price: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <select
                  value={qForm.correct_classification}
                  onChange={(e) =>
                    setQForm({ ...qForm, correct_classification: e.target.value as MarketPrediction })
                  }
                  className="rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 font-mono text-sm font-bold text-white"
                >
                  <option value="BOOM">BOOM</option>
                  <option value="CRASH">CRASH</option>
                  <option value="STALE">STALE</option>
                </select>
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={qForm.timer_enabled}
                    onChange={(e) => setQForm({ ...qForm, timer_enabled: e.target.checked })}
                  />
                  Enable Timer ({FIXED_TIMER_SECONDS}s fixed)
                </label>
              </div>

              <button
                type="submit"
                className="flex items-center gap-2 rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-extrabold text-slate-950 hover:bg-amber-300"
              >
                <Plus className="h-4 w-4" />
                {editingQId ? 'Update Question' : 'Save Question'}
              </button>
            </form>

            <div className="market-card p-6 lg:col-span-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-sm font-bold uppercase text-sky-400">
                  Question Bank ({questions.length})
                </h3>
                <span className="rounded-full border border-sky-400/40 bg-sky-500/10 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase text-sky-300">
                  Batch {activeBatch}
                </span>
              </div>
              {questions.map((q) => (
                <div
                  key={q.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-amber-400">
                      Q{q.question_number} • {q.level} • {q.ticker} • {q.clues?.length ?? 0} clues • 45s
                    </span>
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                      {q.status}
                    </span>
                  </div>
                  <p className="mt-1 font-semibold text-white">{q.company_name}</p>
                  <p className="mt-0.5 font-mono text-xs text-slate-400">
                    P₀={currency}
                    {q.opening_price} → P({q.target_period})={currency}
                    {q.actual_price} ({q.correct_classification})
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: LEDGER & FINAL EXPORT */}
        {activeTab === 'ledger' && (
          <ScoreLedgerPanel
            session={session}
            teams={teams}
            questions={questions}
            transactions={transactions}
          />
        )}
      </main>
    </div>
  );
}