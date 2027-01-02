import type { CheckCommandView, LogPage, StepView } from '@contract/api';
import type { StepEvent, StepEventPage } from '@contract/steps/step-events';
import { STEPS } from '@contract/steps/steps';
import { stepView, visitView } from './fixtures';
import { FAILED_RUN_KEY, failedLog } from './failed-run';
import { reviewLog } from './review-log';
import { commandEvents, stepEvent } from './step-events';

const CHECK_COMMANDS: CheckCommandView[] = [
  { name: 'typecheck', command: 'npm run typecheck', exitCode: 0, status: 'passed' as const },
  { name: 'lint', command: 'npx eslint .', exitCode: 0, status: 'passed' as const },
  { name: 'browser', command: 'npm run test:browser', exitCode: 0, status: 'passed' as const },
  {
    name: 'script tests',
    command: 'node --test scripts/ci-tools.test.mjs',
    exitCode: null,
    status: 'skipped' as const,
    startedAt: null,
    endedAt: null,
  },
].map((check, index) => ({
  attempt: 'attempt-1',
  index,
  repo: 'swarmloop',
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:00:02.000Z',
  ...check,
}));

/** Lists every path of `script tests`, as the server words a skip. */
const SKIP_REASON =
  'no change under scripts/, docker/egress/, eslint.config.mjs, eslint/, package.json, package-lock.json, dashboard/app, server/src/pipeline/subtasks/worktree-lock.spec.ts, server/src/integrations/agent-runtime/claude/hook.spec.ts, server/src/sandbox/launch/stdin.spec.ts, server/src/testing/faults/concurrent-run-change.spec.ts';

/** The model of the working run's agent. */
const MODEL = 'claude-sonnet-5-5';

/** Resource samples of the running implement attempt: cores in percent of a core and memory in bytes, one every minute. */
function resourceSamples(): StepView['visits'][number]['samples'] {
  const start = Date.UTC(2026, 0, 1, 11, 31);
  return Array.from({ length: 29 }, (_, index) => ({
    at: new Date(start + index * 60_000).toISOString(),
    cpu: 100 + ((index * 37) % 11) * 45,
    memory: (1.2 + ((index * 13) % 7) * 0.35) * 1024 ** 3,
    source: 'agent',
  }));
}

/** The samples of the waited fifth attempt: one every minute, cores in percent of a core and memory in bytes, peaking at the 2.1 GB its heading states. */
function waitedSamples(): StepView['visits'][number]['samples'] {
  const start = Date.UTC(2026, 0, 1, 10, 0);
  const memory = [1.2, 1.8, 1.4, 2.1, 1.6, 1.7, 1.3, 2.0, 1.5, 1.9, 1.4];
  return [120, 290, 140, 400, 190, 240, 120, 390, 170, 370, 130].map((cpu, index) => ({
    at: new Date(start + index * 60_000).toISOString(),
    cpu,
    memory: memory[index] * 1024 ** 3,
    source: 'setup',
  }));
}

/** The fifth attempt of implement: a finished visit that waited for the planner and kept the question it asked. */
function waitedVisit(): StepView['visits'][number] {
  return visitView({
    id: 5,
    attempt: 5,
    status: 'waiting',
    attemptId: 'attempt-5',
    model: MODEL,
    durationMs: 12 * 60_000,
    tokensIn: 1_100_000,
    tokensOut: 180,
    usd: 0.21,
    cpuAvg: 120,
    cpuPeak: 400,
    memAvg: 1.6 * 1024 ** 3,
    memPeak: 2.1 * 1024 ** 3,
    samples: waitedSamples(),
  });
}

/** The attempts of implement: four that returned, the fifth that waited for the planner and the sixth that runs a command now. */
function implementVisits(): StepView['visits'] {
  const earlier = [1, 2, 3, 4].map((attempt) =>
    visitView({ id: attempt, attempt, status: 'done', model: MODEL, durationMs: 20 * 60_000, usd: 1.2 }),
  );
  const running = visitView({
    id: 6,
    attempt: 6,
    status: 'running',
    model: MODEL,
    durationMs: 29 * 60_000,
    tokensIn: 2_770_000,
    tokensOut: 242,
    usd: 0.37,
    cpuAvg: 180,
    cpuPeak: 610,
    memAvg: 2.2 * 1024 ** 3,
    memPeak: 3.8 * 1024 ** 3,
    now: {
      command: 'npx jest --randomize --seed=1 --runInBand src/api/done-lately',
      since: '2026-01-01T11:58:47.000Z',
    },
    samples: resourceSamples(),
  });
  return [...earlier, waitedVisit(), running];
}

/** The skip record of `script tests` in the fourth attempt of checks. */
function skipRecord(): StepView['visits'][number]['documents'][number] {
  return {
    kind: 'checks',
    attempt: 4,
    createdAt: '2026-01-01T00:00:02.000Z',
    body: JSON.stringify({
      repo: 'swarmloop',
      command: 'node --test scripts/ci-tools.test.mjs',
      name: 'script tests',
      skipped: true,
      exitCode: 0,
      tail: SKIP_REASON,
    }),
  };
}

/** The four attempts of checks: three earlier ones, and the fourth, whose commands the fixture lists. */
function checksVisits(): StepView['visits'] {
  return [1, 2, 3, 4].map((attempt) =>
    visitView({
      id: attempt,
      attempt,
      preparedMs: 4_000,
      attemptId: attempt === 4 ? 'attempt-1' : `attempt-earlier-${attempt}`,
      documents: attempt === 4 ? [skipRecord()] : [],
    }),
  );
}

/** What a step is: implement runs the agent of the picture, the others run no agent. */
function descriptorOf(name: string): StepView['descriptor'] {
  if (name !== 'implement') return { name, kind: 'server' };
  return {
    name,
    kind: 'agent',
    agent: { runtime: 'claude', model: MODEL, mode: 'agent', tools: 'write', timeLimitMs: 3_600_000, session: 'fresh' },
  };
}

/** The view of one step, or undefined for a name that is no step of the flow. */
export function runStep(name: string): StepView | undefined {
  if (!STEPS.some((step) => step === name)) return undefined;
  const checks =
    name === 'checks'
      ? {
          commands: CHECK_COMMANDS,
          eventsCursor: 9,
          visits: checksVisits(),
        }
      : {};
  const visits = name === 'implement' ? { visits: implementVisits() } : {};
  return stepView({
    step: name,
    descriptor: descriptorOf(name),
    ...visits,
    ...checks,
  });
}

/** The view of the step a waiting run holds: its last of `attempts` attempts waits, so the step reads as waiting. */
export function waitingStep(name: string, attempts = 1): StepView {
  const visits = Array.from({ length: attempts }, (_, index) =>
    visitView({
      id: index + 1,
      attempt: index + 1,
      status: index + 1 === attempts ? 'waiting' : 'done',
      model: MODEL,
      durationMs: 12 * 60_000,
      tokensIn: 900_000,
      tokensOut: 2_100,
      usd: 0.64,
    }),
  );
  return stepView({ step: name, descriptor: descriptorOf(name), visits });
}

/** The view of the step a state run holds: the failed run's last attempt failed and keeps its pipeline log, any other run waits. */
export function stateStep(key: string, name: string, attempts = 1): StepView {
  const view = waitingStep(name, attempts);
  if (key !== FAILED_RUN_KEY) return view;
  const last = view.visits.length - 1;
  const visits = view.visits.map((visit, index) =>
    index === last
      ? {
          ...visit,
          status: 'failed',
          documents: [
            { kind: 'pipeline_log', attempt: visit.attempt, body: failedLog(), createdAt: '2026-01-01T11:30:00.000Z' },
          ],
        }
      : visit,
  );
  return { ...view, visits };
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

/** The log page of one step: the reviewer's result for code-review, one line for every other step, with the messages the server reads from it. */
export function runLog(name: string): LogPage {
  const text = name === 'code-review' ? reviewLog('ok') : `${name} ran as planned\nprocess exited 0`;
  const messages =
    name === 'code-review'
      ? [
          { type: 'assistant', text: 'notes', code: null },
          { type: 'note', text: 'process exited 0', code: null },
        ]
      : [
          { type: 'note', text: `${name} ran as planned`, code: null },
          { type: 'note', text: 'process exited 0', code: null },
        ];
  return { text, from: 0, length: Buffer.byteLength(text), messages };
}
