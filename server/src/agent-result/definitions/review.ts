import Joi from 'joi';
import { STORED_REVIEWERS } from '../../contract/steps/steps';
import { defineResult } from '../result-definition';
import type { ResultDefinition } from '../result-definition';
import { QUESTION } from './starter/fields';

/** The mark of one requirement of the Requirements list. */
export interface RequirementMark {
  id: string;
  status: 'met' | 'partial' | 'missing';
  note: string;
}

/** What one code reviewer hands to the server. */
export interface ReviewResult {
  decision: 'ok' | 'return';
  review: string;
  summary: string[];
  /** Only the requirements review has it: where each required behavior already is in the tree. */
  met?: string[];
  /** Only the requirements review has it: one mark for each id of the Requirements list. */
  requirements?: RequirementMark[];
  /** Only a reviewer with named sections has it: one entry per section, `checked` or its findings. */
  sections?: Record<string, string>;
  /** What the diff did not change: no finding of a section, a note for the backlog planner. */
  notes?: string[];
  /** Only a reviewer that saw implement's answer to its last finding gives it. */
  reason?: string;
  /** One choice the reviewer cannot settle from the brief, the requirements, the plan and the decisions. */
  question?: string;
}

const REQUIREMENT_MARK = Joi.object({
  id: Joi.string().required(),
  status: Joi.string().valid('met', 'partial', 'missing').required(),
  note: Joi.string().required().description('What the diff does for it, or what is missing'),
});

/** The named sections of a reviewer that has them. Each one is answered in the result, as `checked` or its findings. */
export const REVIEW_SECTIONS: Readonly<Record<string, readonly string[]>> = {
  code: ['quality', 'security', 'architecture'],
  behavior: ['regressions', 'performance'],
};

/** True when a section found nothing. Any other text is that section's findings. */
export function isChecked(text: string): boolean {
  return text.trim() === 'checked';
}

/** The sections of a reviewer: each one required in the answer, and optional in a stored result an older run wrote. */
function sectionsSchema(sections: readonly string[], required: boolean): Joi.ObjectSchema {
  const entry = Joi.string().description('checked when this section found nothing; else its findings');
  return Joi.object(Object.fromEntries(sections.map((section) => [section, required ? entry.required() : entry])))
    .required()
    .description(`One entry for each section: ${sections.join(', ')}`);
}

function reviewSchema(name: string, required: boolean): Joi.ObjectSchema {
  const requirements = name === 'requirements';
  const fields: Joi.SchemaMap = {
    decision: Joi.string()
      .valid('ok', 'return')
      .required()
      .description('ok when this angle passes; return when a broken behavior must be fixed first'),
    review: Joi.string()
      .required()
      .description(
        requirements
          ? 'Your review in Markdown, ending with the summary list; on return it names every requirement that is not met'
          : 'Your review in Markdown, ending with the summary list; on return it names one broken behavior',
      ),
    summary: Joi.array()
      .items(Joi.string())
      .required()
      .description(
        requirements
          ? 'The summary list, one line per entry; what you checked'
          : 'The summary list, one line per entry; what you checked, or the marks of the input list',
      ),
    notes: Joi.array()
      .items(Joi.string())
      .default([])
      .description('what the diff did not change goes here, for the backlog planner'),
    question: QUESTION,
  };
  const sections = REVIEW_SECTIONS[name];
  if (requirements) {
    return Joi.object({
      ...fields,
      met: Joi.array().items(Joi.string()).description('where each required behavior already is'),
      requirements: Joi.array()
        .items(REQUIREMENT_MARK)
        .description('One entry for each id of the Requirements list, with its mark'),
    });
  }
  return Joi.object(sections ? { ...fields, sections: sectionsSchema(sections, required) } : fields);
}

/** A decision ok is refused while a section of the result holds a finding: a finding is a return. */
function refuseOkWithFindings(schema: Joi.ObjectSchema): Joi.ObjectSchema {
  return schema.custom((value: ReviewResult, helpers) => {
    const finding =
      value.decision === 'ok' ? Object.entries(value.sections ?? {}).find(([, text]) => !isChecked(text)) : undefined;
    return finding
      ? helpers.message({
          custom: `decision is ok but ${finding[0]} holds a finding: a section with a finding is a return`,
        })
      : value;
  });
}

function withRefusal(definition: ResultDefinition): ResultDefinition {
  return { ...definition, schema: refuseOkWithFindings(definition.schema) };
}

/** `review_<name>` for every reviewer a run can have reviews of; a retired reviewer has no sections and is read only. */
const REVIEW_DEFINITIONS: ReadonlyMap<string, ResultDefinition> = new Map(
  STORED_REVIEWERS.map((name) => [name, withRefusal(defineResult(`review_${name}`, reviewSchema(name, true)))]),
);

/** The stored result of each reviewer, without the refusal: a ruled-out or an older result with findings still reads. */
const STORED_DEFINITIONS: ReadonlyMap<string, ResultDefinition> = new Map(
  STORED_REVIEWERS.map((name) => [name, defineResult(`review_${name}`, reviewSchema(name, false))]),
);

function definitionOf(definitions: ReadonlyMap<string, ResultDefinition>, name: string): ResultDefinition {
  const found = definitions.get(name);
  if (!found) {
    throw new Error(`${name} is not a code reviewer`);
  }
  return found;
}

const REASON = Joi.string()
  .required()
  .description('One line: why the answer of implement holds (ok) or why your finding still holds (return)');

/** The result of a reviewer that decides again after implement's answer: the same result with its reason. */
export function reviewAnswerDefinition(name: string): ResultDefinition {
  const base = reviewDefinition(name);
  return { ...base, schema: base.schema.keys({ reason: REASON }) };
}

/** The result as stored: the reason is there only when the reviewer saw an answer. */
export function reviewStoredDefinition(name: string): ResultDefinition {
  const base = definitionOf(STORED_DEFINITIONS, name);
  return { ...base, schema: base.schema.keys({ reason: Joi.string() }) };
}

/** The stored result read from an interrupted attempt: it is refused the same way as an answer. */
export function reviewRecoveredDefinition(name: string): ResultDefinition {
  return withRefusal(reviewStoredDefinition(name));
}

export function reviewDefinition(name: string): ResultDefinition {
  return definitionOf(REVIEW_DEFINITIONS, name);
}
