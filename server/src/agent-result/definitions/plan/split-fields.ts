import Joi from 'joi';
import { CHANGE_KEY, type GitChange } from '../implementation/git-change';

/** One task of a split plan, as the planner writes it. */
export interface SplitTask {
  id: string;
  title: string;
  depends: string[];
  files: string[];
  proof: string;
  description: string;
  /** The ids of the requirements the task serves. */
  covers?: string[];
  /** The names of the mechanisms the task works in, from the Mechanisms section. */
  mechanisms?: string[];
  /** What the task's own change means. */
  change?: GitChange;
}

/** One decision of the contract: an interface, a name or a format, and the task that makes it. */
export interface ContractItem {
  id: string;
  text: string;
  /** The id of the task that makes the item. Empty in an item read from a contract written as text. */
  owner: string;
}

/** One capability of a split plan that must keep working, and the tasks that touch it. */
export interface SplitKeep {
  capability: string;
  proof: string;
  tasks: string[];
}

/** A second place a mechanism lists under `also done in` that the plan leaves apart, and why. */
export interface ApartPlace {
  file: string;
  why: string;
}

/** The `apart` key of a plan answer: the second places the plan keeps apart from the one path. */
export function apartKey(): Joi.ArraySchema {
  return Joi.array()
    .items(
      Joi.object({
        file: Joi.string().required().description('The file of the second place, as its mechanism lists it'),
        why: Joi.string().required().description('Why the plan leaves it apart: one line'),
      }),
    )
    .default([])
    .description(
      'A second place a mechanism lists under `also done in` that the plan leaves apart, and why; [] when none',
    );
}

/** The fields of an answer that splits the run into subtasks. They are empty in an answer that does not split. */
export interface SplitFields {
  contract: ContractItem[];
  tasks: SplitTask[];
  keep: SplitKeep[];
}

export const list = (): Joi.ArraySchema => Joi.array().items(Joi.string());

/** The `covers` key of a plan answer: the requirement ids each plan item serves. */
export function coversKey(): Joi.ArraySchema {
  return Joi.array()
    .items(list())
    .default([])
    .description('One list of requirement ids per plan item, same order; [] when the plan has no list');
}

/** The `mechanism` key of a plan answer: the mechanism name each plan item works in. */
export function mechanismKey(): Joi.ArraySchema {
  return list().default([]).description('One mechanism name per plan item, same order, from the Mechanisms section');
}

/** The schema of one task of a split plan. A run asked for its tasks requires the change of each; a stored task may have none. */
export function taskSchema(asked = false): Joi.ObjectSchema {
  return Joi.object({
    id: Joi.string().required().description('A short slug'),
    title: Joi.string().required(),
    depends: list().default([]).description('Ids of the tasks done first'),
    files: list()
      .required()
      .description(
        'Every file it changes; with several repositories, start each file with its repository: <repository>/README.md',
      ),
    proof: Joi.string().required().description('The test or check that proves it'),
    description: Joi.string().required().description('What the task does, kept whole'),
    covers: list().default([]).description('Ids of the requirements the task serves'),
    mechanisms: list()
      .default([])
      .description('Names of the mechanisms the task works in, from the Mechanisms section'),
    change: asked ? CHANGE_KEY.required() : CHANGE_KEY,
  });
}

function itemSchema(): Joi.ObjectSchema {
  return Joi.object({
    id: Joi.string().required().description('A short slug'),
    text: Joi.string().required().description('The decision, kept whole'),
    owner: Joi.string().required().description('The id of the task that makes it'),
  });
}

/** The contract key of a stored result: it also reads the text entries of a run planned before, as items with no owner. */
export function storedContractKey(): Joi.ArraySchema {
  const text = Joi.string().custom((entry: string): ContractItem => ({ id: '', text: entry, owner: '' }));
  return Joi.array().items(Joi.alternatives().try(itemSchema(), text)).default([]);
}

/** The `contract` key of a reply that gives the items of the tasks it adds, with no default. */
export function contractKey(): Joi.ArraySchema {
  return Joi.array()
    .items(itemSchema())
    .description('one decision every subtask follows per item; the text keeps its line breaks');
}

/** The `keep` key of a reply that gives the kept capabilities of the tasks it adds, with no default. */
export function keepKey(): Joi.ArraySchema {
  return Joi.array()
    .items(
      Joi.object({
        capability: Joi.string().required(),
        proof: Joi.string().required().description('Its test, or "new <test>"'),
        tasks: list().required().description('Ids of the tasks it touches'),
      }),
    )
    .description('capabilities that only need their test rerun');
}

/** The schema keys of a split answer, shared by `plan` and `plan_improve`. A run asked for its tasks requires the change of each. */
export function splitKeys(asked = false): Record<string, Joi.Schema> {
  return {
    contract: contractKey().default([]),
    tasks: Joi.array().items(taskSchema(asked)).default([]).description('the tasks, and no plan'),
    keep: keepKey().default([]),
  };
}

/** The keys of an answer, or only the ones the run can use: the split keys leave out a run that may not split. */
export function keysFor(keys: Record<string, Joi.Schema>, hidden: string[]): Record<string, Joi.Schema> {
  return Object.fromEntries(Object.entries(keys).filter(([name]) => !hidden.includes(name)));
}
