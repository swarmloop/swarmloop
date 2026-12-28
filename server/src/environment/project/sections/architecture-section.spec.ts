import { rmSync } from 'fs';
import { basename, join } from 'path';
import { checksDefinition } from '../../checks/definition';
import type { ArchitectureSection, EnvironmentConfig } from '../../image/manifest-types';
import { fromSwarmloop } from '../config';
import { copiedRepo } from '../repo.spec-helpers';
import { architectureFailure, architectureProblems } from './architecture-section';

const ALWAYS = ['modules', 'boundaries', 'shared-once', 'dangerous-uses', 'supply-chain', 'errors-and-traces'] as const;
const DATABASE = [
  'table-owner',
  'schema',
  'growth-marked',
  'transactions',
  'migrations',
  'query-budget',
  'lists',
] as const;

const review = { review: 'no tool holds it' };
const reviewed = (rules: readonly string[]) => Object.fromEntries(rules.map((rule) => [rule, review]));

function headWith(
  architecture: Partial<ArchitectureSection> | undefined,
  checks: EnvironmentConfig['checks'] = ['npm test', { run: 'eslint .', name: 'lint' }],
): EnvironmentConfig {
  return {
    source: '.swarmloop.json',
    checks,
    ...(architecture ? { architecture: { version: 1, has: [], rules: {}, ...architecture } } : {}),
  } as EnvironmentConfig;
}

function problems(
  architecture: Partial<ArchitectureSection> | undefined,
  files: string[] = [],
  base: Partial<Pick<EnvironmentConfig, 'checks' | 'architecture'>> = {},
  checks?: EnvironmentConfig['checks'],
) {
  return architectureProblems({
    head: headWith(architecture, checks),
    base: { checks: [], ...base },
    files: new Set(files),
  });
}

describe('architectureProblems', () => {
  it('asks a first set of checks for the section', () => {
    expect(problems(undefined)).toEqual([expect.stringContaining('no `architecture` section')]);
  });

  it('passes a base that had checks and no section', () => {
    expect(problems(undefined, [], { checks: ['npm test'] })).toEqual([]);
  });

  it('asks the change that takes out the section its base had to put it back', () => {
    const base = { checks: ['npm test'], architecture: { version: 1, has: [], rules: reviewed(ALWAYS) } };
    expect(problems(undefined, [], base)).toEqual([
      'the change takes out the `architecture` section its base had: put it back',
    ]);
  });

  it('passes a head with no section and no checks', () => {
    expect(problems(undefined, [], {}, [])).toEqual([]);
  });

  it('passes an empty has with only the always rules, held by review', () => {
    expect(problems({ rules: reviewed(ALWAYS) })).toEqual([]);
  });

  it('names a rule that applies and has no entry', () => {
    const { modules: _modules, ...rest } = reviewed(ALWAYS);
    expect(problems({ rules: rest })).toEqual(['architecture rule "modules" applies and has no entry']);
  });

  it('names an entry of a rule that does not apply, which names a check that does not exist', () => {
    const found = problems({ rules: { ...reviewed(ALWAYS), schema: { check: 'missing', proof: 'p.ts' } } }, ['p.ts']);
    expect(found).toEqual(['architecture rule "schema" names the check "missing", which does not exist']);
  });

  it('asks for the rules of a database once it is in has', () => {
    const found = problems({ has: ['database'], rules: reviewed(ALWAYS) });
    expect(found).toHaveLength(DATABASE.length);
    expect(found).toContain('architecture rule "schema" applies and has no entry');
  });

  it('passes a section of version 1 with a changed entry and no check', () => {
    expect(problems({ rules: { ...reviewed(ALWAYS), modules: { changed: 'their words' } } })).toEqual([]);
  });

  it('names a check that does not exist', () => {
    const found = problems(
      {
        rules: { ...reviewed(ALWAYS), modules: { check: 'missing', proof: 'proof.test.ts' } },
      },
      ['proof.test.ts'],
    );
    expect(found).toEqual(['architecture rule "modules" names the check "missing", which does not exist']);
  });

  it('names a check that two checks share', () => {
    const found = problems(
      { rules: { ...reviewed(ALWAYS), modules: { check: 'npm test', proof: 'p.ts' } } },
      ['p.ts'],
      {},
      ['npm test', 'npm test --x'],
    );
    expect(found).toEqual(['architecture rule "modules" names the check "npm test", which is used by two checks']);
  });

  it('names the one missing name of a list', () => {
    const found = problems(
      { rules: { ...reviewed(ALWAYS), modules: { check: ['npm test', 'lint', 'gone'], proof: 'p.ts' } } },
      ['p.ts'],
    );
    expect(found).toEqual(['architecture rule "modules" names the check "gone", which does not exist']);
  });

  it('accepts a check by its given name and a proof that is a file', () => {
    expect(
      problems({ rules: { ...reviewed(ALWAYS), modules: { check: ['lint', 'npm test'], proof: 'a/p.ts' } } }, [
        'a/p.ts',
      ]),
    ).toEqual([]);
  });

  it.each(['/etc/proof.ts', '../proof.ts', 'a/../../proof.ts'])('refuses the proof %s', (proof) => {
    const found = problems({ rules: { ...reviewed(ALWAYS), modules: { check: 'lint', proof } } }, [proof]);
    expect(found).toEqual([`architecture rule "modules": its proof "${proof}" is not inside the repository`]);
  });

  it('refuses a proof that is not a file of the repository', () => {
    const found = problems({ rules: { ...reviewed(ALWAYS), modules: { check: 'lint', proof: 'missing.ts' } } });
    expect(found).toEqual(['architecture rule "modules": its proof "missing.ts" is not a file of the repository']);
  });
});

describe('architectureFailure', () => {
  it('gives nothing when the head was not read', async () => {
    const prepared = { record: { repo: 'r', config: headWith(undefined) } } as never;
    await expect(architectureFailure({ hostPath: '/nowhere/r', containerPath: '/work' }, prepared)).resolves.toBeNull();
  });

  it('asks the change that deletes the environment file to put its section back, and keeps the base checks', async () => {
    const manifest = {
      version: 1,
      image: 'node:22',
      setup: 'npm ci',
      checks: ['npm test'],
      architecture: { version: 1, has: [], rules: reviewed(ALWAYS) },
    };
    const repo = copiedRepo({ '.swarmloop.json': JSON.stringify(manifest) });
    const record = { repo: basename(repo), ref: 'base-ref', config: fromSwarmloop(JSON.stringify(manifest)) };
    rmSync(join(repo, '.swarmloop.json'));
    const mount = { hostPath: repo, containerPath: '/work' };

    const source = await checksDefinition(mount, record, null);
    expect(source.config.checks).toEqual(['npm test']);
    const failure = await architectureFailure(mount, { record, head: source.head } as never);
    expect(failure?.body).toContain('the change takes out the `architecture` section its base had: put it back');
  });
});
