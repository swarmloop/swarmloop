import { Injectable, Logger } from '@nestjs/common';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { heldByPlanner } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RunEntity } from '../../../history/entities';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { planReplyFor, type PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import { resultPromptFor } from '../../../agent-result/result-prompt';
import { PlanConversation } from '../../../steps/shared/planning/plan-conversation';
import { plannerCoreSection } from '../../../steps/shared/planning/planner-core';
import { CommandService } from '../../commands/command.service';
import { sendAct, type Act } from '../act-sender';
import { openedFor } from '../question';
import { QuestionPassOn } from '../question-pass-on';
import { stopKeyOf } from './stop-facts';
import { REPEAT_LIMIT, repeatedEnd, sameWayEnds } from './repeat-ends';

/** What a planner starts a run with: its own start, at the level of the planner that asks. */
const PLANNER_START = { by: 'planner', level: 0 } as const;

/**
 * The line the person reads when the planner gave no usable action: what was tried, and why the run is passed on. The
 * run's own reason follows it, so the person still sees the facts of the wait (its commit, its link and what was tried).
 */
const NO_USABLE_ACTION =
  'The planner was asked for an action on this run and gave no usable one, so the run is passed on to you.';

/** The planner's stop entries of its chat that wait for it, oldest first. */
export async function pendingStops(chat: PlanChatStore, key: string): Promise<PlanChatEntry[]> {
  const { entries } = await chat.read(key);
  return entries
    .filter((entry) => entry.role === 'planner' && entry.kind === 'stop' && entry.state === 'pending')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** A reply that gives one action: a resume, a replay, a skip, a pass-on or tasks to add. */
function hasAction(reply: PlanReplyResult): boolean {
  return Boolean(reply.resume || reply.replay || reply.skip || reply.passOn || reply.tasks?.length);
}

/**
 * The check of a held reply: it gives one action, and a skip names the task id of the held run, so the skip sent is the
 * held run's own task.
 */
function actionCheck(taskId: string | null): (value: unknown) => string[] {
  return (value) => {
    const reply = value as PlanReplyResult;
    if (reply.skip && reply.skip !== taskId) return [`skip: name the task id of this run, ${taskId ?? 'none'}`];
    return hasAction(reply) ? [] : ['resume, replay, skip, passOn or tasks: give one action'];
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

/** The lines of the tasks a reply adds, for the replay from the plan step that adds them. */
function tasksText(tasks: NonNullable<PlanReplyResult['tasks']>): string {
  return tasks
    .map(
      (task) =>
        `- ${task.id}: ${task.title}. Files: ${task.files.join(', ')}. Proof: ${task.proof}. ${task.description.trim()}`,
    )
    .join('\n');
}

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
    private readonly visits: VisitRepository,
  ) {}

  /**
   * Asks the planner of `chatKey` for the action on the run the stop holds. Returns the reply, which is also written in the
   * chat and marks the stop taken. A stop that is not the run's current stop is taken with no visit. Without a usable action
   * the run is passed on and null is returned. A turn the door refuses leaves the stop pending, and null is returned.
   */
  async ask(chatKey: string, entry: PlanChatEntry): Promise<PlanReplyResult | null> {
    const held = entry.link ? await this.runs.findRun(entry.link) : null;
    if (!held || !(await this.isCurrent(held, entry))) {
      await this.chat.markTaken(chatKey, [entry.key]);
      return null;
    }
    const chatRun = await this.runs.findRun(chatKey);
    if (!chatRun) return null;
    const shape = planReplyFor({ split: false, subtask: false, held: { part: entry.link !== chatKey } });
    const visit = await this.conversation.visit(
      openedFor(chatRun, this.clock),
      (received) => stopTakes(entry, held.taskId, resultPromptFor(shape, received)),
      shape,
      actionCheck(held.taskId),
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

  /** Whether the stop is the run's current one: its run is held by the planner, and the stop is the one of its latest visit. */
  private async isCurrent(held: RunEntity, entry: PlanChatEntry): Promise<boolean> {
    const stored = storedState(held);
    if (!heldByPlanner(stored.state, stored.reason)) return false;
    const visit = (await this.visits.latestVisits([held.id])).get(held.id)?.id;
    return entry.key === stopKeyOf(held.key, visit);
  }

  /**
   * Sends the reply's action: a resume or a replay of the held run, a skip of its part on the epic, or a replay from the plan
   * step that adds the tasks. A pass-on, or a command that is refused, passes the run on to the person with the planner's line.
   * A resume or a replay of a run that ended the same way a third time is not sent: the run is passed on instead.
   */
  async act(chatKey: string, entry: PlanChatEntry, reply: PlanReplyResult): Promise<void> {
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
    const taskId = (await this.runs.findRun(heldKey))?.taskId ?? null;
    const { target, act } = this.actionOf(chatKey, heldKey, taskId, entry.key, reply);
    const why = await sendAct(this.commands, this.logger, target, act);
    if (why !== null) await this.passOn.passStop(heldKey, `The planner's ${act.command} was refused: ${why}`);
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
    if (reply.skip) return { target: chatKey, act: { command: 'skip', payload: { taskId }, first } };
    const prompt = `Add these tasks to the plan, as the planner of ${chatKey} decided for ${heldKey}:\n${tasksText(reply.tasks ?? [])}`;
    return { target: chatKey, act: { command: 'replay', payload: { ...PLANNER_START, step: 'plan', prompt }, first } };
  }
}
