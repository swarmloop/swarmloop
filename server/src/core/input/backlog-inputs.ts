import Joi from 'joi';
import type { MergeMode } from '../../contract/backlog/backlog';

/** The merge modes of a backlog; the spec fails when this list drifts from `MergeMode`. */
export const MERGE_MODES = ['green', 'ok'] as const satisfies readonly MergeMode[];

const BACKLOG_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const text = Joi.string().trim().min(1);
const strings = Joi.array().items(Joi.string().allow(''));

export const taskSlug = Joi.string().min(1);
export const milestoneNumber = Joi.number().integer().min(1);
/** The id of a decision as the chat and the planner name it, `#<id>`. */
export const decisionId = Joi.number().integer().min(1);
/** The milestone word of a backlog read: a milestone's number, `items` or `all`. */
export const shownMilestone = Joi.alternatives(milestoneNumber, Joi.string().valid('items', 'all'));
export const revision = Joi.number().integer().min(0);
export const position = Joi.number().integer().min(0);
export const requirementRef = Joi.string().min(1);

/** The fields of a task that a person or the planner writes, all optional. */
const taskFields = {
  repositories: strings,
  covers: strings,
  depends: strings,
  files: strings,
  proof: strings,
  attachments: strings,
  manual: Joi.boolean(),
  fixesMain: Joi.string().allow(null),
  tunesChecks: Joi.string().allow(null),
  milestone: milestoneNumber.allow(null),
};

export const createBacklogBody = Joi.object({
  name: Joi.string().pattern(BACKLOG_NAME).required(),
  repositories: strings.required(),
  readOnly: Joi.array().items(Joi.string().valid(Joi.in('...repositories'))),
  mergeMode: Joi.string()
    .valid(...MERGE_MODES)
    .required(),
}).required();

export const proposeMilestoneBody = Joi.object({
  title: text.required(),
  goal: Joi.string().allow('').required(),
}).required();

export const moveMilestoneBody = Joi.object({ after: milestoneNumber.allow(null).required() }).required();

export const addRequirementsBody = Joi.object({ texts: Joi.array().items(text).min(1).required() }).required();

export const addRepositoryBody = Joi.object({ repository: text.required(), readOnly: Joi.boolean() }).required();

export const repositoryAccessBody = Joi.object({
  repository: text.required(),
  readOnly: Joi.boolean().required(),
}).required();

/** A decision of at most 400 characters: two rules are two decisions. `milestone` holds it until that milestone is accepted. */
export const recordDecisionBody = Joi.object({
  text: text.max(400).required(),
  milestone: milestoneNumber,
  replaces: Joi.array().items(decisionId),
}).required();

export const endDecisionBody = Joi.object({
  decision: decisionId.required(),
  andOlder: Joi.boolean(),
  reason: text.required(),
}).required();

export const closeRequirementBody = Joi.object({ evidence: text.required() }).required();

export const addTaskBody = Joi.object({
  id: taskSlug.required(),
  title: text.required(),
  description: text.required(),
  ...taskFields,
});

/** A list of tasks to add, at least one; the planner's turn gives it its own task object, with prompt words. */
export const tasksOf = (task: Joi.ObjectSchema): Joi.ArraySchema => Joi.array().items(task).min(1);

export const addTasksBody = tasksOf(addTaskBody).required();

/** Every field of a task change except `expectedRevision`; `manual` and the fixes stay out, as in the contract. */
export const changeTaskFields = {
  title: text,
  description: text,
  repositories: taskFields.repositories,
  covers: taskFields.covers,
  depends: taskFields.depends,
  files: taskFields.files,
  proof: taskFields.proof,
  attachments: taskFields.attachments,
  milestone: taskFields.milestone,
  position,
};

export const changeTaskBody = Joi.object({ ...changeTaskFields, expectedRevision: revision }).required();

export const addItemBody = Joi.object({
  id: taskSlug.required(),
  title: text.required(),
  description: text.required(),
}).required();

export const moveItemBody = Joi.object({ milestone: milestoneNumber.required() }).required();
