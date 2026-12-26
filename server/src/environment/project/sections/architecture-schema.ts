import Joi from 'joi';
import type { ArchitectureKind } from '../../image/manifest-types';

const ARCHITECTURE_KINDS: readonly ArchitectureKind[] = [
  'database',
  'api',
  'accounts',
  'pages',
  'jobs',
  'outside-services',
];

/** The rules of each released version of the standard: its id and the kinds it applies to (none: it always applies). */
export const ARCHITECTURE_RULES: Record<number, Record<string, readonly ArchitectureKind[]>> = {
  1: {
    modules: [],
    boundaries: [],
    'table-owner': ['database'],
    'shared-once': [],
    contract: ['api'],
    schema: ['database'],
    'growth-marked': ['database'],
    transactions: ['database'],
    migrations: ['database'],
    'closed-by-default': ['accounts'],
    'access-matrix': ['accounts'],
    input: ['api'],
    'dangerous-uses': [],
    accounts: ['accounts'],
    'browser-defences': ['pages'],
    'supply-chain': [],
    'errors-and-traces': [],
    'query-budget': ['database'],
    lists: ['database'],
    'slow-work': ['jobs'],
    'page-weight': ['pages'],
    'outside-failures': ['outside-services'],
    repeats: ['api', 'jobs'],
    'runs-alone': ['api', 'jobs'],
  },
};

/** The rules of a version that always apply, plus each rule with a kind in `has`. */
export function rulesThatApply(version: number, has: readonly ArchitectureKind[]): string[] {
  const rules = ARCHITECTURE_RULES[version];
  if (!rules) {
    throw new Error(`unknown architecture version ${version}`);
  }
  return Object.entries(rules)
    .filter(([, kinds]) => kinds.length === 0 || kinds.some((kind) => has.includes(kind)))
    .map(([id]) => id);
}

const entry = Joi.alternatives()
  .try(
    Joi.object({
      check: Joi.alternatives()
        .try(Joi.string().min(1), Joi.array().items(Joi.string().min(1)).min(1))
        .required(),
      proof: Joi.string().min(1).required(),
    }),
    Joi.object({ review: Joi.string().min(1).required() }),
    Joi.object({ changed: Joi.string().min(1).required() }),
  )
  .messages({
    'alternatives.match':
      '"{{#label}}" must have "check" and "proof", or only "review", or only "changed", and no other keys',
  });

const ruleEntries = Object.fromEntries(Object.keys(ARCHITECTURE_RULES[1]).map((id) => [id, entry]));

export const architectureSchema = Joi.object({
  version: Joi.number().valid(1).required(),
  has: Joi.array()
    .items(Joi.string().valid(...ARCHITECTURE_KINDS))
    .unique()
    .required(),
  rules: Joi.object(ruleEntries).required(),
});
