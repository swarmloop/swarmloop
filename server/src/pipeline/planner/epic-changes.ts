import { Injectable } from '@nestjs/common';
import type { PlannerChange, StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import type { PlanReplyResult } from '../../agent-result/definitions/plan/reply';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { InputReader } from '../../steps/contract/input-reader';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { readEpicPlan, readPlannerChanges } from '../../steps/implement/asking/epic-plan';
import { withPending, withPendingChange } from '../../steps/implement/asking/planner-changes';
import { applyStarterAnswer, type StarterState } from '../../steps/implement/asking/starter-actions';
import { RepositoryDocs } from '../../steps/shared/subtasks/repository-docs';
import { StartGate } from '../commands/start-gate';

/** The epic as its planner's next change sees it: its tasks after the changes that wait for the pass, and those changes. */
interface EpicRead {
  state: StarterState;
  pending: PlannerChange[];
  taken: string[];
}

/**
 * The changes a turn of the epic's planner makes to its parts outside the pass: it reads the epic as the pending changes
 * leave it, checks a reply's actions against that with the one apply, stores the accepted change for the pass, and wakes
 * the epic so the pass takes it.
 */
@Injectable()
export class EpicChanges {
  private readonly reader: InputReader;

  constructor(
    private readonly documents: DocumentRepository,
    private readonly docs: RepositoryDocs,
    private readonly gate: StartGate,
  ) {
    this.reader = new InputReader(documents);
  }

  /** The epic's tasks, contract and plan with the stored changes the pass did not take yet applied in order. */
  async stateOf(epic: Pick<RunEntity, 'key'>, at: string): Promise<EpicRead> {
    const { key } = epic;
    const plan = await readEpicPlan(this.reader, key);
    const tasks = (await this.reader.reread(key, ARTIFACTS.subtasks)) ?? [];
    const contract = (await this.reader.reread(key, ARTIFACTS.contract)) ?? '';
    const { pending, taken } = await this.stored(key);
    const base: StarterState = { ...plan, tasks, contract, asker: 'planner', docs: await this.docs.ofRun(key) };
    return { state: withPending(base, pending, taken, at).state, pending, taken };
  }

  /** The actions of a reply as a part's answer: its decision, or its reply text, with the changes it gives. Null when it gives none. */
  actionsOf(reply: PlanReplyResult): StarterAnswerResult | null {
    const { addTask, changeTask, dropTask, requirements, contract, keep } = reply;
    if (![addTask, changeTask, dropTask, requirements].some((given) => given?.length)) return null;
    const decision = reply.decision?.trim() || reply.reply.trim();
    return { decision, addTask, changeTask, dropTask, requirements, contract, keep };
  }

  /** What the one apply refuses in the reply's actions against the epic as read; none when the reply gives no action. */
  errorsOf(read: EpicRead, reply: PlanReplyResult, at: string, source: string): string[] {
    const answer = this.actionsOf(reply);
    return answer ? applyStarterAnswer(read.state, answer, at, source).errors : [];
  }

  /**
   * Stores the checked answer as the change of the event `key`, after the changes the pass did not take; a change stored
   * again under the same key replaces the first. The caller holds the epic's planner turn, so writes go one after another.
   * A caller that read the epic in that same turn passes it as `read`, so the stored changes are not read again; the held
   * turn stores in a turn after its visit, and rereads them.
   */
  async store(
    epic: RunEntity,
    key: string,
    source: string,
    answer: StarterAnswerResult,
    at: string,
    read?: EpicRead,
  ): Promise<void> {
    const { pending, taken } = read ?? (await this.stored(epic.key));
    const next = withPendingChange(pending, taken, { key, at, source, answer });
    await this.documents.putDocument(epic, ARTIFACTS.plannerChanges.kind, ARTIFACTS.plannerChanges.format(next));
  }

  /** Starts the pass that takes the stored change, as the machine's resume of the epic. A stopped epic refuses it, and keeps the change for the person's Resume. */
  async wake(epic: Pick<RunEntity, 'key'>, key: string): Promise<void> {
    await this.gate.resume(epic, { by: 'machine', event: `planner-change-${epic.key}-${key}` });
  }

  private async stored(key: string): Promise<{ pending: PlannerChange[]; taken: string[] }> {
    const pending = await readPlannerChanges(this.reader, key);
    const taken = JSON.parse((await this.reader.reread(key, ARTIFACTS.starterTaken)) || '[]') as string[];
    return { pending, taken };
  }
}
