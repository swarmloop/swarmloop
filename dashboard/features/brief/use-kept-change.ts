'use client';

import { useState } from 'react';

const KEY = 'swarmloop.brief.kept';

function readKept(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether the person kept the planner's change of a run made at `at`, remembered in the browser. */
export function useKeptChange(runKey: string, at: string | null): { kept: boolean; keep: () => void } {
  const id = `${runKey}@${at ?? ''}`;
  const [ids, setIds] = useState(readKept);
  const keep = (): void => {
    const next = [...ids, id];
    setIds(next);
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // A browser that keeps nothing still hides the change for now; it only forgets it later.
    }
  };
  return { kept: ids.includes(id), keep };
}
