import { join } from 'path';
import { parseSubtasks, type Subtask } from '../contract/steps/subtask';
import type { StepName } from '../contract/steps/steps';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { CommandRepository } from '../history/commands/command.repository';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/states/run-state';
import { writeRunState } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { checkDocker } from './check-docker.spec-helpers';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { renderMergeRequest } from '../steps/merge-request/record';
import { epicMainKit, KEY, MANIFEST, requirements } from './flow-epic-main.spec-helpers';
import { createFlowHarness, ORIGIN, setOrigin, useGitlabOrigin } from './flow-harness';
import { putStamped } from '../steps/shared/visits/gate.spec-helpers';
import { git, save } from './runs.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import type { BlockAgentRunner } from './result-answer';
import type { FakeAgentRunner } from './test-app';

export type PlacesFlow = Awaited<ReturnType<typeof createFlowHarness>>;

/** The note every task or part that waits for a place shows, with `held` places held. */
export const waitsFor = (held: number): string => `waits for a free place: ${held} of RUNS_PARALLEL`;

/**
 * Boots the real application on a repository with a real origin, with the pipeline step real and `runsParallel` places.
 * `runner` is the agent process: GatedAgents holds the agent of the harness key open, so that run keeps its place.
 * `realSteps` overrides the steps that run for real (the default is checks, commit and pipeline); the others are scripted.
 */
export async function bootPlaces(
  runsParallel: number,
  agents: {
    runner?: FakeAgentRunner;
    blocks?: BlockAgentRunner;
    implementCommits?: boolean;
    realSteps?: StepName[];
  } = {},
): Promise<PlacesFlow> {
  const flow = await createFlowHarness(KEY, {
    env: {
      CHECKOUTS_ROOT: '.',
      ...FAKE_MODEL_KEY,
      RUNS_PARALLEL: String(runsParallel),
    },
    realHost: true,
    preparedHost: true,
    taskWorktrees: true,
    realSteps: ['checks', 'commit', 'pipeline'],
    repoFiles: MANIFEST,
    sandboxCalls: checkDocker(() => 0).calls,
    ...agents,
  });
  // The origin is an url, so the backlog layer reads a project from it; main is the default branch of the repository.
  await setOrigin(flow.app, 'demo', `file://${join(flow.app.root, 'demo.git')}`);
  flow.host.defaultBranchIs('main');
  flow.host.defaultBranchPasses();
  flow.fastWaits();
  return flow;
}

/** What a spec reads and seeds on a booted flow of places: tasks, notes, starts and the held count. */
export function placesKit(flow: () => PlacesFlow) {
  const kit = epicMainKit(flow);
  const backlogs = () => flow().app.app.get(BacklogRepository);
  const runs = () => flow().app.app.get(RunRepository);

  async function backlogId(): Promise<number> {
    const backlog = await backlogs().findBacklog('shop');
    return backlog?.id as number;
  }

  /** A backlog with one active milestone and no task, as a start of the backlog left it. */
  async function seedPlainBacklog(): Promise<void> {
    flow().backlog();
    const at = new Date(flow().app.clock.now()).toISOString();
    const backlog = await backlogs().saveBacklog({
      name: 'shop',
      owner: 'ada',
      repositories: ['demo'],
      mergeMode: 'green',
      paused: false,
      createdAt: at,
    });
    await backlogs().saveMilestone({
      backlogId: backlog.id as number,
      number: 1,
      title: 'M1',
      goal: '',
      status: 'active',
      createdAt: at,
    });
  }

  /** A ready backlog task of the backlog, with no run yet; `key` names the run it will start when it is not made from the slug. */
  async function addTask(slug: string, position: number, key?: string): Promise<void> {
    const id = await backlogId();
    const [milestone] = await backlogs().milestones(id);
    await backlogs().saveTask({
      backlogId: id,
      milestoneId: milestone.id as number,
      ...(key ? { key } : {}),
      slug,
      title: slug,
      description: `Do ${slug}`,
      repositories: ['demo'],
      covers: [],
      depends: [],
      files: [`src/${slug}.ts`],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: null,
      tunesChecks: null,
      status: 'waiting',
      runKey: null,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'person',
      position,
      createdAt: milestone.createdAt,
    });
  }

  /** The id of the backlog's one milestone. */
  const milestoneId = async (): Promise<number> => (await backlogs().milestones(await backlogId()))[0].id as number;

  const noteOf = async (slug: string): Promise<string> =>
    (await backlogs().tasks(await backlogId())).find((task) => task.slug === slug)?.note ?? '';
  const runKeyOf = async (slug: string): Promise<string | null> =>
    (await backlogs().tasks(await backlogId())).find((task) => task.slug === slug)?.runKey ?? null;

  /**
   * The epic between passes, in the backlog. `started` parts have a run and a worktree, as `seedEpic` makes them; the
   * `ready` parts of its plan have not started: no run and no worktree, so each is ready for a place.
   */
  async function seedReadyEpic(ready: Subtask[], started: Subtask[] = []): Promise<void> {
    await kit.seedEpic(started);
    const parent = (await runs().findRun(KEY))!;
    await kit.documents().putDocument(parent, 'subtasks', `${JSON.stringify([...started, ...ready])}\n`);
  }

  /**
   * An epic outside any backlog, between passes with its parts all ready: a run, the documents its pass reads and no run
   * or worktree for any part. Its pass is due, as a pass leaves it.
   */
  async function seedBareEpic(key: string, list: Subtask[]): Promise<void> {
    const parent = await save(runs(), key, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    await storeRun(runs(), parent);
    const documents = kit.documents();
    await documents.putDocument(parent, 'requirements', requirements);
    await documents.putDocument(parent, 'repos', 'demo\n');
    await documents.putDocument(parent, 'subtasks', `${JSON.stringify(list)}\n`);
    writeRunState(parent, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'subtasks run' },
    });
    await storeRun(runs(), parent);
  }

  /** A run goes to `step` working, as a step that begins leaves it. A run in its pipeline step waits for CI and holds no place. */
  async function drive(key: string, step: string): Promise<void> {
    const run = (await runs().findRun(key))!;
    writeRunState(run, { status: 'running', currentStep: step });
    await storeRun(runs(), run);
  }

  /** A started part's run waits for its turn at implement, as a part whose start is sent and not claimed yet: it holds a place. */
  async function queue(key: string): Promise<void> {
    const run = (await runs().findRun(key))!;
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: REASON.queued, message: 'queued' },
    });
    await storeRun(runs(), run);
  }

  /**
   * An epic between passes whose parts are all ready, with no run for any of them, as a pass leaves them. Each part has
   * its worktree on the epic's branch with a commit of its own, so the start that a pass sends runs the part's drive.
   */
  async function seedReadyWorktrees(ready: Subtask[], started: Subtask[] = []): Promise<void> {
    await seedReadyEpic(ready, started);
    const clone = join(flow().app.root, 'demo');
    for (const item of ready) {
      const branch = kit.partWorktree(item.id);
      git(kit.treeOf(item.id), ['push', 'origin', branch]);
    }
    // The parts' steps after their seed push and open merge requests on the gitlab origin, as a real checkout's does.
    await useGitlabOrigin(flow().app, clone);
    // The fake host fetches the plain origin, which only the bare repository of the spec answers.
    git(clone, ['config', '--add', `url.${join(flow().app.root, 'demo.git')}.insteadOf`, ORIGIN]);
  }

  /** The part's run stands at its pipeline with a green review and a commit whose CI is not reported yet; its sha. */
  async function readyForCi(id: string): Promise<string> {
    const part = kit.childKey(id);
    const sha = git(kit.treeOf(id), ['rev-parse', 'HEAD']);
    const run = (await runs().findRun(part))!;
    const ref = `project: group/demo\nref: feature/${KEY}-${id}\nsha: ${sha}\n`;
    await putStamped(flow().app.app, run, 'review_report', '- the field ships\n', ['demo']);
    await putStamped(flow().app.app, run, 'pipeline_ref', ref, ['demo']);
    return sha;
  }

  /** The part's run is done with a merged merge request, as the epic flow specs store a merged part. */
  async function merged(id: string, iid = 1): Promise<void> {
    const run = (await runs().findRun(kit.childKey(id)))!;
    const record = { project: 'demo', iid, url: `https://code.example/demo/${iid}`, draft: false, summary: '' };
    await kit.documents().putDocument(run, 'requirements', requirements);
    await kit.documents().putDocument(run, 'repos', 'demo\n');
    await kit.documents().putDocument(run, 'merge_request', renderMergeRequest([record]));
    writeRunState(run, { status: 'done', currentStep: 'done' });
    await storeRun(runs(), run);
  }

  /** The parts of the epic with `key`, as its plan document stores them. */
  async function partsOf(key: string = KEY): Promise<Subtask[]> {
    return parseSubtasks(await kit.documents().latestBody(key, 'subtasks'));
  }
  const partNote = async (id: string, key: string = KEY): Promise<string> =>
    (await partsOf(key)).find((part) => part.id === id)?.note ?? '';

  /** The keys the flow launched since `offset`. */
  const launchedSince = (offset: number): string[] => flow().launched.slice(offset);

  /** The start commands stored for a run. */
  async function startsOf(key: string): Promise<number> {
    const run = await runs().findRun(key);
    if (!run) return 0;
    return (await flow().app.app.get(CommandRepository).listForRun(run.id)).filter(
      (command) => command.type === 'start',
    ).length;
  }

  /** Waits until `check` holds, one turn of the event loop at a time, for the state that a hand-out or a wake sets. */
  async function until(check: () => Promise<boolean>): Promise<void> {
    while (!(await check())) await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const held = () => runs().heldPlaces();
  const commands = () => flow().app.app.get(CommandService);

  /** One pass of the backlog; `settle` waits for every command it started and every run that works, so a spec with an agent held open leaves it out. */
  async function backlogPass(settle = true): Promise<void> {
    await flow().backlog().scheduler.tick();
    if (settle) await flow().app.settled();
  }

  /** The epic's own pass over its parts; `settle` waits for every run that works, so a spec with an agent held open leaves it out. */
  async function epicPass(key: string = KEY, settle = true): Promise<void> {
    await flow().app.pipeline.step('implement', key);
    if (settle) await flow().app.settled();
  }

  return {
    ...kit,
    seedReadyEpic,
    seedPlainBacklog,
    milestoneId,
    seedBareEpic,
    queue,
    drive,
    until,
    seedReadyWorktrees,
    merged,
    readyForCi,
    addTask,
    noteOf,
    runKeyOf,
    partsOf,
    partNote,
    launchedSince,
    startsOf,
    held,
    commands,
    backlogPass,
    epicPass,
  };
}
