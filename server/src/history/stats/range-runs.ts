import type { RunFiguresRow } from '../kept-figures/figure-reads';

/** What the run names and titles need of a run besides its figures: its prompt and the agent it was started on. */
export interface RunNameRow {
  id: number;
  /** The prompt a name and a title need: its first lines, not the whole text. */
  prompt: string | null;
  runtime: string;
}

/** A run of the range: its kept figures, and the prompt and agent its name and title need. */
export type StatsRunRow = RunFiguresRow & Omit<RunNameRow, 'id'>;

/**
 * Joins the runs' kept figures with the names of the runs created at the range's start or later. The runs of the range
 * are those with a name: a run done in the range but created before it is no run of the range.
 */
export function rangeRunsOf(figures: RunFiguresRow[], names: RunNameRow[]): StatsRunRow[] {
  const named = new Map(names.map(({ id, ...name }) => [id, name]));
  return figures.flatMap((run) => {
    const name = named.get(run.id);
    return name ? [{ ...run, ...name }] : [];
  });
}
