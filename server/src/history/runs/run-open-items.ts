import { Injectable } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { conditionalUpdate } from './conditional-write';
import { DocumentEntity, PasteEntity, RunEntity } from '../entities';
import { latestDocumentsOf } from '../documents/latest-document';
import { OpenItemRules } from './open-item-rules';
import { adoptRow, changedColumns, readValue } from './run-read';
import { keepsWrittenState, writeOpenItemState } from '../run-state';

/** Stores the state of a run in the transaction of the write that changes its open items. */
@Injectable()
export class RunOpenItems {
  constructor(private readonly rules: OpenItemRules) {}

  /**
   * Writes the state the open items of the run give, inside the caller's transaction. Revision and update time stay: the
   * state is no change of the run. A caller that holds the run row as stored in this transaction gives it as `row`, and
   * the first try reads nothing; a write that loses reads again by `ref`. Returns the row it wrote, and null when it
   * wrote nothing or the run is gone. The given row stays as it was.
   */
  async hold(
    manager: EntityManager,
    ref: { id: number } | { key: string },
    row?: RunEntity,
  ): Promise<RunEntity | null> {
    const runs = manager.getRepository(RunEntity);
    let lost: string[] = [];
    for (let tries = 0; tries < 3; tries++) {
      const run = row && tries === 0 ? this.copyOf(runs, row) : await runs.findOne({ where: ref });
      if (!run || keepsWrittenState(run)) return null;
      writeOpenItemState(run, await this.factsOf(manager, run));
      const changed = changedColumns(run);
      lost = Object.keys(changed);
      if (lost.length === 0) return null;
      if (await conditionalUpdate(runs, run.id, changed, (column) => readValue(run, column))) return run;
    }
    throw new SwarmloopError(
      `run ${'id' in ref ? ref.id : ref.key}: ${lost.join(', ')} changed under every one of three tries; the state was not written`,
    );
  }

  /** A copy of a stored row that records it as read, so only what the hold changes is written. */
  private copyOf(runs: Repository<RunEntity>, row: RunEntity): RunEntity {
    const copy = runs.create();
    adoptRow(copy, row);
    return copy;
  }

  private async factsOf(manager: EntityManager, run: RunEntity) {
    const documents = await latestDocumentsOf(manager.getRepository(DocumentEntity), [run.id], this.rules.kinds);
    const asksPaste = run.currentStep === 'requirements' && documents.some(({ kind }) => kind === 'pending');
    const pastes = asksPaste ? await manager.getRepository(PasteEntity).find({ where: { runKey: run.key } }) : [];
    const base = { run, documents, pasteUrls: pastes.map((paste) => paste.url), ofBacklog: false };
    const own = this.rules.facts(base);
    // The questions a part asked wait in its epic: they are read only when the part's own items show nothing.
    const epic = !own.needsAnswers && !own.asksPlanner ? await this.epicOf(manager, run) : undefined;
    const input = epic ? { ...base, epic } : base;
    const facts = epic ? this.rules.facts(input) : own;
    // The backlog link only decides who holds a question: it is read only when an item is open.
    return facts.needsAnswers ? this.rules.facts({ ...input, ofBacklog: await this.ofBacklog(manager, run) }) : facts;
  }

  /** The epic of a part with its latest documents; undefined for a run that is no part. */
  private async epicOf(manager: EntityManager, run: RunEntity) {
    if (typeof run.parentRunId !== 'number') return undefined;
    const epic = await manager.findOneBy(RunEntity, { id: run.parentRunId });
    if (!epic) return undefined;
    const documents = await latestDocumentsOf(manager.getRepository(DocumentEntity), [epic.id], this.rules.kinds);
    return { run: epic, documents };
  }

  /** True when the run, or a run above it, is the run of a task of a backlog. */
  private async ofBacklog(manager: EntityManager, run: RunEntity): Promise<boolean> {
    const seen = new Set<number>();
    for (
      let at: RunEntity | null = run;
      at && !seen.has(at.id);
      at = typeof at.parentRunId === 'number' ? await manager.findOneBy(RunEntity, { id: at.parentRunId }) : null
    ) {
      seen.add(at.id);
      if (at.backlogId !== null) return true;
    }
    return false;
  }
}
