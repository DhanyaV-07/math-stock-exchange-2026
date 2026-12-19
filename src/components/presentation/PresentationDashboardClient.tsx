'use client';

import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Crown,
  Maximize2,
  Minimize2,
  Minus,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Trophy,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import StockRevealChart from '@/components/presentation/StockRevealChart';
import type { Clue, GameState, PublicQuestion } from '@/types/game';

interface PublicLeaderboardEntry {
  id: string;
  team_name: string;
  starting_balance: number;
  current_balance: number;
  rank: number;
  rank_change: number;
  latest_delta: number | null;
  total_pl: number;
  roi_percent: number;
}

interface PublicStateResponse {
  serverTime: string;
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
  clues: Array<Pick<Clue, 'id' | 'question_id' | 'clue_number' | 'clue_content' | 'released_at'>>;
  totalClues: number;
  totalQuestions: number;
  submittedCount: number;
  leaderboard: PublicLeaderboardEntry[];
}

function formatMoney(val: number, symbol: string): string {
  const abs = Math.abs(val).toFixed(2);
  return val < 0 ? `-${symbol}${abs}` : `${symbol}${abs}`;
}

export default function PresentationDashboardClient() {
  const [data, setData] = useState<PublicStateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [isRealtimeConnected, setIsRealtimeConnected] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [joinUrl, setJoinUrl] = useState('');

  useEffect(() => {
    const base =
      process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, '') ||
      window.location.origin;
    setJoinUrl(`${base}/participant`);
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial on restricted browsers
    }
  };

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/public/state', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Unable to load presentation state.');
        return;
      }
      setError(null);
      setData(json as PublicStateResponse);
      setClockOffsetMs(new Date(json.serverTime).getTime() - Date.now());
    } catch {
      setError('Connection interrupted. Retrying...');
    }
  }, []);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  // Realtime sync on auditorium-safe tables + visibility/online recovery
  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    const channel = supabase
      .channel('presentation-stage-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'game_state' }, fetchState)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clues' }, fetchState)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'game_sessions' }, fetchState)
      .subscribe((status) => {
        setIsRealtimeConnected(status === 'SUBSCRIBED');
      });

    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchState();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', fetchState);

    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', fetchState);
    };
  }, [fetchState]);

  // Authoritative server-synced countdown (starts on Clue 4)
  useEffect(() => {
    const gs = data?.gameState;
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
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [data?.gameState, clockOffsetMs]);

  if (!data && error) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="market-card max-w-md p-6">
          <p className="font-mono text-xs font-bold uppercase text-rose-400">
            Stage Feed Unavailable
          </p>
          <p className="mt-2 text-sm text-slate-300">{error}</p>
          <button
            onClick={fetchState}
            className="mt-4 rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-bold text-slate-950"
          >
            Retry Connection
          </button>
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center text-slate-300">
        Connecting Auditorium Stage...
      </main>
    );
  }

  const { session, gameState, question, clues, totalClues, totalQuestions, submittedCount, leaderboard } = data;
  const currency = session.currency_symbol;
  const phase = gameState.current_phase;

  const timerDuration = question?.timer_duration ?? 1;
  const timerPercent =
    phase === 'clue4_released' && gameState.timer_enabled && countdown !== null
      ? Math.max(0, Math.min(100, (countdown / timerDuration) * 100))
      : 0;

  const statusBadge =
    phase === 'final_leaderboard'
      ? { label: 'MARKET CLOSED', cls: 'border-amber-400/50 bg-amber-400/15 text-amber-300', dot: 'bg-amber-400' }
      : phase === 'lobby'
      ? { label: 'MARKET STANDBY', cls: 'border-sky-400/40 bg-sky-500/15 text-sky-300', dot: 'bg-sky-400' }
      : phase === 'closed'
      ? { label: 'TRADING CLOSED', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300', dot: 'bg-rose-400' }
      : phase === 'revealed'
      ? { label: 'VERDICT REVEALED', cls: 'border-indigo-400/40 bg-indigo-500/15 text-indigo-300', dot: 'bg-indigo-400' }
      : { label: 'LIVE MARKET', cls: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300', dot: 'bg-emerald-400 animate-pulse' };

  const podiumTop3 = leaderboard.slice(0, 3);
  const podiumOrder =
    podiumTop3.length === 3
      ? [podiumTop3[1], podiumTop3[0], podiumTop3[2]] // 2nd, 1st, 3rd
      : podiumTop3;

  return (
    <main className="min-h-screen px-4 py-4 sm:px-6 lg:px-8 space-y-5">
      {/* HEADER BAR */}
      <header className="market-card px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 font-mono text-lg font-extrabold text-amber-400 ring-1 ring-amber-400/40">
              ƒ(t)
            </div>
            <div>
              <h1 className="text-xl font-extrabold tracking-tight text-amber-400 sm:text-2xl lg:text-3xl">
                {session.session_name}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs">
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-bold ${statusBadge.cls}`}>
                  <span className={`h-2 w-2 rounded-full ${statusBadge.dot}`} />
                  {statusBadge.label}
                </span>

                {question && phase !== 'lobby' && phase !== 'final_leaderboard' && (
                  <>
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-bold text-slate-200">
                      Q{question.question_number} / {totalQuestions}
                    </span>
                    <span className="rounded-full border border-sky-400/40 bg-sky-500/10 px-2.5 py-0.5 font-bold text-sky-300">
                      {question.level}
                    </span>
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-bold text-slate-300">
                      Clues {clues.length}/{totalClues}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* AUTHORITATIVE COUNTDOWN */}
            {question && phase !== 'lobby' && phase !== 'final_leaderboard' && (
              <div
                className={`flex items-center gap-2.5 rounded-2xl border px-4 py-2 font-mono ${
                  !gameState.timer_enabled
                    ? 'border-slate-700 bg-slate-900/70 text-slate-300'
                    : phase !== 'clue4_released'
                    ? 'border-sky-400/30 bg-sky-500/10 text-sky-300'
                    : gameState.is_paused
                    ? 'border-amber-400/50 bg-amber-400/15 text-amber-300'
                    : (countdown ?? 99) <= 10
                    ? 'border-rose-500/60 bg-rose-500/20 text-rose-300'
                    : 'border-emerald-400/40 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                <Clock className="h-5 w-5" />
                <span className="text-xl font-extrabold tabular-nums sm:text-2xl">
                  {!gameState.timer_enabled
                    ? 'MANUAL'
                    : phase === 'closed'
                    ? '0s'
                    : phase === 'revealed'
                    ? 'DONE'
                    : phase !== 'clue4_released'
                    ? 'CLUE 4'
                    : gameState.is_paused
                    ? `${countdown ?? 0}s ❚❚`
                    : `${countdown ?? 0}s`}
                </span>
              </div>
            )}

            <div className="hidden items-center gap-1 rounded-xl border border-slate-700 bg-slate-900/60 px-2.5 py-2 text-xs font-mono sm:flex">
              {isRealtimeConnected ? (
                <Wifi className="h-4 w-4 text-emerald-400" />
              ) : (
                <WifiOff className="h-4 w-4 text-amber-400" />
              )}
            </div>

            <button
              onClick={fetchState}
              aria-label="Refresh projector state"
              className="rounded-xl border border-slate-700 p-2.5 text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-4 w-4" />
            </button>

            <button
              onClick={toggleFullscreen}
              aria-label="Toggle fullscreen"
              className="rounded-xl border border-slate-700 p-2.5 text-slate-300 hover:bg-slate-800"
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* SMOOTH TIMER PROGRESS BAR */}
        {phase === 'clue4_released' && gameState.timer_enabled && (
          <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
            <motion.div
              className={`h-full rounded-full ${
                gameState.is_paused
                  ? 'bg-amber-400'
                  : (countdown ?? 99) <= 10
                  ? 'bg-rose-500'
                  : 'bg-gradient-to-r from-sky-400 to-emerald-400'
              }`}
              animate={{ width: `${timerPercent}%` }}
              transition={{ duration: 0.25, ease: 'linear' }}
            />
          </div>
        )}
      </header>

      {/* ================================================================= */}
      {/* LOBBY VIEW                                                        */}
      {/* ================================================================= */}
      {phase === 'lobby' && (
        <section className="grid gap-6 lg:grid-cols-12">
          <div className="market-card flex flex-col items-center justify-center p-8 text-center lg:col-span-5">
            <p className="font-mono text-xs font-bold uppercase tracking-widest text-amber-400">
              Scan to Join Trading Floor
            </p>
            <div className="mt-5 rounded-2xl bg-white p-4 shadow-xl">
              {joinUrl ? (
                <QRCodeSVG value={joinUrl} size={220} level="M" />
              ) : (
                <div className="h-[220px] w-[220px]" />
              )}
            </div>
            <p className="mt-4 font-mono text-sm font-bold text-sky-300 break-all">
              {joinUrl || '/participant'}
            </p>
            <p className="mt-2 text-xs text-slate-400">
              Starting Capital: {formatMoney(session.starting_balance, currency)} per team
            </p>
          </div>

          <div className="market-card p-6 lg:col-span-7">
            <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2 text-amber-400">
                <Users className="h-5 w-5" />
                <h2 className="font-mono text-sm font-bold uppercase tracking-wider">
                  Registered Teams ({leaderboard.length})
                </h2>
              </div>
              <span className="font-mono text-xs text-slate-400">Waiting for Host</span>
            </div>

            {leaderboard.length === 0 ? (
              <div className="flex h-52 items-center justify-center text-sm text-slate-500">
                Waiting for teams to be registered...
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {leaderboard.map((team) => (
                  <div
                    key={team.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3"
                  >
                    <span className="truncate text-base font-bold text-white">
                      {team.team_name}
                    </span>
                    <span className="font-mono text-sm font-bold text-emerald-400">
                      {formatMoney(team.current_balance, currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* ================================================================= */}
      {/* FINAL MARKET RESULTS / PODIUM VIEW                                */}
      {/* ================================================================= */}
      {phase === 'final_leaderboard' && (
        <section className="space-y-6">
          <div className="market-card border-amber-400/40 px-6 py-8 text-center">
            <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-amber-400/40 bg-amber-400/15 px-4 py-1.5 font-mono text-xs font-extrabold uppercase tracking-widest text-amber-300">
              <Trophy className="h-4 w-4" />
              Final Market Results
            </div>
            <h2 className="mt-3 text-3xl font-extrabold text-white sm:text-5xl">
              Closing Bell Standings
            </h2>

            {/* TOP-THREE PODIUM */}
            {podiumOrder.length > 0 && (
              <div className="mx-auto mt-10 grid max-w-4xl items-end gap-4 sm:grid-cols-3">
                {podiumOrder.map((team) => {
                  const isFirst = team.rank === 1;
                  const isSecond = team.rank === 2;
                  return (
                    <motion.div
                      key={team.id}
                      initial={{ opacity: 0, y: 24 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.45, delay: isFirst ? 0.25 : 0.1 }}
                      className={`rounded-2xl border p-5 text-center ${
                        isFirst
                          ? 'border-amber-400/70 bg-gradient-to-b from-amber-400/20 to-slate-900/90 py-8 shadow-[0_0_40px_rgba(245,197,66,0.2)]'
                          : isSecond
                          ? 'border-slate-400/50 bg-slate-800/70 py-6'
                          : 'border-amber-700/60 bg-slate-900/80 py-5'
                      }`}
                    >
                      <div className="flex justify-center">
                        {isFirst ? (
                          <Crown className="h-9 w-9 text-amber-400" />
                        ) : (
                          <span className="font-mono text-2xl font-extrabold text-slate-300">
                            #{team.rank}
                          </span>
                        )}
                      </div>
                      <p className="mt-2 truncate text-xl font-extrabold text-white sm:text-2xl">
                        {team.team_name}
                      </p>
                      <p className="mt-2 font-mono text-2xl font-extrabold text-amber-300 tabular-nums sm:text-3xl">
                        {formatMoney(team.current_balance, currency)}
                      </p>
                      <p
                        className={`mt-1 font-mono text-sm font-bold ${
                          team.roi_percent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        ROI {team.roi_percent >= 0 ? '+' : ''}
                        {team.roi_percent.toFixed(2)}%
                      </p>
                    </motion.div>
                  );
                })}
              </div>
            )}
          </div>

          {/* FULL FINAL STANDINGS TABLE */}
          <div className="market-card p-6">
            <h3 className="mb-4 font-mono text-sm font-bold uppercase tracking-wider text-sky-400">
              Complete Standings ({leaderboard.length} Teams)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-base">
                <thead className="border-b border-slate-800 font-mono text-xs uppercase text-slate-400">
                  <tr>
                    <th className="py-3 pr-4">Rank</th>
                    <th className="py-3 pr-4">Team</th>
                    <th className="py-3 pr-4">Initial Balance</th>
                    <th className="py-3 pr-4">Final Balance</th>
                    <th className="py-3 pr-4">Total P/L</th>
                    <th className="py-3">ROI %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {leaderboard.map((team) => (
                    <tr key={team.id}>
                      <td className="py-3.5 pr-4 font-extrabold text-amber-400">
                        #{team.rank}
                      </td>
                      <td className="py-3.5 pr-4 font-sans text-lg font-bold text-white">
                        {team.team_name}
                      </td>
                      <td className="py-3.5 pr-4 text-slate-300 tabular-nums">
                        {formatMoney(team.starting_balance, currency)}
                      </td>
                      <td className="py-3.5 pr-4 font-extrabold text-white tabular-nums">
                        {formatMoney(team.current_balance, currency)}
                      </td>
                      <td
                        className={`py-3.5 pr-4 font-bold tabular-nums ${
                          team.total_pl > 0
                            ? 'text-emerald-400'
                            : team.total_pl < 0
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {team.total_pl >= 0 ? '+' : ''}
                        {formatMoney(team.total_pl, currency)}
                      </td>
                      <td
                        className={`py-3.5 font-bold tabular-nums ${
                          team.roi_percent > 0
                            ? 'text-emerald-400'
                            : team.roi_percent < 0
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {team.roi_percent >= 0 ? '+' : ''}
                        {team.roi_percent.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* ================================================================= */}
      {/* ACTIVE ROUND / CLOSED / REVEALED VIEW                             */}
      {/* ================================================================= */}
      {question && phase !== 'lobby' && phase !== 'final_leaderboard' && (
        <div className="grid gap-6 xl:grid-cols-12">
          {/* LEFT: QUESTION, CLUES & REVEAL */}
          <section className="space-y-5 xl:col-span-8">
            <div className="market-card p-6 sm:p-7 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="rounded-xl bg-slate-800 px-3 py-1 font-mono text-base font-extrabold text-sky-300">
                      {question.ticker}
                    </span>
                    <span className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-1 font-mono text-xs font-bold uppercase text-amber-300">
                      Target: {question.time_unit} {question.target_period}
                    </span>
                    {['clue4_released', 'closed', 'revealed'].includes(phase) && (
                      <span className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 font-mono text-xs font-bold text-emerald-300">
                        Opening P₀: {formatMoney(question.opening_price, currency)}
                      </span>
                    )}
                  </div>
                  <h2 className="mt-3 text-3xl font-extrabold text-white sm:text-4xl">
                    {question.company_name}
                  </h2>
                  {question.storyline && (
                    <p className="mt-2 text-base text-slate-300 leading-relaxed">
                      {question.storyline}
                    </p>
                  )}
                </div>

                {/* AGGREGATE SUBMISSION PROGRESS (NO PREDICTIONS EXPOSED) */}
                <div className="rounded-2xl border border-slate-700 bg-slate-950/70 px-4 py-3 text-center">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Orders Locked
                  </p>
                  <p className="mt-0.5 font-mono text-2xl font-extrabold text-white tabular-nums">
                    {submittedCount} / {leaderboard.length}
                  </p>
                </div>
              </div>

              <p className="text-lg font-semibold text-white sm:text-xl leading-snug">
                {question.description}
              </p>

              {/* RELEASED CLUES */}
              <div className="space-y-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wider text-sky-400">
                  Market Clues ({clues.length} / {totalClues})
                </p>
                <AnimatePresence initial={false}>
                  {clues.map((clue) => (
                    <motion.div
                      key={clue.id}
                      initial={{ opacity: 0, x: -16 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.3 }}
                      className={`rounded-2xl border px-5 py-4 text-lg leading-snug sm:text-xl ${
                        clue.clue_number === 4
                          ? 'border-emerald-400/50 bg-emerald-500/10 text-white'
                          : 'border-slate-700/80 bg-slate-950/70 text-slate-100'
                      }`}
                    >
                      <span className="mr-3 font-mono text-sm font-extrabold uppercase text-amber-400">
                        Clue {clue.clue_number}
                        {clue.clue_number === 4 ? ' • Market Open' : ''}
                      </span>
                      <span>{clue.clue_content}</span>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </div>

            {/* DRAMATIC ANSWER REVEAL CARD + GRAPH */}
            <AnimatePresence>
              {phase === 'revealed' &&
                question.correct_classification &&
                question.actual_function &&
                question.actual_price !== null &&
                question.actual_price !== undefined && (
                  <motion.div
                    initial={{ opacity: 0, y: 20, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ duration: 0.45 }}
                    className={`market-card p-6 sm:p-7 space-y-5 ${
                      question.correct_classification === 'BOOM'
                        ? 'border-emerald-400/60'
                        : question.correct_classification === 'CRASH'
                        ? 'border-rose-500/60'
                        : 'border-amber-400/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold uppercase tracking-widest text-indigo-300">
                          <Sparkles className="h-4 w-4" /> Official Market Verdict
                        </span>
                        <h3 className="mt-2 font-mono text-2xl font-extrabold text-amber-300 sm:text-3xl">
                          P(t) = {question.actual_function}
                        </h3>
                      </div>

                      <div
                        className={`inline-flex items-center gap-2 rounded-2xl border px-5 py-3 font-mono text-2xl font-extrabold ${
                          question.correct_classification === 'BOOM'
                            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                            : question.correct_classification === 'CRASH'
                            ? 'border-rose-500 bg-rose-500/20 text-rose-300'
                            : 'border-amber-400/60 bg-slate-800 text-amber-300'
                        }`}
                      >
                        {question.correct_classification === 'BOOM' && <TrendingUp className="h-7 w-7" />}
                        {question.correct_classification === 'CRASH' && <TrendingDown className="h-7 w-7" />}
                        {question.correct_classification === 'STALE' && <Minus className="h-7 w-7" />}
                        {question.correct_classification}
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3 font-mono">
                      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                        <span className="block text-[11px] uppercase text-slate-400">
                          Opening Price (P₀)
                        </span>
                        <span className="mt-1 block text-xl font-extrabold text-amber-300">
                          {formatMoney(question.opening_price, currency)}
                        </span>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                        <span className="block text-[11px] uppercase text-slate-400">
                          Actual at {question.time_unit} {question.target_period} (Pₜ)
                        </span>
                        <span className="mt-1 block text-xl font-extrabold text-white">
                          {formatMoney(question.actual_price, currency)}
                        </span>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                        <span className="block text-[11px] uppercase text-slate-400">
                          {question.correct_classification === 'STALE'
                            ? 'STALE Rule'
                            : 'Move ΔP = |Pₜ − P₀|'}
                        </span>
                        <span className="mt-1 block text-xl font-extrabold text-sky-300">
                          {question.correct_classification === 'STALE'
                            ? `+${session.stale_correct_bonus} / -${session.stale_wrong_penalty}`
                            : formatMoney(Math.abs(question.actual_price - question.opening_price), currency)}
                        </span>
                      </div>
                    </div>

                    <StockRevealChart
                      actualFunction={question.actual_function}
                      openingPrice={question.opening_price}
                      targetPeriod={question.target_period}
                      actualPrice={question.actual_price}
                      timeUnit={question.time_unit}
                      classification={question.correct_classification}
                      currencySymbol={currency}
                      clues={clues}
                    />
                  </motion.div>
                )}
            </AnimatePresence>
          </section>

          {/* RIGHT: LIVE ANIMATED LEADERBOARD */}
          <aside className="market-card p-5 xl:col-span-4">
            <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2 text-amber-400">
                <Trophy className="h-5 w-5" />
                <h2 className="font-mono text-sm font-bold uppercase tracking-wider">
                  Live Exchange Board
                </h2>
              </div>
              <span className="font-mono text-xs text-slate-400">
                {leaderboard.length} Teams
              </span>
            </div>

            {leaderboard.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">
                No teams registered yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {leaderboard.map((team) => {
                  const hasDelta = team.latest_delta !== null;
                  const movedUp = team.rank_change > 0;
                  const movedDown = team.rank_change < 0;

                  return (
                    <motion.div
                      key={team.id}
                      layout
                      transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 ${
                        team.rank === 1
                          ? 'border-amber-400/40 bg-amber-400/10'
                          : 'border-slate-800 bg-slate-950/60'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="w-8 shrink-0 font-mono text-lg font-extrabold text-amber-400">
                          #{team.rank}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-base font-bold text-white">
                            {team.team_name}
                          </p>
                          <div className="flex items-center gap-1.5 font-mono text-[11px]">
                            {movedUp && (
                              <span className="inline-flex items-center font-bold text-emerald-400">
                                <ArrowUpRight className="h-3.5 w-3.5" />+{team.rank_change}
                              </span>
                            )}
                            {movedDown && (
                              <span className="inline-flex items-center font-bold text-rose-400">
                                <ArrowDownRight className="h-3.5 w-3.5" />{team.rank_change}
                              </span>
                            )}
                            {!movedUp && !movedDown && (
                              <span className="text-slate-500">—</span>
                            )}
                            {hasDelta && (
                              <span
                                className={`font-bold ${
                                  (team.latest_delta ?? 0) > 0
                                    ? 'text-emerald-400'
                                    : (team.latest_delta ?? 0) < 0
                                    ? 'text-rose-400'
                                    : 'text-slate-400'
                                }`}
                              >
                                {(team.latest_delta ?? 0) >= 0 ? '+' : ''}
                                {(team.latest_delta ?? 0).toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`shrink-0 font-mono text-lg font-extrabold tabular-nums ${
                          team.current_balance < 0 ? 'text-rose-400' : 'text-white'
                        }`}
                      >
                        {formatMoney(team.current_balance, currency)}
                      </span>
                    </motion.div>
                  );
                })}
              </div>
            )}
          </aside>
        </div>
      )}
    </main>
  );
}