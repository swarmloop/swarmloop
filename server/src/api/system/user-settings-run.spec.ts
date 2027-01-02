import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { agentFor } from '../../config/agents/agents';
import type { SettingsBody } from '../../contract/api';
import { RunRepository } from '../../history/runs/run.repository';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { RunSettings } from '../../history/accounts/run-settings';
import type { CommandService, SubmitOptions } from '../../pipeline/commands/command.service';
import { agentLanguageRule } from '../../steps/shared/prompts/skill-prompt';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunCommandsService } from '../run-commands/run-commands.service';
import { RunQueriesService } from '../run-queries/run-queries.service';
import { RunsController } from '../runs.controller';
import type { AgentRunInput } from '../../agent/run/runner';
import { CodeReviewStep } from '../../steps/code-review/code-review.step';
import {
  answerFor,
  boot as bootReview,
  result,
  seed as seedReview,
  writeEnv,
} from '../../steps/code-review/code-review.step.spec-helpers';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';

const MINE: SettingsBody = {
  agents: {
    main: { plan: [{ runtime: 'claude', model: 'mine-plan' }] },
    subtask: { implement: [{ runtime: 'codex', model: 'mine-sub' }] },
  },
};
const THEIRS_SUB: SettingsBody = {
  agents: {
    main: {
      plan: [{ runtime: 'codex', model: 'theirs-plan' }],
      review: [{ runtime: 'codex', model: 'theirs-review' }],
    },
    subtask: { implement: [{ runtime: 'claude', model: 'theirs-sub' }] },
  },
};
const THEIRS: SettingsBody = { agents: { main: { plan: [{ runtime: 'codex', model: 'theirs-plan' }] } } };

async function world() {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-user-settings-'));
  const app = await seededBoot(root);
  const runs = app.get(RunRepository);
  const settings = app.get(UserSettingRepository);
  // The command door makes the waiting row from `create`, as `CommandRepository.accept` does.
  const commands = {
    accept: jest.fn(
      async (_type: string, key: string, _payload: object, options: { create?: SubmitOptions['create'] }) => {
        const create = options.create;
        const run = runs.newWaitingRun(key, null, create?.startedBy, create?.agents);
        await storeRun(runs, run);
        return { command: { id: 'c', key }, run, replayed: false };
      },
    ),
    outcome: jest.fn(async (command: { key: string }) => ({ key: command.key, status: 'started' })),
    receiptOf: jest.fn(async () => ({ commandId: 'c', revision: 1, state: 'idle' })),
  };
  const controller = new RunsController(
    app.get(RunQueriesService),
    app.get(RunCommandsService),
    commands as unknown as CommandService,
    settings,
  );
  const start = (key: string, actor: string | null, body: object = {}) =>
    controller.create({ key, prompt: 'Ship it', projects: ['demo'], ...body }, { status: jest.fn() }, actor);
  return { app, runs, settings, start, env: app.get(AppConfig).env };
}

describe('a run uses the starter settings', () => {
  it('uses a person plan list and stores it on their run', async () => {
    const { app, runs, settings, start, env } = await world();
    try {
      await settings.save('alice', MINE);
      await start('proj-1', 'alice');
      const run = await runs.findRun('proj-1');
      expect(run?.agents).toEqual(MINE.agents);
      expect(agentFor(env, run, 'plan')).toEqual({
        runtime: 'claude',
        model: 'mine-plan',
        effort: 'high',
        helpers: [{ runtime: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }],
      });
    } finally {
      await app.close();
    }
  });

  it('takes the changed settings at the next launch and leaves the copy on the run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-user-settings-launch-'));
    await writeEnv(root);
    gitWorktree(join(root, 'worktrees', 'proj-2', 'billing-api'));
    const agent = jest.fn(async (input: AgentRunInput) => result(answerFor(input.step), input.step));
    const app = await bootReview(root, agent);
    try {
      const runs = app.get(RunRepository);
      const settings = app.get(UserSettingRepository);
      await seedReview(app, 'proj-2');
      const seeded = await runs.findRun('proj-2');
      if (!seeded) throw new Error('no run proj-2');
      seeded.startedBy = 'alice';
      seeded.agents = MINE.agents ?? null;
      await storeRun(runs, seeded);
      await settings.save('alice', THEIRS_SUB);
      await app.get(CodeReviewStep).execute('proj-2');
      const launched = agent.mock.calls.map((call) => call[0]);
      expect(launched.length).toBeGreaterThan(0);
      expect(launched.map((input) => input.model)).toEqual(launched.map(() => 'theirs-review'));
      expect((await runs.findRun('proj-2'))?.agents).toEqual(MINE.agents);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uses the server lists for a launch when the person has no saved choice', async () => {
    const { app, runs, settings, start, env } = await world();
    try {
      await settings.save('alice', MINE);
      await start('proj-11', 'alice');
      await settings.save('alice', {});
      const { run } = await app.get(RunSettings).of((await runs.findRun('proj-11')) as never);
      expect(agentFor(env, run, 'plan')).toEqual(agentFor(env, null, 'plan'));
    } finally {
      await app.close();
    }
  });

  it('gives another person their own settings', async () => {
    const { app, runs, settings, start, env } = await world();
    try {
      await settings.save('alice', MINE);
      await settings.save('bob', THEIRS);
      await start('proj-3', 'alice');
      await start('proj-4', 'bob');
      expect(agentFor(env, await runs.findRun('proj-4'), 'plan')).toEqual({
        runtime: 'codex',
        model: 'theirs-plan',
        effort: 'high',
        helpers: [{ runtime: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }],
      });
      expect(agentFor(env, await runs.findRun('proj-3'), 'plan').model).toBe('mine-plan');
    } finally {
      await app.close();
    }
  });

  it('uses env and stores nothing without settings or for the machine token', async () => {
    const { app, runs, settings, start, env } = await world();
    try {
      await settings.save('alice', MINE);
      await start('proj-5', 'carol');
      await start('proj-6', null);
      for (const key of ['proj-5', 'proj-6']) {
        const run = await runs.findRun(key);
        expect(run?.agents).toBeNull();
        expect(agentFor(env, run, 'plan')).toEqual(agentFor(env, null, 'plan'));
      }
    } finally {
      await app.close();
    }
  });

  it('lets a subtask copy its parent choice and use its subtask tier', async () => {
    const { app, runs, settings, start, env } = await world();
    try {
      await settings.save('alice', MINE);
      await start('proj-7', 'alice');
      const parent = await runs.findRun('proj-7');
      const child = await runs.openSubtask('proj-7-a', parent?.id ?? 0, 'a', 'alice', parent?.agents);
      expect(child.agents).toEqual(MINE.agents);
      expect(child.runtime).toBe('codex');
      expect(agentFor(env, child, 'implement')).toEqual({ runtime: 'codex', model: 'mine-sub', effort: 'medium' });
      expect(agentFor(env, parent, 'implement').runtime).not.toBe('codex');
    } finally {
      await app.close();
    }
  });

  it('reads the language of the starter at each launch, for a run and its subtask', async () => {
    const { app, runs, settings, start } = await world();
    try {
      const language = {
        ruleFor: async ({ run }: { run: Parameters<RunSettings['of']>[0] }) =>
          agentLanguageRule((await app.get(RunSettings).of(run)).saved?.language),
      };
      await settings.save('alice', { language: 'uk' });
      await start('proj-8', 'alice');
      await start('proj-9', 'carol');
      await start('proj-10', null);
      const owner = async (key: string) => {
        const run = await runs.findRun(key);
        if (!run) throw new Error(`no run ${key}`);
        return run;
      };
      const parent = await owner('proj-8');
      const child = await runs.openSubtask('proj-8-a', parent.id, 'a', 'alice', parent.agents);
      const english = agentLanguageRule();
      expect(await language.ruleFor({ run: await owner('proj-8') })).toBe(agentLanguageRule('uk'));
      expect(await language.ruleFor({ run: child })).toBe(agentLanguageRule('uk'));
      expect(await language.ruleFor({ run: await owner('proj-9') })).toBe(english);
      expect(await language.ruleFor({ run: await owner('proj-10') })).toBe(english);

      await settings.save('alice', { language: 'de' });
      expect(await language.ruleFor({ run: await owner('proj-8') })).toBe(agentLanguageRule('de'));
      expect((await runs.findRun('proj-8'))?.agents).toBeNull();
    } finally {
      await app.close();
    }
  });
});
