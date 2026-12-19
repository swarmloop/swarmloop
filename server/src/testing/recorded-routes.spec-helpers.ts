import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { StepEventDraft } from '../contract/steps/step-events';
import { REASON } from '../contract/states/run-state';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { StepEventLog } from '../history/documents/step-event.log';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import type { VisitDraft } from '../history/visits/visit';
import { VisitRepository } from '../history/visits/visit.repository';
import { DONE_RUN, EPIC, FAILED_RUN, RUNNING_RUN, SUBTASK } from './live-pages-scenario.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { shownBacklog } from './shown-backlog.spec-helpers';
import { TZ } from './shown-views.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import { GOLDEN_DIR } from './step-trace.spec-helpers';
import type { TestApp } from './test-app';

/** The folder of the recorded route goldens. */
export const ROUTES_DIR = join(GOLDEN_DIR, 'routes');

/** A run that waits for a green main, which the scenario lacks. */
export const WAITING_RUN = 'PROJ-820';
const AT = '2026-11-30T10:00:00.000Z';
const END = '2026-11-30T10:05:00.000Z';

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ERROR_ID = /\bE-[0-9a-z]{8}\b/g;

/**
 * Replaces what changes between runs of the spec: random ids (uuids and error ids), numbered in order of appearance.
 * The app's clock is fake, so no time is replaced; every figure, word and order is compared as the route answered it.
 */
export function normalizeRoute<T>(value: T): T {
  const ids = new Map<string, number>();
  const named = (found: string): string => {
    if (!ids.has(found)) ids.set(found, ids.size + 1);
    return `<id:${ids.get(found)}>`;
  };
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return node.replace(UUID, named).replace(ERROR_ID, named);
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item)]));
    }
    return node;
  };
  return walk(value) as T;
}

function sorted(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sorted);
  if (node !== null && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sorted(item)]),
    );
  }
  return node;
}

/** Compares an answer with `golden/routes/<name>.json`; `UPDATE_GOLDEN=1` writes it, except when `CI` is set. */
export function expectRecorded(name: string, answer: unknown): void {
  const file = join(ROUTES_DIR, `${name}.json`);
  const actual = `${JSON.stringify(sorted(normalizeRoute(answer)), null, 2)}\n`;
  if (process.env.UPDATE_GOLDEN === '1' && !process.env.CI) {
    mkdirSync(ROUTES_DIR, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  if (!existsSync(file)) {
    throw new Error(`golden file ${file} is missing; run the spec with UPDATE_GOLDEN=1 outside CI`);
  }
  expect(JSON.parse(actual)).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

function visit(step: string, status: string, callIds: number[], documents: VisitDraft['documents']): VisitDraft {
  return {
    step,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    mode: null,
    startedAt: AT,
    finishedAt: END,
    durationMs: 300_000,
    status,
    exitCode: status === 'done' ? 0 : 1,
    killReason: null,
    tokensIn: 1200,
    tokensOut: 340,
    usd: 0.42,
    samples: [{ sampledAt: AT, cpuPercent: 12.5, rssBytes: 2048, source: 'agent' }],
    callIds,
    httpCalls: [],
    document: null,
    documents,
    resumed: false,
  };
}

/** One finished agent call with its texts: its request, its response and the usage of one model request. */
async function call(app: TestApp, runKey: string, step: string, text: string, usd: number): Promise<number> {
  const calls = app.app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: AT,
    chatId: `chat-${runKey}-${step}`,
    resumed: false,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    requestText: `Do the ${step} of ${runKey}: ${text}`,
    runKey,
    step,
  });
  await calls.addRequest(id, {
    model: 'claude-opus-5-5',
    input: 1200,
    cacheRead: 300,
    cacheWrite: 100,
    output: 340,
    usd,
    price: {},
  });
  await calls.finish(id, { endKind: 'done', finishedAt: END, durationMs: 300_000, responseText: `Done: ${text}` });
  return id;
}

async function stepEvents(app: TestApp, runKey: string, step: string): Promise<void> {
  const run = (await app.app.get(RunRepository).findRun(runKey))!;
  const common = { runId: run.id, attemptId: `attempt-${runKey}`, step, occurredAt: AT };
  const drafts = [
    { ...common, kind: 'agent.message', text: `I start the ${step}.`, chars: 20 },
    {
      ...common,
      kind: 'agent.tool',
      tool: 'Bash',
      target: 'npm test',
      status: 'ok',
      durationMs: 1500,
      resultLine: '12 passed',
    },
  ] as StepEventDraft[];
  await app.app.get(StepEventLog).append(drafts, [{ index: 1, text: '12 passed\nAll green.' }]);
}

/**
 * What the scenario lacks: a run that waits, and visits with agent calls, their texts, step events and documents on the
 * finished, running, failed and subtask runs. Returns the ids of the calls each run holds.
 */
export async function addRecordedHistory(app: TestApp): Promise<Record<string, number[]>> {
  const runs = app.app.get(RunRepository);
  const waiting = await runs.begin(WAITING_RUN, 'implement');
  writeRunState(waiting, {
    status: 'waiting',
    currentStep: 'implement',
    reason: { code: REASON.waitsForMain, message: 'waits for a green main of demo' },
    at: AT,
  });
  await storeRun(runs, waiting);
  const visits = app.app.get(VisitRepository);
  const report = (kind: string, body: string): VisitDraft['documents'] => [{ kind, fileName: 'report.md', body }];
  const seeds: [string, string, string, VisitDraft['documents']][] = [
    [DONE_RUN, 'code-review', 'done', report('review_report', 'The review found nothing.')],
    [RUNNING_RUN, 'implement', 'done', report('implement_report', 'The field is added.')],
    [FAILED_RUN, 'implement', 'failed', report('implement_report', 'The tests fail.')],
    [SUBTASK, 'implement', 'done', report('implement_report', 'Subtask a is done.')],
  ];
  const callsOf: Record<string, number[]> = {};
  for (const [key, step, status, documents] of seeds) {
    const run = (await runs.findRun(key))!;
    const first = await call(app, key, step, 'first launch', 0.3);
    const second = await call(app, key, step, 'second launch', 0.12);
    callsOf[key] = [first, second];
    await visits.finishVisit(run, visit(step, status, [first, second], documents));
    await stepEvents(app, key, step);
  }
  return callsOf;
}

/** The routes the recorded scenario reads, by golden name: each is the body its route answered. */
export async function readRecordedRoutes(
  app: TestApp,
  callsOf: Record<string, number[]>,
): Promise<Record<string, unknown>> {
  const reads = new RouteReads(app);
  const answers: Record<string, unknown> = {};
  const read = async (name: string, path: string) => {
    answers[name] = await reads.json(path);
  };
  for (const range of ['day', 'week', '30d', 'all']) {
    await read(`overview.${range}`, `/overview?range=${range}&tz=${TZ}`);
  }
  await read('backlogs', '/backlogs');
  await read('backlog', '/backlogs/swarmloop');
  answers['backlog-page'] = await shownBacklog(reads, 'swarmloop');
  await read('runs.active', '/runs?part=active&q=');
  await read('runs.all', '/runs?part=all&q=');
  await read('runs.epic-subtasks', `/runs?part=all&q=&parent=${EPIC}`);
  for (const key of [DONE_RUN, RUNNING_RUN, FAILED_RUN, WAITING_RUN, EPIC, SUBTASK]) {
    await read(`run.${key}`, `/runs/${key}`);
  }
  for (const key of [DONE_RUN, RUNNING_RUN, FAILED_RUN, EPIC]) {
    await read(`run.${key}.conversation`, `/runs/${key}/conversation`);
    await read(`run.${key}.brief`, `/runs/${key}/brief`);
  }
  await read(`run.${EPIC}.document`, `/runs/${EPIC}/documents/requirements`);
  for (const key of [DONE_RUN, RUNNING_RUN, FAILED_RUN]) {
    const step = key === DONE_RUN ? 'code-review' : 'implement';
    await read(`run.${key}.step`, `/runs/${key}/steps/${step}`);
    await read(`run.${key}.events`, `/runs/${key}/events`);
    await read(`run.${key}.history`, `/runs/${key}/history`);
    for (const id of callsOf[key]) await read(`run.${key}.call-${id}`, `/runs/${key}/calls/${id}/texts`);
  }
  await read('stats', `/stats?days=0&tz=${TZ}`);
  await read('done-lately', '/overview/done');
  return answers;
}
