import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { agentFor } from '../../config/agents/agents';
import type { SettingsBody } from '../../contract/api';
import { RunRepository } from '../../history/runs/run.repository';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import type { CommandService, SubmitOptions } from '../../pipeline/commands/command.service';
import { LaunchLanguage } from '../../steps/shared/prompts/launch-language';
import { agentLanguageRule } from '../../steps/shared/prompts/skill-prompt';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunCommandsService } from '../run-commands/run-commands.service';
import { RunQueriesService } from '../run-queries/run-queries.service';
import { RunsController } from '../runs.controller';

const MINE: SettingsBody = {
  agents: {
    main: { plan: [{ runtime: 'claude', model: 'mine-plan' }] },
    subtask: { implement: [{ runtime: 'codex', model: 'mine-sub' }] },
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

  it('leaves the run agents when the settings change mid-run', async () => {
    const { app, runs, settings, start, env } = await world();
    try {
      await settings.save('alice', MINE);
      await start('proj-2', 'alice');
      await settings.save('alice', THEIRS);
      const run = await runs.findRun('proj-2');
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

  it('writes in the language of the starter at each launch, for a run, its subtask and a planner turn', async () => {
    const { app, runs, settings, start } = await world();
    try {
      const language = new LaunchLanguage(settings, runs);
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
      const turn = { id: 1, agentCalls: 0, spentUsd: 0, activeAttempt: null };
      expect(await language.ruleFor({ login: 'alice', run: turn })).toBe(agentLanguageRule('uk'));

      await settings.save('alice', { language: 'de' });
      expect(await language.ruleFor({ run: await owner('proj-8') })).toBe(agentLanguageRule('de'));
      expect((await runs.findRun('proj-8'))?.agents).toBeNull();
    } finally {
      await app.close();
    }
  });
});
