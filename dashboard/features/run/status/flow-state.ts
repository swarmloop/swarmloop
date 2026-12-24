import type { FlowView } from '@contract/api';
import type { ShownLog } from '@contract/views/live-parts';
import { visitStored } from '../../../lib/format/elapsed';
import { keepOpenReviews, markReviewLive, reviewChipName } from './phases';

/** What the server shows of a reviewer whose visit is stored: its review is over, whatever its log says. */
const FINISHED = new Set(['done', 'returned', 'failed', 'waiting']);

export interface FlowMemory {
  pinnedAt: string | null;
  heldMs: number;
  heldStart: string | null;
  openReviews: readonly string[];
}

interface FlowResult {
  flow: FlowView | null;
  memory: FlowMemory;
}

export function applyFlow(current: FlowView | null, body: FlowView, memory: FlowMemory): FlowResult {
  if (
    memory.pinnedAt &&
    body.updatedAt === memory.pinnedAt &&
    current?.status === 'running' &&
    body.status === 'waiting'
  ) {
    return { flow: current, memory };
  }
  const next = { ...memory, pinnedAt: null };
  if (next.heldMs > 0 && visitStored(body.metrics.closedStarts, next.heldStart)) {
    next.heldMs = 0;
    next.heldStart = null;
  }
  const openReviews = new Set(memory.openReviews);
  if (body.status !== 'running' || body.currentStep !== 'code-review') {
    openReviews.clear();
  }
  const phases = keepOpenReviews(body.phases, openReviews);
  for (const phase of phases) {
    for (const step of phase.steps) {
      if (FINISHED.has(step.status)) {
        openReviews.delete(step.name);
      }
    }
  }
  return { flow: { ...body, phases }, memory: { ...next, openReviews: [...openReviews] } };
}

/** A live reviewer log marks its chip open until the flow view shows the review finished from its stored result. */
export function applyReviewLog(
  current: FlowView | null,
  memory: FlowMemory,
  entry: Pick<ShownLog, 'key' | 'step' | 'body'>,
): FlowResult {
  const chip = reviewChipName(entry.step);
  const trimmed = entry.body.trim();
  const live = trimmed !== '' && trimmed !== 'waiting for output';
  const finished = current?.phases.some((phase) =>
    phase.steps.some((step) => step.name === chip && FINISHED.has(step.status)),
  );
  const openReviews = new Set(memory.openReviews);
  if (finished) {
    openReviews.delete(chip);
  } else if (live) {
    openReviews.add(chip);
  }
  const next = { ...memory, openReviews: [...openReviews] };
  if (!current || !live || finished || current.status !== 'running' || current.currentStep !== 'code-review') {
    return { flow: current, memory: next };
  }
  return { flow: { ...current, phases: markReviewLive(current.phases, chip) }, memory: next };
}
