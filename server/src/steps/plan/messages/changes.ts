import type { PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ArtifactValue } from '../../contract/step-contract';
import type { Artifact } from '../../contract/artifact';
import type { ModelStepContext } from '../../model-step-context';
import { readEpic, type EpicRead } from '../../implement/asking/epic-plan';
import { replyAnswer, withPendingChange } from '../../implement/asking/planner-changes';
import { applyStarterAnswer, type StarterState } from '../../implement/asking/starter-actions';
import type { StoredGraph } from '../tasks';
import type { DocsLists } from '../../shared/subtasks/file-overlap';
import { endedTaskIds, type PartLine } from '../../shared/subtasks/subtask-status';
import { answerReadOnlyErrors } from '../../shared/planning/answer-checks/plan-errors';

/** The reads of one visit: a document of one kind that two callers ask for is read once. */
export function onceReads(ctx: Pick<ModelStepContext, 'reread'>): Pick<ModelStepContext, 'reread'> {
  const seen = new Map<string, Promise<unknown>>();
  return {
    reread: <T>(artifact: Artifact<T>) => {
      const known = seen.get(artifact.kind) ?? ctx.reread(artifact);
      seen.set(artifact.kind, known);
      return known as Promise<T | null>;
    },
  };
}

/**
 * The epic's tasks, plan documents, stored changes and taken keys: each read once for the visit. `lines` are the epic's
 * part lines, read once by the caller: an added task may not take the id of a part that has ended.
 */
export function readMessageState(
  reads: Pick<ModelStepContext, 'reread'>,
  key: string,
  graph: StoredGraph,
  docs: DocsLists,
  lines: readonly PartLine[],
  at: string,
  readOnly: string[],
): Promise<EpicRead> {
  const start: Pick<StarterState, 'tasks' | 'contract' | 'docs' | 'spent'> & Pick<EpicRead, 'readOnly'> = {
    tasks: graph.tasks,
    contract: graph.contract,
    docs,
    spent: endedTaskIds(lines, graph.tasks),
    readOnly,
  };
  return readEpic({ reread: (_key, artifact) => reads.reread(artifact) }, key, start, at);
}

/**
 * The refusals of the reply's actions against the state the earlier stored changes leave, and against the read-only
 * repositories. A reply with no actions has none.
 */
export function messageCheck(read: EpicRead, at: string, source: string): (value: unknown) => string[] {
  return (value) => {
    const answer = replyAnswer(value as PlanReplyResult);
    return answer
      ? [...applyStarterAnswer(read.state, answer, at, source).errors, ...answerReadOnlyErrors(answer, read.readOnly)]
      : [];
  };
}

/** The pending change a reply with actions stores, as the output of the plan visit. Nothing when it gives no action. */
export function messageOutputs(
  read: EpicRead,
  reply: PlanReplyResult,
  event: { key: string; source: string; at: string },
): ArtifactValue[] {
  const answer = replyAnswer(reply);
  if (!answer) return [];
  const change = { ...event, answer };
  return [{ artifact: ARTIFACTS.plannerChanges, value: withPendingChange(read.pending, read.taken, change) }];
}
