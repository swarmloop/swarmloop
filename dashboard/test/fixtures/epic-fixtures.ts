import type { FlowView } from '@contract/api';
import { requirementsView } from '@contract/documents/requirements-view';
import { NEEDS_ANSWERS } from '@contract/states/run-state';
import type { TaskEntry } from '@contract/steps/task-entry';
import type { RunBriefView } from '@contract/views/run-brief';
import { runFlow } from './run-fixtures';

/** The key of the epic run the fixture API answers: a run split into subtasks. */
export const EPIC_KEY = 'run-epic';

type Status = TaskEntry['status'];

function task(index: number, id: string, title: string, status: Status, run?: TaskEntry['run']): TaskEntry {
  return {
    id,
    index,
    title,
    files: [`src/${id}.ts`],
    proof: `${title} is proven`,
    depends: [],
    status,
    ...(run ? { run } : {}),
  };
}

const own = (
  id: string,
  state: 'working' | 'waiting' | 'done',
  currentStep: string,
): NonNullable<TaskEntry['run']> => ({
  key: `${EPIC_KEY}-${id}`,
  state,
  currentStep,
  usd: 2.5,
  durationMs: 40 * 60_000,
});

/** The subtasks in plan order: one asks a person, one works, one waits to merge, one waits for a slot and two merged. */
function tasks(): TaskEntry[] {
  const asking = own('b', 'waiting', 'implement');
  return [
    task(0, 'a', 'Store times in UTC', 'merged', own('a', 'done', 'ci')),
    task(1, 'b', 'Read the stored times', 'blocked', {
      ...asking,
      stateReason: { code: NEEDS_ANSWERS, message: 'Waiting for your answers' },
    }),
    task(2, 'c', 'Show the times in the list', 'running', own('c', 'working', 'implement')),
    task(3, 'd', 'Add the time zone setting', 'green', own('d', 'waiting', 'ci')),
    task(4, 'e', 'Document the setting', 'waiting'),
    task(5, 'f', 'Remove the old format', 'merged', own('f', 'done', 'ci')),
  ];
}

/** The epic run: the working run with its subtasks, their line, the merge queue, the estimate and the epic's total. */
export function epicFlow(key: string = EPIC_KEY): FlowView {
  return {
    ...runFlow(key),
    tasks: tasks(),
    taskLine: 'Split: 6 tasks · 2 merged · 1 running',
    mergeQueue: [{ id: 'd', title: 'Add the time zone setting' }],
    epic: { usd: 12.5, durationMs: 3_600_000, workedMs: 2_700_000 },
    planRevision: {
      version: 1,
      reason: 'The person asked for a change',
      summary: 'The settings item was split.',
      added: [],
      changed: ['Add the time zone setting'],
      dropped: [],
      at: '2026-01-01T11:02:00.000Z',
    },
  };
}

const REQUIREMENTS = JSON.stringify({
  prompt: 'Store times in UTC and show them in the time zone of the person.',
  tickets: [{ key: 'PROJ-31', summary: 'Times in UTC', url: 'https://jira.example/browse/PROJ-31' }],
  plan: {
    name: 'Times in UTC',
    overview: 'Store every time in UTC and convert it where it is shown.',
    items: [
      'Store times in UTC: write every time as UTC. Migrate the old rows.',
      'Show the times in the list: convert at the edge. Keep the list sorted.',
    ],
    approved: true,
  },
});

/** What the Brief & plan tab reads for the epic: its brief, its plan and the decisions the subtasks agreed on, grouped by subtask. */
export function epicBrief(key: string = EPIC_KEY): RunBriefView {
  return {
    brief: {
      text: 'Store times in UTC and show them in the time zone of the person.',
      planned: false,
      instructions: [],
      task: null,
      plannerChange: null,
    },
    requirements: requirementsView(REQUIREMENTS),
    planRevision: null,
    decisions: [
      {
        task: 'Store times in UTC',
        at: '2026-01-01T11:10:00.000Z',
        text: `${key} writes every time as an ISO string in UTC.`,
        taskId: 'a',
        item: 'C1',
      },
      {
        task: 'Show the times in the list',
        at: '2026-01-01T11:20:00.000Z',
        text: 'The list converts at the edge, with the setting of the person.',
        taskId: 'c',
        item: null,
      },
    ],
  };
}
