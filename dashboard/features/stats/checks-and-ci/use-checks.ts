'use client';

import { useState } from 'react';
import type { ChecksView } from '@contract/views/stats';
import { applyViewPart } from '@contract/views/live-parts';
import { useLiveMessage, useLiveWatch } from '../../shell';

interface Held {
  backlog: string;
  tz: number;
  view: ChecksView;
}

/**
 * The Checks and CI figures of a backlog, held through the watched `checks` read: the server sends the whole view first,
 * and again only when a run finishes. A message for another backlog or time zone is dropped; null while none has come.
 */
export function useChecks(backlog: string | null): ChecksView | null {
  const [held, setHeld] = useState<Held | null>(null);
  const tz = new Date().getTimezoneOffset();
  useLiveWatch('checks', backlog === null ? null : { backlog, tz });
  useLiveMessage('checks', (message) => {
    if (message.backlog !== backlog || message.tz !== tz) return;
    setHeld((current) => {
      const same = current?.backlog === backlog && current.tz === tz ? current.view : null;
      const view = applyViewPart(same, message.part);
      return view === null ? current : { backlog, tz, view };
    });
  });
  return held !== null && held.backlog === backlog && held.tz === tz ? held.view : null;
}
