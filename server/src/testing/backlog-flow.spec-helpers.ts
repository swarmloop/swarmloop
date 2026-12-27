import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { remoteProject } from '../integrations/code-host/remote-project';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { renderMergeRequest } from '../steps/merge-request/record';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness, setOrigin } from './flow-harness';
import { storeRun } from './store-run.spec-helpers';
import { git } from './runs.spec-helpers';

export const OWNER = 'owner';
export const BACKLOG = 'shop';
const ROUNDS = 40;

/** The files each task writes: a and c change the same one. */
export const FILES: Record<string, string> = {
  a: 'src/shared.ts',
  b: 'src/b.ts',
  c: 'src/shared.ts',
  d: 'src/d.ts',
  e: 'src/e.ts',
};

/** A whole-flow world: the flow harness, the project of the demo origin and the default branch the demo repository merges to. */
export interface FlowWorld {
  flow: Awaited<ReturnType<typeof createFlowHarness>>;
  project: string;
  defaultBranch: string;
}

/** Boots the flow with the demo repository as the origin of the backlog, on a fake host that reads and merges in one bare repository. */
export async function startFlow(key: string): Promise<FlowWorld> {
  const flow = await createFlowHarness(key, {
    env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
    realImplement: false,
    realReview: false,
  });
  // The origin is an url, so the backlog layer reads a project from it; the fake host reads and merges in the same bare repository.
  const url = `file://${join(flow.app.root, 'demo.git')}`;
  await setOrigin(flow.app, 'demo', url);
  flow.host.defaultBranchPasses();
  return { flow, project: remoteProject(url).project, defaultBranch: `feature/${key}-ship-the-field` };
}

/** The backlog of the owner with one milestone, two requirements and the tasks a, b (after a) and c, with the milestone run. */
export async function setUpBacklog(world: FlowWorld): Promise<number> {
  const { actions } = world.flow.backlog();
  await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
  await actions.proposeMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
  await actions.addRequirements(OWNER, BACKLOG, 1, { texts: ['Orders can be placed', 'Orders can be listed'] });
  const task = (id: string, rest: { depends?: string[]; covers: string[] }) => ({
    id,
    title: `Task ${id}`,
    description: `Do ${id}.`,
    repositories: ['demo'],
    files: [FILES[id]],
    proof: [`${id}.spec.ts`],
    milestone: 1,
    ...rest,
  });
  await actions.addTasks(OWNER, BACKLOG, [
    task('a', { covers: ['M1.R1'] }),
    task('b', { depends: ['a'], covers: ['M1.R2'] }),
    task('c', { covers: ['M1.R2'] }),
  ]);
  await actions.runMilestone(OWNER, BACKLOG, 1);
  return (await world.flow.app.app.get(BacklogRepository).findBacklog(BACKLOG))!.id as number;
}

/** The work of a task's run, as its steps leave it: a branch with one commit, its merge request and a passing pipeline; the run is done. Gives the merge request's number. */
export async function deliverRun(world: FlowWorld, slug: string, runKey: string): Promise<number> {
  const { flow, project, defaultBranch } = world;
  const documents = flow.app.app.get(DocumentRepository);
  const runs = flow.app.app.get(RunRepository);
  const run = (await runs.findRun(runKey))!;
  const clone = join(flow.app.root, 'demo');
  const tree = join(flow.app.root, 'worktrees', runKey, 'demo');
  const branch = `feature/${runKey}`;
  git(clone, ['fetch', 'origin']);
  mkdirSync(join(tree, '..'), { recursive: true });
  git(clone, ['worktree', 'add', '-b', branch, tree, `origin/${defaultBranch}`]);
  mkdirSync(join(tree, 'src'), { recursive: true });
  writeFileSync(join(tree, FILES[slug]), `export const ${slug} = '${runKey}';\n`);
  git(tree, ['add', FILES[slug]]);
  git(tree, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'commit', '-m', `feat: ${slug}`]);
  git(tree, ['push', 'origin', branch]);
  const sha = git(tree, ['rev-parse', 'HEAD']);
  flow.host.ci.pass(sha);
  const { record } = await flow.host.openMergeRequest({
    project,
    source: branch,
    target: defaultBranch,
    title: slug,
    summary: '',
    draft: false,
  });
  // The prepare step stores the repositories of the run, which the merge request of each one is read against.
  await documents.putDocument(run, ARTIFACTS.repos.kind, 'demo');
  await documents.putDocument(run, 'merge_request', renderMergeRequest([record]));
  await documents.putDocument(run, 'pipeline_ref', `project: ${project}\nref: ${branch}\nsha: ${sha}\n`);
  run.codeHost = 'gitlab';
  writeRunState(run, { status: 'done', currentStep: 'done' });
  await storeRun(runs, run);
  return record.iid;
}

/** Every pass: the scheduler starts and merges, each run it started is delivered, and the server's own pass runs, until every task of the backlog is merged. */
export async function driveBacklog(world: FlowWorld, id: number): Promise<void> {
  const { flow } = world;
  const backlogs = flow.app.app.get(BacklogRepository);
  const delivered = new Set<string>();
  for (let round = 0; round < ROUNDS; round++) {
    await flow.backlog().scheduler.tick();
    const tasks = await backlogs.tasks(id);
    if (tasks.every((task) => task.status === 'merged')) return;
    for (const task of tasks) {
      if (
        task.runKey === null ||
        delivered.has(task.runKey) ||
        !(await flow.app.app.get(RunRepository).findRun(task.runKey))
      )
        continue;
      await deliverRun(world, task.slug, task.runKey);
      delivered.add(task.runKey);
    }
    await flow.tick();
  }
  const shown = (await backlogs.tasks(id)).map((task) => `${task.slug}: ${task.status} ${task.note}`);
  throw new Error(`the tasks did not all merge in ${ROUNDS} passes: ${shown.join(' | ')}`);
}
