import 'reflect-metadata';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { checkDocker } from './check-docker.spec-helpers';
import { bootEpicFlow, epicMainKit, FEATURE, KEY, MANIFEST, task } from './flow-epic-main.spec-helpers';
import type { createFlowHarness } from './flow-harness';
import { git } from './runs.spec-helpers';

const HOME = '<html><body>Home</body></html>';
const SCREENS = JSON.stringify({
  version: 1,
  image: 'node:22',
  setup: 'npm ci',
  cache: [],
  checks: ['npm test'],
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [{ name: 'home', path: '/', sizes: [{ width: 20, height: 10 }], paths: ['web/home'] }],
  },
});

describe('an epic whose plan drew a mockup', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  const docker = checkDocker(() => 0);
  const { runs, documents, bare, seedEpic, settleAll: settle } = epicMainKit(() => flow);

  afterEach(async () => {
    jest.restoreAllMocks();
    await flow.close();
  });

  it("has it on the epic's branch", async () => {
    flow = await bootEpicFlow([], docker, { ...MANIFEST, '.swarmloop.json': SCREENS }, undefined, true, ['branch']);
    await seedEpic([task('a')]);
    const epic = (await runs().findRun(KEY))!;
    const { id, title, description, depends, files, proof } = task('a');
    const plan = {
      summary: [],
      plan: [],
      questions: [],
      tasks: [{ id, title, description, depends, files, proof }],
      contract: [],
      keep: [],
      mockups: [{ screen: 'home', change: 'new' as const, html: HOME }],
    };
    await documents().putDocument(epic, ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format(plan));
    // The plan drew the mockup before the epic had its branch, so the worktree is off it.
    git(flow.tree, ['switch', '--detach']);
    mkdirSync(join(flow.tree, 'design', 'mockups'), { recursive: true });
    writeFileSync(join(flow.tree, 'design', 'mockups', 'home.html'), HOME);

    expect((await flow.app.pipeline.step('branch', KEY)).exitCode).toBe(0);
    expect(git(flow.tree, ['branch', '--show-current'])).toBe(FEATURE);
    expect(readFileSync(join(flow.tree, 'design', 'mockups', 'home.html'), 'utf8')).toBe(HOME);

    // The epic's implement step is its split pass: before any part starts it commits the epic's own edits.
    await flow.app.pipeline.step('implement', KEY);
    await settle();

    expect(git(bare(), ['show', `refs/heads/${FEATURE}:design/mockups/home.html`])).toBe(HOME);
    expect(git(flow.tree, ['status', '--porcelain'])).toBe('');
  });
});
