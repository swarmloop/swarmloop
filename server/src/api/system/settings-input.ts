import Joi from 'joi';
import { LANGUAGE_CODES } from '../../contract/views/agent/languages';
import { EFFORTS } from '../../contract/steps/effort';
import { isRetentionDays } from '../../history/accounts/retention-setting';
import { RUNTIME_NAMES } from '../../integrations/agent-runtime/agent-runtime.registry';

const agent = Joi.object({
  runtime: Joi.string()
    .valid(...RUNTIME_NAMES)
    .required(),
  model: Joi.string().required(),
  effort: Joi.string().valid(...EFFORTS),
});

const list = Joi.array().items(agent).min(1).messages({
  'array.min': '{#label} must be a non-empty list; leave the role out to use the server default',
});

const roles = (names: readonly string[]) => Joi.object(Object.fromEntries(names.map((name) => [name, list])));

/** The agent lists a person sets per tier; the backlog's planner has the plan role only. */
const agents = Joi.object({
  main: roles(['plan', 'implement', 'review']),
  subtask: roles(['plan', 'implement', 'review']),
  backlog: roles(['plan']),
});

/** The body of PUT /settings: only the shape; known runtimes, models and credentials are checked by the service. */
export const settingsBody = Joi.object({
  agents,
  paysPastLimit: Joi.boolean().strict(),
  language: Joi.string().valid(...LANGUAGE_CODES),
})
  .strict()
  .required();

/** The body of PUT /settings/retention: 3, 7, 30 or null for never. */
export const retentionBody = Joi.object({
  days: Joi.any()
    .custom((value: unknown, helpers) =>
      isRetentionDays(value) ? value : helpers.message({ custom: 'days must be 3, 7, 30 or null for never' }),
    )
    .required(),
})
  .strict()
  .required();
