import type { PlanChatLog } from '../../contract/backlog/plan-chat';
import { createHash } from 'node:crypto';
import type { FlowItem } from '../../contract/api';
import { settled } from '../../contract/steps/subtask';
import type { RunState, StateReason } from '../../contract/states/run-state';
import { waitsOnMerge } from '../../contract/states/waits';
import { etaPhase } from '../../contract/views/eta';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type {
  BacklogRecord,
  BacklogTaskRecord,
  Facts,
  MilestoneRecord,
  RequirementRecord,
} from '../../history/backlog/writers';
import { MERGE_REQUEST } from '../../history/documents/merge-request-blocks';
import { storedState } from '../../history/run-state';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { RepositoryHost } from '../../steps/shared/git-work/repository-host';
import type { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { stopEventOf } from '../planner/stops/stop-facts';
import { readMains } from './main/readings';
import { mayStart, type MainReading } from './scheduling/task-readiness';
import { isStarted } from './scheduling/task-rules';
import type { PassRun, PassRuns } from './scheduling/tick/pass-runs';
import type { PassState } from './scheduling/tick/pass-state';

/** An event the look at a backlog may record, by the key it is written under. */
interface PendingEvent {
  key: string;
  facts: Facts;
}

/** Whether a run waits for someone to act on it: a person, or the planner that holds it (a failed run included). */
function waitsForSomeone(state: RunState, reason: StateReason | null | undefined): boolean {
  const phase = etaPhase(state, reason);
  return phase === 'person' || phase === 'held';
}

/**
 * What a started task's run asks the planner for: a run that waits for someone is told once per wait, and a run that
 * waits on its merge with no merge request is told once. Null for a run that asks nothing.
 */
export function runEvent(
  run: PassRun,
  hasRequest: boolean,
): { kind: 'needs-person' | 'no-request'; key: string } | null {
  const { state, reason } = storedState(run);
  if (waitsForSomeone(state, reason)) {
    return { kind: 'needs-person', key: `needs-person:${run.key}:${stopEventOf(run)}` };
  }
  if (waitsOnMerge(state, reason) && !hasRequest) return { kind: 'no-request', key: `no-request:${run.key}` };
  return null;
}

/** The key an asks-planner event is written under: the run, its visit and the question, each once. */
export function askedKey(runKey: string, visit: number | undefined, questionId: string): string {
  const hash = createHash('sha1').update(questionId).digest('hex').slice(0, 10);
  return `asks-planner:${runKey}:${visit ?? 'none'}:${hash}`;
}

/**
 * A person's message to the planner of a run and the planner's reply are one event, once per reply, so every level
 * above learns what was said below. What was said to a subtask's planner and its reply is one event for the parent run.
 */
export function chatEvents(slug: string, runKey: string, log: PlanChatLog): PendingEvent[] {
  const events: PendingEvent[] = [];
  let said: string[] = [];
  for (const entry of log.entries) {
    const key = `run-chat:${runKey}:${entry.key}`;
    if (entry.kind === 'info') {
      events.push({ key, facts: { slug, runKey, message: entry.text, reply: entry.reply ?? '' } });
      continue;
    }
    if (entry.kind !== undefined) continue;
    if (entry.role === 'person') {
      said.push(entry.text);
      continue;
    }
    events.push({ key, facts: { slug, runKey, message: said.join('\n\n'), reply: entry.text } });
    said = [];
  }
  return events;
}

/** The key of the newest main event of a repository of a backlog, in the map `latestMainEvents` fills. */
function latestKey(backlogId: number, repository: string): string {
  return `${backlogId}\n${repository}`;
}

/**
 * The repositories of a backlog whose main one look reads, none while it is paused: those of its unsettled tasks, those of
 * the merged tasks of its active milestone (so a red main after the last merge is told), and those whose newest main event is a red one.
 */
function mainRepositories(
  backlog: BacklogRecord,
  records: BacklogTaskRecord[],
  active: ReadonlySet<number>,
  latest: ReadonlyMap<string, 'main-red' | 'main-green'>,
): string[] {
  if (backlog.paused) return [];
  const touched = new Set(
    records
      .filter(
        (task) =>
          !settled(task) || (task.status === 'merged' && task.milestoneId !== null && active.has(task.milestoneId)),
      )
      .flatMap((task) => task.repositories),
  );
  const id = backlog.id as number;
  return backlog.repositories.filter(
    (repository) => touched.has(repository) || latest.get(latestKey(id, repository)) === 'main-red',
  );
}

/** The key a red main is told under (once per head), and the key of the green after it, which only follows a red. */
export function mainKeys(repository: string, reading: MainReading | undefined): { red?: string; green?: string } {
  if (reading?.state === 'red') return { red: `main-red:${repository}:${reading.head ?? 'unknown'}` };
  if (reading?.state === 'green' && reading.head) return { green: `main-green:${repository}:${reading.head}` };
  return {};
}

/** The slugs of the tasks that may start, are not started and name no files, in order; the planner is asked to name them. */
export function bareTasks(open: BacklogTaskRecord[], active: ReadonlySet<number>): string[] {
  return open
    .filter((task) => !isStarted(task) && task.files.length === 0 && mayStart(task, active))
    .map((task) => task.slug)
    .sort();
}

/** The key of the event that asks the planner to name the files of the tasks listed. */
export function filesKey(bare: string[]): string {
  return `tasks-need-files:${bare.join(',')}`;
}

/** One backlog as one look at it sees it, from the pass state. */
export interface Look {
  backlog: BacklogRecord;
  records: BacklogTaskRecord[];
  /** The tasks that are not settled. */
  open: BacklogTaskRecord[];
  /** The open tasks that have a run the pass read, with that run. */
  started: { record: BacklogTaskRecord; run: PassRun }[];
  runs: PassRuns;
  milestones: MilestoneRecord[];
  /** The ids of the active milestones. */
  active: Set<number>;
  /** The repositories whose main the look reads. */
  repositories: string[];
}

function lookOf(
  state: PassState,
  backlog: BacklogRecord,
  latest: ReadonlyMap<string, 'main-red' | 'main-green'>,
): Look {
  const id = backlog.id as number;
  const records = state.tasksOf(id);
  const runs = state.runsOf(id);
  const milestones = state.milestonesOf(id);
  const open = records.filter((task) => !settled(task));
  const started = open.flatMap((record) => {
    const run = record.runKey === null ? undefined : runs.runOf(record.runKey);
    return run ? [{ record, run }] : [];
  });
  const active = new Set(milestones.filter((found) => found.status === 'active').map((found) => found.id as number));
  const repositories = mainRepositories(backlog, records, active, latest);
  return { backlog, records, open, started, runs, milestones, active, repositories };
}

/** What one look reads besides the pass state. */
interface ObserveSources {
  backlogs: BacklogRepository;
  chats: PlanChatStore;
  visits: VisitRepository;
  host: RepositoryHost;
  holds: Pick<QuestionHolds, 'heldOf'>;
}

const NO_CHAT: PlanChatLog = { entries: [], revisions: [] };

/** The runs that wait and may hold a question, among the runs of the tasks and the parts below them. */
function waitingRuns(look: Look, state: PassState): PassRun[] {
  const waiting: PassRun[] = [];
  const walk = (run: PassRun): void => {
    if (run.status === 'waiting' && state.mayHold(run)) waiting.push(run);
    look.runs.partsOf(run).forEach(walk);
  };
  look.started.forEach(({ run }) => walk(run));
  return waiting;
}

/** The event of a part that waits for a person, once per stop; a part held by a planner is told by the asks-planner events. */
export function partEvent(part: PassRun): { key: string } | null {
  const { state, reason } = storedState(part);
  return etaPhase(state, reason) === 'person' ? { key: `needs-person:${part.key}:${stopEventOf(part)}` } : null;
}

/** The needs-person keys of the parts below a run: each part that waits for a person is told once per stop. */
function partNeedsKeys(run: PassRun, look: Look): string[] {
  return look.runs.partsOf(run).flatMap((part) => [partEvent(part)?.key ?? [], ...partNeedsKeys(part, look)].flat());
}

/** The event keys one look may record, by backlog; a stored key makes the work for it unneeded. */
function candidateKeys(
  looks: Look[],
  state: PassState,
  mains: ReadonlyMap<string, MainReading>,
  chats: ReadonlyMap<string, PlanChatLog>,
  latest: ReadonlyMap<string, 'main-red' | 'main-green'>,
  asks: ReadonlyMap<number, string[]>,
): { backlogId: number; key: string }[] {
  return looks.flatMap((look) => {
    const backlogId = look.backlog.id as number;
    const keys = look.started.flatMap(({ record, run }) => {
      const asked = runEvent(run, Boolean(state.bodyOf(run.key, MERGE_REQUEST)));
      const said = chatEvents(record.slug, run.key, chats.get(run.key) ?? NO_CHAT).map(({ key }) => key);
      return asked ? [asked.key, ...said] : said;
    });
    // A part that waits for a person tells it too, since its question holds only the part.
    for (const { run } of look.started) keys.push(...partNeedsKeys(run, look));
    keys.push(...waitingRuns(look, state).flatMap((run) => asks.get(run.id) ?? []));
    for (const repository of look.repositories) {
      const { red, green } = mainKeys(repository, mains.get(repository));
      if (red) keys.push(red);
      if (green && latest.get(latestKey(backlogId, repository)) === 'main-red') keys.push(green);
    }
    const bare = bareTasks(look.open, look.active);
    if (bare.length > 0) keys.push(filesKey(bare));
    return keys.map((key) => ({ backlogId, key }));
  });
}

/**
 * What one look at every backlog reads once, for all backlogs together: the mains, the plan chats of the open task
 * runs, the requirements, the latest visits of the runs that wait, the newest main events and which of the event keys
 * the look may record are stored already.
 */
export class ObserveReads {
  private constructor(
    readonly looks: Look[],
    private readonly chats: ReadonlyMap<string, PlanChatLog>,
    private readonly requirements: ReadonlyMap<number, RequirementRecord[]>,
    private readonly visits: ReadonlyMap<number, number>,
    private readonly held: ReadonlyMap<number, FlowItem[]>,
    private readonly latest: ReadonlyMap<string, 'main-red' | 'main-green'>,
    private readonly known: ReadonlyMap<number, ReadonlySet<string>>,
  ) {}

  static async read(sources: ObserveSources, state: PassState, mains: Map<string, MainReading>): Promise<ObserveReads> {
    const latest = new Map(
      (await sources.backlogs.latestMainEvents()).map((event) => [
        latestKey(event.backlogId, event.repository),
        event.kind,
      ]),
    );
    const looks = state.backlogs().map((backlog) => lookOf(state, backlog, latest));
    for (const { backlog, repositories } of looks) {
      await readMains(sources.host, repositories, backlog.owner, mains);
    }
    const chats = await sources.chats.readMany(looks.flatMap((look) => look.started.map(({ run }) => run)));
    const requirements = await sources.backlogs.requirementsOf(looks.map(({ backlog }) => backlog.id as number));
    const waiting = looks.flatMap((look) => waitingRuns(look, state));
    const visits = await sources.visits.latestVisits(waiting.map((run) => run.id));
    const visitIds = new Map([...visits].map(([runId, visit]) => [runId, visit.id]));
    const held = await sources.holds.heldOf(waiting);
    const asks = new Map(
      waiting.map((run) => [
        run.id,
        (held.get(run.id) ?? []).map((item) => askedKey(run.key, visitIds.get(run.id), item.id)),
      ]),
    );
    const known = await sources.backlogs.knownEventKeys(candidateKeys(looks, state, mains, chats, latest, asks));
    return new ObserveReads(looks, chats, requirements, visitIds, held, latest, known);
  }

  chatOf(runKey: string): PlanChatLog {
    return this.chats.get(runKey) ?? NO_CHAT;
  }

  requirementsOf(backlogId: number): RequirementRecord[] {
    return this.requirements.get(backlogId) ?? [];
  }

  /** The id of the latest visit of a run, or undefined when it has none. */
  visitOf(runId: number): number | undefined {
    return this.visits.get(runId);
  }

  /** The open questions the backlog's planner holds on a run that waits, as the look read them. */
  heldOf(runId: number): FlowItem[] {
    return this.held.get(runId) ?? [];
  }

  /** The kind of the newest main event of a repository of a backlog, or null when there is none. */
  latestMain(backlogId: number, repository: string): 'main-red' | 'main-green' | null {
    return this.latest.get(latestKey(backlogId, repository)) ?? null;
  }

  /** Whether the event key is stored already. */
  isKnown(backlogId: number, key: string): boolean {
    return this.known.get(backlogId)?.has(key) ?? false;
  }
}
