import Joi from 'joi';
import { defineResult, type ResultDefinition } from '../../result-definition';
import { planKeys, STARTER_FIELDS, type PlanResult } from './plan';
import { STEPS } from '../../../contract/steps/steps';
import { keysFor, splitKeys, storedContractKey } from './split-fields';
import { actionKeys, type PartActions } from '../starter/answer';

/** What the planner hands back to a person: a short answer, and when the plan changes, the plan itself. */
export interface PlanReplyResult extends Partial<Omit<PlanResult, 'questions' | 'askPictures'>>, Partial<PartActions> {
  reply: string;
  /** What whoever started the run must decide, when the planner cannot settle it. */
  escalate?: string;
  /** The texts of the requirements the reply adds. */
  requirements?: string[];
  /** Whether the reviewer's finding holds. Only an answer to a question about a finding has it. */
  finding?: 'holds' | 'ruled-out';
  /** What implement has to change, a change of the plan included. Only an answer to a question about a finding has it, and only when implement has something to change. */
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
  /** The run's checked pages may change: the reply may add or take off pages. An answer-only reply can only take pages off; a held reply never carries it. */
  pageChanges?: boolean;
}

/** The actions a reply may give, one at a time. */
const ACTS = ['resume', 'replay', 'skip', 'passOn'] as const;

const SPLIT_KEYS = ['contract', 'tasks', 'keep'];
const PLAN_SCHEMAS: Record<string, Joi.Schema> = planKeys;
/** Hidden by its own flag, not by the shape of the reply: a partActions reply may offer it. */
const PAGE_CHANGES = 'pageChanges';
const PLAN_KEYS = Object.keys(PLAN_SCHEMAS).filter((name) => name !== PAGE_CHANGES);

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
    'What implement has to change, a change of the plan included. Give it only when implement has something to change: a ruled-out finding with nothing to change closes without one, and a finding that holds needs none when the finding alone is enough',
  ),
};

/** The plan fields of a reply are all optional: a reply without them changes nothing. */
function planPart(stored: boolean): Record<string, Joi.Schema> {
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
  shape: Pick<ReplyShape, 'finding' | 'acts' | 'held' | 'partActions'>,
  stored = false,
): Joi.ObjectSchema {
  const keys = {
    ...ownKeys,
    ...planPart(stored),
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
      if (given.length < 2) return value;
      const text =
        given.length === 2 ? `${given[0]} and ${given[1]} cannot both be given` : 'only one action can be given';
      return helpers.message({ custom: text });
    });
}

/** Every field of the plan reply: the definition its stored kind is read with. */
const planReply = defineResult('plan_reply', schemaOf(['name', 'overview', 'questions', 'askPictures'], {}, true));

/**
 * The plan reply a run is asked for: a run that may not split is not told about tasks, one that is not a subtask is not
 * told about `needs`, `question`, `decisions` and `outOfScope`, an answer-only reply is told of nothing but the reply and the escalation,
 * and a held reply is told of the reply and the actions, with the part actions for a part. The kind is the same.
 * `pageChanges` is offered only with its flag: an answer-only reply with the flag may take pages off, and a held reply never offers it.
 */
export function planReplyFor(shape: ReplyShape): ResultDefinition {
  const noPlan = shape.partActions ? [...PLAN_KEYS, ...SPLIT_KEYS] : [];
  const noPages = shape.pageChanges ? [] : [PAGE_CHANGES];
  if (shape.held) {
    // A held reply passes the run on instead of escalating, so it is told of no escalation, and of no page change.
    const hiddenHeld = [...PLAN_KEYS, ...noPlan, 'requirements', 'escalate', PAGE_CHANGES];
    return { ...planReply, schema: schemaOf(hiddenHeld, shape) };
  }
  const hidden = shape.answerOnly
    ? [...PLAN_KEYS, ...noPlan, 'requirements', ...noPages]
    : [
        ...noPlan,
        'name',
        'overview',
        'questions',
        'askPictures',
        ...(shape.split ? [] : SPLIT_KEYS),
        ...(shape.subtask ? [] : ['needs', ...STARTER_FIELDS]),
        ...noPages,
      ];
  return { ...planReply, schema: schemaOf(hidden, shape) };
}

/** A reply that holds a plan or tasks. */
export function replyHasPlan(reply: PlanReplyResult): boolean {
  return Boolean(reply.plan?.length || reply.tasks?.length);
}
