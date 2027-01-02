import type { AttachmentRef } from '../../contract/documents/attachments';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { LookStart } from '../../steps/shared/prompts/look-start';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { OpenedStep } from '../../steps/step-run';
import type { Subtask } from '../../contract/steps/subtask';
import { createHash } from 'node:crypto';
import type { CommandService } from '../commands/command.service';
import type { StartGate } from '../commands/start-gate';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { mergeHandoff } from '../../steps/shared/visits/handoff';
import { storedNeeds, type Need } from '../../steps/shared/subtasks/needs';
import { storedAsks } from '../lifecycle/stored-research';
import { SubtaskPlannerAnswer, type HandUpOptions } from './planner-answer';
import type { PartDelivery } from '../merges/part-delivery';
import type { RunRepository } from '../../history/runs/run.repository';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { PlanChange, StarterPlan } from '../../steps/implement/asking/starter-actions';
import {
  isEscalated,
  type Delivery,
  type Escalated,
  type PlannerTurn,
  type SubtaskStart,
} from '../../steps/shared/subtasks/subtask-ops';
import type { PlannerLine } from '../../steps/shared/questions/question-parts';
import { takesAnswer, type PendingAsks } from '../../steps/shared/questions/part-asks';
import { buildRevision } from '../../steps/shared/planning/plan-revision';
import { storedState, writeRunState } from '../../history/run-state';
import { REASON } from '../../contract/reasons/reason-words';

/** The asks of subtask runs and the answers they get, as the port hands them to the implement pass. */
export class SubtaskAsks {
  private readonly planner: SubtaskPlannerAnswer;
  private readonly chat: PlanChatStore;

  constructor(
    private readonly documents: DocumentRepository,
    private readonly commands: CommandService,
    private readonly gate: StartGate,
    conversation: PlanConversation,
    private readonly runs: RunRepository,
    /** Starts the run of a task that was opened, as the api layer does it. */
    private readonly launchPart: (parent: RunEntity, task: Subtask) => Promise<void>,
  ) {
    this.planner = new SubtaskPlannerAnswer(documents, commands, gate, conversation, runs);
    this.chat = conversation.chat;
  }

  asking(run: RunEntity): Promise<boolean> {
    return this.planner.asking(run);
  }

  pending(run: RunEntity): Promise<PendingAsks | null> {
    return this.planner.pending(run);
  }

  answer(
    opened: OpenedStep,
    child: RunEntity,
    task: Subtask,
    contract: string,
    plan?: StarterPlan,
    start?: LookStart,
    pending?: PendingAsks,
  ): Promise<PlannerTurn> {
    return this.planner.answer(opened, child, task, contract, plan, start, pending);
  }

  /**
   * Writes each change of the task list as a plan revision with its reason, in the parent's plan chat and in the chat
   * of the task it changed, where the reviewers of that task read it. A change recorded for the same event is not written again.
   */
  async recordRevisions(parent: RunEntity, changes: PlanChange[], at: string): Promise<void> {
    for (const change of changes) {
      const child = await this.runs.findSubtask(parent, change.taskId);
      for (const key of [parent.key, ...(child ? [child.key] : [])]) {
        const { revisions } = await this.chat.read(key);
        const revision = buildRevision({ ...change, known: revisions, at });
        const event = (item: typeof revision): string =>
          JSON.stringify([item.reason, item.at, item.added, item.changed, item.dropped]);
        if (!revisions.some((known) => event(known) === event(revision))) await this.chat.appendRevision(key, revision);
      }
    }
  }

  /** The one way a start reaches a part: a start refused as already running is stored on the part. */
  get deliveries(): PartDelivery {
    return this.planner.deliveries;
  }

  /**
   * Starts the run of a task. The run is stored queued first, so the count of held places holds it from now until its
   * claim. A start refused as already running is stored on the part and sent again by `sendHeld`; the run stays queued.
   */
  async launch(parent: RunEntity, task: Subtask): Promise<Delivery> {
    const child = await this.runs.findSubtask(parent, task.id);
    if (!child) {
      await this.launchPart(parent, task);
      return 'sent';
    }
    await this.queue(child);
    const record = { type: 'start', key: `subtask-start-${child.key}`, by: 'machine', level: null } as const;
    return this.deliveries.start(child, record, () => this.launchPart(parent, task));
  }

  /** Stores a part's run that has not started as queued: the same run `launchSubtask` would start, and no other. */
  private async queue(child: RunEntity): Promise<void> {
    await this.runs.change(child.key, (row) => {
      if (row.status !== 'waiting' || row.currentStep !== 'requirements') return;
      if (storedState(row).reason?.code === REASON.queued) return;
      writeRunState(row, { status: 'waiting', reason: { code: REASON.queued, message: 'queued for its turn' } });
    });
  }

  async held(child: RunEntity): Promise<boolean> {
    return (await this.planner.deliveries.held(child)) !== null;
  }

  /** Sends the start of a part again that was refused as already running: the one dispatch of a stored record. */
  async sendHeld(parent: RunEntity, task: Subtask, child: RunEntity): Promise<Delivery> {
    const record = await this.deliveries.held(child);
    if (!record) return 'sent';
    const level = record.level ?? undefined;
    const senders = {
      start: () => this.launchPart(parent, task),
      resume: () => this.gate.resume(child, { by: record.by, level, event: record.key, wait: true }),
      answer: async () => {
        // A part that neither waits on its asks nor works is not started by a held answer: it stays held.
        if (!takesAnswer(child, { entries: [] })) return 'stopped';
        await this.planner.submitAnswer(
          child,
          record.answers ?? [],
          record.by === 'person' ? 'person' : 'planner',
          record.key,
        );
        return 'submitted';
      },
    };
    return this.deliveries.start(child, record, senders[record.type]);
  }

  deliverAnswer(child: RunEntity, text: string, ids?: string[]): Promise<Delivery> {
    return this.planner.deliver(child, text, ids);
  }

  /** Which of the ids name a question of the part that is still open. */
  openAsks(run: RunEntity, ids: string[]): Promise<string[]> {
    return this.planner.openOf(run, ids);
  }

  /**
   * The decision of the planner to a question about a task, as text, or its escalation as it is. Null when it gave no
   * usable answer. With `asker`, the run that asked, an answer that tells it to wait stores the tasks as its needs.
   */
  async askAbout(
    opened: OpenedStep,
    task: Subtask,
    questions: string,
    contract: string,
    asker?: RunEntity,
    attachments?: AttachmentRef[],
    ask?: string,
  ): Promise<string | Escalated | null> {
    const given = await this.planner.askAbout(
      opened,
      task,
      questions,
      contract,
      undefined,
      undefined,
      attachments,
      ask,
    );
    if (given === null || isEscalated(given)) return given;
    if (asker && given.waitFor?.length) await this.planner.writeNeeds(asker, given.waitFor);
    return given.decision.trim();
  }

  handUp(
    parent: RunEntity,
    taskId: string,
    text: string,
    lines: PlannerLine[],
    options?: HandUpOptions,
  ): Promise<string | null> {
    return this.planner.handUp(parent, taskId, text, lines, options);
  }

  /** The needs a subtask run waits on, with the questions it asked. */
  async needsOf(run: RunEntity): Promise<Need[]> {
    return storedNeeds(
      (await this.documents.latestBody(run.key, ARTIFACTS.needs.kind)) ?? '',
      await storedAsks(this.documents, run.key),
    );
  }

  /**
   * Hands the answers to the needs back to the run and resumes it, as the start it is given. The event names the needs
   * and the lines, so the same ask is one start however many visits came between. A run a person stopped is left as
   * it is; a held-back resume puts the needs and the handoff back. A start the door refuses as held keeps what was
   * written and is stored on the run, so the epic sends it again at its next pass.
   */
  async rerun(
    run: RunEntity,
    lines: string[],
    start: SubtaskStart = { by: 'machine', level: null },
  ): Promise<Delivery> {
    if (await this.gate.stopped(run)) return 'sent';
    const needs = await this.documents.latestBody(run.key, ARTIFACTS.needs.kind);
    const handoff = await this.documents.latestBody(run.key, ARTIFACTS.handoff.kind);
    await this.documents.putDocument(run, ARTIFACTS.needs.kind, '');
    await this.documents.putDocument(
      run,
      ARTIFACTS.handoff.kind,
      mergeHandoff(handoff, run.currentStep, lines.join('\n')),
    );
    const digest = createHash('sha256')
      .update(JSON.stringify([needs ?? '', lines]))
      .digest('hex');
    const event = `subtask-needs-${run.key}-${digest}`;
    let resumed: Awaited<ReturnType<StartGate['resume']>> | undefined;
    let accepted = false;
    const record = { type: 'resume', key: event, by: start.by, level: start.level } as const;
    try {
      const delivery = await this.planner.deliveries.start(run, record, async () => {
        resumed = await this.gate.resume(run, {
          by: start.by,
          level: start.level ?? undefined,
          event,
          wait: true,
          onAccepted: () => {
            accepted = true;
          },
        });
        return resumed;
      });
      if (resumed === 'stopped') await this.restore(run, needs, handoff);
      return delivery;
    } catch (error) {
      // A halt that ends only the wait of an accepted resume leaves the command to go on, with the needs it took.
      if (!accepted) await this.restore(run, needs, handoff);
      throw error;
    }
  }

  private async restore(run: RunEntity, needs: string | null, handoff: string | null): Promise<void> {
    await this.documents.putDocument(run, ARTIFACTS.needs.kind, needs ?? '');
    await this.documents.putDocument(run, ARTIFACTS.handoff.kind, handoff ?? '');
  }
}
