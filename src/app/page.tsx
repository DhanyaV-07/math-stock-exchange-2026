import Link from 'next/link';
import { Monitor, ShieldCheck, Smartphone, TrendingUp } from 'lucide-react';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center px-6 py-12">
      <div className="mb-10 text-center">
        <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/10 px-4 py-1.5 font-mono text-xs font-semibold tracking-wider text-amber-300">
          <TrendingUp className="h-4 w-4" />
          NATIONAL MATH DAY • LIVE MARKET SIMULATION
        </div>
        <h1 className="text-3xl font-extrabold tracking-tight text-amber-400 sm:text-5xl">
          MATHEMATICAL STOCK EXCHANGE 2026
        </h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm text-slate-300 sm:text-base">
          Decode hidden mathematical curves, allocate capital across market
          rounds, and compete on the live auditorium exchange.
        </p>
      </div>

      <div className="grid gap-5 md:grid-cols-3">
        <Link
          href="/participant"
          className="market-card group flex flex-col justify-between p-6 transition hover:border-emerald-400/60"
        >
          <div>
            <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Smartphone className="h-6 w-6" />
            </div>
            <h2 className="text-xl font-bold text-white">Participant Terminal</h2>
            <p className="mt-2 text-sm text-slate-400">
              Mobile trading interface for teams. Enter your team PIN, track
              clues, and submit BOOM / CRASH / STALE orders.
            </p>
          </div>
          <span className="mt-6 font-mono text-xs font-bold uppercase tracking-wider text-emerald-400 group-hover:translate-x-1 transition-transform">
            Open Mobile Terminal →
          </span>
        </Link>

        <Link
          href="/host"
          className="market-card group flex flex-col justify-between p-6 transition hover:border-amber-400/60"
        >
          <div>
            <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-amber-400/15 text-amber-400">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <h2 className="text-xl font-bold text-white">Host Control Desk</h2>
            <p className="mt-2 text-sm text-slate-400">
              Authenticated control panel for roster import, question curation,
              clue pacing, timers, and answer reveals.
            </p>
          </div>
          <span className="mt-6 font-mono text-xs font-bold uppercase tracking-wider text-amber-400 group-hover:translate-x-1 transition-transform">
            Host Sign In →
          </span>
        </Link>

        <Link
          href="/presentation"
          className="market-card group flex flex-col justify-between p-6 transition hover:border-sky-400/60"
        >
          <div>
            <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-sky-400/15 text-sky-400">
              <Monitor className="h-6 w-6" />
            </div>
            <h2 className="text-xl font-bold text-white">Auditorium Stage</h2>
            <p className="mt-2 text-sm text-slate-400">
              Full-screen projector display showing active companies, released
              clues, live countdowns, curve reveals, and rankings.
            </p>
          </div>
          <span className="mt-6 font-mono text-xs font-bold uppercase tracking-wider text-sky-400 group-hover:translate-x-1 transition-transform">
            Launch Projector View →
          </span>
        </Link>
      </div>
    </main>
  );
}