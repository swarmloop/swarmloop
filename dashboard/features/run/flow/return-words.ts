import type { FlowView } from '@contract/api';
import { phaseLabel } from '../../../lib/format/phase-label';

type ReturnEdge = FlowView['returns'][number];

const times = (count: number): string => (count === 1 ? 'once' : `${count} times`);

/** Whether a line is an automatic rebase, which the target branch's move made, and not a return of the work. */
export function isRebase(edge: ReturnEdge): boolean {
  return edge.counter === 'rebase';
}

/** One return of the run: `code review → implement · once`, then the return in words when the server gave them. */
export function returnLine(edge: ReturnEdge): string {
  const line = `${phaseLabel(edge.from)} → ${phaseLabel(edge.to)} · ${times(edge.count)}`;
  return edge.words ? `${line} · ${edge.words}` : line;
}

/** The identity of one return line: two lines of the same counter differ by the step they start at and the step they go to. */
export function returnKey(edge: ReturnEdge): string {
  return `${edge.counter}:${edge.from}:${edge.to}`;
}

/** The label of a return bracket: the step that sent the work back (`code review sent it back`) and how many times (`×2`). An automatic rebase reads `rebased`. */
export function returnTag(edge: ReturnEdge): { step: string; times: string } {
  const step = isRebase(edge) ? 'rebased' : `${phaseLabel(edge.from)} sent it back`;
  return { step, times: `×${edge.count}` };
}

/** What made a step's visits, for one line: `code review sent it back once`, or `rebased after the target branch moved once`. */
function causeOf(edge: ReturnEdge): string {
  return isRebase(edge)
    ? `rebased after the target branch moved ${times(edge.count)}`
    : `${phaseLabel(edge.from)} sent it back ${times(edge.count)}`;
}

/** Which returns made the visits of a step: `3 visits: code review sent it back once, checks sent it back 2 times`. */
export function visitsLine(step: string, attempts: number, returns: FlowView['returns']): string {
  const causes = returns.filter((edge) => edge.to === step);
  if (attempts <= 1 || causes.length === 0) return '';
  const said = causes.map(causeOf);
  return `${attempts} visits: ${said.join(', ')}`;
}
