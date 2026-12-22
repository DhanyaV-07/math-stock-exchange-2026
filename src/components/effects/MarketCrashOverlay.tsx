'use client';

import { useEffect, useState } from 'react';

interface MarketCrashOverlayProps {
  crashTriggeredAt?: string | null;
  percent?: number;
  currency?: string;
  teamLossAmount?: number | null; // optional personalized amount on participant screen
}

export default function MarketCrashOverlay({
  crashTriggeredAt,
  percent = 10,
  currency = '$',
  teamLossAmount = null,
}: MarketCrashOverlayProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!crashTriggeredAt) {
      setVisible(false);
      return;
    }

    const storageKey = `mse_crash_seen_${crashTriggeredAt}`;
    if (typeof window !== 'undefined' && sessionStorage.getItem(storageKey) === '1') {
      return;
    }

    setVisible(true);

    // Synthesized dramatic drop sound (safe if mobile blocks autoplay)
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(520, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(55, ctx.currentTime + 1.1);
        gain.gain.setValueAtTime(0.22, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 1.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 1.35);
      }
    } catch {
      // Ignore autoplay blocks
    }
  }, [crashTriggeredAt]);

  if (!visible || !crashTriggeredAt) return null;

  const dismiss = () => {
    sessionStorage.setItem(`mse_crash_seen_${crashTriggeredAt}`, '1');
    setVisible(false);
  };

  return (
    <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-red-950/95 p-6 text-center text-white backdrop-blur-sm animate-[mseShake_0.45s_ease-in-out_3]">
      <style>{`
        @keyframes mseShake {
          0%, 100% { transform: translate(0, 0); }
          20% { transform: translate(-10px, 6px); }
          40% { transform: translate(10px, -6px); }
          60% { transform: translate(-8px, -5px); }
          80% { transform: translate(8px, 5px); }
        }
        @keyframes mseDraw {
          from { stroke-dashoffset: 600; }
          to { stroke-dashoffset: 0; }
        }
      `}</style>

      <div className="mb-3 rounded-full border-2 border-red-400 bg-red-600/30 px-4 py-1 font-mono text-xs font-extrabold uppercase tracking-[0.25em] text-red-200 animate-pulse">
        CIRCUIT BREAKER • FLASH CRASH
      </div>

      <h1 className="text-4xl font-black uppercase tracking-tight text-white sm:text-6xl drop-shadow-[0_0_24px_rgba(248,113,113,0.9)]">
        Market Crash!
      </h1>

      <p className="mt-3 max-w-xl text-lg font-bold text-red-200 sm:text-2xl">
        Breaking News: Everyone loses <span className="text-amber-300">{percent}%</span> of their portfolio!
      </p>

      {teamLossAmount !== null && teamLossAmount > 0 && (
        <p className="mt-2 rounded-xl border border-amber-400/50 bg-black/40 px-4 py-1.5 font-mono text-lg font-extrabold text-amber-300">
          Your team lost −{currency}{teamLossAmount.toFixed(2)}
        </p>
      )}

      {/* Plunging red line SVG */}
      <svg viewBox="0 0 420 130" className="my-6 h-32 w-full max-w-md rounded-2xl border border-red-500/40 bg-black/50 p-3">
        <path
          d="M10 30 L75 38 L120 22 L175 45 L210 32 L250 68 L295 58 L355 108 L410 118"
          fill="none"
          stroke="#f87171"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="600"
          style={{ animation: 'mseDraw 1.1s ease-out forwards' }}
        />
      </svg>

      <button
        onClick={dismiss}
        className="rounded-xl border-2 border-white bg-white px-6 py-3 font-mono text-sm font-black uppercase text-red-950 hover:bg-amber-300 hover:border-amber-300 transition"
      >
        Acknowledge &amp; Continue
      </button>
    </div>
  );
}