import { Injectable } from '@nestjs/common';
import type {
  BacklogEventKind,
  MergeMode,
  MilestoneStatus,
  RequirementStatus,
} from '../../../../contract/backlog/backlog';
import type { MessageAuthor } from '../../../../contract/backlog/chat';
import type { AttachmentRef } from '../../../../contract/documents/attachments';
import type { ColorScheme } from '../../../../contract/documents/run-files';
import { SwarmloopError } from '../../../../core/errors/swarmloop-error';
import { type Subtask, SUBTASKS_KIND, parseSubtasks } from '../../../../contract/steps/subtask';
import { AppConfig } from '../../../../config/env/env';
import { BacklogChatRepository } from '../../../../history/backlog/chat.repository';
import { BacklogRepository, type BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import type {
  BacklogEventRecord,
  BacklogMessageRecord,
  DecisionRecord,
  MilestoneRecord,
  RequirementRecord,
} from '../../../../history/backlog/writers';
import { DocumentRepository } from '../../../../history/documents/document.repository';
import { RunRepository } from '../../../../history/runs/run.repository';
import { backlogTasks } from '../../scheduling/task-readiness';
import { taskRunState } from '../../../../steps/shared/subtasks/task-run-state';
import { ownApprovedLooks } from '../../../../steps/shared/screens/approved-looks';
import type { TaskRunState } from '../../../../contract/steps/subtask';
import { EventFacts } from '../facts/event-facts';
import { RunReasons } from '../facts/run-reason';

/** How many of the newest messages a turn reads. */
const TURN_MESSAGES = 20;

/** The name prefix of a drawn picture once its run's plan approved it (see `drawnLookName`). */
const DRAWN_PREFIX = 'drawn-';

/** A decision line that holds, as the brief shows it: who said it and until when it holds. */
export interface DecisionState {
  id: number;
  text: string;
  /** 'the planner' for a line the planner said, else the name the line was recorded with. */
  who: string;
  /** The milestone whose acceptance ends the line; null when it holds until it is replaced. */
  milestone: number | null;
}

/** A decision line that ended, with the reason it ended for. */
export interface EndedDecision {
  id: number;
  endReason: string | null;
}

interface RequirementState {
  ref: string;
  text: string;
  status: RequirementStatus;
}

interface SubtaskState {
  id: string;
  title: string;
  status: Subtask['status'];
  depends: string[];
  files: string[];
}

export interface TaskState {
  slug: string;
  title: string;
  description: string;
  status: Subtask['status'];
  /** The revision a change of the task names; a change of a task that moved since is refused. */
  revision: number;
  /** What the task waits for, in the scheduler's words. */
  wait: string;
  runKey: string | null;
  repositories: string[];
  covers: string[];
  depends: string[];
  files: string[];
  /** The files on the task, by the id a change names them with. */
  attachments: AttachmentRef[];
  /** The pictures the task's run drew and got approved, by the id a change names them with; empty for a task with no run. */
  pictures: TaskPictures;
  fixesMain: string | null;
  tunesChecks: string | null;
  /** Why the task's run failed or is blocked, or null when it is neither or gives no reason. */
  reason: string | null;
  /** The tasks of a run that split, read from the run's stored task list. */
  subtasks: SubtaskState[];
}

type TaskPictures = { id: string; page: string; state?: string; scheme: ColorScheme }[];

/** A message of the chat; the files a person sent with it are named by id, so the planner can put them on a task. */
interface ChatMessage {
  /** The id a relay of the person's words names. */
  id: number;
  author: MessageAuthor;
  text: string;
  at: string;
  attachments: AttachmentRef[];
}

interface MilestoneState {
  number: number;
  title: string;
  goal: string;
  status: MilestoneStatus;
  requirements: RequirementState[];
  tasks: TaskState[];
}

interface TurnEvent {
  kind: BacklogEventKind;
  at: string;
  facts: Record<string, string>;
}

/** A repository of the backlog as the turn reads it: its address with no credential, or null, and the commit of its main branch. */
export interface RepositoryState {
  name: string;
  address: string | null;
  commit: string;
}

/** Everything a planner turn knows, read from the database at the start of the turn; its repositories come from the turn's worktrees. */
export interface TurnState {
  backlog: {
    id: number;
    name: string;
    repositories: RepositoryState[];
    readOnly: string[];
    mergeMode: MergeMode;
    paused: boolean;
  };
  active: MilestoneState | null;
  planned: MilestoneState[];
  /** The tasks that belong to no milestone. */
  items: TaskState[];
  /** The decisions that hold, oldest first. */
  decisions: DecisionState[];
  /** The old lines still open: how many, and the newest id of them (null when none). They are named in the brief, not shown. */
  oldDecisions: { count: number; last: number | null };
  messages: ChatMessage[];
  /** How many messages come before the ones shown. */
  olderMessages: number;
  /** The messages this turn holds, oldest first. */
  messagesOfTurn: ChatMessage[];
  /** The state the chat saw at its last turn, as stored, or null. */
  lastSeen: string | null;
  events: TurnEvent[];
}

function decisionState({ id, text, who, saidBy, milestone }: DecisionRecord): DecisionState {
  return {
    id: id as number,
    text,
    who: saidBy === 'planner' ? 'the planner' : who,
    milestone: milestone ?? null,
  };
}

function messageState({ id, author, text, createdAt, attachments }: BacklogMessageRecord): ChatMessage {
  return { id: id as number, author, text, at: createdAt, attachments };
}

/** Rebuilds the planner's state for one turn from the database: never from the whole chat, never from a run's chat. */
@Injectable()
export class BacklogTurnState {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly chat: BacklogChatRepository,
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly facts: EventFacts,
    private readonly reasons: RunReasons,
    private readonly config: AppConfig,
  ) {}

  /** `repositories` come from the turn's workspace: each address is the origin the database stores for it, and each commit is the one its worktree holds. */
  async read(backlogName: string, turnKey: string, repositories: RepositoryState[]): Promise<TurnState> {
    const backlog = await this.backlogs.findBacklog(backlogName);
    if (backlog === null) throw new SwarmloopError(`no backlog ${backlogName}`);
    const id = backlog.id as number;
    const [milestones, requirements, records, decisions, oldDecisions] = await Promise.all([
      this.backlogs.milestones(id),
      this.backlogs.requirements(id),
      this.backlogs.tasks(id),
      this.backlogs.decisions(id),
      this.backlogs.oldDecisionCount(id),
    ]);
    const tasks = await this.taskStates(milestones, records);
    const recent = await this.chat.lastMessages(id, TURN_MESSAGES);
    const held = await this.chat.itemsOfTurn(turnKey);
    const milestoneState = (milestone: MilestoneRecord): MilestoneState => ({
      number: milestone.number,
      title: milestone.title,
      goal: milestone.goal,
      status: milestone.status,
      requirements: requirements
        .filter((requirement: RequirementRecord) => requirement.milestoneId === milestone.id)
        .map(({ ref, text, status }) => ({ ref, text, status })),
      tasks: tasks.filter((task) => task.milestoneId === milestone.id).map((task) => task.state),
    });
    return {
      backlog: {
        id,
        name: backlog.name,
        repositories,
        readOnly: backlog.readOnly,
        mergeMode: backlog.mergeMode,
        paused: backlog.paused,
      },
      active: milestones.filter((milestone) => milestone.status === 'active').map(milestoneState)[0] ?? null,
      planned: milestones
        .filter((milestone) => milestone.status === 'proposed' || milestone.status === 'queued')
        .map(milestoneState),
      items: tasks.filter((task) => task.milestoneId === null).map((task) => task.state),
      decisions: decisions.map(decisionState),
      oldDecisions,
      messages: recent.messages.map(messageState),
      olderMessages: recent.older,
      messagesOfTurn: held.messages.map(messageState),
      lastSeen: await this.chat.lastSeenState(id),
      events: await this.factsOf(backlog.owner, held.events, turnKey),
    };
  }

  /** The lines with these ids that ended, with the reason each ended for, oldest first; the caller reads none for an empty list. */
  async endedDecisions(backlogId: number, ids: number[]): Promise<EndedDecision[]> {
    const lines = await this.backlogs.decisionsByIds(backlogId, ids);
    return lines.map(({ id, endReason }) => ({ id: id as number, endReason: endReason ?? null }));
  }

  /** The given events of the turn with their facts, read the way the brief reads its events: a run's whole texts land in the turn's folder. */
  async eventsOf(backlogName: string, turnKey: string, events: BacklogEventRecord[]): Promise<TurnEvent[]> {
    const backlog = await this.backlogs.findBacklog(backlogName);
    if (backlog === null) throw new SwarmloopError(`no backlog ${backlogName}`);
    return this.factsOf(backlog.owner, events, turnKey);
  }

  private async factsOf(owner: string, records: BacklogEventRecord[], turnKey: string): Promise<TurnEvent[]> {
    const events: TurnEvent[] = [];
    for (const event of records) {
      events.push({ kind: event.kind, at: event.createdAt, facts: await this.facts.of(owner, event, turnKey) });
    }
    return events;
  }

  /** Every task with its shown status, the way the scheduler reads it, and its subtasks when its run split. */
  private async taskStates(milestones: MilestoneRecord[], records: BacklogTaskRecord[]) {
    const active = new Set(milestones.filter((milestone) => milestone.status === 'active').map((m) => m.id as number));
    const runFacts = new Map<string, TaskRunState>();
    const reasons = new Map<string, string | null>();
    const pictures = new Map<string, TaskPictures>();
    for (const record of records) {
      const run = record.runKey === null ? null : await this.runs.findRun(record.runKey);
      if (!run) continue;
      runFacts.set(run.key, taskRunState(run));
      reasons.set(run.key, await this.reasons.of(run));
      pictures.set(run.key, await this.picturesOf(run));
    }
    const shown = new Map(backlogTasks(records, active, runFacts).map((task) => [task.id, task.status]));
    const states = [];
    for (const record of records) {
      const state: TaskState = {
        slug: record.slug,
        title: record.title,
        description: record.description,
        status: shown.get(record.slug) ?? record.status,
        revision: record.revision ?? 0,
        wait: record.note,
        runKey: record.runKey,
        repositories: record.repositories,
        covers: record.covers,
        depends: record.depends,
        files: record.files,
        attachments: record.attachments,
        pictures: (record.runKey === null ? undefined : pictures.get(record.runKey)) ?? [],
        fixesMain: record.fixesMain,
        tunesChecks: record.tunesChecks,
        reason: (record.runKey && reasons.get(record.runKey)) || null,
        subtasks: await this.subtasksOf(record.runKey),
      };
      states.push({ milestoneId: record.milestoneId, state });
    }
    return states;
  }

  /** The drawn pictures in the run's own attachments that its plan approved as looks, each named by the id a change attaches it with. */
  private async picturesOf(run: { key: string }): Promise<TaskPictures> {
    const looks = await ownApprovedLooks(run, { config: this.config, documents: this.documents });
    return looks
      .filter((look) => look.name.startsWith(DRAWN_PREFIX))
      .map((look) => ({
        id: `${run.key}:${look.name}`,
        page: look.page,
        ...(look.state !== undefined ? { state: look.state } : {}),
        scheme: look.scheme,
      }));
  }

  private async subtasksOf(runKey: string | null): Promise<SubtaskState[]> {
    if (runKey === null) return [];
    const stored = parseSubtasks(await this.documents.latestBody(runKey, SUBTASKS_KIND));
    return stored.map(({ id, title, status, depends, files }) => ({ id, title, status, depends, files }));
  }
}
