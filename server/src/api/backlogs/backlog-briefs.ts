import { Injectable } from '@nestjs/common';
import type { RunBrief } from '../../contract/views/run-brief';
import { isPlanned } from '../../contract/states/planned';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { storedState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { briefOf, INSTRUCTIONS_PREFIX } from '../run-view/flow/brief';

/** The brief of a backlog task's run, built by the run page's own builder from the few things it reads. */
@Injectable()
export class BacklogBriefs {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly backlogs: BacklogRepository,
  ) {}

  /** The brief of the run with this key; null when the run is gone. */
  async of(runKey: string, backlog: string): Promise<RunBrief | null> {
    const run = await this.runs.findRun(runKey);
    if (run === null) return null;
    const { state, reason } = storedState(run);
    const change =
      isPlanned(state, reason) && run.backlogId !== null && run.taskId !== null
        ? await this.backlogs.lastDescriptionChange(run.backlogId, run.taskId)
        : null;
    const documents = await this.documents.ofKindPrefix(run.id, INSTRUCTIONS_PREFIX);
    return briefOf({ run, documents, backlog, change });
  }
}
