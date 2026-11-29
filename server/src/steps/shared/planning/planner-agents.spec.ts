import { agentFor, tierAgents, type Agent } from '../../../config/agents/agents';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { appendAgents, plannerAgentsSection } from './planner-agents';

const env = testEnv({
  AGENTS_PLAN: 'claude:claude-opus-5-5:high',
  AGENTS_IMPLEMENT: 'claude:claude-sonnet-5-5:medium',
  AGENTS_REVIEW: 'claude:claude-sonnet-5-5:high',
  AGENTS_SUBTASK_PLAN: 'claude:claude-sonnet-5-5:low',
  AGENTS_SUBTASK_IMPLEMENT: 'claude:claude-sonnet-5-5:low',
  AGENTS_SUBTASK_REVIEW: 'claude:claude-sonnet-5-5:medium',
  EPIC_EFFORT: 'xhigh',
});

const MAIN =
  'plan claude claude-opus-5-5 high, implement claude claude-sonnet-5-5 medium, review claude claude-sonnet-5-5 high';
const SUBTASK =
  'plan claude claude-sonnet-5-5 low, implement claude claude-sonnet-5-5 low, review claude claude-sonnet-5-5 medium';

const text = ({ runtime, model, effort }: Agent): string => [runtime, model, effort].filter(Boolean).join(' ');

/** The line a launch of the run gives: the first agent `agentFor` picks for each of the three roles. */
function launched(run: Parameters<typeof agentFor>[1]): string {
  return [
    `plan ${text(agentFor(env, run, 'plan'))}`,
    `implement ${text(agentFor(env, run, 'implement'))}`,
    `review ${text(agentFor(env, run, 'code-review'))}`,
  ].join(', ');
}

describe('tierAgents', () => {
  it('gives the first agent of each role of a tier, as agentFor launches it for a run of that tier', () => {
    const agents = {
      main: { plan: [{ runtime: 'codex', model: 'mine' }] },
      subtask: { implement: [{ runtime: 'cursor', model: 'sub-impl' }] },
    };
    const parent = { agents };
    const child = { agents, parentRunId: 1 };
    expect(tierAgents(env, parent, 'main').plan).toEqual(agentFor(env, parent, 'plan'));
    expect(tierAgents(env, parent, 'main').review).toEqual(agentFor(env, parent, 'code-review'));
    expect(tierAgents(env, parent, 'subtask').implement).toEqual(agentFor(env, child, 'implement'));
    expect(tierAgents(env, parent, 'subtask').plan).toEqual(agentFor(env, child, 'plan'));
  });

  it('raises the plan of an epic only in the main tier, as a launch does', () => {
    const epic = { epicAt: '2026-11-13T10:00:00Z' };
    expect(tierAgents(env, epic, 'main').plan).toMatchObject({ effort: 'xhigh', effortNote: 'epic' });
    expect(tierAgents(env, epic, 'subtask').plan).toEqual(agentFor(env, { ...epic, parentRunId: 1 }, 'plan'));
    expect(tierAgents(env, epic, 'subtask').plan.effort).toBe('low');
  });
});

describe('plannerAgentsSection', () => {
  it('names the main tier of a run that may not split, and nothing of the subtask tier', () => {
    const { heading, body } = plannerAgentsSection(env, null, false);
    expect(heading).toBe('Agents');
    expect(body).toBe(`The agents that plan, build and review this work: ${MAIN}.`);
  });

  it('names the agents of a stored choice as a launch picks them', () => {
    const run = {
      agents: {
        main: {
          plan: [
            { runtime: 'cursor', model: 'p1' },
            { runtime: 'claude', model: 'p2' },
          ],
          implement: [{ runtime: 'codex', model: 'i1' }],
          review: [{ runtime: 'cursor', model: 'r1' }],
        },
      },
    };
    const { body } = plannerAgentsSection(env, run, false);
    expect(body).toBe(`The agents that plan, build and review this work: ${launched(run)}.`);
    expect(body).toContain('plan cursor p1');
    expect(body).toContain('implement codex i1');
    expect(body).not.toContain('p2');
  });

  it('adds the subtask tier when the work may split, as a subtask of the run launches', () => {
    const run = { agents: { subtask: { plan: [{ runtime: 'cursor', model: 'sub-p' }] } } };
    const { body } = plannerAgentsSection(env, run, true);
    const [own, parts] = body.split('\n');
    expect(own).toBe(`The agents that plan, build and review this work: ${launched(run)}.`);
    expect(parts).toBe(
      `If the work splits, the agents that plan, build and review each part: ${launched({ ...run, parentRunId: 1 })}.`,
    );
    expect(parts).toContain('plan cursor sub-p');
  });

  it("names a subtask's own tier and shows an epic parent's raised plan level only in its own line", () => {
    const epic = { epicAt: '2026-11-13T10:00:00Z' };
    const parent = plannerAgentsSection(env, epic, true).body.split('\n');
    expect(parent[0]).toContain('plan claude claude-opus-5-5 xhigh');
    expect(parent[1]).toContain(SUBTASK);
    expect(plannerAgentsSection(env, { parentRunId: 1 }, false).body).toBe(
      `The agents that plan, build and review this work: ${SUBTASK}.`,
    );
  });

  it('leaves the level out for an agent that has none', () => {
    const run = { agents: { main: { plan: [{ runtime: 'cursor', model: 'unlisted-model' }] } } };
    expect(plannerAgentsSection(env, run, false).body).toContain('plan cursor unlisted-model, implement');
  });
});

describe('appendAgents', () => {
  it('adds the section at the end of a prompt', () => {
    const { heading, body } = plannerAgentsSection(env, null, true);
    expect(appendAgents('Follow-up.', env, null, true)).toBe(`Follow-up.\n\n${heading}:\n${body}`);
  });
});
