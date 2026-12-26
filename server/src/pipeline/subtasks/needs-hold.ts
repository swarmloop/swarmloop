import { Injectable } from '@nestjs/common';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import type { RunEntity } from '../../history/entities';
import type { StartBy } from '../../core/errors/pipeline-result';
import { parseSubtasks, SUBTASKS_KIND, type Subtask } from '../../contract/steps/subtask';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { waitsForSiblings } from '../../steps/implement/split/needs';
import { needsReason, storedNeeds, type Need } from '../../steps/shared/subtasks/needs';

/**
 * Keeps a part that waits for siblings where its epic's needs pass left it. A part whose needs all name unmerged
 * siblings, which it depends on or the pass makes it depend on, is started only by its epic's needs rerun, which clears the needs first, or by a person; any other
 * start (a held start sent again, a planner's answer or resume, the machine's resume) is held here with the wait, so
 * it is never the same input asked again and puts no question to a planner or a person. The other needs (a refusal,
 * a question, a sibling that merged) are the epic's pass to act on and are not held.
 */
@Injectable()
export class PartNeedsHold {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
  ) {}

  /**
   * Releases the part to waiting for the siblings its needs name and returns the words it shows; null, and nothing
   * written, for a run that is no part and a part whose needs do not only wait for siblings. A start by a person is not
   * held: it clears the needs, as the epic's rerun does, since they belong to the visit that wrote them and the visit it starts writes its
   * own, so a later start of that visit is not held by the old ones.
   */
  async holdOnNeeds(key: string, by: StartBy): Promise<string | null> {
    const run = await this.runs.findRun(key);
    if (!run || run.parentRunId === null) return null;
    const documents = await this.documents.latestDocuments(
      [run.id, run.parentRunId],
      [ARTIFACTS.needs.kind, SUBTASKS_KIND],
    );
    const bodyOf = (runId: number, kind: string): string | null =>
      documents.find((document) => document.runId === runId && document.kind === kind)?.body ?? null;
    const needs = storedNeeds(bodyOf(run.id, ARTIFACTS.needs.kind) ?? '', []);
    const tasks = parseSubtasks(bodyOf(run.parentRunId, SUBTASKS_KIND));
    if (needs.length === 0 || !this.waitsForSiblings(run, needs, tasks)) return null;
    if (by === 'person') {
      await this.documents.putDocument(run, ARTIFACTS.needs.kind, '');
      return null;
    }
    const message = needsReason(needs, tasks);
    await this.runs.release(run, { status: 'waiting', reason: { code: ERROR_CODES.SUBTASK_WAITING, message } });
    return message;
  }

  /** Whether the needs of the part leave it waiting for siblings, by the task list of its epic. A missing list holds nothing. */
  private waitsForSiblings(part: RunEntity, needs: Need[], tasks: Subtask[]): boolean {
    const task = tasks.find((item) => item.id === part.taskId);
    return task !== undefined && waitsForSiblings(task, needs, tasks);
  }
}
