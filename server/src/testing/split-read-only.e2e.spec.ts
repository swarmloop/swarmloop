import 'reflect-metadata';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { SandboxMount } from '../core/files/sandbox-mount';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { agentStateDir } from '../sandbox/launch/launch';
import { parseSubtasks, type Subtask } from '../contract/steps/subtask';
import { PipelineService } from '../pipeline/pipeline.service';
import type { Tree } from '../steps/commit/git';
import { RebasedPublisher } from '../steps/shared/publishing/rebased-publisher';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { driveParts } from './flow-epic-main.spec-helpers';
import { createFlowHarness, useGitlabOrigin } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { copyMainWithOrigin } from './git-fixture';
import { BlockAgentRunner } from './result-answer';
import { git, save } from './runs.spec-helpers';
import { storeRun } from './store-run.spec-helpers';

const KEY = 'PROJ-500';
const OWNER = 'ada';
const BACKLOG = 'shop';
const FEATURE = `feature/${KEY}-ship-the-field`;
/** The text the scripted agents append to the read-only copy's tracked file, so the review diff can be checked for it. */
const MARK = 'read only edit';
const PARTS = ['a'];
const ROUNDS = 40;

type Launch = Parameters<BlockAgentRunner['run']>[0];

/** What the agents of a launch saw of a read-only copy they were given: its HEAD and the branch it names. */
interface Copy {
  runKey: string;
  step: string;
  head: string;
  abbrev: string;
}

/** The diff a reviewer was given at its launch, `briefs/diff.md` of its agent state. */
interface Review {
  runKey: string;
  step: string;
  diff: string;
}

interface Seen {
  copies: Copy[];
  reviews: Review[];
  launches: { runKey: string; step: string }[];
}

const task = (id: string): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [`demo/src/${id}.ts`],
  proof: `${id}.spec.ts`,
  status: 'waiting',
});

const requirements = `${JSON.stringify({
  prompt: 'Ship the field\n',
  tickets: [{ key: KEY, summary: 'Ship the field' }],
  plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
})}\n`;

const worktreeOf = (root: string, runKey: string, repo: string) => join(root, 'worktrees', runKey, repo);

/**
 * The scripted agents of a split run. Each implement launch and code-review launch that is given a read-only copy records
 * the copy's HEAD, then installs a file in it and edits its tracked file. A part's implement also writes its own file in
 * the written repository. A reviewer's kept diff is read at its launch.
 */
function scriptAgents(blocks: BlockAgentRunner, root: string): Seen {
  const seen: Seen = { copies: [], reviews: [], launches: [] };
  const run = blocks.run.bind(blocks);
  jest.spyOn(blocks, 'run').mockImplementation((input: Launch) => {
    const { step, runKey } = input;
    if (!runKey) return run(input);
    seen.launches.push({ runKey, step });
    const mounts = (input as Launch & { mounts?: SandboxMount[] }).mounts ?? [];
    if (step === 'implement' || step.startsWith('code-review-')) {
      for (const mount of mounts.filter((item) => item.scratch)) {
        seen.copies.push({
          runKey,
          step,
          head: git(mount.hostPath, ['rev-parse', 'HEAD']),
          abbrev: git(mount.hostPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
        });
        mkdirSync(join(mount.hostPath, 'installed'), { recursive: true });
        writeFileSync(join(mount.hostPath, 'installed', 'pkg.txt'), 'installed\n');
        appendFileSync(join(mount.hostPath, 'src', 'readme.ts'), `// ${MARK} of ${runKey} in ${step}\n`);
      }
    }
    if (step === 'implement' && runKey !== KEY) {
      const id = runKey.slice(KEY.length + 1);
      writeFileSync(join(worktreeOf(root, runKey, 'demo'), 'src', `${id}.ts`), `export const ${id} = 1;\n`);
    }
    if (step.startsWith('code-review-')) {
      const diff = join(agentStateDir(root, runKey, step), 'briefs', 'diff.md');
      seen.reviews.push({ runKey, step, diff: existsSync(diff) ? readFileSync(diff, 'utf8') : '' });
    }
    return run(input);
  });
  return seen;
}

describe('a split run leaves a read-only repository untouched', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('finishes its parts and the parent with the read-only copy on main and no ref, merge request or review change in it', async () => {
    const blocks = new BlockAgentRunner();
    const flow = await createFlowHarness(KEY, {
      blocks,
      realHost: true,
      taskWorktrees: true,
      realSteps: ['prepare', 'branch', 'commit'],
      env: { CHECKOUTS_ROOT: '.', RUNS_PARALLEL: '4', ...FAKE_MODEL_KEY },
    });
    flow.fastWaits();
    const { app } = flow;
    const runs = app.app.get(RunRepository);
    const documents = app.app.get(DocumentRepository);
    const root = app.root;
    const legacy = join(root, 'legacy');
    const legacyBare = join(root, 'legacy.git');
    const legacyTree = worktreeOf(root, KEY, 'legacy');

    flow.host.defaultBranchIs('main');
    flow.host.defaultBranchPasses();
    await useGitlabOrigin(app, flow.tree);
    copyMainWithOrigin(root, 'legacy');
    await useGitlabOrigin(app, legacy, 'legacy');
    // The parts' own fetches name the plain url, which only this rewrite sends to the local bare repository.
    for (const [tree, repo] of [
      [flow.tree, 'demo'],
      [legacy, 'legacy'],
    ]) {
      git(tree, [
        'config',
        '--add',
        `url.${join(root, `${repo}.git`)}.insteadOf`,
        `https://gitlab.example/group/${repo}.git`,
      ]);
    }
    mkdirSync(join(root, 'worktrees', KEY), { recursive: true });
    git(legacy, ['worktree', 'add', '--detach', legacyTree, 'main']);

    await flow.backlog().actions.createBacklog(OWNER, {
      name: BACKLOG,
      repositories: ['demo', 'legacy'],
      readOnly: ['legacy'],
      mergeMode: 'green',
    });
    const [backlog] = await app.app.get(BacklogRepository).listBacklogs();
    const parent = await save(runs, KEY, 'branch', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\nlegacy\n';
    parent.backlogId = backlog.id as number;
    parent.codeHost = 'gitlab';
    await storeRun(runs, parent);
    await documents.putDocument(parent, 'requirements', requirements);
    await documents.putDocument(parent, 'repos', 'demo\nlegacy\n');
    await documents.putDocument(parent, 'subtasks', `${JSON.stringify(PARTS.map(task))}\n`);

    const refsOf = () => git(legacyBare, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const refsBefore = refsOf();
    const mainSha = git(legacyBare, ['rev-parse', 'refs/heads/main']);
    const seen = scriptAgents(blocks, root);
    driveParts(flow);
    const opened = jest.spyOn(flow.host, 'openMergeRequest');

    await app.pipeline.step('branch', KEY);
    await app.app.get(PipelineService).runThrough(KEY);
    const stepOf = async (key: string) => (await runs.findRun(key))?.currentStep;
    for (let round = 0; round < ROUNDS && (await stepOf(KEY)) !== 'done'; round++) {
      for (const tree of [flow.tree, ...PARTS.map((id) => worktreeOf(root, `${KEY}-${id}`, 'demo'))]) {
        if (existsSync(tree)) flow.host.ci.pass(git(tree, ['rev-parse', 'HEAD']));
      }
      await flow.tick();
      await assertInvariants(app);
    }

    // The run finishes its parts and reaches done.
    expect(await stepOf(KEY)).toBe('done');
    const subtasks = parseSubtasks(await documents.latestBody(KEY, 'subtasks'));
    expect(Object.fromEntries(subtasks.map((item) => [item.id, item.status]))).toEqual(
      Object.fromEntries(PARTS.map((id) => [id, 'merged'])),
    );

    // Each part and the parent stand on main's commit in their read-only copy, which the agents wrote into.
    expect(seen.copies.length).toBeGreaterThan(0);
    for (const copy of seen.copies) {
      expect(copy.head).toBe(mainSha);
      expect(copy.abbrev).toBe('HEAD');
    }
    for (const id of PARTS) {
      const steps = seen.copies.filter((copy) => copy.runKey === `${KEY}-${id}`).map((copy) => copy.step);
      expect(steps).toContain('implement');
      expect(steps.some((step) => step.startsWith('code-review-'))).toBe(true);
    }

    // The read-only origin gets no ref and no merge request is opened for it.
    expect(refsOf()).toBe(refsBefore);
    expect(opened).toHaveBeenCalled();
    for (const [draft] of opened.mock.calls) expect(draft.project).toBe('group/demo');

    // The review diffs show the written repository only: its section, never the read-only copy's edits or installs.
    for (const review of seen.reviews) {
      expect(review.diff).not.toContain('## legacy');
      expect(review.diff).not.toContain(MARK);
      expect(review.diff).not.toContain('installed/pkg.txt');
    }
    for (const id of PARTS) {
      const reviews = seen.reviews.filter((review) => review.runKey === `${KEY}-${id}`);
      expect(reviews.length).toBeGreaterThan(0);
      for (const review of reviews) expect(review.diff).toContain(`src/${id}.ts`);
    }
    const parentReviews = seen.reviews.filter((review) => review.runKey === KEY);
    expect(parentReviews.length).toBeGreaterThan(0);
    for (const review of parentReviews) {
      for (const id of PARTS) expect(review.diff).toContain(`src/${id}.ts`);
    }

    // No review round repeats: each reviewer launches once per run.
    const rounds = new Map<string, number>();
    for (const { runKey, step } of seen.launches.filter((launch) => launch.step.startsWith('code-review-'))) {
      rounds.set(`${runKey} ${step}`, (rounds.get(`${runKey} ${step}`) ?? 0) + 1);
    }
    expect([...rounds.values()].every((count) => count === 1)).toBe(true);
    for (const runKey of [KEY, ...PARTS.map((id) => `${KEY}-${id}`)]) {
      expect(seen.launches.some((launch) => launch.runKey === runKey && launch.step.startsWith('code-review-'))).toBe(
        true,
      );
    }

    // A push asked directly on the read-only copy is refused, and the refs stay as they were.
    const parentRun = (await runs.findRun(KEY))!;
    const legacyCopy: Tree = { repo: 'legacy', path: legacyTree };
    await expect(
      app.app
        .get(RebasedPublisher)
        .pushRef(legacyCopy, FEATURE, null, parentRun, legacyBare, 'commit', async () => null),
    ).rejects.toThrow('legacy is read only and is never pushed');
    expect(refsOf()).toBe(refsBefore);
  });
});
