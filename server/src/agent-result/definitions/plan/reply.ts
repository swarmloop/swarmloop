import Joi from 'joi';
import { defineResult, type ResultDefinition } from '../../result-definition';
import { planKeys, STARTER_FIELDS, type PlanResult } from './plan';
import { STEPS } from '../../../contract/steps/steps';
import { keysFor, splitKeys, storedContractKey } from './split-fields';
import { actionKeys, type PartActions } from '../starter/answer';

/** What the planner hands back to a person: a short answer, and when the plan changes, the plan itself. */
export interface PlanReplyResult extends Partial<Omit<PlanResult, 'questions'>>, Partial<PartActions> {
  reply: string;
  /** What whoever started the run must decide, when the planner cannot settle it. */
  escalate?: string;
  /** The texts of the requirements the reply adds. */
  requirements?: string[];
  /** Whether the reviewer's finding holds. Only an answer to a question about a finding has it. */
  finding?: 'holds' | 'ruled-out';
  /** What implement does now, a change of the plan included. Only an answer to a question about a finding has it. */
  instruction?: string;
  /** The run starts again, and takes the message's change before its next step. Only a turn with no step running has it. */
  resume?: boolean;
  /** The run starts again from this step with this instruction as the replay prompt. Only a turn with no step running has it. */
  replay?: { step: string; instruction: string };
  /** The id of the part to skip, of the epic. Only a held part's reply has it. */
  skip?: string;
  /** The planner's line for the person, when no action of its own clears the held run. Only a held run's reply has it. */
  passOn?: string;
}

/** What a run lets a reply change. */
interface ReplyShape {
  split: boolean;
  subtask: boolean;
  /** The tasks in the reply are only the ones to add. */
  addTasksOnly?: boolean;
  /** The reply answers and changes nothing: no requirements and no plan. */
  answerOnly?: boolean;
  /** The answer-only reply decides a reviewer's finding: it says whether it holds and what implement does now. */
  finding?: boolean;
  /** The answer-only reply may also resume the run or replay it from a step: the turn of a run no step drives. */
  acts?: boolean;
  /** The reply of a held run: the planner acts on it or passes it on. `part` is true for a part, which may also be skipped. */
  held?: { part: boolean };
  /** The reply changes the parts with the actions of a part's answer, and carries no plan and no tasks: the run has parts that started. */
  partActions?: true;
}

/** The actions a reply may give, one at a time. */
const ACTS = ['resume', 'replay', 'skip', 'passOn'] as const;

const SPLIT_KEYS = ['contract', 'tasks', 'keep'];
const PLAN_SCHEMAS: Record<string, Joi.Schema> = planKeys;
const PLAN_KEYS = Object.keys(PLAN_SCHEMAS);

const ownKeys = {
  reply: Joi.string()
    .required()
    .description('A short answer in plain words for a person, markdown where it helps. No JSON, no field names'),
  escalate: Joi.string().description(
    'What whoever started the run must decide, when you cannot settle it. Never invent a product decision',
  ),
  requirements: Joi.array()
    .items(Joi.string())
    .default([])
    .description(
      'The text of each new requirement, one per entry, when the message asks for something new; [] when none',
    ),
};

/** The decision of an answer about a reviewer's finding. */
const findingKeys = {
  finding: Joi.string()
    .valid('holds', 'ruled-out')
    .required()
    .description("Whether the reviewer's finding holds: holds, or ruled-out when it does not"),
  instruction: Joi.string().description(
    'What implement does now, a change of the plan included; leave out when the finding alone is enough',
  ),
};

/** The plan fields of a reply are all optional: a reply without them changes nothing. */
function planPart(addTasksOnly: boolean, stored: boolean): Record<string, Joi.Schema> {
  const optional = Object.fromEntries(Object.entries(PLAN_SCHEMAS).map(([name, schema]) => [name, schema.optional()]));
  // The tasks of a reply a run is asked for each give their change; the change of the plan itself stays optional.
  const tasks = stored ? PLAN_SCHEMAS.tasks : splitKeys(true).tasks;
  return {
    ...optional,
    tasks,
    ...(stored ? { contract: storedContractKey() } : {}),
    plan: PLAN_SCHEMAS.plan.description(
      'The whole checklist as it is now, one item per entry; leave out when the plan stays',
    ),
    ...(addTasksOnly
      ? { tasks: tasks.description('Only the tasks to add; the tasks already there stay as they are') }
      : {}),
  };
}

/** The actions of a turn with no step running: resume the run, or replay it from a pipeline step that is not done. */
const actKeys = {
  resume: Joi.boolean().description(
    'true to start the run again; it takes the message before its next step. Leave out when the run stays as it is',
  ),
  replay: Joi.object({
    step: Joi.string()
      .valid(...STEPS.filter((name) => name !== 'done'))
      .required()
      .description('The step to start from; plan to plan again'),
    instruction: Joi.string().trim().min(1).required().description('What the step does now, as its prompt'),
  }).description('Start the run again from a step with an instruction. Never together with another action'),
};

/** The actions a held run's reply adds: a part may be skipped, and any held run may be passed on with the planner's line. */
const heldActKeys = (part: boolean): Record<string, Joi.Schema> => ({
  ...(part
    ? {
        skip: Joi.string()
          .trim()
          .min(1)
          .description('The id of this part, when the part is not needed: it is skipped and the epic goes on'),
      }
    : {}),
  passOn: Joi.string()
    .trim()
    .min(1)
    .description(
      'Your line for the person, when no action of yours clears the run: what you tried and why it cannot go on. Never together with another action',
    ),
});

function schemaOf(
  hidden: string[],
  shape: Pick<ReplyShape, 'addTasksOnly' | 'finding' | 'acts' | 'held' | 'partActions'>,
  stored = false,
): Joi.ObjectSchema {
  const keys = {
    ...ownKeys,
    ...planPart(Boolean(shape.addTasksOnly || shape.held?.part), stored),
    ...(shape.finding ? findingKeys : {}),
    ...(shape.acts ? actKeys : {}),
    ...(shape.held ? { ...actKeys, ...heldActKeys(shape.held.part) } : {}),
  };
  return Joi.object({ ...keysFor(keys, hidden), ...(shape.partActions ? actionKeys : {}) })
    .unknown(hidden.length > 0)
    .custom((value: PlanReplyResult, helpers) =>
      value.plan?.length && value.tasks?.length
        ? helpers.message({ custom: 'plan and tasks cannot both be filled in' })
        : value,
    )
    .custom((value: PlanReplyResult, helpers) => {
      const given: string[] = ACTS.filter((name) => value[name]);
      // Tasks are an action too: a held reply that adds tasks and resumes the run would drop one of them.
      if (value.tasks?.length) given.push('tasks');
      if (given.length < 2) return value;
      const text =
        given.length === 2 ? `${given[0]} and ${given[1]} cannot both be given` : 'only one action can be given';
      return helpers.message({ custom: text });
    });
}

/** Every field of the plan reply: the definition its stored kind is read with. */
const planReply = defineResult('plan_reply', schemaOf(['name', 'overview', 'questions'], {}, true));

/**
 * The plan reply a run is asked for: a run that may not split is not told about tasks, one that is not a subtask is not
 * told about `needs`, `question`, `decisions` and `outOfScope`, an answer-only reply is told of nothing but the reply and the escalation,
 * and a held reply is told of the reply, the actions and, for a part, the tasks to add. The kind is the same.
 */
export function planReplyFor(shape: ReplyShape): ResultDefinition {
  const noPlan = shape.partActions ? [...PLAN_KEYS, ...SPLIT_KEYS] : [];
  if (shape.held) {
    // A held reply passes the run on instead of escalating, so it is told of no escalation.
    const hiddenHeld = [
      ...PLAN_KEYS.filter((name) => name !== 'tasks' || !shape.held?.part),
      ...noPlan,
      'requirements',
      'escalate',
    ];
    return { ...planReply, schema: schemaOf(hiddenHeld, shape) };
  }
  const hidden = shape.answerOnly
    ? [...PLAN_KEYS, ...noPlan, 'requirements']
    : [
        ...noPlan,
        'name',
        'overview',
        'questions',
        ...(shape.split ? [] : SPLIT_KEYS),
        ...(shape.subtask ? [] : ['needs', ...STARTER_FIELDS]),
      ];
  return { ...planReply, schema: schemaOf(hidden, shape) };
}

/** A reply that holds a plan or tasks. */
export function replyHasPlan(reply: PlanReplyResult): boolean {
  return Boolean(reply.plan?.length || reply.tasks?.length);
}
