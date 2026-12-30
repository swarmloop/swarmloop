import Joi from 'joi';
import type { AddTaskBody, ChangeTaskBody, RepositoryAccessBody } from '../../contract/commands/backlog-actions';
import type { AnswerSource } from '../../contract/api';
import {
  addItemBody,
  addRequirementsBody,
  addTaskBody,
  addTasksBody,
  changeTaskFields,
  closeRequirementBody,
  decisionId,
  endDecisionBody,
  milestoneNumber,
  moveItemBody,
  position,
  proposeMilestoneBody,
  recordDecisionBody,
  repositoryAccessBody,
  requirementRef,
  revision,
  taskSlug,
  tasksOf,
} from '../../core/input/backlog-inputs';
import { requiredBy } from '../required-by';
import { defineResult } from '../result-definition';
import type { Described } from '../result-prompt';

/** One answer to an open question of a run. */
export interface TurnAnswer {
  kind?: string;
  id?: string;
  body: string;
}

interface Reasoned {
  /** One line that says why; an `answerRun`, a `passQuestion`, a `recordDecision` or an `endDecision` shows it to the person as an info line. A `passQuestion` and an `endDecision` need it. */
  reason?: string;
}

/** The typed actions of a planner turn: b01's actions except the owner's alone, and the commands a person sends to a run. */
export type BacklogTurnAction = Reasoned &
  (
    | { action: 'proposeMilestone'; title: string; goal: string }
    | { action: 'acceptMilestone'; milestone: number }
    | { action: 'deleteMilestone'; milestone: number }
    | { action: 'addRequirements'; milestone: number; texts: string[] }
    | {
        action: 'recordDecision';
        text: string;
        milestone?: number;
        replaces?: number[];
        personMessage?: number;
      }
    | { action: 'endDecision'; decision: number; andOlder?: boolean }
    | { action: 'addTasks'; tasks: AddTaskBody[] }
    | ({ action: 'changeTask'; task: string; revision: number } & Omit<ChangeTaskBody, 'expectedRevision'>)
    | { action: 'deleteTask'; task: string; revision: number }
    | { action: 'skipBacklogTask'; task: string }
    | { action: 'addItem'; id: string; title: string; description: string }
    | { action: 'moveItem'; task: string; milestone: number }
    | { action: 'dropItem'; task: string }
    | { action: 'pause' }
    | { action: 'unpause' }
    | ({ action: 'setRepositoryAccess' } & RepositoryAccessBody)
    | { action: 'closeRequirement'; id: string; evidence: string }
    | { action: 'answerRun'; run: string; answers: TurnAnswer[]; source: AnswerSource; personMessage?: number }
    | { action: 'passQuestion'; run: string; question?: string }
    | { action: 'planChat'; run: string; message: string }
    | { action: 'resume'; run: string }
    | { action: 'replay'; run: string; step: string; instruction: string }
    | { action: 'rebase'; run: string }
    | { action: 'skipTask'; run: string; task: string }
    | { action: 'stop'; run: string }
    | { action: 'offerRun'; milestone?: number; task?: string }
  );

/** An action that sends a command to a run, as a person does. */
export type RunAction = Extract<BacklogTurnAction, { run: string }>;

/** The offer of a start only the owner takes: the planner puts its button on its message, and the owner presses it. */
export type OfferRun = Extract<BacklogTurnAction, { action: 'offerRun' }>;

export function isRunAction(action: object): action is RunAction {
  return 'run' in action;
}

/** What a planner turn hands to the server: a message for the person, and the actions it asks for. */
export interface BacklogTurnResult {
  say: string;
  actions: BacklogTurnAction[];
}

const reason = Joi.string();

/** An action on a backlog target: the target fields, then the body of the action from the shared input schemas. */
const onBacklog = (targets: Joi.PartialSchemaMap, body?: Joi.ObjectSchema): Joi.ObjectSchema =>
  (body ? Joi.object(targets).concat(body) : Joi.object(targets)).keys({ reason });

/** An action that sends a command to a run or offers one; its own schema is its only rule. */
const onRun = (fields: Joi.PartialSchemaMap): Joi.ObjectSchema => Joi.object({ ...fields, reason });

const runKey = Joi.string();
const answers = Joi.array().items(Joi.object({ kind: Joi.string(), id: Joi.string(), body: Joi.string().required() }));
const answerSource = Joi.string().valid('planner', 'person');
const personMessage = Joi.number().integer();
const runTask = Joi.string();
const question = Joi.string();
const message = Joi.string();
const step = Joi.string();
const instruction = Joi.string();

/** The fields of each action, in the order the prompt lists them: what it needs has presence required. */
const ACTIONS: Record<BacklogTurnAction['action'], Joi.ObjectSchema> = {
  proposeMilestone: onBacklog({}, proposeMilestoneBody),
  acceptMilestone: onBacklog({ milestone: milestoneNumber.required() }),
  deleteMilestone: onBacklog({ milestone: milestoneNumber.required() }),
  addRequirements: onBacklog({ milestone: milestoneNumber.required() }, addRequirementsBody),
  recordDecision: onBacklog({ personMessage }, recordDecisionBody),
  endDecision: Joi.object({ decision: decisionId.required(), andOlder: Joi.boolean(), reason: reason.required() }),
  addTasks: onBacklog({ tasks: addTasksBody.required() }),
  changeTask: onBacklog({ task: taskSlug.required(), revision: revision.required(), ...changeTaskFields }),
  deleteTask: onBacklog({ task: taskSlug.required(), revision: revision.required() }),
  skipBacklogTask: onBacklog({ task: taskSlug.required() }),
  addItem: onBacklog({}, addItemBody),
  moveItem: onBacklog({ task: taskSlug.required() }, moveItemBody),
  dropItem: onBacklog({ task: taskSlug.required() }),
  pause: onBacklog({}),
  unpause: onBacklog({}),
  setRepositoryAccess: onBacklog({}, repositoryAccessBody),
  closeRequirement: onBacklog({ id: requirementRef.required() }, closeRequirementBody),
  answerRun: onRun({
    run: runKey.required(),
    answers: answers.required(),
    source: answerSource.required(),
    personMessage,
  }),
  passQuestion: Joi.object({ run: runKey.required(), reason: reason.required(), question }),
  planChat: onRun({ run: runKey.required(), message: message.required() }),
  resume: onRun({ run: runKey.required() }),
  replay: onRun({ run: runKey.required(), step: step.required(), instruction: instruction.required() }),
  rebase: onRun({ run: runKey.required() }),
  skipTask: onRun({ run: runKey.required(), task: runTask.required() }),
  stop: onRun({ run: runKey.required() }),
  offerRun: onRun({ milestone: milestoneNumber, task: runTask }),
};

/** What each action needs, and what it may also give (`reason` too, where it is not needed), read from its schema. */
function fieldsOf(wanted: (presence: string | undefined) => boolean): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(ACTIONS).map(([name, schema]) => [
      name,
      Object.entries((schema.describe() as Described).keys ?? {})
        .filter(([, field]) => wanted(field.flags?.presence))
        .map(([key]) => key),
    ]),
  );
}
const REQUIRED = fieldsOf((presence) => presence === 'required');
const TAKES = fieldsOf((presence) => presence !== 'required');

const text = (description: string): Joi.StringSchema => Joi.string().description(description);

const taskField = (key: string, description: string): Joi.Schema => addTaskBody.extract(key).description(description);

/** The field of a body schema as the flat action object takes it: optional, with its description. */
const optionalOf = (body: Joi.ObjectSchema, key: string, description: string): Joi.Schema =>
  body.extract(key).optional().description(description);

const DESCRIPTIONS = {
  repositories: 'The repositories of the backlog the task changes',
  covers: 'The requirements the task covers, like M1.R2',
  depends:
    'The tasks or requirements it waits for; a task that has started takes a changeTask that gives depends alone, as the whole list it keeps, and its run waits for each task of it that is not settled',
  files: 'The files it changes; with several repositories, start each file with its repository: <repository>/README.md',
  proof:
    "The tests or checks that prove it, each one something the task's own run can check (a test, a check command or a CI job of its repository); never git, which a planner turn does not have",
  attachments:
    'The ids of the files that go on the task, as the chat message or the task shows them; an id may also be a picture of a run, `<run key>:<file>`, as the `pictures:` line of a task shows it; a change gives the whole list the task keeps',
};

/** The flat object of every field an action may carry: the field schemas of the actions, with the prompt's words. */
const action = requiredBy(
  Joi.object({
    action: Joi.string()
      .valid(...Object.keys(ACTIONS))
      .required()
      .description('The action to take; the fields it needs are listed under it'),
    reason: text(
      'One line that says why. For answerRun, passQuestion, recordDecision and endDecision it is shown to the person as an info line. passQuestion and endDecision need it',
    ),
    title: changeTaskFields.title.description('The title'),
    description: changeTaskFields.description.description('The brief of the task'),
    repositories: optionalOf(addTaskBody, 'repositories', DESCRIPTIONS.repositories),
    covers: optionalOf(addTaskBody, 'covers', DESCRIPTIONS.covers),
    depends: optionalOf(addTaskBody, 'depends', DESCRIPTIONS.depends),
    files: optionalOf(addTaskBody, 'files', DESCRIPTIONS.files),
    proof: optionalOf(addTaskBody, 'proof', DESCRIPTIONS.proof),
    attachments: optionalOf(addTaskBody, 'attachments', DESCRIPTIONS.attachments),
    milestone: milestoneNumber.description(
      'The number of the milestone; acceptMilestone, deleteMilestone: the milestone to accept, or to delete with its requirements and its tasks. recordDecision: the milestone whose acceptance ends the decision, when it holds only until then. offerRun: the proposed milestone, or the task, whose start button the owner gets on your message; one of the two',
    ),
    goal: optionalOf(proposeMilestoneBody, 'goal', 'proposeMilestone: the goal of the milestone'),
    texts: optionalOf(addRequirementsBody, 'texts', 'addRequirements: one requirement per entry'),
    tasks: tasksOf(
      Joi.object({
        id: taskField('id', "The task's slug: lowercase letters, digits and dashes"),
        fixesMain: taskField('fixesMain', 'The repository whose red main the task fixes'),
        tunesChecks: taskField(
          'tunesChecks',
          'The repository whose checks and CI the task tunes, as its checks-report event names it',
        ),
        manual: taskField('manual', 'The task merges only on the owner OK'),
        title: taskField('title', 'The title; the server refuses a new task without it'),
        description: taskField('description', 'The brief of the task; the server refuses a new task without it'),
        repositories: optionalOf(addTaskBody, 'repositories', DESCRIPTIONS.repositories),
        covers: optionalOf(addTaskBody, 'covers', DESCRIPTIONS.covers),
        depends: optionalOf(addTaskBody, 'depends', DESCRIPTIONS.depends),
        files: optionalOf(addTaskBody, 'files', DESCRIPTIONS.files),
        proof: optionalOf(addTaskBody, 'proof', DESCRIPTIONS.proof),
        attachments: optionalOf(addTaskBody, 'attachments', DESCRIPTIONS.attachments),
        milestone: taskField('milestone', 'The number of the milestone'),
      }).unknown(false),
    ).description('addTasks: the tasks to add'),
    task: taskSlug.description(
      'changeTask, deleteTask, skipBacklogTask, moveItem, dropItem: the task id; skipTask: the id of the run task; offerRun: the task, or the proposed milestone, whose start button the owner gets on your message; one of the two',
    ),
    revision: revision.description(
      'changeTask, deleteTask: the revision of the task as your brief shows it; a task that changed since is refused with the task as it is now. A task added earlier in the same answer is at revision 0',
    ),
    position: position.description(
      'changeTask: the 0-based place the task takes among the tasks of its group (its milestone, or the items with none) as your brief lists them; a task never goes above a task it depends on, nor below one that depends on it',
    ),
    id: requirementRef.description('addItem: the item id; closeRequirement: the requirement, like M1.R2'),
    text: optionalOf(
      recordDecisionBody,
      'text',
      'recordDecision: one rule of at most 400 characters; two rules are two decisions',
    ),
    replaces: optionalOf(
      recordDecisionBody,
      'replaces',
      'recordDecision: the ids (#n) of the decisions this one takes the place of; they end at once',
    ),
    decision: decisionId.description('endDecision: the id (#n) of the decision to end'),
    andOlder: optionalOf(
      endDecisionBody,
      'andOlder',
      'endDecision: true ends the open old lines up to this decision, and works on an old line only',
    ),
    evidence: optionalOf(closeRequirementBody, 'evidence', 'closeRequirement: what shows the requirement is met'),
    run: runKey.description(
      "answerRun, passQuestion, planChat, resume, replay, rebase, skipTask, stop: the run by its key; a task's run or any run below it, such as a part of an epic",
    ),
    question: question.description(
      "passQuestion: pass a run's question to the person; the id of the question, or leave it out to pass every question of the run you hold",
    ),
    answers: answers.description(
      'answerRun: one answer per open question with its kind and id, or one answer with only a body, which answers every open question of the run',
    ),
    source: answerSource.description(
      "answerRun: who decided the answer: 'planner' for your own decision, 'person' for the person's words relayed as they wrote them",
    ),
    personMessage: personMessage.description(
      "answerRun or recordDecision, only when the words are the person's: the id (#n) of the person's message of this turn that holds them; the server refuses one that names none. Leave it out for your own words",
    ),
    message: message.description('planChat: the message for the planner of the run'),
    step: step.description('replay: replay a run from a step with an instruction; the step to start from'),
    instruction: instruction.description('replay: what the step starts with, as a person writes it in Replay'),
    repository: optionalOf(
      repositoryAccessBody,
      'repository',
      'setRepositoryAccess: the repository of the backlog whose access it sets',
    ),
    readOnly: optionalOf(
      repositoryAccessBody,
      'readOnly',
      'setRepositoryAccess: true marks the repository read only, false marks it written',
    ),
  }).unknown(false),
  'action',
  REQUIRED,
  TAKES,
);

export const backlogTurn = defineResult(
  'backlog_turn',
  Joi.object({
    say: Joi.string()
      .empty('')
      .default('')
      .description(
        'A message for the person in plain words, markdown where it helps. No JSON, no field names, no ids of the system. May be empty',
      ),
    actions: Joi.array()
      .items(action)
      .default([])
      .description('The actions for the server to apply, in order; [] when there are none'),
  }),
);
