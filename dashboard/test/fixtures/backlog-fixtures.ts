import type {
  BacklogDecisionView,
  BacklogSubtaskView,
  BacklogSummary,
  BacklogTaskDetail,
  BacklogTaskName,
  BacklogView,
} from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart, BacklogMessageView } from '@contract/backlog/chat';
import type { ListChanges } from '@contract/views/list-changes';

type Milestone = BacklogView['milestones'][number];
type Requirement = BacklogView['requirements'][number];
type Task = BacklogView['tasks'][number];

export function milestone(overrides: Partial<Milestone> = {}): Milestone {
  return {
    number: 3,
    title: 'Checkout',
    goal: 'A shopper can pay',
    status: 'active',
    queuedAfter: null,
    etaMs: null,
    cost: { usd: 0, tasksUsd: 0, plannerUsd: 0 },
    ...overrides,
  };
}

export function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return { ref: 'M3.R1', milestone: 3, text: 'A shopper pays by card', status: 'open', closedBy: [], ...overrides };
}

export function task(overrides: Partial<Task> = {}): Task {
  return {
    key: 'pay-by-card-mx1',
    slug: 'pay-by-card',
    title: 'Pay by card',
    covers: ['M3.R1'],
    depends: [],
    milestone: 3,
    status: 'running',
    waitsFor: null,
    note: '',
    runKey: null,
    run: null,
    waitsForOk: false,
    repositories: ['shop'],
    merged: {},
    revision: 0,
    attachments: [],
    position: 0,
    step: null,
    usd: 0,
    elapsedMs: 0,
    etaMs: null,
    mergeRequests: [],
    mergedAt: null,
    subtaskCounts: null,
    ...overrides,
  };
}

/** A backlog whose active milestone M3 has 4 of its 7 requirements closed. */
export function backlogView(overrides: Partial<BacklogView> = {}): BacklogView {
  const requirements = Array.from({ length: 7 }, (_, index) =>
    requirement({
      ref: `M3.R${index + 1}`,
      text: `Requirement ${index + 1}`,
      status: index < 4 ? 'closed' : index === 4 ? 'ready' : 'open',
      closedBy:
        index < 4 ? [{ slug: `task-${index + 1}`, title: `Task ${index + 1}`, key: `run-task-${index + 1}` }] : [],
    }),
  );
  const tasks = overrides.tasks ?? [task()];
  return {
    name: 'swarmloop',
    owner: 'ada',
    repositories: ['shop'],
    mergeMode: 'green',
    paused: false,
    milestones: [milestone()],
    requirements,
    tasks,
    shown: 'all',
    taskCount: tasks.length,
    lastDecisionId: null,
    ...overrides,
  };
}

/** The summary the list answers for a backlog. */
export function summaryOf(view: BacklogView): BacklogSummary {
  const { name, repositories, mergeMode, paused } = view;
  return {
    name,
    repositories,
    mergeMode,
    paused,
    milestones: view.milestones.map(({ number, title, status }) => ({ number, title, status })),
    changedAt: '2026-01-01T10:00:00.000Z',
    lastMessageAt: null,
  };
}

export function chatMessage(overrides: Partial<BacklogMessageView> = {}): BacklogMessageView {
  return {
    id: 1,
    author: 'person',
    kind: 'message',
    text: 'Plan the checkout',
    proposes: null,
    offers: [],
    createdAt: '2026-01-01T10:00:00.000Z',
    ...overrides,
  };
}

export function backlogChatView(overrides: Partial<BacklogChatView> = {}): BacklogChatView {
  return { messages: [chatMessage()], older: 0, lastTurn: null, events: [], tasks: [], ...overrides };
}

/** The backlog as a read takes it for a milestone word (`?milestone=`): only that milestone's tasks, none for no word. */
export function shownBacklog(view: BacklogView, word: string | null): BacklogView {
  const shown = word === null || word === 'all' || word === 'items' ? word : Number(word);
  const chosen = (item: Task): boolean =>
    shown === 'all' || (shown === 'items' ? item.milestone === null : item.milestone === shown);
  return { ...view, shown, taskCount: view.tasks.length, tasks: shown === null ? [] : view.tasks.filter(chosen) };
}

/** What the task-names read answers for a backlog: every task by name, status and place. */
export function taskNamesOf(view: BacklogView): BacklogTaskName[] {
  return view.tasks.map(({ slug, title, milestone, status, runKey }) => ({ slug, title, milestone, status, runKey }));
}

/** The planner chat of a backlog as it is read: its messages, no events, and the names of the backlog's tasks. */
export function chatOf(view: BacklogView): BacklogChatView {
  return backlogChatView({ tasks: taskNamesOf(view) });
}

/** A backlog whose milestone M3 asks to run: it waits for a person to open it. */
export function proposedMilestoneBacklog(name = 'shop'): BacklogView {
  return backlogView({ name, milestones: [milestone({ status: 'proposed' })], tasks: [] });
}

/** What an opened task reads: its description, files and row. A task of the board gives its own description. */
export function taskDetail(overrides: Partial<BacklogTaskDetail> = {}): BacklogTaskDetail {
  const slug = overrides.slug ?? 'pay-by-card';
  return {
    slug,
    revision: 0,
    description: 'Add the card form.',
    files: ['checkout/card-form.tsx'],
    task: task({ slug }),
    ...overrides,
  };
}

/** A task as the chat and the task editor name it. */
export function taskName(overrides: Partial<BacklogTaskName> = {}): BacklogTaskName {
  return { slug: 'pay-by-card', title: 'Pay by card', milestone: 3, status: 'running', runKey: null, ...overrides };
}

/** A backlog whose active milestone M3 has 6 tasks, 4 of them merged. */
export function activeMilestoneBacklog(name = 'shop'): BacklogView {
  const tasks = Array.from({ length: 6 }, (_, index) =>
    task({ slug: `task-${index + 1}`, title: `Task ${index + 1}`, status: index < 4 ? 'merged' : 'running' }),
  );
  return backlogView({ name, milestones: [milestone({ status: 'active', title: 'Checkout' })], tasks });
}

/** A task of the board: it sits at `position` in milestone `milestone`, and has no run unless `runKey` is given. */
function boardTask(slug: string, position: number, overrides: Partial<Task> = {}): Task {
  return task({
    key: `run-${slug}`,
    slug,
    title: `Task ${slug}`,
    covers: [],
    milestone: 1,
    status: 'waiting',
    position,
    ...overrides,
  });
}

const RUNNING = { state: 'working' as const, stateReason: null, outcome: null };
const ASKING = {
  state: 'waiting' as const,
  stateReason: { code: 'NEEDS_ANSWERS', message: 'Open questions' },
  outcome: null,
};

/**
 * A backlog as the board shows it: M1 is active with five tasks (f121 waits for f95, f122 has split into two subtasks,
 * f123's run waits for a person), M2 is queued, M3 proposed and M4 accepted, each with one task, and f133 has no
 * milestone. M1 has 9 requirements, 7 of them closed, and a cost whose parts differ.
 */
export function boardBacklog(): BacklogView {
  const requirements = Array.from({ length: 9 }, (_, index) =>
    requirement({
      ref: `M1.R${index + 1}`,
      milestone: 1,
      text: `Requirement ${index + 1}`,
      status: index < 7 ? 'closed' : 'open',
      closedBy: index < 7 ? [{ slug: 'f95', title: 'Task f95', key: 'run-working' }] : [],
    }),
  );
  return backlogView({
    lastDecisionId: boardDecisions().at(-1)?.id ?? null,
    milestones: [
      milestone({
        number: 1,
        title: 'Board',
        goal: 'The backlog reads like a board',
        etaMs: 5_400_000,
        cost: { usd: 1240, tasksUsd: 1030, plannerUsd: 210 },
      }),
      milestone({ number: 2, title: 'Queue', status: 'queued', queuedAfter: 1 }),
      milestone({ number: 3, title: 'Ideas', status: 'proposed' }),
      milestone({ number: 4, title: 'Setup', status: 'accepted' }),
    ],
    requirements,
    tasks: [
      boardTask('f95', 0, {
        status: 'running',
        runKey: 'run-f95',
        run: RUNNING,
        step: 'implement',
        usd: 12.5,
        elapsedMs: 600_000,
        etaMs: 300_000,
        mergeRequests: ['https://code.example/shop/-/merge_requests/7'],
      }),
      boardTask('f121', 1, { depends: ['f95'], covers: ['M1.R8', 'M1.R9'] }),
      boardTask('f122', 2, {
        status: 'running',
        runKey: 'run-f122',
        run: RUNNING,
        step: 'implement',
        usd: 3,
        elapsedMs: 240_000,
        subtaskCounts: { merged: 0, running: 2, waiting: 0, total: 2 },
      }),
      boardTask('f123', 3, { status: 'running', runKey: 'run-f123', run: ASKING }),
      boardTask('f124', 4),
      ...mergedBoardTasks(),
      boardTask('f130', 0, { milestone: 2 }),
      boardTask('f131', 0, { milestone: 3 }),
      boardTask('f132', 0, {
        milestone: 4,
        status: 'merged',
        runKey: 'run-f132',
        mergedAt: '2026-01-05T10:00:00.000Z',
      }),
      boardTask('f133', 0, { milestone: null }),
    ],
  });
}

/** The slug of the merged epic of milestone 1: its subtasks are all merged. */
export const MERGED_EPIC_SLUG = 'f140';

/** Seven merged tasks of milestone 1, the newest first by their slug number: the epic f140 and six plain tasks. */
function mergedBoardTasks(): Task[] {
  return Array.from({ length: 7 }, (_, index) => {
    const slug = index === 0 ? MERGED_EPIC_SLUG : `f14${index}`;
    return boardTask(slug, index + 10, {
      status: 'merged',
      runKey: `run-${slug}`,
      usd: 4 + index,
      elapsedMs: 3_600_000 + index * 600_000,
      mergedAt: `2026-01-0${7 - index}T10:00:00.000Z`,
      subtaskCounts: index === 0 ? { merged: 3, running: 0, waiting: 0, total: 3 } : null,
    });
  });
}

/** The three merged subtask lines of the merged epic, as its row reads them when it opens. */
export function mergedSubtaskLines(): BacklogSubtaskView[] {
  return ['Write the model', 'Write the route', 'Write the page'].map((title, index) => ({
    title,
    state: 'done',
    status: 'merged',
    step: null,
    runKey: `run-${MERGED_EPIC_SLUG}-${index + 1}`,
    usd: 2,
    elapsedMs: 180_000,
  }));
}

/** The two subtask lines of the board's task f122, as its row reads them when it opens. */
export function boardSubtaskLines(): BacklogSubtaskView[] {
  const line = (title: string, runKey: string): BacklogSubtaskView => ({
    title,
    state: 'working',
    status: 'running',
    step: 'implement',
    runKey,
    usd: 1.5,
    elapsedMs: 120_000,
  });
  return [line('Write the header', 'run-f122-a'), line('Write the rows', 'run-f122-b')];
}

/** The description of a task of the board as it reads when the task opens: f124's is long enough to fold. */
export function boardTaskDetail(slug: string): BacklogTaskDetail {
  const description =
    slug === 'f124' ? Array.from({ length: 14 }, (_, index) => `- Line ${index + 1}`).join('\n') : 'Add the card form.';
  const row = boardBacklog().tasks.find((item) => item.slug === slug);
  return taskDetail({ slug, description, files: [], ...(row ? { task: row } : {}) });
}

/** The decisions of the board's backlog, as its folded section reads them when it opens. */
export function boardDecisions(): BacklogDecisionView[] {
  return [{ id: 1, text: 'Keep the field optional.', who: 'ada', at: '2026-01-01T10:00:00.000Z' }];
}

/** The names of the backlogs the list shows besides the board's: enough items for the list to scroll. */
export const LISTED_BACKLOG_NAMES = Array.from(
  { length: 15 },
  (_, index) => `backlog-${String(index + 2).padStart(2, '0')}`,
);

/**
 * The board's backlog under another name, owned by the fixture's signed-in user so its planner chat has a message box,
 * with no milestone that proposes itself, so the Overview has no card for it.
 */
export function listedBacklog(name: string): BacklogView {
  const board = boardBacklog();
  return {
    ...board,
    name,
    owner: 'fixture',
    milestones: board.milestones.map((item) => (item.status === 'proposed' ? { ...item, status: 'accepted' } : item)),
  };
}

/**
 * A backlog the signed-in person owns, for a test that deletes a milestone: M1 is active with one task, M2 is proposed
 * with two tasks and four requirements. The milestones in `gone` and what belongs to them are left out, as a read after
 * their delete shows it.
 */
export function dropMilestoneBacklog(name: string, gone: readonly number[] = []): BacklogView {
  const kept = (number: number | null): boolean => number === null || !gone.includes(number);
  const tasks = [
    boardTask('steady', 0, { milestone: 1 }),
    boardTask('drop-one', 0, { milestone: 2 }),
    boardTask('drop-two', 1, { milestone: 2 }),
  ].filter((item) => kept(item.milestone));
  return backlogView({
    name,
    owner: 'fixture',
    milestones: [
      milestone({ number: 1, title: 'Steady', status: 'active' }),
      milestone({ number: 2, title: 'Dropped', status: 'proposed' }),
    ].filter((item) => kept(item.number)),
    requirements: Array.from({ length: 4 }, (_, index) =>
      requirement({ ref: `M2.R${index + 1}`, milestone: 2, text: `Dropped requirement ${index + 1}` }),
    ).filter((item) => kept(item.milestone)),
    tasks,
    shown: 'all',
  });
}

/** What the delete of milestone `number` of the backlog changed on the page: its tasks go, and the order is without it. */
export function droppedMilestonePart(name: string, number: number): BacklogItemsPart {
  const before = dropMilestoneBacklog(name);
  const after = dropMilestoneBacklog(name, [number]);
  const slugs = after.tasks.map((item) => item.slug);
  return itemsPart({
    tasks: {
      changed: [],
      removed: before.tasks.map((item) => item.slug).filter((slug) => !slugs.includes(slug)),
      order: slugs,
    },
    milestones: { changed: [], removed: [], order: after.milestones.map((item) => String(item.number)) },
    requirements: after.requirements,
  });
}

/** The changes of a keyed list whose items are these rows: they changed, and the list holds them in this order. */
export function rowChanges<T>(
  changed: T[],
  keyOf: (row: NoInfer<T>) => string,
  options: { removed?: string[]; order?: string[] } = {},
): ListChanges<T> {
  return { changed, removed: options.removed ?? [], order: options.order ?? changed.map(keyOf) };
}

/** The items part of a `backlog` event: nothing changed until a test names what did. */
export function itemsPart(overrides: Partial<BacklogItemsPart> = {}): BacklogItemsPart {
  return {
    tasks: { changed: [], removed: [], order: [] },
    milestones: { changed: [], removed: [], order: [] },
    subtasks: {},
    decisions: [],
    lastDecisionId: null,
    events: [],
    descriptions: [],
    briefs: {},
    ...overrides,
  };
}
