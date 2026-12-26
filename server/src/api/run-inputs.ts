import Joi from 'joi';
import { isRunOutcomeFilter, parseEnded } from '../contract/views/run-list';
import { isReviewStep } from '../contract/steps/steps';
import { isStep } from '../core/errors/pipeline-result';
import { revision } from '../core/input/backlog-inputs';
import { tzOffset } from './overview/range-query';

const word = Joi.string().allow('');
const words = Joi.array().items(word);
const count = Joi.string().pattern(/^\d+$/);
const name = Joi.string().min(1);

/** A word of the runs list filters that is empty or passes the contract's own check. */
function emptyOr(check: (value: string) => unknown): Joi.StringSchema {
  return word.custom((value: string, helpers) => (value === '' || check(value) ? value : helpers.error('any.invalid')));
}

const command = { expectedRevision: revision };

export const keyParam = name;
export const stepParam = name;
export const kindParam = name;
export const idParam = Joi.number().integer();

/** The step page names a step or a code-review step; no list of words is copied here. */
export const stepPageParam = name
  .custom((value: string, helpers) => (isStep(value) || isReviewStep(value) ? value : helpers.error('any.invalid')))
  .messages({ 'any.invalid': '{{#label}} must be a step of a run' });

export const runsQuery = Joi.object({
  part: word,
  q: word,
  cursor: word,
  backlog: word,
  parent: word,
  outcome: emptyOr(isRunOutcomeFilter).messages({
    'any.invalid': '{{#label}} must be one of merged, closed, skipped or failed',
  }),
  ended: emptyOr(parseEnded).messages({
    'any.invalid': '{{#label}} must be two dates joined by "..", either side may be empty',
  }),
});

/** The queries of the watched reads, each checked as its route checks the same words; null stops a watch. */
export const stepWatchMessage = Joi.array()
  .items(Joi.object({ key: keyParam.required(), step: stepPageParam.required() }))
  .required();

export const transcriptWatchMessage = Joi.object({
  key: name.required(),
  step: name.required(),
  attempt: word.required(),
})
  .allow(null)
  .required();

/** The run key of a watched read of one run; null stops it. */
export const runKeyWatchMessage = keyParam.allow(null).required();

export const emptyWatchMessage = Joi.object({}).allow(null).required();

export const figuresWatchMessage = Joi.object({ tz: tzOffset.required() }).allow(null).required();

export const checksWatchMessage = Joi.object({ backlog: name.required(), tz: tzOffset.required() })
  .allow(null)
  .required();

export const signInWatchMessage = Joi.object({ id: name.required(), session: name.required() }).allow(null).required();

/** Every runs view the socket shows; an empty list stops them. */
export const runsWatchMessage = Joi.array().items(runsQuery).required();

export const eventsQuery = Joi.object({ step: word, after: count, limit: count });

export const logQuery = Joi.object({ attempt: word, before: count, size: count, command: word, messages: word });

export const transcriptQuery = Joi.object({ attempt: word, before: count, after: count, limit: count });

export const ticketKeysBody = Joi.object({ prompt: word.required(), key: word }).required();

export const createRunBody = Joi.object({
  ...command,
  key: word,
  prompt: word,
  path: word,
  projects: words,
  phases: words,
  attachments: words,
}).required();

export const replayBody = Joi.object({ ...command, prompt: word, phases: words, attachments: words }).required();

export const resumeBody = Joi.object({ ...command, prompt: word }).optional();

export const answersBody = Joi.object({
  ...command,
  answers: Joi.array().items(Joi.object({ kind: word, id: word, body: word })),
}).required();

export const addProjectBody = Joi.object({ ...command, name: word }).required();

export const skipTaskBody = Joi.object({ ...command, taskId: word }).required();

/** The body of stop, remove and rebase, which may be absent. */
export const commandBody = Joi.object(command).optional();
