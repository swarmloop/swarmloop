import { isEpic } from '../../../contract/steps/subtask';
import { ERROR_CODES, SUBTASK_WAIT_CODES } from '../../../contract/reasons/error-codes';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { DocumentEntity, RunEntity } from '../../../history/entities';
import { ARTIFACTS, reviewResultOf } from '../../contract/artifacts';
import { InputReader } from '../../contract/input-reader';
import { implementRunner } from '../../implement/split/or-fix';
import { settledAt } from '../subtasks/subtask-settled-at';
import { returnKinds } from '../visits/handoff';
import { HeldDocuments } from './held-documents';
import { SettleReads } from './settle-reads';
import { NEEDS_ANSWERS, REASON } from '../../../contract/states/run-state';
import { storedState } from '../../../history/run-state';

/** Between passes: the parent waits for its subtasks, or a blocked subtask stopped it. */
export function betweenPasses(parent: RunEntity): boolean {
  const { state, reason } = storedState(parent);
  const code = reason?.code ?? '';
  return (
    parent.currentStep === 'implement' &&
    ((state === 'waiting' && SUBTASK_WAIT_CODES.some((wait) => wait === code)) ||
      (state === 'waiting' && code === ERROR_CODES.SUBTASK_BLOCKED))
  );
}

/** The epic waits at implement on questions that its parts or its gaps raised. */
export function asksAtImplement(parent: RunEntity): boolean {
  const { state, reason } = storedState(parent);
  const code = reason?.code ?? '';
  return (
    parent.currentStep === 'implement' && state === 'waiting' && (code === NEEDS_ANSWERS || code === REASON.asksPlanner)
  );
}

/** The epic waits at implement on the main wait: for the fix of main, or a task it depends on (`WAITS_FOR_MAIN`). */
function waitsForMainAtImplement(parent: RunEntity): boolean {
  const { state, reason } = storedState(parent);
  return parent.currentStep === 'implement' && state === 'waiting' && reason?.code === REASON.waitsForMain;
}

/**
 * The epic the main move takes: between passes, or waiting at implement on questions that its parts or its gaps raised,
 * or for the fix of main.
 * A wait of the epic's own agent (a parked conflict of its own branch, a resolution round, a defect return it fixes)
 * is not one of those: its rebase is parked and a move would resume it on the old base. The routing of
 * `implementRunner` tells them apart. `betweenPasses` alone says when the epic's pass is due, so a question never
 * resumes it.
 */
export async function takesMain(
  documents: DocumentRepository,
  runs: Pick<RunRepository, 'findSubtask'>,
  parent: RunEntity,
): Promise<boolean> {
  if (!isEpic(parent)) return false;
  if (betweenPasses(parent)) return true;
  if (!asksAtImplement(parent) && !waitsForMainAtImplement(parent)) return false;
  const subtasks = { settledAt: (run: RunEntity, id: string) => settledAt(runs, documents, run, id) };
  return (await implementRunner(new InputReader(documents), documents, subtasks, parent)) === 'split';
}

/** Every kind of document `implementRunner` reads of an epic, so one read holds what its routing asks for. */
function routingKinds(): string[] {
  const kinds = [
    ARTIFACTS.subtasks,
    ARTIFACTS.rebaseConflict,
    ARTIFACTS.starterTaken,
    ARTIFACTS.subtaskQuestions,
    ARTIFACTS.epicRound,
  ].map((artifact) => artifact.kind);
  return [...new Set([...kinds, reviewResultOf('requirements').kind, ...returnKinds()])];
}

/** The epics of `epics` whose routing says `split`, over the documents held for them and the settle reads loaded so far. */
async function routedToSplit(
  epics: readonly RunEntity[],
  held: readonly DocumentEntity[],
  settle: SettleReads,
): Promise<RunEntity[]> {
  const split: RunEntity[] = [];
  for (const epic of epics) {
    const own = new HeldDocuments(
      held.filter((document) => document.runId === epic.id),
      settle,
    );
    const subtasks = { settledAt: (run: RunEntity, id: string) => settledAt(settle, own, run, id) };
    if ((await implementRunner(own, own, subtasks, epic)) === 'split') split.push(epic);
  }
  return split;
}

/**
 * The keys of the epics among `epics` that the main move takes, decided as `takesMain` decides each of them. The
 * documents of the epics that wait at implement are read once for all of them, in one statement. The rare epic whose
 * routing needs the settle time of its parts (its latest requirements review returned a gap it has not taken) is
 * routed again once what those reads need is loaded for all such epics together.
 */
export async function takesMainOf(
  documents: DocumentRepository,
  runs: Pick<RunRepository, 'children'>,
  epics: readonly RunEntity[],
): Promise<Set<string>> {
  const taken = new Set<string>();
  const asking: RunEntity[] = [];
  for (const epic of epics.filter(isEpic)) {
    if (betweenPasses(epic)) taken.add(epic.key);
    else if (asksAtImplement(epic) || waitsForMainAtImplement(epic)) asking.push(epic);
  }
  const held = await documents.latestDocuments(
    asking.map((epic) => epic.id),
    routingKinds(),
  );
  const settle = new SettleReads(runs, documents);
  let split = await routedToSplit(asking, held, settle);
  const missing = new Set(settle.missing);
  if (missing.size > 0) {
    await settle.load();
    const again = asking.filter((epic) => missing.has(epic.id));
    split = [...split.filter((epic) => !missing.has(epic.id)), ...(await routedToSplit(again, held, settle))];
  }
  for (const epic of split) taken.add(epic.key);
  return taken;
}
