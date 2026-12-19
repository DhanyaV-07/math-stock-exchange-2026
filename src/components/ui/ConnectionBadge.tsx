'use client';

import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { SyncStatus } from '@/lib/realtime/useAuthoritativeSync';

export default function ConnectionBadge({
  status,
  compact = false,
}: {
  status: SyncStatus;
  compact?: boolean;
}) {
  if (status === 'live') {
    return (
      <span
        title="Connected to live updates"
        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] font-bold text-emerald-300"
      >
        <Wifi className="h-3.5 w-3.5" />
        {!compact && <span>LIVE</span>}
      </span>
    );
  }

  if (status === 'offline') {
    return (
      <span
        title="Offline — waiting to reconnect"
        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 font-mono text-[11px] font-bold text-rose-300"
      >
        <WifiOff className="h-3.5 w-3.5" />
        {!compact && <span>OFFLINE</span>}
      </span>
    );
  }

  return (
    <span
      title="Syncing with server"
      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 font-mono text-[11px] font-bold text-amber-300"
    >
      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
      {!compact && <span>SYNCING</span>}
    </span>
  );
}