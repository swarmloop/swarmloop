import { Injectable } from '@nestjs/common';
import type { FlowItem } from '../../../contract/api';
import { isSubtask } from '../../../contract/steps/subtask';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { DocumentEntity, RunEntity } from '../../../history/entities';
import { latest } from '../../../history/documents/latest-document';
import { RunRepository } from '../../../history/runs/run.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import { OPEN_ITEM_KINDS, openItems } from './open-items';
import type { PassedOn } from './question-parts';

/** The columns of a run the questions it holds are read by. */
type HeldRun = Pick<RunEntity, 'id' | 'key' | 'taskId' | 'currentStep' | 'parentRunId' | 'epicAt'>;

/** What the open items of a run say about its state; `epicPlanner` is set when the run is a part. */
type HoldFacts = { needsAnswers: boolean; asksPlanner: boolean; epicPlanner?: boolean };

/**
 * Who has an open item of a run. Every open item of a part is with its epic's planner, answered or not. A question of a
 * backlog's run is with the backlog's planner until the planner passes it on to the person; any other question is the
 * person's at once.
 */
@Injectable()
export class QuestionHolds {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly checkouts: CheckoutRepository,
    private readonly runs: RunRepository,
    private readonly backlogs: BacklogRepository,
  ) {}

  /** True when the run, or a run above it, is the run of a task of a backlog. */
  async ofBacklog(run: HeldRun): Promise<boolean> {
    for (let at: HeldRun | null = run; at; at = await this.parentOf(at)) {
      if (await this.backlogs.findTaskByRunKey(at.key)) return true;
    }
    return false;
  }

  /** The items with the holder of each question: the planner's while it has not passed it on, else the planner's line. */
  async mark(run: HeldRun, items: FlowItem[], documents: DocumentEntity[]): Promise<FlowItem[]> {
    const backlog = items.some((item) => item.kind === 'question') && (await this.ofBacklog(run));
    return markHolders(items, documents, backlog, isSubtask(run));
  }

  /** The facts of the latest documents and pastes, read as the run view and the stall watch read them. */
  async facts(run: RunEntity): Promise<HoldFacts> {
    const documents = await this.documents.latestDocuments([run.id], [...OPEN_ITEM_KINDS]);
    const asksPaste = run.currentStep === 'requirements' && documents.some(({ kind }) => kind === 'pending');
    const pastes = asksPaste ? await this.checkouts.listPastes(run.key) : [];
    const items = openItems(
      run,
      documents,
      pastes.map((paste) => paste.url),
    );
    return holdFacts(await this.mark(run, items, documents), isSubtask(run));
  }

  /** The open questions the backlog's planner holds on the run. */
  async held(run: HeldRun): Promise<FlowItem[]> {
    const documents = await this.documents.latestDocuments([run.id], [...OPEN_ITEM_KINDS]);
    const items = await this.mark(run, openItems(run, documents, []), documents);
    return items.filter((item) => item.holder === 'planner');
  }

  /**
   * `held` for each of the runs, in one read, for runs that are the run of a backlog's task or a part below one: their
   * questions are the planner's until it passes them on, so no parent is read to tell. Every run has an entry.
   */
  async heldOf(runs: readonly HeldRun[]): Promise<Map<number, FlowItem[]>> {
    const found = await this.documents.latestDocuments(
      runs.map((run) => run.id),
      [...OPEN_ITEM_KINDS],
    );
    return new Map(
      runs.map((run) => {
        const documents = found.filter((document) => document.runId === run.id);
        const items = markHolders(openItems(run, documents, []), documents, true, isSubtask(run));
        return [run.id, items.filter((item) => item.holder === 'planner')];
      }),
    );
  }

  private async parentOf(run: Pick<RunEntity, 'parentRunId'>): Promise<RunEntity | null> {
    return typeof run.parentRunId === 'number' ? this.runs.findById(run.parentRunId) : null;
  }
}

/** The passed-on questions of a stored document; an unreadable body is none. */
export function readPassedOn(body: string | null): PassedOn[] {
  if (!body?.trim()) return [];
  try {
    return ARTIFACTS.passedOn.parse(body);
  } catch {
    return [];
  }
}

/**
 * The items with the holder of each question: the planner's while it has not passed it on, else the planner's line.
 * Every open item of a part is its epic's planner's, whatever its answer and whether a backlog started the epic.
 */
export function markHolders(
  items: FlowItem[],
  documents: DocumentEntity[],
  ofBacklog: boolean,
  subtask: boolean,
): FlowItem[] {
  const passed = readPassedOn(latest(documents, ARTIFACTS.passedOn.kind));
  return items.map((item) => {
    if (item.kind !== 'question') return item;
    const line = passed.find((entry) => entry.question === item.id)?.line;
    if (line !== undefined) {
      const parts = item.parts ?? { decide: item.label, sides: [], full: '', askedAt: '' };
      const sides = [...parts.sides, { who: 'backlog planner', text: line }];
      return { ...item, passedOn: line, parts: { ...parts, sides } };
    }
    const held = subtask || (ofBacklog && item.answer.trim() === '');
    return held ? { ...item, holder: 'planner' as const } : item;
  });
}

/**
 * The facts the marked items give: a question is the person's unless the planner holds it, and a question the person
 * has answered is asked no more, so it holds nothing unless the planner holds it. A part's items are all held by its
 * epic's planner, so a part never needs a person.
 */
export function holdFacts(items: FlowItem[], subtask: boolean): HoldFacts {
  const open = items.filter((item) => item.answer.trim() === '' && item.holder !== 'planner');
  const held = items.filter((item) => item.holder === 'planner').length;
  return { needsAnswers: open.length > 0, asksPlanner: held > 0, ...(subtask ? { epicPlanner: true } : {}) };
}
