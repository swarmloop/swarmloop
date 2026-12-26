import type { SettingsBody } from '../../../contract/api';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { UserSettingRepository } from '../../../history/accounts/user-setting.repository';
import { LaunchLanguage } from './launch-language';
import { agentLanguageRule } from './skill-prompt';

function world(saved: Record<string, SettingsBody>, parents: Record<number, string | null> = {}) {
  const settings = { read: async (login: string) => saved[login] ?? null } as UserSettingRepository;
  const runs = {
    startedByOf: async (ids: readonly number[]) =>
      new Map(ids.filter((id) => id in parents).map((id) => [id, parents[id] ?? null])),
  } as unknown as RunRepository;
  return { saved, language: new LaunchLanguage(settings, runs) };
}

const run = (startedBy: string | null, parentRunId: number | null = null) => ({
  id: 1,
  agentCalls: 0,
  spentUsd: 0,
  activeAttempt: null,
  startedBy,
  parentRunId,
});

describe('LaunchLanguage', () => {
  it("uses the language of the login the launch is given, as the backlog's owner for a planner turn", async () => {
    const { language } = world({ alice: { language: 'uk' } });
    expect(await language.ruleFor({ login: 'alice', run: run(null) })).toBe(agentLanguageRule('uk'));
  });

  it('is English for a null login, whoever started the run', async () => {
    const { language } = world({ alice: { language: 'uk' } });
    expect(await language.ruleFor({ login: null, run: run('alice') })).toBe(agentLanguageRule());
  });

  it('uses the language of the person who started the run', async () => {
    const { language } = world({ alice: { language: 'de' } });
    expect(await language.ruleFor({ run: run('alice') })).toBe(agentLanguageRule('de'));
  });

  it('uses the language of the starter of the parent for a subtask', async () => {
    const { language } = world({ alice: { language: 'ja' }, bob: { language: 'fr' } }, { 7: 'alice' });
    expect(await language.ruleFor({ run: run('bob', 7) })).toBe(agentLanguageRule('ja'));
  });

  it('is English for a starter with no saved language, for the machine and for no starter', async () => {
    const { language } = world({ carol: { agents: {} } });
    const english = agentLanguageRule();
    expect(await language.ruleFor({ run: run('carol') })).toBe(english);
    expect(await language.ruleFor({ run: run('machine') })).toBe(english);
    expect(await language.ruleFor({ run: run(null) })).toBe(english);
  });

  it('uses a language saved between two launches at the second', async () => {
    const { language, saved } = world({});
    expect(await language.ruleFor({ run: run('alice') })).toBe(agentLanguageRule());
    saved.alice = { language: 'ko' };
    expect(await language.ruleFor({ run: run('alice') })).toBe(agentLanguageRule('ko'));
  });
});
