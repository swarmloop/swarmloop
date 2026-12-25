import { PLANNER_VIA } from '../contract/backlog/backlog';
import type { BacklogTaskDetail } from '../contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '../contract/backlog/chat';
import { Clock } from '../core/clock';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../history/backlog/chat.repository';
import type { BacklogTaskInput } from '../history/backlog/task-rows';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { markEpic, writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import { messageView, turnView } from '../pipeline/backlog/planner/views';
import { BacklogPlanner } from '../pipeline/backlog/planner/backlog-planner';
import { pass } from './live-clients.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import type { TestApp } from './test-app';

export const BACKLOG = 'swarmloop';
/** The task of the accepted milestone: its run is done and merged. */
export const DONE_RUN = 'PROJ-801';
/** The task of the active milestone whose run works. */
export const RUNNING_RUN = 'PROJ-802';
/** The task of the active milestone whose run failed. */
export const FAILED_RUN = 'PROJ-803';
/** The epic task of the active milestone, and its two subtask runs. */
export const EPIC = 'PROJ-810';
export const SUBTASK = `${EPIC}-a`;
const WAITING_SUBTASK = `${EPIC}-b`;
const OWNER = 'test-admin';
const AT = '2026-11-30T10:00:00Z';

/** The runs the pipeline holds, which the run list shows as running. */
export interface Scenario {
  backlogId: number;
  acceptedMilestoneId: number;
  proposedMilestoneId: number;
  held: Set<string>;
}

/** A description of about three thousand characters, which a backlog page carries for each task. */
function longText(slug: string): string {
  return Array.from({ length: 40 }, (_, line) => `Line ${line} of ${slug}: change the field and prove it.`).join('\n');
}

function taskInput(
  backlogId: number,
  milestoneId: number,
  slug: string,
  key: string,
  position: number,
): BacklogTaskInput {
  return {
    key,
    backlogId,
    milestoneId,
    slug,
    title: `Task ${slug}`,
    description: longText(slug),
    repositories: ['demo'],
    covers: [],
    depends: [],
    files: [`src/${slug}.ts`],
    proof: ['npm test'],
    attachments: [],
    manual: false,
    fixesMain: null,
    tunesChecks: null,
    status: 'pending',
    runKey: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'person',
    position,
    createdAt: AT,
  };
}

/** Moves a task's planned run to a state, as the flow does, and gives it the requirements its title and brief come from. */
async function startRun(app: TestApp, key: string, status: string, step: string, done = false): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(key))!;
  writeRunState(run, {
    status,
    currentStep: step,
    ...(done
      ? {
          doneAt: AT,
          merge: { merged: { demo: { sha: 'abc', by: 'person', at: AT, url: `https://host.example/${key}` } } },
        }
      : {}),
  });
  await storeRun(runs, run);
  await app.app.get(DocumentRepository).putDocument(
    run,
    'requirements',
    JSON.stringify({
      prompt: `Ship the field of ${key}\n`,
      tickets: [],
      epic: null,
      epics: [],
      files: [],
      pages: [],
    }),
  );
}

/** The epic run with a split plan and a run for each task: a works at implement, b waits for a. */
async function startEpic(app: TestApp): Promise<void> {
  await startRun(app, EPIC, 'running', 'implement');
  const runs = app.app.get(RunRepository);
  const parent = (await runs.findRun(EPIC))!;
  // The split of a plan marks its run an epic, as the flow does: the keeper works its estimate out from its tasks.
  markEpic(parent, AT);
  await storeRun(runs, parent);
  await app.app
    .get(DocumentRepository)
    .putDocument(parent, 'requirements', JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }));
  const task = (id: string, depends: string[]) => ({
    id,
    title: `Task ${id}`,
    description: '',
    depends,
    files: [],
    proof: '',
    status: 'waiting',
  });
  await app.app
    .get(DocumentRepository)
    .putDocument(parent, 'subtasks', JSON.stringify([task('a', []), task('b', ['a'])]));
  const first = await runs.openSubtask(SUBTASK, parent.id, 'a');
  writeRunState(first, { status: 'running', currentStep: 'implement' });
  await storeRun(runs, first);
  await runs.openSubtask(WAITING_SUBTASK, parent.id, 'b');
}

/**
 * A backlog with tasks in an accepted, an active and a proposed milestone, long descriptions, decisions, an epic task
 * with subtasks, chat messages and a planner turn; and a finished, a running and a failed run.
 */
export async function buildScenario(app: TestApp): Promise<Scenario> {
  const backlogs = app.app.get(BacklogRepository);
  const backlog = await backlogs.saveBacklog({
    name: BACKLOG,
    owner: OWNER,
    repositories: ['demo'],
    mergeMode: 'ok',
    paused: false,
    createdAt: AT,
  });
  const id = backlog.id as number;
  const milestone = (number: number, status: 'accepted' | 'active' | 'proposed') =>
    backlogs.saveMilestone({
      backlogId: id,
      number,
      title: `Milestone ${number}`,
      goal: 'Ship it.',
      status,
      createdAt: AT,
    });
  const accepted = await milestone(1, 'accepted');
  const active = await milestone(2, 'active');
  const proposed = await milestone(3, 'proposed');
  await backlogs.saveTask(taskInput(id, accepted.id as number, 'shipped', DONE_RUN, 1));
  await backlogs.saveTask(taskInput(id, active.id as number, 'working', RUNNING_RUN, 1));
  await backlogs.saveTask(taskInput(id, active.id as number, 'broken', FAILED_RUN, 2));
  await backlogs.saveTask(taskInput(id, active.id as number, 'epic', EPIC, 3));
  await backlogs.saveTask(taskInput(id, proposed.id as number, 'idea', 'PROJ-804', 1));
  await startRun(app, DONE_RUN, 'done', 'done', true);
  await startRun(app, RUNNING_RUN, 'running', 'implement');
  await startRun(app, FAILED_RUN, 'failed', 'implement');
  await startEpic(app);
  for (const text of ['Use the shop vocabulary.', 'Keep the API as it is.']) {
    await backlogs.addDecision({ backlogId: id, text, who: OWNER, createdAt: AT });
  }
  const chats = app.app.get(BacklogChatRepository);
  await chats.addPersonMessage(id, 'Plan the shop.', 'message-seed', []);
  await backlogs.saveTurn({
    backlogId: id,
    turnKey: 'turn-seed',
    status: 'done',
    reason: '',
    nextTryAt: null,
    createdAt: AT,
  });
  await backlogs.addMessage({
    backlogId: id,
    messageKey: 'planner-seed',
    author: 'planner',
    kind: 'message',
    text: 'I wrote the first milestone.',
    proposes: null,
    turn: 'turn-seed',
    attachments: [],
    offers: [],
    createdAt: AT,
  });
  const held = new Set([RUNNING_RUN, EPIC, SUBTASK]);
  jest.spyOn(app.pipeline, 'claimed').mockImplementation((key) => held.has(key));
  return {
    backlogId: id,
    acceptedMilestoneId: accepted.id as number,
    proposedMilestoneId: proposed.id as number,
    held,
  };
}

export async function send<T>(app: TestApp, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${app.url}${path}`, {
    method,
    headers: { ...app.auth, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

/** A person edits the description of a task that has not started. */
export async function editTask(app: TestApp): Promise<BacklogItemsPart> {
  const detail = await send<BacklogTaskDetail>(app, 'GET', `/backlogs/${BACKLOG}/tasks/idea`);
  return send<BacklogItemsPart>(app, 'PATCH', `/backlogs/${BACKLOG}/tasks/idea`, {
    description: `${detail.description}\nOne more line, added by a person.`,
    expectedRevision: detail.revision,
  });
}

export const pauseBacklog = (app: TestApp): Promise<BacklogItemsPart> =>
  send<BacklogItemsPart>(app, 'POST', `/backlogs/${BACKLOG}/pause`);

export const recordDecision = (app: TestApp): Promise<BacklogItemsPart> =>
  send<BacklogItemsPart>(app, 'POST', `/backlogs/${BACKLOG}/decisions`, { text: 'Keep the field optional.' });

/** A person's chat message; the planner is not woken, so no agent turn starts. */
export async function chatMessage(app: TestApp): Promise<BacklogChatView> {
  jest.spyOn(app.app.get(BacklogPlanner), 'wake').mockImplementation(() => undefined);
  return send<BacklogChatView>(app, 'POST', `/backlogs/${BACKLOG}/messages`, { text: 'Add a search box too.' });
}

/**
 * A planner turn that writes a task, a decision and its answer in one transaction, as the planner does; the
 * transaction tells the hub what it wrote. The hub is then told the message and the finished turn.
 */
export async function plannerTurn(app: TestApp, scenario: Scenario): Promise<void> {
  const backlogs = app.app.get(BacklogRepository);
  const chats = app.app.get(BacklogChatRepository);
  const hub = app.app.get(LiveHub);
  const id = scenario.backlogId;
  const turn = await backlogs.transaction(async (writers) => {
    await writers.saveTask({
      ...taskInput(id, scenario.proposedMilestoneId, 'search', 'PROJ-805', 2),
      madeBy: 'planner',
    });
    await writers.addDecision({
      backlogId: id,
      text: 'Search comes after the field.',
      who: PLANNER_VIA,
      createdAt: AT,
    });
    await writers.recordEvent(id, 'action:turn-2', 'action', { action: 'add tasks', who: OWNER, via: PLANNER_VIA });
    await writers.addMessage({
      backlogId: id,
      messageKey: 'planner-2',
      author: 'planner',
      kind: 'message',
      text: 'I added the search task and recorded the order.',
      proposes: null,
      turn: 'turn-2',
      attachments: [],
      offers: [],
      createdAt: AT,
    });
    return writers.saveTurn({
      backlogId: id,
      turnKey: 'turn-2',
      status: 'done',
      reason: '',
      nextTryAt: null,
      createdAt: AT,
    });
  });
  const [message] = (await chats.lastMessages(id, 1)).messages;
  hub.backlog({ backlog: BACKLOG, message: messageView(message) });
  // The planner publishes the turn as stored, with the defaults the row has once it is read, as `publishTurn` does.
  hub.backlog({ backlog: BACKLOG, turn: turnView((await chats.findTurn(turn.turnKey)) ?? turn) });
}

/** The subtask's run enters another step, and its visit begins as the pipeline begins it; the epic's own record stays as it is. */
export async function stepSubtask(app: TestApp, step: string): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(SUBTASK))!;
  writeRunState(run, { status: 'running', currentStep: step });
  run.stepStartedAt = app.app.get(Clock).iso();
  await storeRun(runs, run);
}

/** The run begins the visit of its step now: a run with no visit yet has no estimate. */
export async function beginStep(app: TestApp, key: string): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(key))!;
  run.stepStartedAt = app.app.get(Clock).iso();
  await storeRun(runs, run);
}

/** A run that belongs to no milestone: the one kind of finished run Done lately lists on its own. */
export const LOOSE_RUN = 'PROJ-900';

/** A run of no backlog starts and finishes done, merged, in one write. */
export async function finishLooseRun(app: TestApp): Promise<void> {
  await app.app.get(RunRepository).begin(LOOSE_RUN, 'implement');
  await startRun(app, LOOSE_RUN, 'done', 'done', true);
}

/**
 * The running task's run is done, then its merge request merges, then the pipeline lets it go. `settled` runs after each
 * of the three writes, so the caller can wait for (or measure) the update each one starts.
 */
export async function finishRun(
  app: TestApp,
  scenario: Scenario,
  settled: () => Promise<unknown> = pass,
): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(RUNNING_RUN))!;
  writeRunState(run, { status: 'done', currentStep: 'done' });
  await storeRun(runs, run);
  await settled();
  writeRunState(run, {
    status: 'done',
    currentStep: 'done',
    doneAt: AT,
    merge: { merged: { demo: { sha: 'def', by: 'person', at: AT, url: `https://host.example/${RUNNING_RUN}` } } },
  });
  await storeRun(runs, run);
  await settled();
  scenario.held.delete(RUNNING_RUN);
  await settled();
}
