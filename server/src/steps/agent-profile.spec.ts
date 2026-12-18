import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../config/env/env';
import type { SwarmloopEnv } from '../config/env/env';
import { CODE_REVIEWERS } from '../contract/steps/steps';
import { boot } from './prepare/prepare.step.spec-helpers';
import { StepRegistry } from './step.registry';
import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';

const MODELS = { plan: 'plan-model', implement: 'implement-model' };
const LISTS = {
  AGENTS_PLAN: `cursor:${MODELS.plan}`,
  AGENTS_IMPLEMENT: `cursor:${MODELS.implement}`,
  AGENTS_REVIEW: `cursor:${MODELS.plan}`,
};

describe('agent profiles', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>>;
  let env: SwarmloopEnv;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-profile-'));
    await seedMigratedDatabase(root);
    app = await boot(root);
    env = { ...app.get(AppConfig).env, ...LISTS };
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it('gives every agent step the model, mode and time limit it runs with, and no other step a profile', () => {
    const described = app.get(StepRegistry).describe(env);
    const profile = (name: string) => described.find((item) => item.name === name)?.agent;
    expect(profile('research')).toEqual({
      runtime: 'cursor',
      model: MODELS.plan,
      mode: 'plan',
      tools: 'plan',
      timeLimitMs: env.RESEARCH_TIMEOUT_MS,
      session: 'resume',
      helpers: [{ runtime: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }],
    });
    for (const name of ['plan', 'plan-improve']) {
      expect(profile(name)).toMatchObject({
        model: MODELS.plan,
        mode: 'plan',
        tools: 'plan',
        timeLimitMs: env.PLAN_TIMEOUT_MS,
      });
    }
    for (const name of ['implement', 'implement-improve']) {
      expect(profile(name)).toMatchObject({
        runtime: 'cursor',
        model: MODELS.implement,
        mode: 'agent',
        tools: 'write',
        timeLimitMs: env.IMPLEMENT_TIMEOUT_MS,
      });
    }
    expect(profile('code-review')).toMatchObject({
      model: MODELS.plan,
      mode: 'ask',
      tools: 'read',
      timeLimitMs: env.CODE_REVIEW_TIMEOUT_MS,
    });
    for (const item of described) {
      expect(item.agent !== undefined).toBe(item.kind === 'agent');
    }
  });

  it('gives implement the readers of its agent only when READ_ROLES names it', () => {
    const implement = (settings: SwarmloopEnv) =>
      app
        .get(StepRegistry)
        .describe(settings)
        .find((item) => item.name === 'implement')?.agent;
    expect(implement(env)).not.toHaveProperty('helpers');
    expect(implement({ ...env, READ_ROLES: 'implement' })?.helpers).toEqual([
      { runtime: 'claude', model: 'claude-haiku-5-5', effort: 'medium' },
    ]);
  });

  it('gives only research, plan and plan-improve the plan tools', () => {
    const described = app.get(StepRegistry).describe(env);
    const names = described.filter((item) => item.agent?.tools === 'plan').map((item) => item.name);
    expect(names.sort()).toEqual(['plan', 'plan-improve', 'research']);
  });

  it('lists one reviewer per angle of the code review, with its model and mode', () => {
    const review = app
      .get(StepRegistry)
      .describe(env)
      .find((item) => item.name === 'code-review');
    expect(review?.reviewers).toEqual(CODE_REVIEWERS.map((name) => ({ name, model: MODELS.plan, mode: 'ask' })));
  });
});
