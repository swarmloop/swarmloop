import 'reflect-metadata';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { REBASE_CONFLICT } from '../git/rebase';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { fakeDocker } from './fake-docker.spec-helpers';
import { approvedRun, conflictingRebase } from './implement-flow.spec-helpers';
import { BlockAgentRunner } from './result-answer';
import { git } from './runs.spec-helpers';

const KEY = 'PROJ-471';
const FILE = '.swarmloop.json';
/** The naming rule the repository commits: the commit of the run carries the ticket. */
const RULE = '[{ticket} ]{subject}';

/** A manifest that runs the given checks, with the naming rule of the repository. */
function manifest(checks: string[]): string {
  return `${JSON.stringify({ version: 1, image: 'node:22-bookworm', setup: 'npm ci', cache: [], checks, git: { commit: RULE } }, null, 2)}\n`;
}

/** A manifest that a broken edit left with a trailing comma on line 4. */
const BROKEN = '{\n  "version": 1,\n  "image": "node:22-bookworm",\n  "checks": ["npm test",]\n}\n';

describe('a manifest that two runs changed, on the real implement and checks steps', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;
  let docker: ReturnType<typeof fakeDocker>;
  /** What the agent does to the worktree when a launch of it starts: its step and its prompt. */
  let onAgent: (step: string, prompt: string) => void = () => undefined;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function boot(agent: BlockAgentRunner): Promise<void> {
    blocks = agent;
    docker = fakeDocker();
    flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realSteps: ['checks'],
      repoFiles: { [FILE]: manifest(['npm test']) },
      sandboxCalls: docker.calls,
    });
    const delegate = blocks.run.bind(blocks);
    jest.spyOn(blocks, 'run').mockImplementation((input) => {
      onAgent(input.step, input.prompt ?? '');
      return delegate(input);
    });
  }

  const documents = () => flow.app.app.get(DocumentRepository);
  const currentStep = async () => (await flow.app.app.get(RunRepository).findRun(KEY))?.currentStep;

  it('sends a rebase conflict in the manifest to the rebase agent, keeps both checks and goes on to done', async () => {
    await boot(new BlockAgentRunner({ rebase: [{ block: { summary: ['kept both checks'] } }] }));
    const run = await approvedRun(flow, KEY, 'implement');
    await documents().putDocument(run, 'implementation', '- added the lint check\n');
    conflictingRebase(flow, {
      file: FILE,
      feature: manifest(['npm test', 'npm run lint']),
      base: manifest(['npm test', 'npm run e2e']),
    });
    await documents().putDocument(run, REBASE_CONFLICT, 'pending\n');
    onAgent = (_step, prompt) => {
      // A conflict resolution is an implement launch whose prompt replays the commit it stopped on.
      if (prompt.includes('The commit being replayed is')) {
        writeFileSync(join(flow.tree, FILE), manifest(['npm test', 'npm run lint', 'npm run e2e']));
      }
    };

    await flow.person('resume');

    expect(blocks.steps).toContain('rebase');
    expect(JSON.parse(git(flow.tree, ['show', `HEAD:${FILE}`])).checks).toEqual([
      'npm test',
      'npm run lint',
      'npm run e2e',
    ]);
    expect(git(flow.tree, ['log', '-1', '--format=%s'])).toBe(`${KEY} Ship the field`);
    // The checks run the commands the run read from its base; the run's own added check is not one of them.
    const checks = docker.spawned.map((launch) => launch.project?.shell);
    expect(checks).toContain('npm test');
    expect(checks).toContain('npm run e2e');
    expect(checks).not.toContain('npm run lint');
    expect(await currentStep()).toBe('done');
    await assertInvariants(flow.app);
  });

  it('returns a broken edit to implement with its line and the parser words, and goes on once it is repaired', async () => {
    await boot(new BlockAgentRunner());
    let visits = 0;
    onAgent = (step, prompt) => {
      if (step === 'implement' && !prompt.includes('The commit being replayed is')) {
        visits += 1;
        writeFileSync(join(flow.tree, FILE), visits === 1 ? BROKEN : manifest(['npm test']));
      }
    };
    await approvedRun(flow, KEY, 'implement');

    await flow.person('resume');

    const visitPrompts = blocks.prompts.filter((launch) => launch.step === 'implement');
    expect(visitPrompts).toHaveLength(2);
    expect(visitPrompts[1]?.prompt).toContain(`${FILE}: is not valid JSON after an edit, line 4: `);
    expect(await currentStep()).toBe('done');
    await assertInvariants(flow.app);
  });
});
