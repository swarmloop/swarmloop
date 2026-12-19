import type { CheckCommandView, FlowView, HistoryView, RunSummary, StepView } from '@contract/api';
import type { RunFilesView } from '@contract/documents/run-files';
import type { StepEvent, StepEventPage } from '@contract/steps/step-events';
import { PHASE_STEPS, PHASES, STEPS } from '@contract/steps/steps';
import { flowView, historyView, runFilesView, stepView } from './fixtures';
import { mergedRun, workingRun } from './overview-fixtures';
import { reviewLog } from './review-log';
import { commandEvents, stepEvent } from './step-events';

/** The key of the run the fixture API answers. */
export const RUN_KEY = 'run-working';

/** The keys of the runs the Done tab lists besides the merged one: enough rows for the run list to scroll. */
export const LISTED_RUN_KEYS = Array.from(
  { length: 18 },
  (_, index) => `run-listed-${String(index + 1).padStart(2, '0')}`,
);

/** A run of the Done list: it ended three hours after the one before it, so the table has several days, in a backlog with a milestone. */
export function listedRun(key: string, index: number): RunSummary {
  const endedAt = new Date(Date.UTC(2026, 0, 1, 12) - index * 3 * 3_600_000).toISOString();
  return mergedRun(key, { endedAt, backlog: { name: 'swarmloop', milestone: 3 } });
}

/** The keys of the working runs listed besides the two active ones: enough rows for the left column to scroll. */
export const ACTIVE_RUN_KEYS = Array.from(
  { length: 18 },
  (_, index) => `run-active-${String(index + 1).padStart(2, '0')}`,
);

/** The run of the Overview's working row, with every step of the flow: those before implement are done. */
export function runFlow(key: string = RUN_KEY): FlowView {
  const { eta, ...summary } = workingRun(key);
  const current = STEPS.indexOf('implement');
  const statusOf = (name: string): string => {
    const index = STEPS.findIndex((step) => step === name);
    return index < current ? 'done' : index === current ? 'running' : 'waiting';
  };
  return flowView({
    ...summary,
    eta,
    files: runFiles(),
    sentence: `Title of ${key} is running.`,
    conversation: {
      composer: 'plan',
      replying: false,
      entries: [
        {
          key: 'message-1',
          role: 'person',
          author: 'fixture',
          text: 'Please check the run page after the change.',
          at: '2026-01-01T11:00:00.000Z',
          state: 'taken',
        },
        {
          key: 'reply-1',
          role: 'planner',
          text: 'The plan is ready and implement is working on it.',
          at: '2026-01-01T11:01:00.000Z',
          state: 'taken',
        },
      ],
      revisions: [],
      questions: [],
    },
    phases: PHASES.map((phase) => ({
      phase,
      steps: PHASE_STEPS[phase].map((name) => ({
        name,
        status: statusOf(name),
        current: name === 'implement',
        attempts: name === 'implement' ? 4 : statusOf(name) === 'waiting' ? 0 : 1,
      })),
    })),
    returns: [
      { counter: 'checks', count: 1, from: 'checks', to: 'implement', words: 'Checks sent it back: dashboard tests' },
      {
        counter: 'review',
        count: 2,
        from: 'code-review',
        to: 'implement',
        words: 'Code review sent it back: requirements, quality',
      },
    ],
  });
}

const CHECK_COMMANDS: CheckCommandView[] = [
  { name: 'typecheck', command: 'npm run typecheck', exitCode: 0, status: 'passed' as const },
  { name: 'lint', command: 'npx eslint .', exitCode: 0, status: 'passed' as const },
].map((check, index) => ({
  attempt: 'attempt-1',
  index,
  repo: 'swarmloop',
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:00:02.000Z',
  ...check,
}));

/** The view of one step, or undefined for a name that is no step of the flow. */
export function runStep(name: string): StepView | undefined {
  if (!STEPS.some((step) => step === name)) return undefined;
  const checks = name === 'checks' ? { commands: CHECK_COMMANDS, eventsCursor: 9 } : {};
  return stepView({
    step: name,
    descriptor: { name, kind: name === 'implement' ? 'agent' : 'server' },
    ...checks,
  });
}

const EVENTS: Record<string, StepEvent[]> = {
  implement: [
    stepEvent(1, { kind: 'agent.message', text: 'Starting on the plan.', chars: 21 }),
    ...commandEvents(2, 'span-1', {
      executable: 'git',
      args: ['status', '--short'],
      output: ' M dashboard/app/page.tsx',
    }),
    ...commandEvents(4, 'span-2', { executable: 'npm', args: ['test', '--prefix', 'dashboard'], output: '12 passed' }),
  ],
  checks: [
    ...commandEvents(
      6,
      'span-3',
      { executable: 'npm', args: ['run', 'typecheck'], actor: 'server', output: 'no errors' },
      { step: 'checks' },
    ),
    ...commandEvents(
      8,
      'span-4',
      { executable: 'npx', args: ['eslint', '.'], actor: 'server', output: 'no problems' },
      { step: 'checks' },
    ),
  ],
};

/** The events of one step, or of every step of the run when `name` is null; a step without events gives an empty page. */
export function runEvents(name: string | null): StepEventPage {
  const events = name === null ? Object.values(EVENTS).flat() : (EVENTS[name] ?? []);
  return { events, next: null };
}

/** The log of one step as text: the reviewer's result for code-review, one line for every other step. */
export function runLog(name: string): string {
  return name === 'code-review' ? reviewLog('ok') : `${name} ran as planned\nprocess exited 0`;
}

/** The pictures and attachments of the run: their routes name the run, and the pictures are served as RUN_IMAGE. */
export function runFiles(): RunFilesView {
  const view = runFilesView();
  const own = (path: string | undefined): string | undefined => path?.replace('/files/run-1/', `/files/${RUN_KEY}/`);
  return {
    ...view,
    images: view.images.map((image) => ({ ...image, path: own(image.path) ?? image.path })),
    attachments: view.attachments.map((file) => ({ ...file, path: own(file.path) })),
  };
}

/** A picture of one pixel: what the route of every screenshot of the run answers. */
export const RUN_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

export function runHistory(): HistoryView {
  return historyView({
    launches: [{ phases: [...PHASES], fromStep: null, createdAt: '2026-01-01T00:00:00.000Z' }],
  });
}
