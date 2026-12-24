import { Injectable, Optional } from '@nestjs/common';
import { heldByPlanner } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState } from '../../../history/run-state';
import { asSentence } from '../../../steps/contract/route';
import { PlannerOwnTurn } from '../own-turn';
import { StopFacts, stopEventOf, stopKeyOf, type StopFactsOf } from './stop-facts';

/**
 * The stop for the planner that holds the run: the run, its step, its reason code, its reason, the end of its log and its
 * heads. The code is written as the reason carries it, so the planner that reads the chat sees the same code as the event.
 */
function stopText(facts: StopFactsOf): string {
  const code = facts.endCode ? ` (${facts.endCode})` : '';
  return [
    `Run ${facts.endRun} cannot go on at ${facts.endStep}${code}: ${asSentence(facts.endReason || 'no reason was stored')}`,
    facts.endLog ? `Its log:\n${facts.endLog}` : '',
    facts.endHeads ? `Its heads:\n${facts.endHeads}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Gives a run that cannot go on to its nearest planner: one `stop` entry in the plan chat of that planner, once per event
 * of the run (each wait it enters, each end it reaches). A part's stop goes to its epic's chat, a run of no task and no
 * parent to its own; a backlog task's own run writes nothing here, because the backlog planner's observer sends its event.
 */
@Injectable()
export class StopHolder {
  constructor(
    private readonly chats: PlanChatStore,
    private readonly runs: RunRepository,
    private readonly backlogs: BacklogRepository,
    private readonly facts: StopFacts,
    private readonly clock: Clock,
    @Optional() private readonly ownTurn?: PlannerOwnTurn,
  ) {}

  /**
   * Reads the run again and holds it when it failed or waits on its planner; every other state writes nothing, and a run
   * that is gone or went on since the caller read it gets no stop. Every check and the write use the fresh copy. When the
   * run's own planner has the stop to take, that planner takes it in the background: the entry written now, or the one
   * of this event still pending from an earlier drive.
   */
  async hold(held: Pick<RunEntity, 'id'>): Promise<void> {
    const run = await this.runs.findById(held.id);
    if (run && (await this.write(run))) this.ownTurn?.background(run.key);
  }

  /** Writes the run's stop for its event. True when the run's own chat holds it pending. */
  private async write(run: RunEntity): Promise<boolean> {
    const { state, reason } = storedState(run);
    if (!heldByPlanner(state, reason)) return false;
    const chat = await this.chatOf(run);
    if (!chat) return false;
    const key = stopKeyOf(run.key, stopEventOf(run));
    // The key is looked for before any fact is read, so a run that stays held reads no git on later calls.
    const known = (await this.chats.read(chat)).entries.find((entry) => entry.key === key);
    if (known) return chat === run.key && known.state === 'pending';
    const facts = await this.facts.of(run);
    await this.chats.appendEntry(chat, {
      key,
      role: 'planner',
      text: stopText(facts),
      at: this.clock.iso(),
      state: 'pending',
      kind: 'stop',
      from: run.currentStep,
      link: run.key,
      ends: { endRun: facts.endRun, endStep: facts.endStep, endCode: facts.endCode, endHeads: facts.endHeads },
    });
    return chat === run.key;
  }

  /** The key of the plan chat that holds the run's stop, or null when the backlog planner's event holds it. */
  private async chatOf(run: RunEntity): Promise<string | null> {
    if (run.parentRunId !== null) {
      return (await this.runs.findById(run.parentRunId))?.key ?? null;
    }
    return (await this.backlogs.findTaskOfRun(run)) ? null : run.key;
  }
}
