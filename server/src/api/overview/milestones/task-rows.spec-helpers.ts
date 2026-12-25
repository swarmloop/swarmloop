import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';

type Kind = 'merged' | 'running' | 'blocked';

const state = (
  status: string,
  taskStatus: string | null,
  runState: string,
  currentStep = '',
): StatsTaskRow['taskState'] => ({
  status,
  taskStatus,
  state: runState,
  stateReason: null,
  mergeOutcome: null,
  currentStep,
});

const STATE: Record<Kind, StatsTaskRow['taskState']> = {
  merged: state('done', 'merged', 'done'),
  running: state('running', null, 'working', 'implement'),
  blocked: state('running', null, 'failed'),
};

/** A task row of milestone 1 of the given kind; pass planned: 1 for a task that has not started. */
export function taskRow(id: number, kind: Kind, extra: Partial<StatsTaskRow> = {}): StatsTaskRow {
  return {
    id,
    key: `run-${id}`,
    taskId: `task-${id}`,
    backlogId: 1,
    backlogName: 'main',
    milestoneId: 1,
    milestoneNumber: 1,
    milestoneTitle: 'First',
    milestoneStatus: 'active',
    createdAt: '2026-11-01T08:00:00.000Z',
    doneAt: kind === 'merged' ? '2026-11-05T08:00:00.000Z' : null,
    planned: 0,
    taskNote: '',
    position: id,
    dependsRefs: '[]',
    dependencySlugs: null,
    ownerSince: null,
    agentCalls: null,
    eta: null,
    taskState: STATE[kind],
    ...extra,
  };
}
