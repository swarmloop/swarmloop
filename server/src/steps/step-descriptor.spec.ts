import 'reflect-metadata';
import { readdirSync, readFileSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { testEnv } from '../config/env/env.spec-helpers';
import type { StepName } from '../contract/steps/steps';
import { GOLDEN_DIR } from '../testing/step-trace.spec-helpers';
import { boot } from './prepare/prepare.step.spec-helpers';
import { StepRegistry } from './step.registry';
import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';

const MIGRATED = [
  'requirements',
  'prepare',
  'branch',
  'commit',
  'merge-request',
  'pipeline',
  'research',
  'plan',
  'plan-improve',
  'implement',
  'implement-improve',
  'code-review',
] as const;

/**
 * Every kind a step read in any of its golden traces. `handoff` is the base step's own read, and `*` lists every
 * document, so neither is a declared input.
 */
function goldenReads(step: string): string[] {
  const kinds = new Set<string>();
  for (const name of readdirSync(GOLDEN_DIR).filter((file) => file.startsWith(`${step}.`))) {
    const golden = JSON.parse(readFileSync(join(GOLDEN_DIR, name), 'utf8')) as { reads?: Record<string, string[]> };
    for (const kind of golden.reads?.[step] ?? []) {
      kinds.add(kind);
    }
  }
  kinds.delete('handoff');
  kinds.delete('*');
  return [...kinds].sort();
}

describe('step descriptors', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>>;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-descriptor-'));
    await seedMigratedDatabase(root);
    app = await boot(root);
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it.each(MIGRATED)('%s declares the kinds its golden traces read, and a start guard no golden reads', (step) => {
    const described = app
      .get(StepRegistry)
      .describe(testEnv())
      .find((item) => item.name === (step as StepName));
    const declared = new Set(described?.inputs.map((input) => input.kind));
    const outputs = new Set(described?.outputs);
    const golden = goldenReads(step);
    // The golden recorder counts a write as a read too, so a kind the step writes is an output, not an undeclared input.
    expect(golden.filter((kind) => !declared.has(kind) && !outputs.has(kind))).toEqual([]);
    // The goldens must not change in part l07, and the notes of `issues` come from the stored documents, not a read.
    const guards = (described?.inputs ?? [])
      .filter((input) => !golden.includes(input.kind) && input.kind !== 'issues')
      .map((input) => input.need);
    expect(guards.every((need) => need === 'start')).toBe(true);
  });

  it('lists the outputs of a step it migrated', () => {
    const described = app.get(StepRegistry).describe(testEnv());
    const kinds = (step: string) => described.find((item) => item.name === step)?.outputs;
    expect(kinds('commit')).toEqual(['commit', 'pipeline_ref', 'ci_skip', 'issues', 'delivery']);
    expect(kinds('pipeline')).toEqual([
      'pipeline_log',
      'return',
      'issues',
      'pipeline_rebases',
      'ci_waits',
      'flaky',
      'merge_request',
    ]);
    expect(kinds('merge-request')).toEqual(['merge_request', 'rebase_merge_skip', 'commit', 'delivery']);
    expect(kinds('branch')).toEqual([]);
  });
});
