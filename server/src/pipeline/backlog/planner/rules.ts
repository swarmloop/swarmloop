import { Injectable } from '@nestjs/common';
import type { AddTaskBody } from '../../../contract/commands/backlog-actions';
import { isSubtask, settled } from '../../../contract/steps/subtask';
import { isRunAction } from '../../../agent-result/definitions/backlog-turn';
import type { BacklogTurnAction, OfferRun, RunAction } from '../../../agent-result/definitions/backlog-turn';
import type { BacklogRecord, BacklogTaskRecord, BacklogWriters } from '../../../history/backlog/writers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { QuestionHolds } from '../../../steps/shared/questions/question-holds';
import { givesDependsOnly, milestoneDeleteRefusal } from '../scheduling/task-rules';
import { isTaskRunOrBelow, taskRunKeys } from '../task-runs';
import { REPEAT_LIMIT, repeatedEnd, sameWayEnds } from '../../planner/stops/repeat-ends';

/** The newest events the rules read, among them the recorded run-needs-person ends that repeatRefusal counts. */
const EVENT_WINDOW = 1000;

/** What only the owner does: the planner is refused, and the reason says whose it is. */
const OWNER_ONLY: Record<string, string> = {
  runMilestone: 'only the owner runs a milestone: the person presses its Run button under the proposal',
  runBacklog: 'only the owner runs the backlog: the person presses Run backlog under the proposal',
  runTask: 'only the owner runs a task',
  runTaskNow: 'only the owner runs a task now',
  addRepository: 'only the owner adds a repository to the backlog: ask the person in the chat to add it',
  mergeTask: 'only the owner gives the OK to merge a task',
};

/** An action as the rules see it: one the result may carry, or one that only the owner takes. */
export type JudgedAction = BacklogTurnAction | { action: keyof typeof OWNER_ONLY };

/** What the rules decide for an action: it goes on (the server may adjust it) or it is refused, with the reason in plain words. */
type Judgement = { action: BacklogTurnAction } | { refusal: string };

const refuse = (refusal: string): Judgement => ({ refusal });

/** The server's rules for the planner, read from the database; the model does not keep them. */
@Injectable()
export class PlannerRules {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly holds: QuestionHolds,
    private readonly chat: BacklogChatRepository,
  ) {}

  async judge(reads: BacklogWriters, backlog: BacklogRecord, action: JudgedAction, turn: string): Promise<Judgement> {
    if (action.action in OWNER_ONLY) return refuse(OWNER_ONLY[action.action]);
    const given = action as BacklogTurnAction;
    const tasks = await reads.tasks(backlog.id as number);
    return isRunAction(given)
      ? this.runAction(backlog, tasks, given, turn)
      : this.backlogAction(reads, backlog, tasks, given, turn);
  }

  /** A command to a run: the run is a task's run or lies below one, and a resume or replay is not a third end the same way; a rebase is always allowed. */
  private async runAction(
    backlog: BacklogRecord,
    tasks: BacklogTaskRecord[],
    action: RunAction,
    turn: string,
  ): Promise<Judgement> {
    const own = await this.ownRun(tasks, action.run);
    if (own !== null) return refuse(own);
    const unrelayed = await this.relayRefusal(action, turn);
    if (unrelayed !== null) return refuse(unrelayed);
    const unapproved = await this.approvalRefusal(action);
    if (unapproved !== null) return refuse(unapproved);
    if (action.action !== 'resume' && action.action !== 'replay') return { action };
    return this.verdict(action, await this.repeatRefusal(backlog, action.run));
  }

  /** A relay of the person's words names the person's message of this turn that holds them; the planner's own decision names none. */
  private async relayRefusal(action: RunAction, turn: string): Promise<string | null> {
    if (action.action !== 'answerRun' || action.source !== 'person') return null;
    if (await this.namesOfTurn(action.personMessage, turn)) return null;
    return `${action.run}: an answer as the person's names the person's message of this turn that holds the words (personMessage, the #id of the message); answer as the planner's own decision with source planner when the person did not say it`;
  }

  /** A decision the person said names the person's message of this turn that holds the words; one the planner wrote names none. */
  private async recordRefusal(action: { personMessage?: number }, turn: string): Promise<string | null> {
    if (action.personMessage === undefined) return null;
    if (await this.namesOfTurn(action.personMessage, turn)) return null;
    return "a decision as the person's names the person's message of this turn that holds the words (personMessage, the #id of the message); leave personMessage out when the decision is your own";
  }

  /** Whether `personMessage` is the id of a person's message of this turn; none named is not. */
  private async namesOfTurn(personMessage: number | undefined, turn: string): Promise<boolean> {
    if (personMessage === undefined) return false;
    const { messages } = await this.chat.itemsOfTurn(turn);
    return messages.some((message) => message.id === personMessage);
  }

  /**
   * A question of a picture has its approver. The planner approves a `planner` question itself, so it never passes it
   * on; a `person` question is not answered by the planner until the person's words come back after it was passed on.
   * A part is held by its epic's planner, so the planner's own answer to a part is refused; a relay of the person's words is not.
   */
  private async approvalRefusal(action: RunAction): Promise<string | null> {
    if (action.action !== 'passQuestion' && action.action !== 'answerRun') return null;
    const run = await this.runs.findRun(action.run);
    if (run && isSubtask(run) && action.action === 'answerRun' && action.source === 'planner') {
      return `${action.run} is a part of an epic and its epic's planner holds it: do not answer it yourself. Answer the epic's own question when it is asked of you, or write to the epic's planner with planChat.`;
    }
    const held = run ? await this.holds.held(run) : [];
    if (action.action === 'passQuestion') {
      const named = held.filter((item) => action.question === undefined || item.id === action.question);
      return named.some((item) => item.parts?.approval === 'planner')
        ? `${action.run} asks you to approve a picture: approve it against the design rules and the existing screens, and answer it with answerRun`
        : null;
    }
    const ids = action.answers.map((answer) => answer.id);
    const answered = held.filter((item) => ids.includes(undefined) || ids.includes(item.id));
    return answered.some((item) => item.parts?.approval === 'person')
      ? `${action.run} asks the person to approve a picture: pass it on with passQuestion, and answer it with the person's own words from the chat`
      : null;
  }

  private async backlogAction(
    reads: BacklogWriters,
    backlog: BacklogRecord,
    tasks: BacklogTaskRecord[],
    action: Exclude<BacklogTurnAction, RunAction>,
    turn: string,
  ): Promise<Judgement> {
    switch (action.action) {
      case 'addTasks':
        return this.added(reads, backlog, tasks, action);
      case 'changeTask':
        return this.changed(backlog, tasks, action);
      case 'deleteTask':
      case 'moveItem':
      case 'dropItem':
        return this.verdict(action, this.startedRefusal(tasks, action.task));
      case 'deleteMilestone':
        return this.verdict(action, await this.deleteRefusal(reads, backlog, tasks, action.milestone));
      case 'offerRun':
        return this.verdict(action, await this.offerRefusal(reads, backlog, tasks, action));
      case 'setRepositoryAccess':
        return this.verdict(action, this.scopeRefusal(backlog, [action.repository]));
      case 'recordDecision':
        return this.verdict(action, await this.recordRefusal(action, turn));
      case 'proposeMilestone':
      case 'acceptMilestone':
      case 'endDecision':
      case 'addItem':
      case 'skipBacklogTask':
      case 'pause':
      case 'unpause':
        return { action };
    }
  }

  /** A milestone goes only when it is proposed or queued, none of its tasks has started and no task outside it depends on one of them. */
  private async deleteRefusal(
    reads: BacklogWriters,
    backlog: BacklogRecord,
    tasks: BacklogTaskRecord[],
    number: number,
  ): Promise<string | null> {
    const found = (await reads.milestones(backlog.id as number)).find((milestone) => milestone.number === number);
    return found === undefined ? `no milestone M${number}` : milestoneDeleteRefusal(found, tasks);
  }

  /** An offer names one start that only the owner takes and that the owner could take now: a proposed milestone, or an idle task, whatever its milestone. */
  private async offerRefusal(
    reads: BacklogWriters,
    backlog: BacklogRecord,
    tasks: BacklogTaskRecord[],
    offer: OfferRun,
  ): Promise<string | null> {
    if ((offer.milestone === undefined) === (offer.task === undefined)) {
      return 'an offer names a milestone or a task, one of the two';
    }
    const milestones = await reads.milestones(backlog.id as number);
    if (offer.milestone !== undefined) {
      const found = milestones.find((milestone) => milestone.number === offer.milestone);
      return found?.status === 'proposed' ? null : `M${offer.milestone} is not a proposed milestone`;
    }
    const task = tasks.find((other) => other.slug === offer.task);
    if (task === undefined) return `${offer.task} is not a task of this backlog`;
    if (task.runKey) return `${offer.task} has started`;
    if (settled(task)) return `${offer.task} is ${task.status}`;
    return null;
  }

  private verdict(action: BacklogTurnAction, refusal: string | null): Judgement {
    return refusal === null ? { action } : refuse(refusal);
  }

  private async added(
    reads: BacklogWriters,
    backlog: BacklogRecord,
    tasks: BacklogTaskRecord[],
    action: Extract<BacklogTurnAction, { action: 'addTasks' }>,
  ): Promise<Judgement> {
    const active = (await reads.milestones(backlog.id as number)).find((milestone) => milestone.status === 'active');
    const planned: AddTaskBody[] = [];
    for (const task of action.tasks) {
      const refusal =
        this.scopeRefusal(backlog, task.repositories ?? []) ??
        this.fixRefusal(tasks, planned, task) ??
        this.tuneRefusal(tasks, planned, task);
      if (refusal) return refuse(refusal);
      const cause = this.fixCause(task);
      const fixesWithoutMilestone = cause !== null && task.milestone === undefined;
      if (fixesWithoutMilestone && active === undefined) {
        return refuse(`${task.id} fixes ${cause}, but no milestone is active to put it in: ask the person in the chat`);
      }
      planned.push(fixesWithoutMilestone ? { ...task, milestone: active?.number } : task);
    }
    return { action: { ...action, tasks: planned } };
  }

  /** What a fix task fixes or tunes, in the words of its refusal: a red main when it carries that mark, else the checks and CI of its repository; null for a task that does neither. */
  private fixCause(task: AddTaskBody): string | null {
    if (task.fixesMain) return 'a red main';
    return task.tunesChecks ? `the checks and CI of ${task.tunesChecks}` : null;
  }

  private changed(
    backlog: BacklogRecord,
    tasks: BacklogTaskRecord[],
    action: Extract<BacklogTurnAction, { action: 'changeTask' }>,
  ): Judgement {
    const refusal = givesDependsOnly(action) ? null : this.startedRefusal(tasks, action.task);
    return this.verdict(action, refusal ?? this.scopeRefusal(backlog, action.repositories ?? []));
  }

  /** A task that names a repository outside the backlog is refused, and the planner asks the person to add it. */
  private scopeRefusal(backlog: BacklogRecord, repositories: string[]): string | null {
    const outside = repositories.find((repository) => !backlog.repositories.includes(repository));
    return outside === undefined
      ? null
      : `${outside} is not a repository of this backlog: ask the person in the chat to add it to the backlog`;
  }

  /**
   * A task that has started takes no delete, move or drop from the planner (its Skip is the person's Skip), and no change
   * but a changeTask that gives `depends` alone, to add or take off a dependency: its own planner takes the message, or a new task goes in.
   */
  private startedRefusal(tasks: BacklogTaskRecord[], slug: string): string | null {
    const task = tasks.find((other) => other.slug === slug);
    return task?.runKey
      ? `${slug} has started: skipBacklogTask skips it, stop stops its run, changeTask with depends alone adds or removes a dependency of it, and planChat to its run or a new task changes it`
      : null;
  }

  /** A run the planner talks to is one of the runs of this backlog's tasks, or lies below one. */
  private async ownRun(tasks: BacklogTaskRecord[], run: string): Promise<string | null> {
    return (await isTaskRunOrBelow(this.runs, run, taskRunKeys(tasks))) ? null : `${run} is not a run of this backlog`;
  }

  /** A run that ended the same way a third time on the same tree is not resumed or replayed again. */
  private async repeatRefusal(backlog: BacklogRecord, run: string): Promise<string | null> {
    const events = await this.backlogs.events(backlog.id as number, EVENT_WINDOW);
    const ends = events.filter(
      (event) =>
        event.kind === 'run-needs-person' &&
        event.facts.endRun !== undefined &&
        (event.facts.endRun === run || event.facts.runKey === run),
    );
    const latest = ends[0]?.facts;
    if (latest === undefined) return null;
    const same = sameWayEnds(
      ends.map((event) => event.facts),
      latest,
    );
    if (same.length < REPEAT_LIMIT) return null;
    return `${repeatedEnd(run, latest)}: stop it, leave its error as it is and report it in the chat`;
  }

  /** One open task fixes the red main of a repository; a second is refused while it is open. */
  private fixRefusal(tasks: BacklogTaskRecord[], planned: AddTaskBody[], task: AddTaskBody): string | null {
    const repository = task.fixesMain;
    if (!repository) return null;
    const open =
      tasks.filter((other) => other.fixesMain === repository && !settled(other)).length +
      planned.filter((p) => p.fixesMain === repository).length;
    return open > 0 ? `a task already fixes the red main of ${repository}: ${task.id} waits for it` : null;
  }

  /** One open task tunes the checks of a repository; a second is refused while it is open or planned in the same answer. */
  private tuneRefusal(tasks: BacklogTaskRecord[], planned: AddTaskBody[], task: AddTaskBody): string | null {
    const repository = task.tunesChecks;
    if (!repository) return null;
    const holder =
      tasks.find((other) => other.tunesChecks === repository && !settled(other))?.slug ??
      planned.find((p) => p.tunesChecks === repository)?.id;
    return holder === undefined
      ? null
      : `a task already tunes the checks of ${repository}: ${task.id} waits for ${holder}`;
  }
}
