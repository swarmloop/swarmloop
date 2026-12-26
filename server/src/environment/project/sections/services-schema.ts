import { posix } from 'path';
import Joi from 'joi';
import { CHECKOUT_NAME } from '../../../config/agents/checkout-path';
import { isSafeVolumeMount } from '../../../sandbox/launch/args';
import { SERVICE_NAME } from '../../../sandbox/launch/service-names';
import { repoPath } from './screens-schema';

const code = Joi.string().custom((value: string, helpers) =>
  posix.isAbsolute(value) && posix.normalize(value) === value && isSafeVolumeMount('code', value)
    ? value
    : helpers.message({
        custom: '"code" must be an absolute path inside the service, of letters, digits and "_ . @ + / -"',
      }),
);

const use = Joi.object({
  code,
  clock: Joi.boolean(),
  repository: Joi.string().pattern(CHECKOUT_NAME),
  commit: Joi.string()
    .pattern(/^[0-9a-f]{40}$/)
    .messages({ 'string.pattern.base': '{{#label}} must be a full 40-character commit id' }),
})
  .and('repository', 'commit')
  .messages({
    'object.and': '{{#label}} needs "repository" and "commit" together',
    'object.unknown': '{{#label}} is not allowed',
  });

export const servicesSchema = Joi.object({
  compose: repoPath('services.compose').required(),
  use: Joi.object().pattern(SERVICE_NAME, use).min(1).required().messages({
    'object.min': '"services.use" must name at least one service of the compose file',
    'object.unknown':
      '{{#label}} is not a service name: 1 to 31 characters, lowercase letters, digits and "-", starting with a letter',
  }),
});
