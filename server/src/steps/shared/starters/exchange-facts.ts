import { CONTRACT_KIND, isSubtask, parseSubtasks, SUBTASKS_KIND, type Subtask } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { askRecord } from '../questions/answer-record';
import type { AnsweredQuestion } from '../questions/question-parts';
import { runRepoNames } from '../subtasks/repository-docs';

/** What the starter exchange checks a result against: read once per launch, so every check of the launch sees the same facts. */
export interface ExchangeFacts {
  /** The parent's contract of a subtask; null for a run that is not a subtask. */
  contract: string | null;
  /** The record of answers the run's asks are checked against: its own and, for a subtask, its epic's under its asker. */
  record: AnsweredQuestion[];
  /** The tasks of the parent's epic with their files; none for a run that is not a subtask. */
  tasks: Subtask[];
  /** The repository names of the parent's epic, which name the files of its tasks; none for a run that is not a subtask. */
  repos: string[];
}

/** The facts of a launch. `parent` is the run above `run`, or null when it has none. */
export async function readExchangeFacts(
  documents: DocumentRepository,
  run: RunEntity,
  parent: RunEntity | null,
): Promise<ExchangeFacts> {
  const record = await askRecord(documents, run, parent);
  if (!parent || !isSubtask(run)) return { contract: null, record, tasks: [], repos: [] };
  return {
    contract: await documents.latestBody(parent.key, CONTRACT_KIND),
    record,
    tasks: parseSubtasks(await documents.latestBody(parent.key, SUBTASKS_KIND)),
    repos: await runRepoNames(documents, parent.key),
  };
}
