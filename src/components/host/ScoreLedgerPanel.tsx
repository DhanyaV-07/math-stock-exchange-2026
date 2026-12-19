'use client';

import { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, ReceiptText, Trophy } from 'lucide-react';
import type {
  GameSession,
  HostQuestion,
  ScoreTransaction,
  Team,
} from '@/types/game';

interface ScoreLedgerPanelProps {
  session: GameSession;
  teams: Team[];
  questions: HostQuestion[];
  transactions: ScoreTransaction[];
}

function formatMoney(val: number, symbol: string): string {
  const abs = Math.abs(val).toFixed(2);
  return val < 0 ? `-${symbol}${abs}` : `${symbol}${abs}`;
}

function csvCell(value: string | number): string {
  const raw = String(value);
  // Protect string cells that start with spreadsheet formula characters
  const safe =
    typeof value === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, rows: Array<Array<string | number>>) {
  const content = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export default function ScoreLedgerPanel({
  session,
  teams,
  questions,
  transactions,
}: ScoreLedgerPanelProps) {
  const [filterQuestionId, setFilterQuestionId] = useState<string>('ALL');
  const [filterTeamId, setFilterTeamId] = useState<string>('ALL');

  const currency = session.currency_symbol;

  const teamById = useMemo(() => {
    return new Map(teams.map((t) => [t.id, t]));
  }, [teams]);

  const questionById = useMemo(() => {
    return new Map(questions.map((q) => [q.id, q]));
  }, [questions]);

  const standings = useMemo(() => {
    return [...teams]
      .sort((a, b) => {
        const diff = Number(b.current_balance) - Number(a.current_balance);
        if (Math.abs(diff) > 0.001) return diff;
        return a.team_name.localeCompare(b.team_name);
      })
      .map((t, idx) => {
        const start = Number(t.starting_balance);
        const final = Number(t.current_balance);
        const pl = final - start;
        const roi = start !== 0 ? Math.round(((final - start) / start) * 10000) / 100 : 0;
        return {
          rank: idx + 1,
          id: t.id,
          teamName: t.team_name,
          startingBalance: start,
          finalBalance: final,
          totalPL: pl,
          roiPercent: roi,
        };
      });
  }, [teams]);

  // Scope ledger strictly to active teams and questions in this session
  const filteredTransactions = useMemo(() => {
    return transactions.filter((tx) => {
      if (!teamById.has(tx.team_id) || !questionById.has(tx.question_id)) {
        return false;
      }
      if (filterQuestionId !== 'ALL' && tx.question_id !== filterQuestionId) {
        return false;
      }
      if (filterTeamId !== 'ALL' && tx.team_id !== filterTeamId) {
        return false;
      }
      return true;
    });
  }, [transactions, teamById, questionById, filterQuestionId, filterTeamId]);

  function handleExportStandings() {
    const rows: Array<Array<string | number>> = [
      ['Rank', 'Team Name', 'Starting Balance', 'Final Balance', 'Total P/L', 'ROI %'],
      ...standings.map((row) => [
        row.rank,
        row.teamName,
        row.startingBalance.toFixed(2),
        row.finalBalance.toFixed(2),
        row.totalPL.toFixed(2),
        row.roiPercent.toFixed(2),
      ]),
    ];
    downloadCsv('mse-2026-final-standings.csv', rows);
  }

  function handleExportLedger() {
    const rows: Array<Array<string | number>> = [
      [
        'Timestamp',
        'Question',
        'Ticker',
        'Team Name',
        'Previous Balance',
        'Investment Adjustment',
        'Accuracy Bonus',
        'Non-Submission Penalty',
        'Final Balance',
      ],
      ...filteredTransactions.map((tx) => {
        const q = questionById.get(tx.question_id);
        const t = teamById.get(tx.team_id);
        return [
          new Date(tx.created_at).toISOString(),
          q ? `Q${q.question_number}` : tx.question_id,
          q?.ticker ?? '',
          t?.team_name ?? tx.team_id,
          Number(tx.previous_balance).toFixed(2),
          Number(tx.investment_adjustment).toFixed(2),
          Number(tx.accuracy_bonus).toFixed(2),
          Number(tx.non_submission_penalty).toFixed(2),
          Number(tx.final_balance).toFixed(2),
        ];
      }),
    ];
    downloadCsv('mse-2026-score-ledger.csv', rows);
  }

  return (
    <div className="space-y-6">
      {/* FINAL STANDINGS & ROI SUMMARY */}
      <section className="market-card p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-amber-400">
            <Trophy className="h-5 w-5" />
            <h2 className="font-mono text-sm font-bold uppercase tracking-wider">
              Standings & ROI Summary ({standings.length} Teams)
            </h2>
          </div>
          <button
            type="button"
            onClick={handleExportStandings}
            disabled={standings.length === 0}
            className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3.5 py-2 text-xs font-bold text-amber-300 hover:bg-amber-400/20 disabled:opacity-40"
          >
            <Download className="h-4 w-4" /> Export Standings CSV
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 font-mono text-xs uppercase text-slate-400">
              <tr>
                <th className="py-2.5 pr-4">Rank</th>
                <th className="py-2.5 pr-4">Team</th>
                <th className="py-2.5 pr-4">Initial</th>
                <th className="py-2.5 pr-4">Final Balance</th>
                <th className="py-2.5 pr-4">Total P/L</th>
                <th className="py-2.5">ROI %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {standings.map((row) => (
                <tr key={row.id}>
                  <td className="py-2.5 pr-4 font-bold text-amber-400">#{row.rank}</td>
                  <td className="py-2.5 pr-4 font-sans font-semibold text-white">
                    {row.teamName}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-400">
                    {formatMoney(row.startingBalance, currency)}
                  </td>
                  <td className="py-2.5 pr-4 font-bold text-white">
                    {formatMoney(row.finalBalance, currency)}
                  </td>
                  <td
                    className={`py-2.5 pr-4 font-bold ${
                      row.totalPL > 0
                        ? 'text-emerald-400'
                        : row.totalPL < 0
                        ? 'text-rose-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {row.totalPL >= 0 ? '+' : ''}
                    {formatMoney(row.totalPL, currency)}
                  </td>
                  <td
                    className={`py-2.5 font-bold ${
                      row.roiPercent > 0
                        ? 'text-emerald-400'
                        : row.roiPercent < 0
                        ? 'text-rose-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {row.roiPercent >= 0 ? '+' : ''}
                    {row.roiPercent.toFixed(2)}%
                  </td>
                </tr>
              ))}
              {standings.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center font-sans text-slate-500">
                    No active teams found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* IMMUTABLE SCORE TRANSACTION LEDGER */}
      <section className="market-card p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sky-400">
            <ReceiptText className="h-5 w-5" />
            <h2 className="font-mono text-sm font-bold uppercase tracking-wider">
              Immutable Score Transaction Ledger ({filteredTransactions.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterQuestionId}
              onChange={(e) => setFilterQuestionId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="ALL">All Questions</option>
              {questions.map((q) => (
                <option key={q.id} value={q.id}>
                  Q{q.question_number} ({q.ticker})
                </option>
              ))}
            </select>

            <select
              value={filterTeamId}
              onChange={(e) => setFilterTeamId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="ALL">All Teams</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.team_name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportLedger}
              disabled={filteredTransactions.length === 0}
              className="flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/20 disabled:opacity-40"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" /> Export Ledger CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-b border-slate-800 font-mono text-xs uppercase text-slate-400">
              <tr>
                <th className="py-2.5 pr-3">Round</th>
                <th className="py-2.5 pr-3">Team</th>
                <th className="py-2.5 pr-3">Prev</th>
                <th className="py-2.5 pr-3">Inv. Adj</th>
                <th className="py-2.5 pr-3">Accuracy</th>
                <th className="py-2.5 pr-3">Penalty</th>
                <th className="py-2.5 pr-3">Final</th>
                <th className="py-2.5">Settled At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {filteredTransactions.map((tx) => {
                const q = questionById.get(tx.question_id);
                const t = teamById.get(tx.team_id);
                const inv = Number(tx.investment_adjustment);
                const acc = Number(tx.accuracy_bonus);
                const pen = Number(tx.non_submission_penalty);
                return (
                  <tr key={tx.id}>
                    <td className="py-2.5 pr-3 font-bold text-sky-300">
                      {q ? `Q${q.question_number} ${q.ticker}` : '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-sans font-semibold text-white">
                      {t?.team_name ?? '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-400">
                      {formatMoney(Number(tx.previous_balance), currency)}
                    </td>
                    <td
                      className={`py-2.5 pr-3 font-bold ${
                        inv > 0
                          ? 'text-emerald-400'
                          : inv < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {inv >= 0 ? '+' : ''}
                      {formatMoney(inv, currency)}
                    </td>
                    <td className="py-2.5 pr-3 font-bold text-amber-300">
                      +{formatMoney(acc, currency)}
                    </td>
                    <td className="py-2.5 pr-3 font-bold text-rose-400">
                      {pen > 0 ? `-${formatMoney(pen, currency)}` : '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-extrabold text-white">
                      {formatMoney(Number(tx.final_balance), currency)}
                    </td>
                    <td className="py-2.5 text-[11px] text-slate-400">
                      {new Date(tx.created_at).toLocaleTimeString()}
                    </td>
                  </tr>
                );
              })}
              {filteredTransactions.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-6 text-center font-sans text-slate-500">
                    No scoring transactions yet. Reveal a closed question to populate the ledger.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}