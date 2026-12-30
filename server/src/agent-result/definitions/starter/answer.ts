import Joi from 'joi';
import { defineResult } from '../../result-definition';
import { planKeys } from '../plan/plan';
import type { Need } from '../plan/research';
import {
  contractKey,
  keepKey,
  list,
  taskSchema,
  type ContractItem,
  type SplitKeep,
  type SplitTask,
} from '../plan/split-fields';

/** A change to a task that has not started, or to a started task that only gains files. Only the fields that change are given. */
export type TaskChange = Partial<SplitTask> & { id: string; reason: string };

/** A task that has not started and is dropped, with the reason. */
interface TaskDrop {
  id: string;
  reason: string;
}

/** The actions every turn of a planner of a split run with started parts may give: a decision, and the changes that follow from it. */
export interface PartActions {
  decision: string;
  addTask?: SplitTask[];
  changeTask?: TaskChange[];
  dropTask?: TaskDrop[];
  /** The texts of the requirements the actions add. */
  requirements?: string[];
  /** The contract entries of the added tasks. */
  contract?: ContractItem[];
  /** The kept capabilities of the added tasks. */
  keep?: SplitKeep[];
}

/** What the planner of a run hands back to a run it started: a decision, and optionally the actions that follow from it. */
export interface StarterAnswerResult extends PartActions {
  /** For a question about a reviewer's finding: whether the finding holds or is ruled out. */
  finding?: 'holds' | 'ruled-out';
  waitFor?: Need[];
  /** Why added tasks come when there is no decision: their reason in the plan chat, never written to the contract. */
  reason?: string;
}

/** A change a turn of the epic's planner made outside the pass, stored until the pass takes it. `key` names the event. */
export interface PlannerChange {
  key: string;
  at: string;
  /** Who asked for it, in the words of the plan revision's reason. */
  source: string;
  answer: StarterAnswerResult;
}

const reason = Joi.string().required().description('Why');

const escalate = Joi.string().description(
  'What whoever started the run must decide, when you cannot settle it. Never invent a product decision',
);

const finding = Joi.string()
  .valid('holds', 'ruled-out')
  .description(
    "Only when the question is about a reviewer's finding: 'holds' when the finding stands and implement fixes it, 'ruled-out' when it does not hold; leave out otherwise",
  );

/** The keys of the actions every turn shares, with the decision a turn that need not decide may leave out. */
export const actionKeys: Record<string, Joi.Schema> = {
  decision: Joi.string().description('The decision the task follows, written to the contract'),
  addTask: Joi.array().items(taskSchema()).description('Tasks to add; leave out when none'),
  changeTask: Joi.array()
    .items(
      Joi.object({
        id: Joi.string().required().description('A task that has not started, or a started task that only gains files'),
        reason,
        title: Joi.string(),
        description: Joi.string(),
        files: list(),
        proof: Joi.string(),
        depends: list(),
        covers: list(),
      }),
    )
    .description(
      'Changes to tasks that have not started; a started task may only gain files (give its whole files list with the new file); leave out when none',
    ),
  dropTask: Joi.array()
    .items(Joi.object({ id: Joi.string().required().description('A task that has not started'), reason }))
    .description('Tasks that have not started and are dropped; leave out when none'),
  requirements: Joi.array()
    .items(Joi.string())
    .description('The text of each new requirement, one per entry; leave out when none'),
  contract: contractKey(),
  keep: keepKey(),
};

/** The schema of the answer. With `escalate` a decision is not needed; without it a decision is always required. */
function starterSchema(withEscalate: boolean): Joi.ObjectSchema {
  const decision = withEscalate
    ? Joi.string()
        .trim()
        .description('The decision the task follows, written to the contract; leave out only when you escalate')
        .when('escalate', { is: Joi.exist(), otherwise: Joi.required() })
    : Joi.string().trim().allow('').default('').description('The decision the task follows, written to the contract');
  return Joi.object({
    ...actionKeys,
    decision,
    ...(withEscalate ? { escalate, finding } : {}),
    waitFor: planKeys.needs.description('Tasks the asking task waits for; leave out when none'),
  });
}

/** The answer to a part's question: a decision, or an escalation of what the planner cannot settle. */
export const starterAnswer = defineResult('starter_answer', starterSchema(true));

/** The same answer without `escalate`, for a reader that answers no part's question and has nothing to hand up. */
export const starterAnswerWithoutEscalate = defineResult('starter_answer', starterSchema(false));
