import 'reflect-metadata';
import { seedSession } from './memory-agent-steps';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { storeRun } from './store-run.spec-helpers';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { isAbsolute, join } from 'path';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { RunRepository } from '../history/runs/run.repository';
import { storedState } from '../history/run-state';
import { RunRebase } from '../steps/run-rebase';
import { agentStateDir } from '../sandbox/launch/launch';
import { sessionHome } from '../history/accounts/session-group';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { DocumentRepository } from '../history/documents/document.repository';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { ConflictAgent, createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { git, remember } from './runs.spec-helpers';

const KEY = 'PROJ-490';
const FEATURE = `feature/${KEY}-ship-the-field`;
const ANSWER = 'Keep the version of main.';
const OWN = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com'];

describe('a conflict that the agent leaves open is a question up the planners', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let agent: ConflictAgent;
  let tip: string;

  /** The agent gives the merge up until the planner's answer reaches its prompt, then resolves the file as main has it. */
  async function boot(): Promise<void> {
    agent = new ConflictAgent(
      (prompt) => {
        if (prompt.includes(ANSWER))
          return writeFileSync(join(flow.tree, 'src', 'readme.ts'), 'export const readme = 3;\n');
        const state = git(flow.tree, ['rev-parse', '--git-path', 'swarmloop-rebase']);
        rmSync(isAbsolute(state) ? state : join(flow.tree, state), { force: true });
        git(flow.tree, ['reset', '--hard', tip]);
      },
      { plan: [{ block: { reply: ANSWER } }] },
    );
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      blocks: agent,
    });
    const bare = join(flow.app.root, 'demo.git');
    git(join(flow.app.root, 'demo'), ['remote', 'set-url', 'origin', `file://${bare}`]);
    flow.host.defaultBranchIs('main');
    flow.host.defaultBranchPasses();
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const get = <T>(token: new (...args: never[]) => T): T => flow.app.app.get(token);
  const questions = async () =>
    (await get(PlanChatStore).read(KEY)).entries.filter((entry) => entry.kind === 'question');
  const stored = async () => storedState((await get(RunRepository).findRun(KEY))!);

  function commit(tree: string, text: string): void {
    writeFileSync(join(tree, 'src', 'readme.ts'), text);
    git(tree, ['add', 'src/readme.ts']);
    git(tree, [...OWN, 'commit', '-m', 'feat: readme']);
  }

  /** The run's own commit conflicts with main, and a person's Rebase parks the rebase and sends the run to implement. */
  async function parked(): Promise<void> {
    const runs = get(RunRepository);
    const run = await remember(runs, get(DocumentRepository), KEY, 'implement', 'idle');
    run.codeHost = 'gitlab';
    await storeRun(runs, run);
    await get(DocumentRepository).putDocument(run, 'implementation', '- the field\n');
    await get(DocumentRepository).putDocument(
      run,
      'requirements',
      `${JSON.stringify({
        prompt: 'Ship the field\n',
        tickets: [{ key: KEY, summary: 'Ship the field' }],
        plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
      })}\n`,
    );
    // The run's planner has a chat to answer in, as a run that planned has.
    mkdirSync(agentStateDir(flow.app.root, KEY, sessionHome('plan')), { recursive: true });
    await seedSession(flow.app.app.get(AgentStepRepository), KEY, 'plan', { runtime: 'claude', chatId: 'plan-chat' });
    commit(flow.tree, 'export const readme = 2;\n');
    tip = git(flow.tree, ['rev-parse', 'HEAD']);
    git(flow.tree, ['push', 'origin', FEATURE]);
    const bare = join(flow.app.root, 'demo.git');
    const other = join(flow.app.root, 'main-clone');
    git(flow.app.root, ['clone', '--branch', 'main', bare, other]);
    commit(other, 'export const readme = 4;\n');
    git(other, ['push', 'origin', 'main']);
    expect(await get(RunRebase).rebase(KEY)).toBe('resolve');
    expect(await get(DocumentRepository).latestBody(KEY, 'rebase_conflict')).toMatch(/^pending-implement/);
  }

  it('asks the run’s planner with the repository and the files, and the answer starts implement again', async () => {
    await boot();
    await parked();
    const rebased = jest.spyOn(get(SubtaskPort), 'rebase');

    await flow.app.pipeline.runThrough(KEY, { auto: true });

    const [asked] = await questions();
    expect(asked?.text).toContain('demo still conflicts in src/readme.ts');
    expect(asked?.state).toBe('taken');
    const plannerTurn = agent.prompts.find((launch) => launch.step === 'plan');
    expect(plannerTurn?.prompt).toContain('demo still conflicts in src/readme.ts');
    expect(agent.conflicts).toHaveLength(2);
    expect(agent.conflicts[0]).not.toContain(ANSWER);
    expect(agent.conflicts[1]).toContain(ANSWER);
    expect(['blocked', 'failed']).not.toContain((await stored()).state);
    expect(rebased).not.toHaveBeenCalled();
    expect(readFileSync(join(flow.tree, 'src', 'readme.ts'), 'utf8')).toBe('export const readme = 3;\n');
    await assertInvariants(flow.app);
  });
});
