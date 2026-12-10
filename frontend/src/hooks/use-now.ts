'use client';

import { useEffect, useState } from 'react';

/** Current time, re-evaluated on an interval so relative times and staleness stay correct. */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
