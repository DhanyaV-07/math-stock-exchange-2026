'use client';

import { useEffect, useMemo, useRef } from 'react';
import { compile } from 'mathjs';
import type { MarketPrediction } from '@/types/game';

interface CluePointSource {
  clue_number: number;
  clue_content: string;
}

interface StockRevealChartProps {
  actualFunction: string;
  openingPrice: number;
  targetPeriod: number;
  actualPrice: number;
  timeUnit: string;
  classification: MarketPrediction;
  currencySymbol: string;
  clues: CluePointSource[];
}

function normalizeMathExpression(raw: string): string {
  return raw
    .replace(/\b[PVf]\s*\(\s*t\s*\)\s*=\s*/i, '')
    .replace(/\u2212/g, '-')
    .replace(/×|·/g, '*')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .trim();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function formatAxisMoney(val: number, symbol: string): string {
  const rounded = Math.round(val);
  return rounded < 0 ? `-${symbol}${Math.abs(rounded)}` : `${symbol}${rounded}`;
}

export default function StockRevealChart({
  actualFunction,
  openingPrice,
  targetPeriod,
  actualPrice,
  timeUnit,
  classification,
  currencySymbol,
  clues,
}: StockRevealChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const evaluator = useMemo(() => {
    try {
      const compiled = compile(normalizeMathExpression(actualFunction));
      return (t: number): number | null => {
        try {
          const val = compiled.evaluate({ t });
          const num = typeof val === 'number' ? val : Number(val);
          return Number.isFinite(num) ? num : null;
        } catch {
          return null;
        }
      };
    } catch {
      return null;
    }
  }, [actualFunction]);

  // Extract clue coordinates ONLY if they genuinely match the revealed function
  const verifiedCluePoints = useMemo(() => {
    if (!evaluator) return [] as Array<{ t: number; v: number }>;
    const points: Array<{ t: number; v: number }> = [];

    for (const clue of clues) {
      const tMatch = clue.clue_content.match(
        /(?:quarter|month|year|day|period|week|t\s*=)\s*(\d+(?:\.\d+)?)/i
      );
      const vMatch = clue.clue_content.match(
        /([-−]?)\s*[₹$€£]\s*([-−]?\d+(?:\.\d+)?)/
      );
      if (!tMatch || !vMatch) continue;

      const t = Number(tMatch[1]);
      const sign = vMatch[1] === '-' || vMatch[1] === '−' ? -1 : 1;
      const rawV = Number(vMatch[2].replace(/\u2212/g, '-'));
      const v = sign * rawV;
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;

      const fnVal = evaluator(t);
      if (fnVal !== null && Math.abs(fnVal - v) <= 0.1) {
        points.push({ t, v });
      }
    }

    return points.sort((a, b) => a.t - b.t);
  }, [clues, evaluator]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let rafId = 0;
    let progress = 0;
    const durationMs = 1100;
    const startTime = performance.now();

    const minKnownT =
      verifiedCluePoints.length > 0
        ? Math.min(0, verifiedCluePoints[0].t)
        : 0;
    const xMin = minKnownT;
    const xMax = Math.max(targetPeriod + 0.8, targetPeriod * 1.08);
    const curveStart = verifiedCluePoints.length > 0
      ? Math.max(0, Math.min(minKnownT, verifiedCluePoints[0].t))
      : 0;

    // Sample curve bounds safely (ignoring vertical asymptote explosions)
    let yLow = Math.min(openingPrice, actualPrice, ...verifiedCluePoints.map((p) => p.v));
    let yHigh = Math.max(openingPrice, actualPrice, ...verifiedCluePoints.map((p) => p.v));

    const baseSpan = Math.max(Math.abs(yHigh - yLow), 10);
    if (evaluator) {
      const sampleCount = 120;
      for (let i = 0; i <= sampleCount; i++) {
        const t = curveStart + ((targetPeriod - curveStart) * i) / sampleCount;
        const y = evaluator(t);
        if (y === null) continue;
        if (y < yLow - baseSpan * 3 || y > yHigh + baseSpan * 3) continue;
        if (y < yLow) yLow = y;
        if (y > yHigh) yHigh = y;
      }
    }

    const span = Math.max(yHigh - yLow, 10);
    const yMin = Math.min(yLow - span * 0.22, yLow <= 0 ? yLow - span * 0.12 : 0);
    const yMax = yHigh + span * 0.24;

    const curveColor =
      classification === 'BOOM'
        ? '#10b981'
        : classification === 'CRASH'
        ? '#ef4444'
        : '#f5c542';

    const draw = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width === 0 || height === 0) return;

      const dpr = window.devicePixelRatio || 1;
      if (
        canvas.width !== Math.floor(width * dpr) ||
        canvas.height !== Math.floor(height * dpr)
      ) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Dark navy trading terminal background
      ctx.fillStyle = '#090d1f';
      ctx.fillRect(0, 0, width, height);

      const pad = { top: 34, right: 44, bottom: 42, left: 68 };
      const plotW = Math.max(10, width - pad.left - pad.right);
      const plotH = Math.max(10, height - pad.top - pad.bottom);

      const mapX = (t: number) => pad.left + ((t - xMin) / (xMax - xMin || 1)) * plotW;
      const mapY = (v: number) => pad.top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;

      // 1. Horizontal gridlines & Y labels
      ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const ySteps = 5;
      for (let i = 0; i <= ySteps; i++) {
        const val = yMin + ((yMax - yMin) * i) / ySteps;
        const py = mapY(val);

        ctx.beginPath();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.lineWidth = 1;
        ctx.moveTo(pad.left, py);
        ctx.lineTo(width - pad.right, py);
        ctx.stroke();

        ctx.fillStyle = '#94a3b8';
        ctx.fillText(formatAxisMoney(val, currencySymbol), pad.left - 10, py);
      }

      // 2. Vertical gridlines & X labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const xStep = targetPeriod > 20 ? 4 : targetPeriod > 12 ? 2 : 1;
      for (let t = Math.ceil(xMin); t <= Math.ceil(targetPeriod); t += xStep) {
        const px = mapX(t);
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
        ctx.lineWidth = 1;
        ctx.moveTo(px, pad.top);
        ctx.lineTo(px, height - pad.bottom);
        ctx.stroke();

        ctx.fillStyle = t === targetPeriod ? '#38bdf8' : '#94a3b8';
        ctx.fillText(String(t), px, height - pad.bottom + 10);
      }

      // 3. Axis title
      ctx.fillStyle = '#64748b';
      ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(timeUnit, width - pad.right, height - 12);

      // 4. Zero baseline if visible
      if (yMin < 0 && yMax > 0) {
        const y0 = mapY(0);
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.moveTo(pad.left, y0);
        ctx.lineTo(width - pad.right, y0);
        ctx.stroke();
      }

      // 5. Opening Price (P₀) dashed reference line
      const yP0 = mapY(openingPrice);
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = 'rgba(245, 197, 66, 0.65)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(pad.left, yP0);
      ctx.lineTo(width - pad.right, yP0);
      ctx.stroke();
      ctx.restore();

      // P₀ tag on left inside plot
      ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
      const p0Label = `P₀ = ${formatAxisMoney(openingPrice, currencySymbol)}`;
      const p0W = ctx.measureText(p0Label).width + 12;
      ctx.fillStyle = 'rgba(245, 197, 66, 0.16)';
      drawRoundedRect(ctx, pad.left + 8, Math.max(pad.top + 4, yP0 - 24), p0W, 20, 6);
      ctx.fill();
      ctx.fillStyle = '#f5c542';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(p0Label, pad.left + 14, Math.max(pad.top + 14, yP0 - 14));

      // 6. Vertical dashed line at target period
      const tx = mapX(targetPeriod);
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tx, pad.top);
      ctx.lineTo(tx, height - pad.bottom);
      ctx.stroke();
      ctx.restore();

      // 7. Animated revealed curve
      const curveEndT = curveStart + (targetPeriod - curveStart) * progress;
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad.left, pad.top, plotW, plotH);
      ctx.clip();

      if (evaluator) {
        const samples = 200;
        let started = false;
        let prevY = 0;

        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const t = curveStart + ((curveEndT - curveStart) * i) / samples;
          const y = evaluator(t);
          if (y === null || y < yMin - span * 2 || y > yMax + span * 2) {
            started = false;
            continue;
          }
          const px = mapX(t);
          const py = mapY(y);
          if (!started || Math.abs(py - prevY) > plotH * 0.85) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
          prevY = py;
        }
        ctx.strokeStyle = curveColor;
        ctx.lineWidth = 4;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();

      // 8. Verified clue dots along the curve
      for (const pt of verifiedCluePoints) {
        if (pt.t > curveEndT + 0.05) continue;
        const px = mapX(pt.t);
        const py = mapY(pt.v);

        ctx.beginPath();
        ctx.arc(px, py, 6, 0, Math.PI * 2);
        ctx.fillStyle = Math.abs(pt.v - openingPrice) < 0.01 ? '#f5c542' : '#38bdf8';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#090d1f';
        ctx.stroke();
      }

      // 9. Target point callout (Pₜ)
      if (progress > 0.85) {
        const scale = Math.min(1, (progress - 0.85) / 0.15);
        const ty = mapY(actualPrice);

        ctx.beginPath();
        ctx.arc(tx, ty, 16 * scale, 0, Math.PI * 2);
        ctx.fillStyle =
          classification === 'BOOM'
            ? 'rgba(16, 185, 129, 0.22)'
            : classification === 'CRASH'
            ? 'rgba(239, 68, 68, 0.22)'
            : 'rgba(245, 197, 66, 0.22)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(tx, ty, 8.5 * scale, 0, Math.PI * 2);
        ctx.fillStyle = curveColor;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#f8fafc';
        ctx.stroke();

        if (scale > 0.6) {
          const callout = `(${targetPeriod}, ${
            actualPrice < 0 ? `-${currencySymbol}${Math.abs(actualPrice).toFixed(2)}` : `${currencySymbol}${actualPrice.toFixed(2)}`
          })`;
          ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
          const boxW = ctx.measureText(callout).width + 16;
          const boxH = 24;
          const bx = Math.min(width - pad.right - boxW + 12, Math.max(pad.left, tx - boxW / 2));
          const by = ty > pad.top + 38 ? ty - 38 : ty + 16;

          ctx.fillStyle = '#182144';
          ctx.strokeStyle = curveColor;
          ctx.lineWidth = 1.5;
          drawRoundedRect(ctx, bx, by, boxW, boxH, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(callout, bx + boxW / 2, by + boxH / 2 + 0.5);
        }
      }

      // 10. Crisp chart axes border
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 2;
      ctx.moveTo(pad.left, pad.top);
      ctx.lineTo(pad.left, height - pad.bottom);
      ctx.lineTo(width - pad.right, height - pad.bottom);
      ctx.stroke();

      ctx.restore();
    };

    const tick = (now: number) => {
      const rawT = Math.min((now - startTime) / durationMs, 1);
      progress = 1 - Math.pow(1 - rawT, 3);
      draw();
      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);

    const observer = new ResizeObserver(() => draw());
    observer.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [
    evaluator,
    verifiedCluePoints,
    openingPrice,
    targetPeriod,
    actualPrice,
    timeUnit,
    classification,
    currencySymbol,
  ]);

  return (
    <div
      ref={containerRef}
      className="relative h-[280px] w-full overflow-hidden rounded-2xl border border-slate-700/80 bg-[#090d1f] sm:h-[340px]"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}