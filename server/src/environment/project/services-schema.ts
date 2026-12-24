import { posix } from 'path';
import Joi from 'joi';
import { CHECKOUT_NAME } from '../../config/agents/checkout-path';
import { SERVICE_NAME } from '../../sandbox/launch/service-names';
import { repoPath } from './screens-schema';

const serviceName = Joi.string().pattern(SERVICE_NAME).messages({
  'string.pattern.base':
    '{{#label}} must be 1 to 31 characters: lowercase letters, digits and "-", starting with a letter',
});

const build = Joi.object({
  repository: Joi.string().pattern(CHECKOUT_NAME).required(),
  commit: Joi.string()
    .pattern(/^[0-9a-f]{40}$/)
    .required()
    .messages({ 'string.pattern.base': '{{#label}} must be a full 40-character commit id' }),
  dockerfile: repoPath('build.dockerfile').required(),
  context: repoPath('build.context').required(),
});

const needsCommit = '{{#label}} is required with "codeFrom": "commit"';

const service = Joi.object({
  name: serviceName.required(),
  image: Joi.string().min(1).pattern(/^[^-]/).messages({ 'string.pattern.base': '{{#label}} must not start with "-"' }),
  build: build.when('codeFrom', { is: 'commit', then: Joi.required().messages({ 'any.required': needsCommit }) }),
  env: Joi.object().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/, Joi.string().allow('')),
  command: Joi.array().items(Joi.string()).min(1),
  port: Joi.number().strict().integer().min(1).max(65535),
  after: Joi.array().items(serviceName).unique(),
  code: Joi.string()
    .custom((value: string, helpers) =>
      posix.isAbsolute(value) && posix.normalize(value) === value
        ? value
        : helpers.message({ custom: '"code" must be an absolute path inside the service' }),
    )
    .when('codeFrom', { is: 'commit', then: Joi.required().messages({ 'any.required': needsCommit }) }),
  codeFrom: Joi.string().valid('image', 'commit'),
  install: Joi.string()
    .min(1)
    .when('codeFrom', { is: 'commit', otherwise: Joi.forbidden() })
    .messages({ 'any.unknown': '{{#label}} is only for a service with "codeFrom": "commit"' }),
  clock: Joi.boolean(),
})
  .xor('image', 'build')
  .messages({
    'object.xor': '{{#label}} must have either "image" or "build", not both',
    'object.missing': '{{#label}} must have either "image" or "build"',
  });

/** The names a service list gives, each with the services it starts after; the first service of a name counts. */
function afterByName(services: unknown[]): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  for (const entry of services) {
    const { name, after } = (entry ?? {}) as { name?: unknown; after?: unknown };
    if (typeof name === 'string' && !byName.has(name)) {
      byName.set(name, Array.isArray(after) ? after.filter((other): other is string => typeof other === 'string') : []);
    }
  }
  return byName;
}

/** The first chain of `after` that comes back to a service it started from, as the names in order. */
function cycleIn(byName: Map<string, string[]>): string[] | null {
  const done = new Set<string>();
  const walk = (name: string, path: string[]): string[] | null => {
    const at = path.indexOf(name);
    if (at !== -1) {
      return [...path.slice(at), name];
    }
    if (done.has(name)) {
      return null;
    }
    for (const next of byName.get(name) ?? []) {
      const found = walk(next, [...path, name]);
      if (found) {
        return found;
      }
    }
    done.add(name);
    return null;
  };
  for (const name of byName.keys()) {
    const found = walk(name, []);
    if (found) {
      return found;
    }
  }
  return null;
}

/** What is wrong with the order the services name, as a sentence, or null. Entries Joi refuses itself are skipped. */
function serviceOrderProblem(services: unknown[]): string | null {
  const byName = afterByName(services);
  for (const [name, after] of byName) {
    const unknown = after.find((other) => !byName.has(other));
    if (unknown !== undefined) {
      return `"services": ${name} starts after ${unknown}, which is not a service of the list`;
    }
  }
  const cycle = cycleIn(byName);
  return cycle ? `"services": "after" makes a cycle: ${cycle.join(' -> ')}` : null;
}

export const servicesSchema = Joi.array()
  .items(service)
  .unique('name')
  .custom((value: unknown[], helpers) => {
    const problem = serviceOrderProblem(value);
    return problem === null ? value : helpers.message({ custom: problem });
  })
  .messages({ 'array.unique': '"services" has the name {{#dupeValue.name}} twice' });
