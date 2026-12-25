import type { MilestoneOfBacklog } from '../../../history/backlog/record-reads';
import type { TotalsRow } from '../../../history/kept-figures/figure-reads';
import { milestoneScope } from '../../../history/kept-figures/figure-writes';
import type {
  MilestoneRunFigures,
  MilestoneUnitTotals,
  RunShape,
} from '../../../history/kept-figures/units/unit-reads';

const NO_SHAPE: RunShape = { epics: 0, subtasks: 0 };

/**
 * What each milestone's runs come to, all time, from the kept totals of its scope: the units merged are kept there when a
 * run ends merged, and the shape of the runs is read again only for the milestones that are active, whose runs are open.
 * A milestone with no totals row and no shape has no figures. `shapes` is the shape of the active milestones, by milestone id.
 */
function keptMilestoneFigures(
  totals: readonly TotalsRow[],
  milestones: readonly Pick<MilestoneOfBacklog, 'id'>[],
  shapes: ReadonlyMap<number, RunShape>,
): MilestoneRunFigures[] {
  const byScope = new Map(totals.map((row) => [row.scope, row]));
  return milestones
    .flatMap(({ id }): MilestoneRunFigures[] => {
      const kept = byScope.get(milestoneScope(id));
      const shape = shapes.get(id) ?? (kept ? { epics: kept.shapeEpics, subtasks: kept.shapeSubtasks } : undefined);
      if (!shape) return [];
      return [{ milestoneId: id, epics: epicsOf(kept), subtasks: subtasksOf(kept), shape }];
    })
    .sort((a, b) => a.milestoneId - b.milestoneId);
}

const NO_TOTALS: MilestoneUnitTotals = { count: 0, micro: 0, ms: 0, timed: 0, inside: 0 };

const epicsOf = (kept: TotalsRow | undefined): MilestoneUnitTotals =>
  kept
    ? { count: kept.epicsMerged, micro: kept.epicMicro, ms: kept.epicMs, timed: kept.epicTimed, inside: kept.epicTasks }
    : NO_TOTALS;

const subtasksOf = (kept: TotalsRow | undefined): MilestoneUnitTotals =>
  kept
    ? { count: kept.subtaskCount, micro: kept.subtaskMicro, ms: kept.subtaskMs, timed: kept.subtaskTimed, inside: 0 }
    : NO_TOTALS;

/** The ids of the active milestones: the ones whose runs are open and whose shape is read. */
export const activeIds = (milestones: readonly Pick<MilestoneOfBacklog, 'id' | 'status'>[]): number[] =>
  milestones.filter(({ status }) => status === 'active').map(({ id }) => id);

/** The figures of every milestone for a whole read: `read` is the shape of the active milestones, as asked. */
export function wholeMilestoneFigures(
  milestones: readonly MilestoneOfBacklog[],
  totals: readonly TotalsRow[],
  read: ReadonlyMap<number, RunShape>,
): MilestoneRunFigures[] {
  const shapes = new Map(activeIds(milestones).map((id) => [id, read.get(id) ?? NO_SHAPE]));
  return keptMilestoneFigures(totals, milestones, shapes);
}

/** The active milestones whose shape a batch reads again: those a run of it moved in, and those that became active. */
export function shapesToRead(
  held: { milestones: readonly MilestoneOfBacklog[] },
  milestones: readonly MilestoneOfBacklog[],
  moved: readonly number[],
): number[] {
  const wasActive = new Set(activeIds(held.milestones));
  return activeIds(milestones).filter((id) => moved.includes(id) || !wasActive.has(id));
}

/**
 * The figures after a batch: from the totals the batch left, with the shape of the active milestones in `asked` as read, and
 * the held shape kept for the others.
 */
export function laidMilestoneFigures(
  held: { milestoneFigures: readonly MilestoneRunFigures[] },
  now: { milestones: readonly MilestoneOfBacklog[]; totals: readonly TotalsRow[] },
  asked: { ids: readonly number[]; read: ReadonlyMap<number, RunShape> },
): MilestoneRunFigures[] {
  const heldShapes = new Map(held.milestoneFigures.map(({ milestoneId, shape }) => [milestoneId, shape]));
  const shapes = new Map(
    activeIds(now.milestones).map((id) => [
      id,
      (asked.ids.includes(id) ? asked.read.get(id) : heldShapes.get(id)) ?? NO_SHAPE,
    ]),
  );
  return keptMilestoneFigures(now.totals, now.milestones, shapes);
}
