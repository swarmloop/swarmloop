import { readFileSync } from 'fs';
import { join } from 'path';
import { ARCHITECTURE_RULES, architectureSchema, rulesThatApply } from './architecture-schema';

const standard = readFileSync(join(__dirname, '../../../../../skills/plan/architecture-standard.md'), 'utf8');

/** The rules the standard's bullets give: id -> kinds, with `always` as none. */
function standardRules(): Record<string, string[]> {
  const rules: Record<string, string[]> = {};
  for (const match of standard.matchAll(/^- `([a-z-]+)` \(applies: ([a-z, -]+)\): .+\. Fails on: .+\.$/gm)) {
    rules[match[1]] = match[2] === 'always' ? [] : match[2].split(', ');
  }
  return rules;
}

describe('architecture rules', () => {
  it('holds the same ids and kinds as skills/plan/architecture-standard.md, both ways', () => {
    const fromStandard = standardRules();
    const fromServer = Object.fromEntries(Object.entries(ARCHITECTURE_RULES[1]).map(([id, kinds]) => [id, [...kinds]]));
    expect(Object.keys(fromStandard).sort()).toEqual(Object.keys(fromServer).sort());
    expect(fromStandard).toEqual(fromServer);
  });

  it('pins version 1, so a later rule is a new version', () => {
    expect(Object.keys(ARCHITECTURE_RULES[1])).toEqual([
      'modules',
      'boundaries',
      'table-owner',
      'shared-once',
      'contract',
      'schema',
      'growth-marked',
      'transactions',
      'migrations',
      'closed-by-default',
      'access-matrix',
      'input',
      'dangerous-uses',
      'accounts',
      'browser-defences',
      'supply-chain',
      'errors-and-traces',
      'query-budget',
      'lists',
      'slow-work',
      'page-weight',
      'outside-failures',
      'repeats',
      'runs-alone',
    ]);
  });
});

describe('rulesThatApply', () => {
  it('gives only the always rules for an empty has', () => {
    expect(rulesThatApply(1, [])).toEqual([
      'modules',
      'boundaries',
      'shared-once',
      'dangerous-uses',
      'supply-chain',
      'errors-and-traces',
    ]);
  });

  it('adds the database rules when has gains database', () => {
    const added = rulesThatApply(1, ['database']).filter((id) => !rulesThatApply(1, []).includes(id));
    expect(added).toEqual([
      'table-owner',
      'schema',
      'growth-marked',
      'transactions',
      'migrations',
      'query-budget',
      'lists',
    ]);
  });

  it('adds a shared rule once for any of its kinds', () => {
    expect(rulesThatApply(1, ['api', 'jobs']).filter((id) => id === 'repeats')).toEqual(['repeats']);
  });

  it('refuses an unknown version', () => {
    expect(() => rulesThatApply(2, [])).toThrow('unknown architecture version 2');
  });
});

describe('architectureSchema', () => {
  it('accepts a version 1 section of the three entry forms', () => {
    const section = {
      version: 1,
      has: ['database', 'api'],
      rules: {
        modules: { check: ['lint', 'tests'], proof: 'a.spec.ts' },
        boundaries: { review: 'why' },
        schema: { changed: 'words' },
      },
    };
    expect(architectureSchema.validate(section).error).toBeUndefined();
  });

  it.each([
    ['a check with a review', { modules: { check: 'a', proof: 'p', review: 'x' } }],
    ['a check with no proof', { modules: { check: 'a' } }],
    ['an unknown rule', { nope: { review: 'x' } }],
  ])('refuses %s', (_name, rules) => {
    expect(architectureSchema.validate({ version: 1, has: [], rules }).error).toBeDefined();
  });
});
