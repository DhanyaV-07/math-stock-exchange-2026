'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export type SyncStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface UseAuthoritativeSyncOptions {
  channelName: string;
  tables: readonly string[];
  onSync: () => void | Promise<void>;
  enabled?: boolean;
  debounceMs?: number;
  fallbackPollMs?: number;
  heartbeatMs?: number;
}

/**
 * Keeps UI state synchronized with Supabase Realtime while handling
 * event bursts, dropped WebSockets, tab wakeups, and reconnect recovery.
 */
export function useAuthoritativeSync({
  channelName,
  tables,
  onSync,
  enabled = true,
  debounceMs = 150,
  fallbackPollMs = 3500,
  heartbeatMs = 15000,
}: UseAuthoritativeSyncOptions): SyncStatus {
  const [status, setStatus] = useState<SyncStatus>('connecting');
  const onSyncRef = useRef(onSync);
  const statusRef = useRef<SyncStatus>('connecting');
  const hasSubscribedOnceRef = useRef(false);
  const tablesKey = tables.join(',');

  useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    if (!enabled) {
      setStatus('connecting');
      hasSubscribedOnceRef.current = false;
      return;
    }

    const updateStatus = (next: SyncStatus) => {
      statusRef.current = next;
      setStatus(next);
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      updateStatus('offline');
    } else {
      updateStatus('connecting');
    }

    const supabase = createSupabaseBrowserClient();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleSync = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void onSyncRef.current();
      }, debounceMs);
    };

    const channel = supabase.channel(channelName);
    const tableList = tablesKey.split(',').filter(Boolean);
    for (const table of tableList) {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table },
        scheduleSync
      );
    }

    channel.subscribe((subStatus) => {
      if (subStatus === 'SUBSCRIBED') {
        updateStatus('live');
        if (hasSubscribedOnceRef.current) {
          // Catch up immediately on events missed during a temporary drop
          void onSyncRef.current();
        } else {
          hasSubscribedOnceRef.current = true;
        }
      } else if (subStatus === 'CHANNEL_ERROR' || subStatus === 'TIMED_OUT') {
        updateStatus(
          typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline'
            : 'reconnecting'
        );
      } else if (subStatus === 'CLOSED') {
        updateStatus('reconnecting');
      }
    });

    const handleWake = () => {
      if (document.visibilityState === 'visible') {
        void onSyncRef.current();
      }
    };

    const handleOnline = () => {
      updateStatus('reconnecting');
      void onSyncRef.current();
    };

    const handleOffline = () => {
      updateStatus('offline');
    };

    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('focus', handleWake);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Adaptive polling: faster fallback during drops, light heartbeat while live
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const scheduleNextPoll = () => {
      if (cancelled) return;
      const delay = statusRef.current === 'live' ? heartbeatMs : fallbackPollMs;
      pollTimer = setTimeout(() => {
        if (
          document.visibilityState === 'visible' &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          void onSyncRef.current();
        }
        scheduleNextPoll();
      }, delay);
    };

    scheduleNextPoll();

    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (pollTimer) clearTimeout(pollTimer);
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('focus', handleWake);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      void supabase.removeChannel(channel);
    };
  }, [channelName, tablesKey, enabled, debounceMs, fallbackPollMs, heartbeatMs]);

  return status;
}