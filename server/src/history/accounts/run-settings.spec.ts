import type { StoredAgents } from '../../contract/api';
import { agentLanguageRule } from '../../steps/shared/prompts/skill-prompt';
import { runSettingsOf } from '../../testing/run-settings.spec-helpers';

const saved: StoredAgents = { main: { plan: [{ runtime: 'claude', model: 'saved-plan' }] } };
const old: StoredAgents = { main: { plan: [{ runtime: 'codex', model: 'old-plan' }] } };

describe('RunSettings', () => {
  it("gives the person's saved lists in place of the copy on the run, and never changes the run", async () => {
    const run = { startedBy: 'ann', parentRunId: null, agents: old, agentCalls: 0 };
    const view = await runSettingsOf({ ann: { agents: saved } }).of(run);
    expect(view.person).toBe('ann');
    expect(view.run.agents).toEqual(saved);
    expect(run.agents).toBe(old);
  });

  it('passes what a launch writes to the run itself', async () => {
    const run = { startedBy: 'ann', parentRunId: null, agents: old, agentCalls: 0 };
    const { run: view } = await runSettingsOf({ ann: { agents: saved } }).of(run);
    view.agentCalls += 2;
    expect(run.agentCalls).toBe(2);
    expect({ ...view }).toMatchObject({ agentCalls: 2, agents: saved });
  });

  it("uses the epic starter's settings for a part", async () => {
    const part = { startedBy: null, parentRunId: 7, agents: old };
    const { person, run } = await runSettingsOf({ ann: { agents: saved } }, { 7: 'ann' }).of(part);
    expect(person).toBe('ann');
    expect(run.agents).toEqual(saved);
  });

  it('gives no lists, so the server defaults hold, with no person or with no saved choice', async () => {
    const settings = runSettingsOf({ ann: { language: 'uk' } });
    expect((await settings.of({ startedBy: null, parentRunId: null, agents: old })).run.agents).toBeNull();
    const viewed = await settings.of({ startedBy: 'ann', parentRunId: null, agents: old });
    expect(viewed.run.agents).toBeNull();
    expect(agentLanguageRule(viewed.saved?.language)).toBe(agentLanguageRule('uk'));
    expect((await settings.of({ startedBy: 'bob', parentRunId: null, agents: old })).saved).toBeNull();
  });

  it('reads many runs together, each by its own person', async () => {
    const views = await runSettingsOf({ ann: { agents: saved }, bob: { language: 'de' } }, { 3: 'bob' }).ofRuns([
      { startedBy: 'ann', parentRunId: null, agents: old },
      { startedBy: null, parentRunId: 3, agents: old },
      { startedBy: null, parentRunId: null, agents: old },
    ]);
    expect(views.map((view) => [view.person, view.run.agents, view.saved?.language])).toEqual([
      ['ann', saved, undefined],
      ['bob', null, 'de'],
      [null, null, undefined],
    ]);
  });
});
