import { Injectable, Logger } from '@nestjs/common';
import type { PlanChatEntry, PlanChatLog } from '../../../contract/backlog/plan-chat';
import { heldByPlanner } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RunEntity } from '../../../history/entities';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { planReplyFor, type PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import { resultPromptFor } from '../../../agent-result/result-prompt';
import { PlanConversation } from '../../../steps/shared/planning/plan-conversation';
import { plannerCoreSection } from '../../../steps/shared/planning/planner-core';
import { CommandService } from '../../commands/command.service';
import { sendAct, type Act } from '../act-sender';
import { replyAnswer } from '../../../steps/implement/asking/planner-changes';
import { EpicChanges } from '../epic-changes';
import { openedFor } from '../question';
import { QuestionPassOn } from '../question-pass-on';
import { stopEventOf, stopKeyOf } from './stop-facts';
import { REPEAT_LIMIT, repeatedEnd, sameWayEnds } from './repeat-ends';

/** What a planner starts a run with: its own start, at the level of the planner that asks. */
const PLANNER_START = { by: 'planner', level: 0 } as const;

/**
 * The line the person reads when the planner gave no usable action: what was tried, and why the run is passed on. The
 * run's own reason follows it, so the person still sees the facts of the wait (its commit, its link and what was tried).
 */
const NO_USABLE_ACTION =
  'The planner was asked for an action on this run and gave no usable one, so the run is passed on to you.';

/** The planner's stop entries of a read chat that wait for it, oldest first. */
export function pendingStopsOf(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry[] {
  return log.entries
    .filter((entry) => entry.role === 'planner' && entry.kind === 'stop' && entry.state === 'pending')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The planner's stop entries of its chat that wait for it, oldest first. */
export async function pendingStops(chat: PlanChatStore, key: string): Promise<PlanChatEntry[]> {
  return pendingStopsOf(await chat.read(key));
}

/** A reply that gives one action: a resume, a replay, a skip or a pass-on. */
function hasAction(reply: PlanReplyResult): boolean {
  return Boolean(reply.resume || reply.replay || reply.skip || reply.passOn);
}

/**
 * The check of a held reply: it gives one action, and a skip names the task id of the held run, so the skip sent is the
 * held run's own task. The changes of the parts that come with it are checked by `changeErrors`.
 */
function actionCheck(taskId: string | null, changeErrors: (reply: PlanReplyResult) => string[]) {
  return (value: unknown): string[] => {
    const reply = value as PlanReplyResult;
    if (reply.skip && reply.skip !== taskId) return [`skip: name the task id of this run, ${taskId ?? 'none'}`];
    if (!hasAction(reply)) return ['resume, replay, skip or passOn: give one action'];
    return changeErrors(reply);
  };
}

/** The prompt of a held turn: the stop's facts with the run's task id, the core's section on holding a stop, and the shape of the reply. */
function stopTakes(entry: PlanChatEntry, taskId: string | null, resultText: string): string {
  return [
    'A run that cannot go on is held by you. Its facts:',
    entry.text.trim(),
    `Its task id: ${taskId ?? 'none'}. A skip names it.`,
    plannerCoreSection('Hold a stop'),
    resultText,
  ].join('\n\n');
}

/** Starts a send in background work its owner waits for, so the caller does not wait for the send's end. */
export type Detach = (work: () => Promise<void>) => void;

/** Who asked for the change a held part's reply makes, in the words of the plan revision's reason. */
const sourceOf = (held: RunEntity): string => `The planner held ${held.taskId ?? held.key}`;

/**
 * The planner's turn on a stop: a run that cannot go on, held by the planner of its chat. The planner reads the stop, gives
 * one action for the held run, and the action is sent or the run is passed on to the person with the planner's line.
 */
@Injectable()
export class HeldTurn {
  private readonly logger = new Logger(HeldTurn.name);

  constructor(
    private readonly chat: PlanChatStore,
    private readonly conversation: PlanConversation,
    private readonly clock: Clock,
    private readonly runs: RunRepository,
    private readonly commands: CommandService,
    private readonly passOn: QuestionPassOn,
    private readonly changes: EpicChanges,
  ) {}

  /**
   * Asks the planner of `chatKey` for the action on the run the stop holds. Returns the reply, which is also written in the
   * chat and marks the stop taken. A stop that is not the run's current stop is taken with no visit. Without a usable action
   * the run is passed on and null is returned. A turn the door refuses leaves the stop pending, and null is returned.
   */
  async ask(chatKey: string, entry: PlanChatEntry): Promise<PlanReplyResult | null> {
    const held = entry.link ? await this.runs.findRun(entry.link) : null;
    if (!held || !this.isCurrent(held, entry)) {
      await this.chat.markTaken(chatKey, [entry.key]);
      return null;
    }
    const chatRun = await this.runs.findRun(chatKey);
    if (!chatRun) return null;
    const part = entry.link !== chatKey;
    const shape = planReplyFor({
      split: false,
      subtask: false,
      held: { part },
      ...(part ? { partActions: true } : {}),
    });
    const now = this.clock.iso();
    // A part's reply may change the epic's parts: what the one apply refuses against the epic goes back in the same visit.
    const read = part ? await this.changes.stateOf(chatRun, now) : null;
    const changeErrors = (reply: PlanReplyResult): string[] => {
      if (reply.passOn && replyAnswer(reply)) return ['passOn: give it alone, with no change of the parts'];
      return read ? this.changes.errorsOf(read, reply, now, sourceOf(held)) : [];
    };
    const visit = await this.conversation.visit(
      openedFor(chatRun, this.clock),
      (received) => stopTakes(entry, held.taskId, resultPromptFor(shape, received)),
      shape,
      actionCheck(held.taskId, changeErrors),
      [entry.text],
      undefined,
      true,
      'answer-part',
    );
    // A visit the door refused goes to the planners' chain, as a question does, so the stop stays pending for the turn pass.
    if (visit && 'refused' in visit) {
      this.logger.warn(`${chatKey}: the planner's turn on ${held.key} was refused: ${visit.refused.message}`);
      return null;
    }
    // No usable action is no answer the run can wait for: the run is passed on with what was tried.
    if (!visit) {
      this.logger.warn(`${chatKey}: the planner gave no usable action on ${held.key}`);
      await this.chat.markTaken(chatKey, [entry.key]);
      const reason = storedState(held).reason?.message ?? '';
      await this.passOn.passStop(held.key, `${NO_USABLE_ACTION} ${reason}`.trim());
      return null;
    }
    const reply = visit.value as PlanReplyResult;
    await this.chat.appendEntry(chatKey, {
      key: `reply-${entry.key}`,
      role: 'planner',
      text: reply.reply.trim(),
      at: this.clock.iso(),
      state: 'taken',
    });
    await this.chat.markTaken(chatKey, [entry.key]);
    return reply;
  }

  /** Whether the stop is the run's current one: its run is held by the planner, and the stop is the one of the event it is in. */
  private isCurrent(held: RunEntity, entry: PlanChatEntry): boolean {
    const stored = storedState(held);
    if (!heldByPlanner(stored.state, stored.reason)) return false;
    return entry.key === stopKeyOf(held.key, stopEventOf(held));
  }

  /**
   * Stores the changes of the parts the reply of a held part gives on the epic, then sends its action: a resume or a replay
   * of the held run, or a skip of its part on the epic. A pass-on, or a command that is refused, passes the run on to the person with the planner's line.
   * A resume or a replay of a run that ended the same way a third time is not sent: the run is passed on instead.
   * A replay or a resume of the run that `detach` belongs to is handed to `detach` and not awaited: that run's drive waits for this send.
   */
  async act(chatKey: string, entry: PlanChatEntry, reply: PlanReplyResult, detach?: Detach): Promise<void> {
    const heldKey = entry.link ?? '';
    if (reply.passOn) {
      await this.passOn.passStop(heldKey, reply.passOn.trim());
      return;
    }
    const repeated = reply.resume || reply.replay ? await this.repeatLine(chatKey, entry) : null;
    if (repeated !== null) {
      const command = reply.resume ? 'resume' : 'replay';
      await this.passOn.passStop(
        heldKey,
        `${repeated}: the planner's ${command} is not sent again, so the run is passed on to you`,
      );
      return;
    }
    const held = await this.runs.findRun(heldKey);
    const stored = held && entry.link !== chatKey ? await this.storeChanges(chatKey, entry, reply, held) : false;
    const { target, act } = this.actionOf(chatKey, heldKey, held?.taskId ?? null, entry.key, reply);
    const send = () => this.send(heldKey, target, act);
    if (detach && (act.command === 'replay' || act.command === 'resume') && target === chatKey) detach(send);
    else await send();
    // A skip's own wake of the epic takes the change; a resume or a replay of the part does not wake the epic.
    if (stored && !reply.skip) await this.changes.wake({ key: chatKey }, entry.key);
  }

  /** Sends the action to the run it names; a refused send passes the held run on to the person with the planner's line. */
  private async send(heldKey: string, target: string, act: Act): Promise<void> {
    const why = await sendAct(this.commands, this.logger, target, act);
    if (why !== null) await this.passOn.passStop(heldKey, `The planner's ${act.command} was refused: ${why}`);
  }

  /** Stores the reply's changes of the parts on the epic, in its planner's order. False when the reply gives none. */
  private async storeChanges(chatKey: string, entry: PlanChatEntry, reply: PlanReplyResult, held: RunEntity) {
    const answer = replyAnswer(reply);
    const epic = answer ? await this.runs.findRun(chatKey) : null;
    if (!answer || !epic) return false;
    const turn = { id: entry.key, at: entry.at, text: entry.text };
    await this.conversation.ordered(chatKey, turn, () =>
      this.changes.store(epic, entry.key, sourceOf(held), answer, this.clock.iso()),
    );
    return true;
  }

  /**
   * The line of the stop's run when its stops of this chat end the same way `REPEAT_LIMIT` times, the stop itself included;
   * null while they do not, or for a stop written before its ends were kept.
   */
  private async repeatLine(chatKey: string, entry: PlanChatEntry): Promise<string | null> {
    if (!entry.ends) return null;
    const { entries } = await this.chat.read(chatKey);
    const ends = entries.flatMap((other) =>
      other.kind === 'stop' && other.link === entry.link && other.ends ? [other.ends] : [],
    );
    if (sameWayEnds(ends, entry.ends).length < REPEAT_LIMIT) return null;
    return repeatedEnd(entry.link ?? '', entry.ends);
  }

  private actionOf(
    chatKey: string,
    heldKey: string,
    taskId: string | null,
    first: string,
    reply: PlanReplyResult,
  ): { target: string; act: Act } {
    if (reply.resume) return { target: heldKey, act: { command: 'resume', payload: { ...PLANNER_START }, first } };
    if (reply.replay) {
      const payload = { ...PLANNER_START, step: reply.replay.step, prompt: reply.replay.instruction };
      return { target: heldKey, act: { command: 'replay', payload, first } };
    }
    return { target: chatKey, act: { command: 'skip', payload: { taskId }, first } };
  }
}
