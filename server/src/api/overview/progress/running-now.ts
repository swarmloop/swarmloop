import type { RunSummary } from '../../../contract/api';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { isPlanned } from '../../../contract/states/planned';
import type { OverviewRun, OverviewRunTask } from '../../../contract/views/overview/progress';
import { taskDoing } from './task-doing';

/** Whether the row's estimate says the run has run longer than every earlier run: it has no time to show. */
function takesLonger(row: RunSummary): boolean {
  return row.eta?.leftMs === null && row.eta.why === 'longer';
}

/** How many runs Running now shows. */
const SHOWN = 3;

export function isRunningTopLevel(row: RunSummary): boolean {
  if (row.parentKey || isPlanned(row.state, row.stateReason)) return false;
  if (row.state === 'working') return true;
  const code = row.stateReason?.code;
  return row.state === 'waiting' && (code === ERROR_CODES.SUBTASKS_RUNNING || code === ERROR_CODES.SUBTASK_WAITING);
}

export function byNewest(a: RunSummary, b: RunSummary): number {
  return a.createdAt === b.createdAt ? a.key.localeCompare(b.key) : a.createdAt < b.createdAt ? 1 : -1;
}

function taskOf(row: RunSummary, siblings: RunSummary[]): OverviewRunTask {
  return {
    key: row.key,
    title: row.title,
    doing: taskDoing(row, siblings),
    usd: row.usd,
    etaAt: row.eta?.doneAt ?? null,
    takesLonger: takesLonger(row),
  };
}

function runOf(row: RunSummary, children: RunSummary[]): OverviewRun {
  const epic = row.epic !== undefined;
  return {
    key: row.key,
    title: row.title,
    kind: epic ? 'epic' : 'task',
    taskCount: children.length,
    startedAt: row.createdAt,
    etaAt: row.eta?.doneAt ?? null,
    takesLonger: takesLonger(row),
    usd: row.epic?.usd ?? row.usd,
    ownUsd: epic ? row.usd : 0,
    tasks: children.map((child) => taskOf(child, children)),
  };
}

/** The top-level runs that work or wait for their subtasks, newest first, three shown and the count of the rest. */
export function runningNow(rows: RunSummary[]): { runs: OverviewRun[]; more: number } {
  const childrenOf = new Map<string, RunSummary[]>();
  for (const row of rows) {
    if (!row.parentKey) continue;
    const siblings = childrenOf.get(row.parentKey);
    if (siblings) siblings.push(row);
    else childrenOf.set(row.parentKey, [row]);
  }
  const running = rows.filter(isRunningTopLevel).sort(byNewest);
  return {
    runs: running.slice(0, SHOWN).map((row) => runOf(row, childrenOf.get(row.key) ?? [])),
    more: Math.max(0, running.length - SHOWN),
  };
}
