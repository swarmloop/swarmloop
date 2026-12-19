'use client';

import type { CheckCommandView } from '@contract/api';
import { getRunLogPage } from '../../../lib/endpoints/endpoints';
import { leftOutLine, usePagedLog } from './paged-log';

/**
 * The output of a command, read from its stored file when the row is open: the last bytes first, earlier ones on
 * request, with a line that says how much is left out. Undefined while it loads, null when there is none.
 */
export function useCommandLog(
  runKey: string,
  command: CheckCommandView,
  open: boolean,
): { text: string | null | undefined; loadEarlier: () => void } {
  const settled = command.status === 'passed' || command.status === 'failed' || command.status === 'interrupted';
  const id = open && settled ? `${command.attempt}:${command.index}` : null;
  const { text, from, loadEarlier } = usePagedLog(id, (paging) =>
    getRunLogPage(runKey, 'checks', command.attempt, { ...paging, command: command.index }),
  );
  return { text: typeof text === 'string' && from > 0 ? leftOutLine(from) + text : text, loadEarlier };
}
