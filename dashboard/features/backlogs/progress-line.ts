import type { BacklogSummary } from '@contract/backlog/backlog';

/** How far the active milestone is, like `M3 · 4/7`: its settled tasks (merged or skipped) over all its tasks; empty when no milestone is active. */
export function progressLine(summary: BacklogSummary): string {
  const { active } = summary;
  return active === null ? '' : `M${active.number} · ${active.settled}/${active.total}`;
}
