import { Injectable } from '@nestjs/common';
import type { RunBrief } from '../../contract/views/run-brief';
import { isPlanned } from '../../contract/states/planned';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { BacklogEventRecord } from '../../history/backlog/writers';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { DocumentEntity, RunEntity } from '../../history/entities';
import { storedState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { briefOf, INSTRUCTIONS_PREFIX } from '../run-view/flow/brief';

/** What a caller already holds of the runs it asks the briefs of: their rows, and the instruction documents by run key. */
interface HeldForBriefs {
  runs: ReadonlyMap<string, RunEntity>;
  instructions: ReadonlyMap<string, DocumentEntity[]>;
}

/** The briefs of some runs, and all the instruction documents each of them was built from, by run key. */
interface BriefsRead {
  briefs: Map<string, RunBrief>;
  instructions: Map<string, DocumentEntity[]>;
}

/** The brief of a backlog task's run, built by the run page's own builder from the few things it reads. */
@Injectable()
export class BacklogBriefs {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly backlogs: BacklogRepository,
  ) {}

  /**
   * The briefs of the runs with these keys, which sit in the named backlog. It reads only what `held` lacks, one
   * statement for each kind and none when nothing is missing: the run rows, the instruction documents, and the last
   * description changes of the tasks whose run is still planned. A run that is gone has no brief.
   */
  async ofRuns(keys: readonly string[], backlog: string, held: HeldForBriefs): Promise<BriefsRead> {
    const read = { briefs: new Map<string, RunBrief>(), instructions: new Map<string, DocumentEntity[]>() };
    const missing = keys.filter((key) => !held.runs.has(key));
    const fetched = new Map(
      (missing.length > 0 ? await this.runs.listByKeys(missing) : []).map((run) => [run.key, run]),
    );
    const found = keys.flatMap((key) => {
      const run = held.runs.get(key) ?? fetched.get(key);
      return run === undefined ? [] : [run];
    });
    const unread = found.filter((run) => !held.instructions.has(run.key));
    const documents = await this.documents.ofKindPrefix(
      unread.map((run) => run.id),
      INSTRUCTIONS_PREFIX,
    );
    const planned = found.filter((run) => {
      const { state, reason } = storedState(run);
      return isPlanned(state, reason) && run.backlogId !== null && run.taskId !== null;
    });
    const changes =
      planned.length > 0
        ? await this.backlogs.lastDescriptionChanges(
            planned[0].backlogId as number,
            planned.map((run) => run.taskId as string),
          )
        : new Map<string, BacklogEventRecord>();
    for (const run of found) {
      const instructions = held.instructions.get(run.key) ?? documents.get(run.id) ?? [];
      read.instructions.set(run.key, instructions);
      read.briefs.set(
        run.key,
        briefOf({ run, documents: instructions, backlog, change: changes.get(run.taskId ?? '') ?? null }),
      );
    }
    return read;
  }
}
