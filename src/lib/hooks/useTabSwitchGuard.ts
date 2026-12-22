'use client';

import { useEffect, useRef } from 'react';

export interface TabSwitchResult {
  ignored?: boolean;
  switch_count?: number;
  warning_only?: boolean;
  penalty_applied?: number;
  new_balance?: number;
}

interface Options {
  enabled: boolean; // true only when logged in AND question phase is active
  sessionId?: string;
  questionId?: string | null;
  onResult: (res: TabSwitchResult) => void;
}

const MIN_HIDDEN_MS = 1500; // ignores quick notification-shade pulls & 3-dot menu taps
const COOLDOWN_MS = 2500;

export function useTabSwitchGuard({ enabled, sessionId, questionId, onResult }: Options) {
  const isUnloadingRef = useRef(false);
  const hiddenAtRef = useRef<number | null>(null);
  const reportedThisHideRef = useRef(false);
  const lastReportAtRef = useRef(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  useEffect(() => {
    if (!enabled || !sessionId) return;
    isUnloadingRef.current = false;

    const clearHideTimer = () => {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const reportSwitch = async (hiddenMs: number) => {
      if (isUnloadingRef.current || reportedThisHideRef.current) return;
      const now = Date.now();
      if (now - lastReportAtRef.current < COOLDOWN_MS) return;

      reportedThisHideRef.current = true;
      lastReportAtRef.current = now;

      try {
        const res = await fetch('/api/participant/tab-switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            questionId: questionId ?? null,
            hiddenMs: Math.round(hiddenMs),
          }),
        });
        if (!res.ok) return;
        const json: TabSwitchResult = await res.json();
        if (!json.ignored) {
          onResultRef.current(json);
        }
      } catch {
        // Ignore transient drops; next real switch still reports
      }
    };

    const handlePageHide = () => {
      // Mobile "Desktop site" reload / browser navigation — do NOT penalize
      isUnloadingRef.current = true;
      clearHideTimer();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (isUnloadingRef.current) return;
        hiddenAtRef.current = Date.now();
        reportedThisHideRef.current = false;
        clearHideTimer();
        hideTimerRef.current = setTimeout(() => {
          if (
            !isUnloadingRef.current &&
            document.visibilityState === 'hidden' &&
            hiddenAtRef.current !== null
          ) {
            void reportSwitch(Date.now() - hiddenAtRef.current);
          }
        }, MIN_HIDDEN_MS);
        return;
      }

      // Returned to visible
      clearHideTimer();
      if (isUnloadingRef.current || hiddenAtRef.current === null) {
        isUnloadingRef.current = false;
        hiddenAtRef.current = null;
        return;
      }

      const elapsed = Date.now() - hiddenAtRef.current;
      hiddenAtRef.current = null;

      // Backup report if mobile OS suspended setTimeout while app was backgrounded
      if (!reportedThisHideRef.current && elapsed >= MIN_HIDDEN_MS) {
        void reportSwitch(elapsed);
      }
    };

    window.addEventListener('beforeunload', handlePageHide);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearHideTimer();
      window.removeEventListener('beforeunload', handlePageHide);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, sessionId, questionId]);
}