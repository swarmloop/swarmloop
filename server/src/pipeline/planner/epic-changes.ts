import { Injectable } from '@nestjs/common';
import type { StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import type { PlanReplyResult } from '../../agent-result/definitions/plan/reply';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { InputReader } from '../../steps/contract/input-reader';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { readEpic, readStoredChanges, type EpicRead } from '../../steps/implement/asking/epic-plan';
import { replyAnswer, withPendingChange } from '../../steps/implement/asking/planner-changes';
import { applyStarterAnswer } from '../../steps/implement/asking/starter-actions';
import { answerReadOnlyErrors } from '../../steps/shared/planning/answer-checks/plan-errors';
import { RepositoryAccess } from '../../steps/shared/git-work/repository-access';
import { RepositoryDocs } from '../../steps/shared/subtasks/repository-docs';
import { endedTaskIds } from '../../steps/shared/subtasks/subtask-status';
import { RunRepository } from '../../history/runs/run.repository';
import { StartGate } from '../commands/start-gate';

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
    private readonly runs: RunRepository,
    private readonly access: RepositoryAccess,
  ) {
    this.reader = new InputReader(documents);
  }

  /**
   * The epic's tasks, contract, ended ids and plan with the stored changes the pass did not take yet applied in order.
   * The epic's subtask lines are read once for the ended ids, and its repositories' access once for the read-only names.
   */
  async stateOf(epic: RunEntity, at: string): Promise<EpicRead> {
    const { key } = epic;
    const tasks = (await this.reader.reread(key, ARTIFACTS.subtasks)) ?? [];
    const contract = (await this.reader.reread(key, ARTIFACTS.contract)) ?? '';
    const spent = endedTaskIds(await this.runs.childLines(epic), tasks);
    const docs = await this.docs.ofRun(key);
    const readOnly = await this.access.readOnlyAmong(epic, [...docs.keys()]);
    return readEpic(this.reader, key, { tasks, contract, docs, spent, readOnly }, at);
  }

  /**
   * What the one apply and the read-only check refuse in the reply's actions against the epic as read; none when the reply
   * gives no action.
   */
  errorsOf(read: EpicRead, reply: PlanReplyResult, at: string, source: string): string[] {
    const answer = replyAnswer(reply);
    return answer
      ? [...applyStarterAnswer(read.state, answer, at, source).errors, ...answerReadOnlyErrors(answer, read.readOnly)]
      : [];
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
    const { pending, taken } = read ?? (await readStoredChanges(this.reader, epic.key));
    const next = withPendingChange(pending, taken, { key, at, source, answer });
    await this.documents.putDocument(epic, ARTIFACTS.plannerChanges.kind, ARTIFACTS.plannerChanges.format(next));
  }

  /** Starts the pass that takes the stored change, as the machine's resume of the epic. A stopped epic refuses it, and keeps the change for the person's Resume. */
  async wake(epic: Pick<RunEntity, 'key'>, key: string): Promise<void> {
    await this.gate.resume(epic, { by: 'machine', event: `planner-change-${epic.key}-${key}` });
  }
}
