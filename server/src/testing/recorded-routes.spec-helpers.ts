import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { PlanChatEntry } from '../contract/backlog/plan-chat';
import type { StepEventDraft } from '../contract/steps/step-events';
import { REASON } from '../contract/states/run-state';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedTurnCall } from '../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import type { BacklogTaskInput } from '../history/backlog/task-rows';
import { addToQuarter, PLANNER_STEP } from '../history/kept-figures/figure-writes';
import { FigureReads } from '../history/kept-figures/figure-reads';
import { isPersonPrompt, keepPersonMessage, keepPlanChatEntry } from '../history/kept-figures/person-messages';
import { mergeRequirements } from '../pipeline/merges/merge-watch';
import { CommandRepository } from '../history/commands/command.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { EventRepository } from '../history/documents/event.repository';
import { StepEventLog } from '../history/documents/step-event.log';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import type { VisitDraft } from '../history/visits/visit';
import { VisitRepository } from '../history/visits/visit.repository';
import {
  BACKLOG,
  DONE_RUN,
  EPIC,
  FAILED_RUN,
  RUNNING_RUN,
  SUBTASK,
  type Scenario,
} from './live-pages-scenario.spec-helpers';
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

/** When a visit ran; the recorded scenario's visits all ran at `AT`. */
interface VisitTimes {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

const TODAY: VisitTimes = { startedAt: AT, finishedAt: END, durationMs: 300_000 };

function visit(
  step: string,
  status: string,
  callIds: number[],
  documents: VisitDraft['documents'],
  times: VisitTimes = TODAY,
): VisitDraft {
  return {
    step,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    mode: null,
    ...times,
    status,
    exitCode: status === 'done' ? 0 : 1,
    killReason: null,
    tokensIn: 1200,
    tokensOut: 340,
    usd: 0.42,
    samples: [{ sampledAt: times.startedAt, cpuPercent: 12.5, rssBytes: 2048, source: 'agent' }],
    callIds,
    document: null,
    documents,
    resumed: false,
  };
}

/** When a call ran; the recorded scenario's calls all ran at `AT`. */
interface CallTimes {
  at: string;
  end: string;
}

/** One finished agent call with its texts: its request, its response and the usage of one model request. */
async function call(
  app: TestApp,
  runKey: string,
  step: string,
  text: string,
  usd: number,
  times: CallTimes = { at: AT, end: END },
): Promise<number> {
  const calls = app.app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: times.at,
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
  await calls.finish(id, {
    endKind: 'done',
    finishedAt: times.end,
    durationMs: Date.parse(times.end) - Date.parse(times.at),
    responseText: `Done: ${text}`,
  });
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
 * The prompts of the runs a person started. The scenario stores its runs directly, not through the command that starts a
 * run, so they are kept here as that command keeps them: one person message at the run's creation.
 */
async function keepStartedPrompts(app: TestApp): Promise<void> {
  const started = new Map((await app.app.get(RunRepository).listRuns()).map((run) => [run.id, run.startedBy] as const));
  const prompted = (await app.app.get(FigureReads).runRows(null)).filter((run) =>
    isPersonPrompt({ parentRunId: run.parentRunId, planned: run.planned, startedBy: started.get(run.id) ?? null }),
  );
  await app.app.get(DataSource).transaction(async (manager) => {
    for (const run of prompted) await keepPersonMessage(manager, run.createdAt, { runId: run.id });
  });
}

/**
 * What the scenario lacks: a run that waits, and visits with agent calls, their texts, step events and documents on the
 * finished, running, failed and subtask runs. Returns the ids of the calls each run holds.
 */
export async function addRecordedHistory(app: TestApp): Promise<Record<string, number[]>> {
  const runs = app.app.get(RunRepository);
  await keepStartedPrompts(app);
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
  await read('backlog', '/backlogs/swarmloop?milestone=all');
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
    for (const id of callsOf[key]) await read(`run.${key}.call-${id}`, `/runs/${key}/calls/${id}/texts`);
  }
  await read('stats', `/stats?days=0&tz=${TZ}`);
  await read('done-lately', '/overview/done');
  return answers;
}

/** The viewer's offset of the figure goldens, in minutes the viewer's clock is behind UTC (UTC-1), and the one at UTC+5:30. */
const FIGURES_TZ = 60;
const IST_TZ = -330;

/** The epic's second subtask, which the figure scenario gives its reviewer wave and its returns. */
const REVIEWED_SUBTASK = `${EPIC}-b`;

/** Moves the fake clock forward to a moment, so the writers that take their time from it write that moment. */
function moveTo(app: TestApp, iso: string): void {
  app.clock.advance(Date.parse(iso) - app.clock.now());
}

/** Two parallel reviewers and the report on the epic's second subtask, which share the step's start. */
async function reviewWave(app: TestApp): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(REVIEWED_SUBTASK))!;
  run.stepStartedAt = '2026-11-30T18:10:00.000Z';
  await storeRun(runs, run);
  const wave = (step: string, end: string, durationMs: number, text: string) =>
    call(app, run.key, step, text, 0.2, { at: '2026-11-30T18:10:00.000Z', end }).then((id) =>
      app.app.get(VisitRepository).finishVisit(
        run,
        visit(step, 'done', [id], [], {
          startedAt: '2026-11-30T18:10:00.000Z',
          finishedAt: end,
          durationMs,
        }),
      ),
    );
  await wave('code-review-requirements', '2026-11-30T18:20:00.000Z', 600_000, 'review the requirements');
  await wave('code-review-code', '2026-11-30T18:25:00.000Z', 900_000, 'review the code');
  const report = await call(app, run.key, 'code-review', 'write the report', 0.1, {
    at: '2026-11-30T18:25:00.000Z',
    end: '2026-11-30T18:30:00.000Z',
  });
  await app.app.get(VisitRepository).finishVisit(
    run,
    visit(
      'code-review',
      'done',
      [report],
      [{ kind: 'review_report', fileName: 'report.md', body: 'Two reviewers agree.' }],
      {
        startedAt: '2026-11-30T18:10:00.000Z',
        finishedAt: '2026-11-30T18:40:00.000Z',
        durationMs: 1_800_000,
      },
    ),
  );
}

/** What the merged run's requirements review marked: one requirement met, one met in part and one missing. */
async function mergedRequirements(app: TestApp): Promise<void> {
  const run = (await app.app.get(RunRepository).findRun(DONE_RUN))!;
  const documents = app.app.get(DocumentRepository);
  const requirements = ['R1', 'R2', 'R3'].map((id) => ({ id, text: `Requirement ${id}` }));
  await documents.putDocument(run, 'requirement_list', JSON.stringify(requirements));
  const marks = [
    { id: 'R1', status: 'met', note: 'The field is there.' },
    { id: 'R2', status: 'partial', note: 'Only half of it is there.' },
    { id: 'R3', status: 'missing', note: 'Nothing was done.' },
  ];
  await documents.putDocument(
    run,
    'review_requirements_result',
    JSON.stringify({ decision: 'ok', review: 'Two of three are met.', summary: [], requirements: marks }),
  );
  // The merge path keeps a merged run's requirements in its write; the scenario merged the run before it had any.
  const fact = await mergeRequirements(documents, run.id);
  if (fact) await app.app.get(RunRepository).keepRequirements(run.id, fact);
}

/**
 * A planner turn stored with the epic's milestone, which spent money and tokens. It is stored ended, so its quarter row is
 * kept as the writer of an ended turn keeps it: its spend at the time it ended, under its agent.
 */
async function plannerTurn(app: TestApp, scenario: Scenario): Promise<void> {
  const epic = (await app.app.get(RunRepository).findRun(EPIC))!;
  const finishedAt = '2026-11-30T18:45:00.000Z';
  await app.app.get(BacklogRepository).saveTurn({
    backlogId: scenario.backlogId,
    turnKey: 'turn-figures',
    status: 'done',
    reason: '',
    nextTryAt: null,
    createdAt: '2026-11-30T18:20:00.000Z',
    runtime: 'claude',
    model: 'claude-opus-5-5',
    milestoneId: epic.milestoneId,
    finishedAt,
  });
  await seedTurnCall(app.app.get(AgentCallRepository), { turnKey: 'turn-figures', usd: 0.25, input: 900, output: 200 });
  const split = {
    backlogId: scenario.backlogId,
    milestoneId: epic.milestoneId,
    step: PLANNER_STEP,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    effort: '',
  };
  await app.app
    .get(DataSource)
    .transaction((manager) =>
      addToQuarter(manager, finishedAt, split, { usd: 0.25, tokensIn: 900, tokensOut: 200, visits: 1, agentVisits: 1 }),
    );
}

function looseTask(backlogId: number, slug: string, key: string, status: BacklogTaskInput['status']): BacklogTaskInput {
  return {
    key,
    backlogId,
    milestoneId: null,
    slug,
    title: `Task ${slug}`,
    description: `Do the ${slug} task.`,
    repositories: ['demo'],
    covers: [],
    depends: [],
    files: [],
    proof: ['npm test'],
    attachments: [],
    manual: false,
    fixesMain: null,
    fixesFlaky: null,
    status,
    runKey: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'person',
    position: status === 'pending' ? 1 : 2,
    createdAt: AT,
  };
}

/** Two tasks that belong to no milestone: one waits to start, one is skipped. */
async function looseTasks(app: TestApp, scenario: Scenario): Promise<void> {
  const backlogs = app.app.get(BacklogRepository);
  await backlogs.saveTask(looseTask(scenario.backlogId, 'loose', 'PROJ-830', 'pending'));
  await backlogs.saveTask(looseTask(scenario.backlogId, 'dropped', 'PROJ-831', 'skipped'));
}

/** A person's plan chat message, a checks return and a review return of the second subtask, and a person's answer, in clock order. */
async function personWrites(app: TestApp): Promise<void> {
  const runs = app.app.get(RunRepository);
  const epic = (await runs.findRun(EPIC))!;
  const subtask = (await runs.findRun(REVIEWED_SUBTASK))!;
  const at = '2026-11-30T18:15:00.000Z';
  moveTo(app, at);
  const entry = {
    key: 'message-figures',
    role: 'person',
    author: 'test-admin',
    text: 'Keep the epic small.',
    at,
    state: 'taken',
  };
  await app.app
    .get(DocumentRepository)
    .putDocument(epic, 'plan_chat', JSON.stringify({ entries: [entry], revisions: [] }));
  // The plan chat's own writer keeps a person's entry; the scenario stores the chat directly.
  await app.app.get(DataSource).transaction((manager) => keepPlanChatEntry(manager, epic.id, entry as PlanChatEntry));
  const events = app.app.get(EventRepository);
  moveTo(app, '2026-11-30T18:20:00.000Z');
  await events.recordLoop(subtask, 'checks', 1, 'tests fail');
  moveTo(app, '2026-11-30T18:40:00.000Z');
  await events.recordLoop(subtask, 'review', 1, 'code');
  moveTo(app, '2026-11-30T18:50:00.000Z');
  const commands = app.app.get(CommandRepository);
  const { command } = await commands.accept({
    type: 'answer',
    key: EPIC,
    payload: { answers: [{ body: 'Ids are numbers.' }] },
    actor: 'test-admin',
    admit: () => undefined,
  });
  await commands.start(command.id);
  await commands.finish(command.id, 'succeeded', null);
}

/**
 * The second recorded scenario, run only by the figure test on top of the scenario's runs: what the figures combine and
 * the first scenario lacks. The epic's second subtask gets a reviewer wave with a report, a checks return and a review
 * return; the milestone gets a planner turn; the merged run gets a requirements review with a mark for each requirement;
 * a person writes a plan chat message and an answer; and two tasks belong to no milestone, one of them skipped.
 */
export async function addFigureHistory(app: TestApp, scenario: Scenario): Promise<void> {
  await reviewWave(app);
  await mergedRequirements(app);
  await plannerTurn(app, scenario);
  await looseTasks(app, scenario);
  await personWrites(app);
  await app.settled();
}

/** The routes the figures come from, by golden name: each is the body its route answered. */
export async function readFigureRoutes(app: TestApp): Promise<Record<string, unknown>> {
  const reads = new RouteReads(app);
  const answers: Record<string, unknown> = {};
  const read = async (name: string, path: string) => {
    answers[`figures.${name}`] = await reads.json(path);
  };
  for (const range of ['day', 'week', '30d', 'all']) {
    await read(`overview.${range}`, `/overview?range=${range}&tz=${FIGURES_TZ}`);
  }
  await read('overview.week-ist', `/overview?range=week&tz=${IST_TZ}`);
  await read('backlog-figures', `/backlog-figures?tz=${FIGURES_TZ}`);
  await read('backlog-figures.ist', `/backlog-figures?tz=${IST_TZ}`);
  await read('stats.all-ist', `/stats?days=0&tz=${IST_TZ}`);
  await read('stats.week-ist', `/stats?days=7&tz=${IST_TZ}`);
  await read('runs', '/runs?part=all&q=');
  await read('run.epic', `/runs/${EPIC}`);
  await read('run.subtask', `/runs/${REVIEWED_SUBTASK}`);
  await read('backlog', `/backlogs/${BACKLOG}?milestone=all`);
  answers['figures.backlog-page'] = await shownBacklog(reads, BACKLOG);
  return answers;
}
