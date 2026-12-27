import type { PartActions, PlannerChange, StarterAnswerResult } from '../../../agent-result/definitions/starter/answer';
import type { PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ArtifactValue } from '../../contract/step-contract';
import type { Artifact } from '../../contract/artifact';
import type { ModelStepContext } from '../../model-step-context';
import { readEpicPlan } from '../../implement/asking/epic-plan';
import { withPending, withPendingChange } from '../../implement/asking/planner-changes';
import { applyStarterAnswer, type StarterState } from '../../implement/asking/starter-actions';
import type { StoredGraph } from '../tasks';

/** What a message to an epic with started parts is checked against: its tasks as the changes stored before it leave them. */
export interface MessageState {
  state: StarterState;
  pending: PlannerChange[];
  taken: string[];
}

/** The actions a reply gives: the part actions of a part's answer, with a decision that a reply without actions may leave out. */
function actionsOf(reply: PlanReplyResult): StarterAnswerResult {
  const { decision, addTask, changeTask, dropTask, requirements, contract, keep } = reply as Partial<PartActions>;
  return { decision: decision ?? '', addTask, changeTask, dropTask, requirements, contract, keep };
}

/** True when the reply gives an action that changes the parts or the requirements. */
function hasActions(reply: PlanReplyResult): boolean {
  const { addTask, changeTask, dropTask, requirements } = actionsOf(reply);
  return [addTask, changeTask, dropTask, requirements].some((given) => given?.length);
}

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

/** The epic's tasks, plan documents, stored changes and taken keys: each read once for the visit. */
export async function readMessageState(
  reads: Pick<ModelStepContext, 'reread'>,
  key: string,
  graph: StoredGraph,
  docs: readonly string[],
  at: string,
): Promise<MessageState> {
  const plan = await readEpicPlan({ reread: (_key, artifact) => reads.reread(artifact) }, key);
  const pending = (await reads.reread(ARTIFACTS.plannerChanges)) ?? [];
  const taken = JSON.parse((await reads.reread(ARTIFACTS.starterTaken)) || '[]') as string[];
  const start = { tasks: graph.tasks, contract: graph.contract, ...plan, asker: 'planner', docs };
  return { state: withPending(start, pending, taken, at).state, pending, taken };
}

/** The refusals of the reply's actions against the state the earlier stored changes leave. A reply with no actions has none. */
export function messageCheck(read: MessageState, at: string): (value: unknown) => string[] {
  return (value) =>
    hasActions(value as PlanReplyResult)
      ? applyStarterAnswer(read.state, actionsOf(value as PlanReplyResult), at).errors
      : [];
}

/** The pending change a reply with actions stores, as the output of the plan visit. Nothing when it gives no action. */
export function messageOutputs(
  read: MessageState,
  reply: PlanReplyResult,
  event: { key: string; source: string; at: string },
): ArtifactValue[] {
  if (!hasActions(reply)) return [];
  const change = { ...event, answer: actionsOf(reply) };
  return [{ artifact: ARTIFACTS.plannerChanges, value: withPendingChange(read.pending, read.taken, change) }];
}
