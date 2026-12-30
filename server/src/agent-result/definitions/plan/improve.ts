import Joi from 'joi';
import { defineResult, type ResultDefinition } from '../../result-definition';
import type { PageChange } from '../../../contract/backlog/plan-chat';
import type { Requirement } from '../../../contract/documents/requirement-list';
import { CHANGE_KEY, type GitChange } from '../implementation/git-change';
import { pageChangesKey } from './plan';
import {
  apartKey,
  coversKey,
  keysFor,
  mechanismKey,
  splitKeys,
  storedContractKey,
  type ApartPlace,
  type SplitFields,
} from './split-fields';

/** What plan-improve hands to the server: the checked checklist or the checked split. An empty plan keeps the stored one. */
export interface PlanImproveResult extends SplitFields {
  summary: string[];
  plan: string[];
  /** One list of requirement ids per plan item, in the order of the plan. */
  covers?: string[][];
  /** The mechanism each plan item works in, in the order of the plan. */
  mechanism?: string[];
  /** The second places of the mechanisms the plan keeps apart, with why; a stored result may have none. */
  apart?: ApartPlace[];
  /** What the change means, for its branch, commit and merge request title; a stored result may have none. */
  change?: GitChange;
  /** The requirements added or corrected, with the reason in the summary. */
  requirements?: Requirement[];
  /** The pages of this run's checks the result adds or takes off, each with its reason; a stored result may have none. */
  pageChanges?: PageChange[];
}

const SPLIT_KEYS = ['contract', 'tasks', 'keep'];

const keys = {
  summary: Joi.array().items(Joi.string()).required().description('Why, one line per entry'),
  plan: Joi.array()
    .items(Joi.string())
    .default([])
    .description('The full corrected checklist, one per entry; [] keeps the plan, or when you split'),
  covers: coversKey(),
  mechanism: mechanismKey(),
  apart: apartKey(),
  change: CHANGE_KEY,
  pageChanges: pageChangesKey(),
  requirements: Joi.array()
    .items(
      Joi.object({
        id: Joi.string().required().description('The id of the requirement'),
        text: Joi.string().required().description('The requirement'),
      }),
    )
    .default([])
    .description('Only the requirements you add or whose text you correct; [] when the list is right'),
  ...splitKeys(),
};

function schemaOf(hidden: string[], stored = false): Joi.ObjectSchema {
  const used = stored
    ? { ...keys, contract: storedContractKey() }
    : { ...keys, change: CHANGE_KEY.required(), ...splitKeys(true) };
  // Only a run that may not split takes an unknown key: a field it was not asked for is refused, as in a split run.
  return Joi.object(keysFor(used, hidden))
    .unknown(hidden.some((name) => SPLIT_KEYS.includes(name)))
    .custom((value: Partial<PlanImproveResult>, helpers) =>
      value.plan?.length && value.tasks?.length
        ? helpers.message({ custom: 'plan and tasks cannot both be filled in' })
        : value,
    );
}

/** Every field of the plan-improve result: the definition its stored kind is read with. */
export const planImprove = defineResult('plan_improve', schemaOf([], true));

/**
 * The plan-improve result a run is asked for: a run that may not split is not told about tasks, and a run whose checked
 * pages may change is told about `pageChanges`.
 */
export function planImproveFor(split: boolean, shape: { pageChanges?: boolean } = {}): ResultDefinition {
  const hidden = [...(split ? [] : SPLIT_KEYS), ...(shape.pageChanges ? [] : ['pageChanges'])];
  return { ...planImprove, schema: schemaOf(hidden) };
}

/** An answer read through `planImproveFor`, with the fields it was not asked for as empty as the stored result has them. */
export function completePlanImprove(value: Partial<PlanImproveResult>): PlanImproveResult {
  const known = Object.fromEntries(Object.entries(value).filter(([name]) => Object.hasOwn(keys, name)));
  return {
    summary: [],
    plan: [],
    covers: [],
    mechanism: [],
    apart: [],
    requirements: [],
    contract: [],
    tasks: [],
    keep: [],
    ...known,
  };
}
