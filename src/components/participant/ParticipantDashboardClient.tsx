'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Lock,
  LogOut,
  Minus,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Trophy,
  Wallet,
} from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { computeMaxShares } from '@/lib/validation/investment';
import type {
  Clue,
  GameState,
  MarketPrediction,
  PublicQuestion,
  ScoreTransaction,
  Submission,
} from '@/types/game';

type ReleasedClue = Pick<
  Clue,
  'id' | 'question_id' | 'clue_number' | 'clue_content' | 'released_at'
>;

interface ParticipantState {
  authenticated: boolean;
  serverTime: string;
  team: {
    id: string;
    team_name: string;
    starting_balance: number;
    current_balance: number;
  };
  session: {
    id: string;
    session_name: string;
    currency_symbol: string;
    starting_balance: number;
    non_submission_penalty: number;
    stale_correct_bonus: number;
    stale_wrong_penalty: number;
    game_status: string;
  };
  gameState: GameState;
  question: PublicQuestion | null;
  clues: ReleasedClue[];
  submission: Submission | null;
  transaction: ScoreTransaction | null;
  finalSummary: {
    rank: number;
    totalTeams: number;
    roiPercent: number;
  } | null;
}

export default function ParticipantDashboardClient() {
  const [state, setState] = useState<ParticipantState | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);

  // Login form state
  const [teamNameInput, setTeamNameInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Order ticket state
  const [prediction, setPrediction] = useState<MarketPrediction | null>(null);
  const [predictedPrice, setPredictedPrice] = useState('');
  const [sharesInput, setSharesInput] = useState('0');
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/participant/state', { cache: 'no-store' });
      if (res.status === 401) {
        const json = await res.json().catch(() => ({}));
        setState(null);
        if (json?.error) setAuthError(json.error);
        return;
      }
      if (!res.ok) return;
      const payload: ParticipantState = await res.json();
      setState(payload);
      setClockOffsetMs(new Date(payload.serverTime).getTime() - Date.now());
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  // Reset form inputs when moving to a new question
  const currentQuestionId = state?.question?.id ?? null;
  useEffect(() => {
    setPrediction(null);
    setPredictedPrice('');
    setSharesInput('0');
    setSubmitError(null);
  }, [currentQuestionId]);

  // Supabase Realtime + visibility/reconnect recovery
  useEffect(() => {
    if (!state?.session?.id) return;

    const supabase = createSupabaseBrowserClient();
    const channel = supabase
      .channel(`participant-sync-${state.session.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'game_state' },
        fetchState
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'clues' },
        fetchState
      )
      .subscribe();

    const handleWake = () => {
      if (document.visibilityState === 'visible') {
        fetchState();
      }
    };

    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('online', fetchState);

    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('online', fetchState);
    };
  }, [state?.session?.id, fetchState]);

  // Authoritative server-synced countdown (runs starting at Clue 4)
  useEffect(() => {
    const gs = state?.gameState;
    if (!gs) return;

    if (gs.current_phase !== 'clue4_released' || !gs.timer_enabled) {
      setCountdown(gs.remaining_seconds);
      return;
    }

    if (gs.is_paused) {
      setCountdown(gs.remaining_seconds);
      return;
    }

    const tick = () => {
      if (!gs.timer_deadline) return;
      const nowServer = Date.now() + clockOffsetMs;
      const rem = Math.max(
        0,
        Math.ceil((new Date(gs.timer_deadline).getTime() - nowServer) / 1000)
      );
      setCountdown(rem);
    };

    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [state?.gameState, clockOffsetMs]);

  const maxAffordableShares = useMemo(() => {
    if (!state?.question) return 0;
    return computeMaxShares(
      state.team.current_balance,
      Number(state.question.opening_price)
    );
  }, [state?.team.current_balance, state?.question]);

  const timerExpired = useMemo(() => {
    const gs = state?.gameState;
    if (!gs || gs.current_phase !== 'clue4_released' || !gs.timer_enabled) {
      return false;
    }
    if (gs.is_paused) return false;
    return countdown !== null && countdown <= 0;
  }, [state?.gameState, countdown]);

  function handleToggleSign() {
    const normalized = predictedPrice.replace(/\u2212/g, '-').trim();
    if (!normalized) {
      setPredictedPrice('-');
      return;
    }
    setPredictedPrice(
      normalized.startsWith('-') ? normalized.slice(1) : `-${normalized}`
    );
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setLoginBusy(true);
    try {
      const res = await fetch('/api/participant/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          teamName: teamNameInput.trim(),
          pin: pinInput.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setAuthError(json.error || 'Login failed.');
        return;
      }
      setPinInput('');
      await fetchState();
    } catch {
      setAuthError('Network error. Please try again.');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/participant/logout', { method: 'POST' });
    setState(null);
    setAuthError(null);
  }

  async function handleSubmitOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!state?.question) return;
    setSubmitError(null);

    if (!prediction) {
      setSubmitError('Select BOOM, CRASH, or STALE first.');
      return;
    }

    const cleanedPrice = predictedPrice.replace(/\u2212/g, '-').trim();
    const parsedPrice = Number(cleanedPrice);
    if (cleanedPrice === '' || cleanedPrice === '-' || !Number.isFinite(parsedPrice)) {
      setSubmitError('Enter a valid numeric predicted stock price.');
      return;
    }

    const parsedShares = Number(sharesInput.trim());
    if (
      sharesInput.trim() === '' ||
      !Number.isInteger(parsedShares) ||
      parsedShares < 0
    ) {
      setSubmitError('Shares must be a non-negative whole number.');
      return;
    }

    if (parsedShares > maxAffordableShares) {
      setSubmitError(
        `Maximum affordable shares for your current balance is ${maxAffordableShares}.`
      );
      return;
    }

    setSubmitBusy(true);
    try {
      const res = await fetch('/api/participant/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: state.question.id,
          prediction,
          predictedPrice: parsedPrice,
          shares: parsedShares,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setSubmitError(json.error || 'Submission rejected.');
        return;
      }
      await fetchState();
    } catch {
      setSubmitError('Network error while submitting. Check your connection.');
    } finally {
      setSubmitBusy(false);
    }
  }

  function formatMoney(val: number, symbol: string): string {
    const abs = Math.abs(val).toFixed(2);
    return val < 0 ? `-${symbol}${abs}` : `${symbol}${abs}`;
  }

  if (checkingAuth) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center justify-center px-4 text-sm text-slate-300">
        Connecting to trading floor...
      </main>
    );
  }

  // LOGIN SCREEN
  if (!state) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
        <div className="market-card p-6 sm:p-7">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-wider text-emerald-300">
            Mobile Trading Terminal
          </div>
          <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-white">
            MATHEMATICAL STOCK EXCHANGE 2026
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Enter your team name and 6-digit PIN from the event host.
          </p>

          <form onSubmit={handleLogin} className="mt-6 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-300">
                Team Name
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={teamNameInput}
                onChange={(e) => setTeamNameInput(e.target.value)}
                placeholder="e.g. Team Alpha"
                className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3 text-base text-white focus:border-emerald-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-300">
                Team PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                required
                autoComplete="current-password"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="6-digit PIN"
                className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3 font-mono text-lg tracking-widest text-white focus:border-emerald-400 focus:outline-none"
              />
            </div>

            {authError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loginBusy}
              className="w-full rounded-xl bg-emerald-500 py-3.5 text-base font-extrabold text-slate-950 transition active:scale-[0.99] disabled:opacity-50"
            >
              {loginBusy ? 'Signing In...' : 'Enter Trading Floor'}
            </button>
          </form>
        </div>
      </main>
    );
  }

  const {
    team,
    session,
    gameState,
    question,
    clues,
    submission,
    transaction,
    finalSummary,
  } = state;
  const currency = session.currency_symbol;
  const phase = gameState.current_phase;
  const balanceNegativeOrZero = team.current_balance <= 0;

  return (
    <main className="mx-auto min-h-screen max-w-md px-3.5 pb-12 pt-4 space-y-4">
      {/* STICKY TEAM STATUS HEADER */}
      <header className="market-card sticky top-2 z-20 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-mono text-[10px] font-bold uppercase tracking-wider text-amber-400">
              {team.team_name}
            </p>
            <div className="flex items-center gap-1.5">
              <Wallet className="h-4 w-4 text-emerald-400" />
              <span
                className={`font-mono text-lg font-extrabold ${
                  team.current_balance < 0
                    ? 'text-rose-400'
                    : team.current_balance === 0
                    ? 'text-amber-300'
                    : 'text-white'
                }`}
              >
                {formatMoney(team.current_balance, currency)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {phase === 'clue4_released' && gameState.timer_enabled && (
              <div
                className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-mono text-base font-extrabold ${
                  gameState.is_paused
                    ? 'border-amber-400/50 bg-amber-400/15 text-amber-300'
                    : (countdown ?? 99) <= 10
                    ? 'border-rose-500/60 bg-rose-500/20 text-rose-300'
                    : 'border-sky-400/40 bg-sky-500/15 text-sky-300'
                }`}
              >
                <Clock className="h-4 w-4" />
                <span>
                  {gameState.is_paused ? `${countdown ?? 0}s ❚❚` : `${countdown ?? 0}s`}
                </span>
              </div>
            )}

            <button
              onClick={fetchState}
              aria-label="Refresh state"
              className="rounded-lg border border-slate-700 p-2 text-slate-300 active:bg-slate-800"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              onClick={handleLogout}
              aria-label="Sign out"
              className="rounded-lg border border-slate-700 p-2 text-slate-400 active:bg-slate-800"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* WAITING LOBBY */}
      {phase === 'lobby' && (
        <section className="market-card p-6 text-center space-y-4">
          <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-400/15 text-amber-400">
            <Clock className="h-6 w-6" />
          </div>
          <div>
            <p className="font-mono text-xs font-bold uppercase tracking-wider text-amber-400">
              Market Standby
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-white">
              Welcome, {team.team_name}
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              Waiting for the host to push the next stock round. Keep this screen open.
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 font-mono text-sm">
            <span className="text-slate-400">Available Capital: </span>
            <span className="font-bold text-emerald-400">
              {formatMoney(team.current_balance, currency)}
            </span>
          </div>
        </section>
      )}

      {/* FINAL LEADERBOARD */}
      {phase === 'final_leaderboard' && (
        <section className="market-card border-amber-400/40 p-6 text-center space-y-4">
          <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400/15 text-amber-400">
            <Trophy className="h-8 w-8" />
          </div>
          <div>
            <p className="font-mono text-xs font-bold uppercase tracking-wider text-amber-400">
              Market Closed • Final Results
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-white">
              {team.team_name}
            </h1>
            {finalSummary && (
              <p className="mt-1 font-mono text-lg font-extrabold text-sky-300">
                Rank #{finalSummary.rank} of {finalSummary.totalTeams}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 text-left font-mono text-xs">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <span className="block text-slate-400">Starting Balance</span>
              <span className="mt-1 block text-base font-bold text-slate-200">
                {formatMoney(team.starting_balance, currency)}
              </span>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <span className="block text-slate-400">Final Balance</span>
              <span className="mt-1 block text-base font-bold text-white">
                {formatMoney(team.current_balance, currency)}
              </span>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <span className="block text-slate-400">Total Profit / Loss</span>
              <span
                className={`mt-1 block text-base font-bold ${
                  team.current_balance - team.starting_balance >= 0
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {team.current_balance - team.starting_balance >= 0 ? '+' : ''}
                {formatMoney(team.current_balance - team.starting_balance, currency)}
              </span>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <span className="block text-slate-400">ROI %</span>
              <span
                className={`mt-1 block text-base font-bold ${
                  (finalSummary?.roiPercent ?? 0) >= 0
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {(finalSummary?.roiPercent ?? 0) >= 0 ? '+' : ''}
                {(finalSummary?.roiPercent ?? 0).toFixed(2)}%
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            Look up at the auditorium screen for the complete podium standings.
          </p>
        </section>
      )}

      {/* ACTIVE QUESTION / CLOSED / REVEALED */}
      {question && phase !== 'lobby' && phase !== 'final_leaderboard' && (
        <>
          <section className="market-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-amber-400/15 px-2 py-0.5 font-mono text-xs font-extrabold text-amber-300">
                  Q{question.question_number}
                </span>
                <span className="rounded-lg border border-slate-700 px-2 py-0.5 font-mono text-xs font-bold text-slate-300">
                  {question.level}
                </span>
                <span className="rounded-lg bg-slate-800 px-2 py-0.5 font-mono text-xs font-extrabold text-sky-300">
                  {question.ticker}
                </span>
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                Target: {question.time_unit} {question.target_period}
              </span>
            </div>

            <div>
              <h1 className="text-xl font-extrabold text-white">
                {question.company_name}
              </h1>
              {question.storyline && (
                <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                  {question.storyline}
                </p>
              )}
              <p className="mt-2 text-sm font-medium text-slate-100 leading-snug">
                {question.description}
              </p>
            </div>

            {/* RELEASED CLUES ONLY */}
            <div className="space-y-2 border-t border-slate-800 pt-3">
              <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-sky-400">
                Released Clues ({clues.length})
              </p>
              <AnimatePresence initial={false}>
                {clues.map((clue) => (
                  <motion.div
                    key={clue.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.25 }}
                    className="rounded-xl border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100"
                  >
                    <span className="mr-2 font-mono text-xs font-bold text-amber-400">
                      Clue {clue.clue_number}:
                    </span>
                    {clue.clue_content}
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          </section>

          {/* PRE-CLUE-4 STANDBY */}
          {['pushed', 'clue2_released', 'clue3_released'].includes(phase) && (
            <section className="market-card border-sky-400/30 p-5 text-center space-y-2">
              <p className="font-mono text-xs font-bold uppercase tracking-wider text-sky-400">
                Analysis Window
              </p>
              <p className="text-sm font-semibold text-white">
                Wait for Clue 4 to unlock trading and start the countdown timer.
              </p>
              <p className="text-xs text-slate-400">
                Any Clue 5 or 6 released later will appear above while the timer keeps running.
              </p>
            </section>
          )}

          {/* ORDER SUBMISSION FORM (CLUE 4 OPEN & NOT YET SUBMITTED) */}
          {phase === 'clue4_released' && !submission && (
            <form onSubmit={handleSubmitOrder} className="market-card p-4 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="font-mono text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Place Prediction
                </span>
                <span className="font-mono text-xs text-slate-300">
                  P₀:{' '}
                  <strong className="text-white">
                    {formatMoney(Number(question.opening_price), currency)}
                  </strong>
                </span>
              </div>

              {gameState.is_paused && (
                <div className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs font-semibold text-amber-300">
                  Timer paused by host — trading resumes when the countdown restarts.
                </div>
              )}

              {timerExpired && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300">
                  Time expired! Waiting for the host to close this round.
                </div>
              )}

              {/* 3 LARGE SELECTION CARDS */}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPrediction('BOOM')}
                  className={`flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-xl border-2 p-2 transition active:scale-[0.98] ${
                    prediction === 'BOOM'
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                      : 'border-slate-700 bg-slate-950/60 text-slate-300'
                  }`}
                >
                  <TrendingUp className="h-5 w-5" />
                  <span className="font-mono text-xs font-extrabold">BOOM</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPrediction('CRASH')}
                  className={`flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-xl border-2 p-2 transition active:scale-[0.98] ${
                    prediction === 'CRASH'
                      ? 'border-rose-400 bg-rose-500/20 text-rose-300'
                      : 'border-slate-700 bg-slate-950/60 text-slate-300'
                  }`}
                >
                  <TrendingDown className="h-5 w-5" />
                  <span className="font-mono text-xs font-extrabold">CRASH</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPrediction('STALE')}
                  className={`flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-xl border-2 p-2 transition active:scale-[0.98] ${
                    prediction === 'STALE'
                      ? 'border-amber-400 bg-amber-400/20 text-amber-300'
                      : 'border-slate-700 bg-slate-950/60 text-slate-300'
                  }`}
                >
                  <Minus className="h-5 w-5" />
                  <span className="font-mono text-xs font-extrabold">STALE</span>
                </button>
              </div>

              {/* PREDICTED PRICE (with ± toggle for mobile keyboards) */}
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Predicted Price at {question.time_unit} {question.target_period} ({currency})
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleToggleSign}
                    aria-label="Toggle negative sign"
                    className="rounded-xl border border-slate-700 bg-slate-900 px-3.5 font-mono text-base font-extrabold text-slate-200 active:bg-slate-800"
                  >
                    ±
                  </button>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={predictedPrice}
                    onChange={(e) => setPredictedPrice(e.target.value)}
                    placeholder="e.g. 21 or -3"
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950/80 px-4 py-3 font-mono text-base text-white focus:border-emerald-400 focus:outline-none"
                  />
                </div>
              </div>

              {/* SHARES INPUT */}
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <label className="font-semibold text-slate-300">
                    Shares to Invest (whole integer)
                  </label>
                  <span className="font-mono text-amber-300">
                    Max: <strong>{maxAffordableShares}</strong>
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={sharesInput}
                    onChange={(e) => setSharesInput(e.target.value.replace(/[^\d]/g, ''))}
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950/80 px-4 py-3 font-mono text-base text-white focus:border-emerald-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={maxAffordableShares === 0}
                    onClick={() => setSharesInput(String(maxAffordableShares))}
                    className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 font-mono text-xs font-extrabold text-amber-300 disabled:opacity-40"
                  >
                    MAX
                  </button>
                </div>
                {balanceNegativeOrZero ? (
                  <p className="mt-1.5 text-[11px] text-amber-300">
                    Your balance is {formatMoney(team.current_balance, currency)}. You can invest 0 shares and still earn mathematical accuracy bonuses.
                  </p>
                ) : (
                  <p className="mt-1.5 font-mono text-[11px] text-slate-400">
                    Order Cost:{' '}
                    {formatMoney(
                      (Number(sharesInput) || 0) * Number(question.opening_price),
                      currency
                    )}{' '}
                    / {formatMoney(team.current_balance, currency)}
                  </p>
                )}
              </div>

              {submitError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitBusy || gameState.is_paused || timerExpired}
                className="w-full rounded-xl bg-amber-400 py-3.5 text-base font-extrabold text-slate-950 transition active:scale-[0.99] disabled:opacity-40"
              >
                {submitBusy ? 'Locking Prediction...' : 'SUBMIT PREDICTION'}
              </button>
            </form>
          )}

          {/* LOCKED SUBMISSION CONFIRMATION */}
          {submission && phase !== 'revealed' && (
            <motion.section
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="market-card border-emerald-500/40 p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-emerald-400">
                <CheckCircle2 className="h-5 w-5" />
                <h2 className="font-mono text-sm font-extrabold uppercase tracking-wider">
                  Prediction Locked
                </h2>
              </div>
              <div className="grid grid-cols-3 gap-2 font-mono text-xs">
                <div className="rounded-xl bg-slate-950/70 p-2.5 text-center">
                  <span className="block text-slate-400">Call</span>
                  <span className="mt-0.5 block text-sm font-extrabold text-white">
                    {submission.prediction}
                  </span>
                </div>
                <div className="rounded-xl bg-slate-950/70 p-2.5 text-center">
                  <span className="block text-slate-400">Target</span>
                  <span className="mt-0.5 block text-sm font-extrabold text-white">
                    {formatMoney(Number(submission.predicted_price), currency)}
                  </span>
                </div>
                <div className="rounded-xl bg-slate-950/70 p-2.5 text-center">
                  <span className="block text-slate-400">Shares</span>
                  <span className="mt-0.5 block text-sm font-extrabold text-white">
                    {submission.shares}
                  </span>
                </div>
              </div>
              <p className="flex items-center gap-1.5 text-xs text-slate-400">
                <Lock className="h-3.5 w-3.5" />
                Waiting for the host to reveal the answer and settle scores.
              </p>
            </motion.section>
          )}

          {/* CLOSED WITHOUT SUBMISSION */}
          {phase === 'closed' && !submission && (
            <section className="market-card border-rose-500/40 p-5 text-center space-y-2">
              <p className="font-mono text-xs font-bold uppercase tracking-wider text-rose-400">
                Round Closed
              </p>
              <p className="text-sm font-semibold text-white">
                No submission was received before the deadline.
              </p>
              <p className="text-xs text-slate-400">
                Waiting for the host to reveal the outcome.
              </p>
            </section>
          )}

          {/* POST-REVEAL BREAKDOWN */}
          {phase === 'revealed' && (
            <motion.section
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              className="market-card border-indigo-400/40 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-bold uppercase tracking-wider text-indigo-300">
                  Official Result
                </span>
                <span
                  className={`rounded-full px-3 py-0.5 font-mono text-xs font-extrabold ${
                    question.correct_classification === 'BOOM'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : question.correct_classification === 'CRASH'
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-amber-400/20 text-amber-300'
                  }`}
                >
                  {question.correct_classification}
                </span>
              </div>

              <div className="rounded-xl border border-slate-700 bg-slate-950/80 p-3 font-mono text-sm">
                <span className="block text-[10px] uppercase text-slate-400">
                  Actual Function
                </span>
                <span className="text-base font-extrabold text-amber-300">
                  P(t) = {question.actual_function}
                </span>
                <span className="mt-1 block text-xs text-slate-300">
                  Actual Price at {question.time_unit} {question.target_period}:{' '}
                  <strong>
                    {formatMoney(Number(question.actual_price ?? 0), currency)}
                  </strong>
                </span>
              </div>

              {transaction && (
                <div className="space-y-2 text-xs font-mono">
                  <div className="flex justify-between text-slate-300">
                    <span>Your Prediction</span>
                    <span className="font-bold text-white">
                      {submission
                        ? `${submission.prediction} • ${formatMoney(
                            Number(submission.predicted_price),
                            currency
                          )} • ${submission.shares} sh`
                        : 'No Submission'}
                    </span>
                  </div>

                  {submission &&
                    question.actual_price !== null &&
                    question.actual_price !== undefined && (
                      <div className="flex justify-between text-slate-300">
                        <span>Price Error |P̂ₜ − Pₜ|</span>
                        <span className="font-bold text-sky-300">
                          {Math.abs(
                            Number(submission.predicted_price) -
                              Number(question.actual_price)
                          ).toFixed(2)}
                        </span>
                      </div>
                    )}

                  <div className="flex justify-between text-slate-300">
                    <span>Previous Balance</span>
                    <span>
                      {formatMoney(Number(transaction.previous_balance), currency)}
                    </span>
                  </div>

                  <div className="flex justify-between">
                    <span className="text-slate-300">
                      {question.correct_classification === 'STALE'
                        ? 'STALE Fixed Rule'
                        : 'Investment Gain / Loss'}
                    </span>
                    <span
                      className={`font-bold ${
                        Number(transaction.investment_adjustment) >= 0
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {Number(transaction.investment_adjustment) >= 0 ? '+' : ''}
                      {formatMoney(Number(transaction.investment_adjustment), currency)}
                    </span>
                  </div>

                  <div className="flex justify-between">
                    <span className="text-slate-300">Accuracy Bonus</span>
                    <span className="font-bold text-amber-300">
                      +{formatMoney(Number(transaction.accuracy_bonus), currency)}
                    </span>
                  </div>

                  {Number(transaction.non_submission_penalty) > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-300">Non-Submission Penalty</span>
                      <span className="font-bold text-rose-400">
                        -{formatMoney(Number(transaction.non_submission_penalty), currency)}
                      </span>
                    </div>
                  )}

                  <div className="flex justify-between border-t border-slate-700 pt-2 text-sm font-extrabold text-white">
                    <span>Updated Balance</span>
                    <span>
                      {formatMoney(Number(transaction.final_balance), currency)}
                    </span>
                  </div>
                </div>
              )}
            </motion.section>
          )}
        </>
      )}
    </main>
  );
}