import { PLANNER_VIA } from '../contract/backlog/backlog';
import type { BacklogTaskDetail, BacklogView } from '../contract/backlog/backlog';
import type { BacklogChatView } from '../contract/backlog/chat';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../history/backlog/chat.repository';
import type { BacklogTaskInput } from '../history/backlog/task-rows';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import { messageView, turnView } from '../pipeline/backlog/planner/views';
import { BacklogPlanner } from '../pipeline/backlog/planner/backlog-planner';
import type { Socket } from 'socket.io-client';
import { StatsPush } from '../api/stats/push';
import type { ListPart, ViewPart } from '../contract/views/live';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import { applyListPart, applyViewPart } from '../contract/views/live-parts';
import type { SqliteMeter } from '../api/sqlite-meter.spec-helpers';
import { pass, published } from './live-clients.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { shownBacklogs } from './shown-backlog.spec-helpers';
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
    fixesFlaky: null,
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
  return { backlogId: id, proposedMilestoneId: proposed.id as number, held };
}

async function send<T>(app: TestApp, method: string, path: string, body?: unknown): Promise<T> {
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
export async function editTask(app: TestApp): Promise<BacklogView> {
  const detail = await send<BacklogTaskDetail>(app, 'GET', `/backlogs/${BACKLOG}/tasks/idea`);
  return send<BacklogView>(app, 'PATCH', `/backlogs/${BACKLOG}/tasks/idea`, {
    description: `${detail.description}\nOne more line, added by a person.`,
    expectedRevision: detail.revision,
  });
}

export const pauseBacklog = (app: TestApp): Promise<BacklogView> =>
  send<BacklogView>(app, 'POST', `/backlogs/${BACKLOG}/pause`);

export const recordDecision = (app: TestApp): Promise<BacklogView> =>
  send<BacklogView>(app, 'POST', `/backlogs/${BACKLOG}/decisions`, { text: 'Keep the field optional.' });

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

/** The subtask's run moves to another step; the epic's own record stays as it is. */
export async function stepSubtask(app: TestApp, step: string): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = (await runs.findRun(SUBTASK))!;
  writeRunState(run, { status: 'running', currentStep: step });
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

/** The socket events each open page received, in order: a write is counted per page. */
export class EventLog {
  private readonly received = new Map<string, Array<{ event: string; message: unknown }>>();

  constructor(sockets: Record<string, Socket>) {
    for (const [name, socket] of Object.entries(sockets)) {
      const events: Array<{ event: string; message: unknown }> = [];
      this.received.set(name, events);
      socket.onAny((event: string, message: unknown) => {
        if (event !== 'delivered') events.push({ event, message });
      });
    }
  }

  /** Forgets what was received, so the next write is counted from here. */
  clear(): void {
    for (const events of this.received.values()) events.length = 0;
  }

  /** The messages of one event a page received since the last clear. */
  of(page: string, event: string): unknown[] {
    return (this.received.get(page) ?? []).filter((entry) => entry.event === event).map((entry) => entry.message);
  }
}

/** The names a first load must not hold: what a person opens on a page reads it when it opens. */
const OPENED_ON_DEMAND = ['description', 'decisions', 'subtasks', 'subtaskLines', 'brief', 'briefHead', 'prompt'];

/** A value that holds something to show: a figure called `subtasks` is a count, not a subtask line. */
function isContent(value: unknown): boolean {
  return typeof value === 'string' ? value !== '' : typeof value === 'object' && value !== null;
}

function namesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(namesIn);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, inner]) => [...(isContent(inner) ? [name] : []), ...namesIn(inner)]);
}

/** What a first load holds that a page shows only when it opens: a description, a decision, a subtask line or a brief. */
function openedOnDemand(answer: unknown): string[] {
  const text = JSON.stringify(answer);
  const found = namesIn(answer).filter((name) => OPENED_ON_DEMAND.includes(name));
  // A run's name is the first line of its task's description; the lines after it are the description.
  if (/Line [1-9]\d* of /.test(text)) found.push('a task description');
  if (text.includes('Use the shop vocabulary')) found.push('a decision');
  if (/"Task [ab]"/.test(text)) found.push('a subtask line');
  if (text.includes('"parentKey"')) found.push('a subtask row');
  return [...new Set(found)];
}

/**
 * What the first load of each page that opens things on demand holds of them: the backlog page and its chat, the
 * backlogs list, Done lately and the run lists. The Overview and Stats show running epics and figures of their own.
 */
export async function firstLoadsHold(app: TestApp): Promise<Record<string, string[]>> {
  const reads = new RouteReads(app);
  const [backlog, chat, list, done, active, all] = await Promise.all([
    reads.json(`/backlogs/${BACKLOG}`),
    reads.json(`/backlogs/${BACKLOG}/messages`),
    shownBacklogs(reads),
    reads.json('/overview/done'),
    reads.json('/runs?part=active&q='),
    reads.json('/runs?part=all&q='),
  ]);
  const loads = { backlog, chat, list, done, active, all };
  return Object.fromEntries(Object.entries(loads).map(([name, answer]) => [name, openedOnDemand(answer)]));
}

/** What a page's messages hold that its last view already had; the first message must be a whole view. */
export function repeatedParts(
  first: Record<string, unknown> | null,
  parts: ViewPart<Record<string, unknown>>[],
): string[] {
  const found: string[] = [];
  let view = first;
  for (const part of parts) {
    if ('view' in part) {
      found.push('a whole view');
      view = part.view;
      continue;
    }
    for (const [name, value] of Object.entries(part.changed)) {
      if (JSON.stringify(view?.[name]) === JSON.stringify(value)) found.push(`${name} unchanged`);
    }
    view = applyViewPart(view, part) ?? view;
  }
  return found;
}

/** The items of a Done lately list that its messages send again though they did not change; a whole list after the first is one too. */
export function repeatedItems(first: DoneLatelyItem[], parts: ListPart<DoneLatelyItem>[]): string[] {
  const found: string[] = [];
  let items = first;
  for (const part of parts) {
    if ('items' in part) {
      found.push('a whole list');
    } else {
      const held = new Map(items.map((item) => [item.key, JSON.stringify(item)]));
      for (const item of part.changed) {
        if (held.get(item.key) === JSON.stringify(item)) found.push(`${item.key} unchanged`);
      }
    }
    items = applyListPart(items, part, (item) => item.key) ?? items;
  }
  return found;
}

/** The bodies of the epic's documents among what the database returned: its plan, and the lines of its subtasks document. */
export function epicDocuments(strings: string[]): string[] {
  return strings.filter((text) => text.includes('"plan"') || /"Task [ab]"/.test(text));
}

/**
 * What the database returns for `work` while the pages' reads wait: a page reads again only after what the server sent,
 * so the meter holds only what the server does itself.
 */
export async function serverReads(app: TestApp, meter: SqliteMeter, work: () => Promise<void>): Promise<string[]> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const real = global.fetch;
  const reads = jest.spyOn(global, 'fetch').mockImplementation(async (...args) => {
    await gate;
    return real(...args);
  });
  try {
    const { strings } = await meter.measure(async () => {
      await work();
      await published();
      await app.app.get(StatsPush).settled();
    });
    return strings;
  } finally {
    release();
    reads.mockRestore();
  }
}
