'use client';

import type { StepView } from '@contract/api';
import type { LogMessage } from '@contract/readable-log/readable-log';
import { getRunLogPage } from '../../../lib/endpoints/endpoints';
import { usePagedLog } from './paged-log';

type Visit = StepView['visits'][number];

/**
 * The log of the visit the window shows, read from the server when the visit is shown: the last bytes first, earlier
 * ones on request, as the messages the server read them into. A running visit carries its stream, so nothing is read for it.
 */
export function useVisitLog(
  runKey: string,
  step: string,
  visit: Visit | undefined,
): { messages: LogMessage[] | null; hasEarlier: boolean; loadEarlier: () => void } {
  const attemptId = visit && !visit.documents.some((item) => item.kind === 'log') ? visit.attemptId : null;
  const bytes = visit?.logBytes ?? 0;
  const { text, messages, hasEarlier, loadEarlier } = usePagedLog(
    attemptId && bytes > 0 ? `${attemptId}:${bytes}` : null,
    (paging) => getRunLogPage(runKey, step, attemptId ?? undefined, { ...paging, messages: true }),
  );
  return { messages: text === undefined ? null : messages, hasEarlier, loadEarlier };
}
