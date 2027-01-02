import Joi from 'joi';
import type { PageChange } from '../../../contract/backlog/plan-chat';
import type { ColorScheme } from '../../../contract/documents/run-files';
import { defineResult, type ResultDefinition } from '../../result-definition';
import type { Need } from './research';
import { CHANGE_KEY, type GitChange } from '../implementation/git-change';
import { starterKeys, type OutOfScope, type StarterDecision } from '../starter/fields';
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

/** A picture the plan draws of a page, or of one state of it, as one HTML file the run keeps beside its renders. */
export interface PlanDrawing {
  page: string;
  state?: string;
  html: string;
}

/** What the plan step hands to the server: one checklist, the questions a person must answer, or a split into tasks. */
export interface PlanResult extends SplitFields {
  summary: string[];
  plan: string[];
  /** One list of requirement ids per plan item, in the order of the plan. */
  covers?: string[][];
  /** The mechanism each plan item works in, in the order of the plan. */
  mechanism?: string[];
  /** The second places of the mechanisms the plan keeps apart, with why; a stored plan may have none. */
  apart?: ApartPlace[];
  /** What the change means, for its branch, commit and merge request title; a stored plan may have none. */
  change?: GitChange;
  questions: string[];
  /** A short explanation for the person, sent in place of a plan to ask for the OK of pictures again; a stored plan has none. */
  askPictures?: string;
  name?: string;
  overview?: string;
  needs?: Need[];
  question?: string;
  decisions?: StarterDecision[];
  outOfScope?: OutOfScope[];
  drawings?: PlanDrawing[];
  /** The pictures the person gave as the approved look of a page, each with the page and the colour scheme it shows; a stored plan may name no scheme. */
  approvedLooks?: {
    page: string;
    picture: string;
    scheme?: ColorScheme;
    state?: string;
    width?: number;
    height?: number;
  }[];
  /** The pages of this run's checks the plan adds or takes off, each with its reason; a stored plan may have none. */
  pageChanges?: PageChange[];
}

const filled = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/** A name a path is built from: lowercase letters, digits and "-", starting with a letter or a digit. */
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** The rule of a plan answer: a checklist, questions or a split, and only one of them. */
export function planShapeError(value: Partial<PlanResult>): string | null {
  const asks = value.askPictures?.trim() ? 1 : 0;
  const chosen = [value.plan, value.questions, value.tasks].filter(filled).length + asks;
  if (chosen === 1) return null;
  return asks > 0
    ? 'askPictures is sent in place of plan, questions and tasks'
    : 'exactly one of plan, questions and tasks must be filled in';
}

/** The `pageChanges` key of a plan or plan-improve answer: the pages of this run's checks to add or take off, each with its reason. */
export function pageChangesKey(): Joi.ArraySchema {
  return Joi.array()
    .items(
      Joi.object({
        page: Joi.string().required().description('The name of the page, as the screens name it'),
        action: Joi.string()
          .valid('add', 'remove')
          .required()
          .description('add to check the page, or remove to take it off'),
        reason: Joi.string().required().description('Why the page is added or taken off, in plain words'),
      }),
    )
    .description(
      "The pages of this run's checks to add or take off, one per entry, each with its reason; a page is added only when the brief or the person's message asks for it; leave out when none",
    );
}

const keys = {
  summary: Joi.array().items(Joi.string()).required().description('Why this checklist, one line per entry'),
  plan: Joi.array()
    .items(Joi.string())
    .default([])
    .description('The checklist, one item per entry, each ending with its files and proof'),
  questions: Joi.array()
    .items(Joi.string())
    .default([])
    .description('Questions for a person, one per entry, instead of a plan'),
  askPictures: Joi.string().description(
    'A short explanation for the person, to ask for the OK of the pictures again, sent instead of a plan, questions or tasks',
  ),
  name: Joi.string().description('A name for the plan'),
  overview: Joi.string().description('A short overview of the plan'),
  needs: Joi.array()
    .items(
      Joi.object({
        id: Joi.string().required().description('Sibling task id'),
        what: Joi.string().required().description('What it needs from that task'),
      }),
    )
    .description('Sibling tasks this task waits for; leave out when none'),
  drawings: Joi.array()
    .items(
      Joi.object({
        page: Joi.string()
          .pattern(SLUG)
          .required()
          .description('The name of the page the drawing shows: lowercase letters, digits and "-"'),
        state: Joi.string()
          .pattern(SLUG)
          .description('The state of the page the drawing shows, as a slug; left out for the whole page'),
        html: Joi.string()
          .required()
          .description(
            'The drawing as one HTML file; it is a file of the run beside its renders and never of the repository',
          ),
      }),
    )
    .description(
      'The pictures the plan draws of the pages it checks, as one HTML file each, to be rendered and approved; leave out when none',
    ),
  approvedLooks: Joi.array()
    .items(
      Joi.object({
        page: Joi.string()
          .pattern(SLUG)
          .required()
          .description('The name of the page the picture shows: lowercase letters, digits and "-"'),
        picture: Joi.string().required().description('The picture path as the Attachments section lists it'),
        scheme: Joi.string()
          .valid('light', 'dark')
          .description("The colour scheme the picture shows: light or dark, one of the project's screens schemes"),
        state: Joi.string()
          .pattern(SLUG)
          .description(
            'The state of the page the picture shows, as a slug (an open tab, list, menu, dialog, drawer or hover); left out for the whole page',
          ),
        width: Joi.number()
          .integer()
          .positive()
          .description(
            'The width a drawn picture shows, in pixels; given with height, and left out for a person picture',
          ),
        height: Joi.number()
          .integer()
          .positive()
          .description(
            'The height a drawn picture shows, in pixels; given with width, and left out for a person picture',
          ),
      }).and('width', 'height'),
    )
    .description(
      'The pictures the person gave as the approved look of a page (a file attached to the task or to its epic), by their path in the Attachments section, each with the page it shows; such a page is not drawn: its picture is its look.',
    ),
  pageChanges: pageChangesKey(),
  covers: coversKey(),
  mechanism: mechanismKey(),
  apart: apartKey(),
  change: CHANGE_KEY,
  ...starterKeys(),
  ...splitKeys(),
};

function schemaOf(hidden: string[], stored = false): Joi.ObjectSchema {
  // A field a run was not asked for is not described to it. An answer that sends one is told by the step's own check.
  const used = stored
    ? { ...keys, ...starterKeys(true), contract: storedContractKey(), mockups: Joi.any().strip() }
    : { ...keys, change: CHANGE_KEY.required(), ...splitKeys(true) };
  return Joi.object(keysFor(used, hidden))
    .unknown(hidden.length > 0)
    .custom((value: PlanResult, helpers) => {
      if (hidden.includes('questions') && filled(value.questions)) {
        return helpers.message({ custom: 'questions: send `question` instead' });
      }
      if (hidden.includes('askPictures') && value.askPictures !== undefined) {
        return helpers.message({ custom: 'askPictures: no picture is asked for here' });
      }
      const error = filled(value.needs) || value.question?.trim() ? null : planShapeError(value);
      return error ? helpers.message({ custom: error }) : value;
    });
}

/** The schema keys of a plan answer, which the planner's reply builds on. */
export { keys as planKeys };

const SPLIT_KEYS = ['contract', 'tasks', 'keep'];

/** Every field of the plan result: the definition its stored kind is read with. */
export const plan = defineResult('plan', schemaOf([], true));

/** The fields only a subtask is told about: what it hands back to the run that started it. */
export const STARTER_FIELDS = Object.keys(starterKeys());

/**
 * The plan result a run is asked for: a run that may not split is not told about tasks, a project without screens is
 * not told about `drawings` and `approvedLooks`, nor about `askPictures` unless a person or a planner approves, a run whose checked pages may change is told about `pageChanges`, a
 * run that is not a subtask is not told about `needs`, `question`, `decisions` and `outOfScope`, a subtask asks
 * `question` in place of `questions`, and none is told about the name and overview the stored result may hold. The
 * kind is the same.
 */
export function planFor(shape: {
  split: boolean;
  subtask: boolean;
  screens?: boolean;
  /** A person or a planner approves the pictures: the run may ask for their OK again. */
  approves?: boolean;
  pageChanges?: boolean;
}): ResultDefinition {
  const hidden = [
    'name',
    'overview',
    ...(shape.screens ? [] : ['drawings', 'approvedLooks']),
    ...(shape.screens && shape.approves ? [] : ['askPictures']),
    ...(shape.pageChanges ? [] : ['pageChanges']),
    ...(shape.split ? [] : SPLIT_KEYS),
    ...(shape.subtask ? ['questions'] : ['needs', ...STARTER_FIELDS]),
  ];
  return { ...plan, schema: schemaOf(hidden) };
}

/** An answer read through `planFor`, with the fields it was not asked for as empty as the stored result has them. */
export function completePlan(value: Partial<PlanResult>): PlanResult {
  const known = Object.fromEntries(Object.entries(value).filter(([name]) => Object.hasOwn(keys, name)));
  return {
    summary: [],
    plan: [],
    covers: [],
    mechanism: [],
    apart: [],
    questions: [],
    contract: [],
    tasks: [],
    keep: [],
    ...known,
  };
}
