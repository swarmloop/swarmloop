import { TAKES_LONGER, WAITS_FOR_YOU, etaAt } from '../contract/views/eta';
import type { RunEta } from '../contract/views/eta';
import { STEPS } from '../contract/steps/steps';
import type { EtaTable, TaskInput } from './eta.types';
import { etaAfter, leftAfter } from './run-eta';
import { SEED_RUN_MS, seedFor } from './seed';

/** What the tasks still to do need: each one's time left, and which of them have run longer than every earlier run. */
interface TaskLefts {
  lefts: Map<string, number>;
  overrunning: Set<string>;
}

/** Each remaining task's time left, an overrunning task counted at 0; null when a task waits for a person. */
function taskLefts(tasks: readonly TaskInput[], table: EtaTable, now: string): TaskLefts | null {
  const lefts = new Map<string, number>();
  const overrunning = new Set<string>();
  for (const task of tasks) {
    if (task.status === 'blocked') {
      return null;
    }
    if (task.status === 'green') {
      lefts.set(task.id, 0);
    } else if (task.eta) {
      const eta = etaAt(task.eta, Date.parse(now));
      if (eta.leftMs === null && (eta.why === 'person' || eta.why === 'held')) {
        return null;
      }
      if (eta.leftMs === null) {
        overrunning.add(task.id);
      }
      lefts.set(task.id, eta.leftMs ?? 0);
    } else {
      lefts.set(task.id, table.subtask.whole ?? SEED_RUN_MS);
    }
  }
  return { lefts, overrunning };
}

/** A chain of tasks: its time left, and whether it holds an overrunning task. */
interface Chain {
  ms: number;
  overruns: boolean;
}

const NO_CHAIN: Chain = { ms: 0, overruns: false };

/** The longer of two chains; of equal length the one that holds an overrunning task. */
function longerOf(a: Chain, b: Chain): Chain {
  return b.ms > a.ms || (b.ms === a.ms && b.overruns) ? b : a;
}

/** The longest chain of tasks through their dependencies. */
function longestChain(tasks: readonly TaskInput[], { lefts, overrunning }: TaskLefts): Chain {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const done = new Map<string, Chain>();
  const open = new Set<string>();
  const chainTo = (id: string): Chain => {
    const known = done.get(id);
    const task = byId.get(id);
    if (known !== undefined || !task || open.has(id)) {
      return known ?? NO_CHAIN;
    }
    open.add(id);
    const before = task.depends.map(chainTo).reduce(longerOf, NO_CHAIN);
    open.delete(id);
    const total = { ms: before.ms + (lefts.get(id) ?? 0), overruns: before.overruns || overrunning.has(id) };
    done.set(id, total);
    return total;
  };
  return tasks.map((task) => chainTo(task.id)).reduce(longerOf, NO_CHAIN);
}

function nextStepNumber(parentStep: string, table: EtaTable): number {
  const index = (STEPS as readonly string[]).indexOf(parentStep);
  if (index === STEPS.length - 1) {
    return 0;
  }
  const next = index < 0 ? undefined : STEPS[index + 1];
  if (next === undefined) {
    return seedFor(parentStep);
  }
  return leftAfter(table.epic.steps[next] ?? [seedFor(next)], 0) ?? 0;
}

/**
 * The estimate of an epic parent in `parentStep` with its own estimate `own`: the longer of the longest chain of its tasks
 * and their load over `parallel`, plus the parent's next step. While a task remains, `own` is not read: the parent's own
 * estimate is what it shows only when no task is left. A task that waits for a person or its planner gives `WAITS_FOR_YOU`; a longest
 * chain that holds a task that has run longer than every earlier run gives `TAKES_LONGER`.
 */
export function epicEta(
  parentStep: string,
  own: RunEta | undefined,
  tasks: readonly TaskInput[],
  table: EtaTable,
  parallel: number,
  now: string,
): RunEta | undefined {
  const remaining = tasks.filter((task) => task.status !== 'merged' && task.status !== 'skipped');
  if (remaining.length === 0) {
    return own;
  }
  const known = taskLefts(remaining, table, now);
  if (known === null) {
    return WAITS_FOR_YOU;
  }
  const chain = longestChain(remaining, known);
  if (chain.overruns) {
    return TAKES_LONGER;
  }
  const load = [...known.lefts.values()].reduce((sum, left) => sum + left, 0) / Math.max(1, parallel);
  return etaAfter(Math.max(chain.ms, load) + nextStepNumber(parentStep, table), now);
}
