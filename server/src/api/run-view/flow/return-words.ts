import type { CheckCommandView } from '../../../contract/api';
import { readLoopDetail, reviewersOf } from '../../../history/visits/loop-detail';
import type { LoopEventEntity } from '../../../history/entities';

import { SERVICES_STOPPED_WORDS } from '../../../contract/reasons/services-stopped';
import { shortLine } from '../../../contract/reasons/short-text';

const REASON_CHARS = 60;
const SENDERS: Record<string, string> = {
  review: 'Code review',
  checks: 'Checks',
  pipeline: 'CI',
};

/**
 * The failed commands of a checks return by their short names from the run's check rows, or `checks` for a row with none;
 * the services first when they stopped commands, since those commands are not named as the cause.
 */
function commandNames(loop: LoopEventEntity, rows: CheckCommandView[]): string[] {
  const detail = readLoopDetail(loop.detail);
  const names = (detail.commands ?? []).map((command) => rows.find((row) => row.command === command)?.name || 'checks');
  return detail.services ? [SERVICES_STOPPED_WORDS, ...names] : names;
}

function namesOf(counter: string, loop: LoopEventEntity, rows: CheckCommandView[]): string[] {
  if (counter === 'review') return reviewersOf(loop.reason);
  if (counter === 'checks') return commandNames(loop, rows);
  return readLoopDetail(loop.detail).jobs ?? [];
}

/**
 * A return in plain words for a person, such as `Code review sent it back: requirements, quality`. Reviewers, check
 * commands and CI jobs are named, never shown as ids or command lines. A return that names none says the first line of
 * its reason instead, such as `CI sent it back: job test failed`. Undefined for a counter that is no return.
 */
export function returnWords(counter: string, loop: LoopEventEntity, rows: CheckCommandView[]): string | undefined {
  const sender = SENDERS[counter];
  if (!sender) return undefined;
  const names = [...new Set(namesOf(counter, loop, rows))];
  const cause = names.length > 0 ? names.join(', ') : shortLine(loop.reason.split('\n')[0] ?? '', REASON_CHARS);
  return cause ? `${sender} sent it back: ${cause}` : `${sender} sent it back`;
}

/**
 * An automatic rebase in plain words: the target branch moved and the run was rebased, and the step the run went to when
 * its row names one. A row with no step, or one that stayed at the step it started at, says only the rebase.
 */
export function rebaseWords(loop: LoopEventEntity): string {
  const { from = 'pipeline', to } = readLoopDetail(loop.detail);
  const base = 'The target branch moved and the run was rebased';
  if (to === 'implement') return `${base}; the conflict went to implement`;
  return to && to !== from ? `${base}; it went on to ${to}` : base;
}
