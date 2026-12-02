import { handoffText } from '../steps/shared/visits/handoff';
import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { parseSubtasks, type Subtask } from '../contract/steps/subtask';
import { ConflictException } from '@nestjs/common';
import { RunRebaseService } from '../api/run-commands/run-rebase.service';
import { FlowRepository } from '../history/documents/flow.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { CommandService } from '../pipeline/commands/command.service';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { branchName, summaryForBranch } from '../git/naming/git-names';
import { renderMergeRequest } from '../steps/merge-request/record';
import { putStamped } from '../steps/shared/visits/gate.spec-helpers';
import * as fetchModule from '../git/rebase/fetch';
import { RunRebase } from '../steps/run-rebase';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { git, save } from './runs.spec-helpers';

const KEY = 'PROJ-470';
const FEATURE = `feature/${KEY}-ship-the-field`;

const task = (id: string, files = [`src/${id}.ts`]): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files,
  proof: `${id}.spec.ts`,
  status: 'waiting',
});

const requirements = `${JSON.stringify({
  prompt: 'Ship the field\n',
  tickets: [{ key: KEY, summary: 'Ship the field' }],
  plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
})}\n`;

describe('the feature branch stays green: every merge is of a task tested on top', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  /** The rebase commands the parent sent, by run key: the idempotency key and the payload. */
  let rebases: { key: string; payload: Record<string, unknown>; idempotencyKey?: string }[];
  /** When set, the Rebase command the parent sends runs for real on the worktree of the task. */
  let realRebases = false;

  beforeEach(async () => {
    flow = await createFlowHarness(KEY, { realHost: true, taskWorktrees: true });
    rebases = [];
    realRebases = false;
    const commands = flow.app.app.get(CommandService);
    const accept = commands.accept.bind(commands);
    jest.spyOn(commands, 'accept').mockImplementation((type, key, payload, options) => {
      if (type !== 'rebase') return accept(type, key, payload, options);
      // The command door runs a repeat of one idempotency key once.
      if (!rebases.some((sent) => sent.idempotencyKey === options?.idempotencyKey)) {
        rebases.push({ key, payload, idempotencyKey: options?.idempotencyKey });
      }
      return realRebases ? accept(type, key, payload, options) : (Promise.resolve({}) as ReturnType<typeof accept>);
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    // A rebase the last pass accepted still runs git in the clone; the root goes only after it ends.
    await flow.app.app.get(CommandService).idle();
    await flow.close();
  });

  const runs = () => flow.app.app.get(RunRepository);
  const documents = () => flow.app.app.get(DocumentRepository);
  const clone = () => join(flow.app.root, 'demo');
  const treeOf = (id: string) => join(flow.app.root, 'worktrees', `${KEY}-${id}`, 'demo');
  const tasks = async () => parseSubtasks(await documents().latestBody(KEY, 'subtasks'));
  const statuses = async () => Object.fromEntries((await tasks()).map((item) => [item.id, item.status]));
  const noteOf = async (id: string) => (await tasks()).find((item) => item.id === id)?.note;

  /** The parent and every task run have no step or rebase left, so closing the app removes no repository in use. */
  async function idleAll(): Promise<void> {
    await flow.app.app.get(CommandService).idle();
    for (const key of [KEY, ...(await tasks()).map((item) => `${KEY}-${item.id}`)]) {
      await flow.app.pipeline.whenIdle(key);
    }
  }

  async function pass(): Promise<void> {
    await flow.app.app.get(CommandService).idle();
    await flow.app.pipeline.whenIdle(KEY);
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.app.get(CommandService).idle();
    await flow.tick();
    await idleAll();
    await assertInvariants(flow.app);
  }

  async function seedEpic(list: Subtask[]): Promise<void> {
    const parent = await save(runs(), KEY, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    parent.codeHost = 'gitlab';
    await storeRun(runs(), parent);
    await documents().putDocument(parent, 'requirements', requirements);
    await documents().putDocument(parent, 'repos', 'demo\n');
    await documents().putDocument(parent, 'subtasks', `${JSON.stringify(list)}\n`);
    await pass();
  }

  /** The task's branch is cut from the feature branch as it is, gets one commit on `file`, is pushed and has a merge request. Its run ends in `status`. */
  async function deliver(id: string, file: string, text: string, status: 'done' | 'failed' | 'running' = 'done') {
    const run = (await runs().findRun(`${KEY}-${id}`))!;
    const branch = branchName(run.key, summaryForBranch(requirements, run.key));
    const tree = treeOf(id);
    git(clone(), ['fetch', 'origin']);
    mkdirSync(join(tree, '..'), { recursive: true });
    git(clone(), ['worktree', 'add', '-b', branch, tree, `origin/${FEATURE}`]);
    mkdirSync(join(tree, 'src'), { recursive: true });
    writeFileSync(join(tree, file), text);
    git(tree, ['add', file]);
    git(tree, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'commit', '-m', `feat: ${id}`]);
    git(tree, ['push', 'origin', branch]);
    flow.host.ci.pass(git(tree, ['rev-parse', 'HEAD']));
    const { record } = await flow.host.openMergeRequest({
      project: 'demo',
      source: branch,
      target: FEATURE,
      title: id,
      summary: '',
      draft: false,
    });
    await documents().putDocument(run, 'requirements', requirements);
    await documents().putDocument(run, 'repos', 'demo\n');
    await documents().putDocument(run, 'implementation', '- shipped the task\n');
    run.prompt = `branch: ${FEATURE}\n`;
    await documents().putDocument(run, 'merge_request', renderMergeRequest([record]));
    writeRunState(run, { status, currentStep: status === 'done' ? 'done' : 'implement' });
    await storeRun(runs(), run);
    return { run, branch, tree, iid: record.iid };
  }

  /** The steps after the rebase ran: the rebased head is pushed, and CI has its result for it. */
  function pushed(tree: string, branch: string, ci: 'pass' | 'fail'): void {
    git(tree, ['push', '--force', 'origin', branch]);
    if (ci === 'pass') flow.host.ci.pass(git(tree, ['rev-parse', 'HEAD']));
    else flow.host.ci.failBranch(branch, 'test failed on top of the feature branch');
  }

  async function finish(id: string): Promise<void> {
    const run = (await runs().findRun(`${KEY}-${id}`))!;
    writeRunState(run, { status: 'done', currentStep: 'done' });
    await storeRun(runs(), run);
  }

  it('rebases a green task that is behind the feature branch, runs its gates again, and merges it with no return counted', async () => {
    realRebases = true;
    await seedEpic([task('a'), task('b')]);
    const first = await deliver('a', 'src/a.ts', 'export const a = 1;\n');
    const second = await deliver('b', 'src/b.ts', 'export const b = 1;\n');

    await pass();

    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
    expect(await statuses()).toEqual({ a: 'merged', b: 'running' });
    // The rebase ran on the worktree: the review of the task stands, so it goes to its checks and CI.
    expect((await runs().findRun(`${KEY}-b`))?.currentStep).toBe('checks');
    const phases = (await flow.app.app.get(FlowRepository).listFlows(second.run.id)).at(-1)?.phases ?? '';
    expect(phases).not.toContain('code-review');
    const tip = git(clone(), ['rev-parse', `origin/${FEATURE}`]);
    expect(rebases).toEqual([
      { key: `${KEY}-b`, payload: { byParent: true }, idempotencyKey: `subtask-rebase-${KEY}-b-${tip}` },
    ]);
    expect(await noteOf('b')).toBe('rebased onto the epic: the feature branch moved on');

    pushed(second.tree, second.branch, 'pass');
    // The rebase put its request back to draft; the merge request step that follows the gates takes it out of draft.
    await flow.host.setDraft('demo', second.iid, false);
    await finish('b');
    // The last merge sends the epic on to its checks, which this spec does not run.
    await flow.app.pipeline.whenIdle(KEY);
    await flow.app.pipeline.step('implement', KEY);

    expect([...flow.host.merged.keys()]).toEqual([first.iid, second.iid]);
    expect(await statuses()).toEqual({ a: 'merged', b: 'merged' });
    expect(rebases).toHaveLength(1);
    expect(flow.host.landed.map((landing) => landing.testedOnTop)).toEqual([true, true]);
  });

  it('keeps the feature branch green when two tasks pass alone and fail together: the second one returns to implement', async () => {
    realRebases = true;
    await seedEpic([task('a'), task('b')]);
    const first = await deliver('a', 'src/a.ts', 'export const a = 1;\n');
    const second = await deliver('b', 'src/b.ts', 'export const b = 1;\n');

    await pass();
    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
    // The rebase ran on the worktree of b, so its pipeline step now tests b on top of a.
    pushed(second.tree, second.branch, 'fail');
    const run = (await runs().findRun(`${KEY}-b`))!;
    run.codeHost = 'gitlab';
    writeRunState(run, { status: 'running', currentStep: 'pipeline' });
    await storeRun(runs(), run);
    const ref = `project: group/demo\nref: ${second.branch}\nsha: ${git(second.tree, ['rev-parse', 'HEAD'])}\n`;
    await putStamped(flow.app.app, run, 'pipeline_ref', ref, ['demo']);
    await putStamped(flow.app.app, run, 'review_report', '- the field ships\n', ['demo']);

    await flow.app.pipeline.step('pipeline', `${KEY}-b`);

    const returned = (await runs().findRun(`${KEY}-b`))!;
    expect(returned.currentStep).toBe('implement');
    expect(returned.attemptsPipeline).toBe(1);
    // The driver would start implement now. The step ended with the run working at implement, as the parent sees it.
    writeRunState(returned, { status: 'running', currentStep: 'implement' });
    await storeRun(runs(), returned);
    await pass();
    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
    expect(flow.host.landed.every((landing) => landing.testedOnTop)).toBe(true);
    expect(flow.host.ci.passed(git(second.tree, ['rev-parse', 'HEAD']), second.branch)).toBe(false);
  });

  it('rebases a green task whose worktree retention removed, with no person involved, and merges nothing untested', async () => {
    await seedEpic([task('a'), task('b')]);
    const first = await deliver('a', 'src/a.ts', 'export const a = 1;\n');
    const second = await deliver('b', 'src/b.ts', 'export const b = 1;\n');
    rmSync(second.tree, { recursive: true, force: true });

    await pass();

    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
    expect(await statuses()).toEqual({ a: 'merged', b: 'running' });
    expect(rebases.map((sent) => [sent.key, sent.payload])).toEqual([[`${KEY}-b`, { byParent: true }]]);
    expect(await noteOf('b')).toBe('rebased onto the epic: the feature branch moved on');
  });

  it('waits with its next try when the branch of a green task cannot be fetched, and rebases it once the host answers', async () => {
    await seedEpic([task('a'), task('b')]);
    const first = await deliver('a', 'src/a.ts', 'export const a = 1;\n');
    const second = await deliver('b', 'src/b.ts', 'export const b = 1;\n');
    // The host does not answer a fetch in the worktree of b, as long as the spec says so.
    let hostDown = true;
    const fetched = fetchModule.fetchBranch.bind(fetchModule);
    jest
      .spyOn(fetchModule, 'fetchBranch')
      .mockImplementation((cwd, ...rest) =>
        hostDown && cwd.startsWith(second.tree) ? Promise.resolve(false) : fetched(cwd, ...rest),
      );

    await pass();

    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
    const { state, reason } = storedState((await runs().findRun(KEY))!);
    expect(state).toBe('waiting');
    expect(reason?.code).toBe(ERROR_CODES.HOST_UNAVAILABLE);
    expect(reason?.retryAt).toBeDefined();
    expect(reason?.message).toContain('could not be fetched');
    expect(rebases).toEqual([]);

    hostDown = false;
    for (let minute = 0; minute < 6; minute += 1) await pass();

    expect(rebases.map((sent) => sent.key)).toEqual([`${KEY}-b`]);
    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
  });

  it('rebases a failed task that a merge put in conflict, with the note on its page', async () => {
    await seedEpic([task('a', ['src/shared.ts']), task('b', ['src/shared.ts'])]);
    const first = await deliver('a', 'src/shared.ts', 'export const shared = 1;\n');
    const second = await deliver('b', 'src/shared.ts', 'export const shared = 2;\n', 'failed');

    await pass();

    const note = 'rebased onto the epic after a merged (conflict in src/shared.ts)';
    expect([...flow.host.merged.keys()]).toEqual([first.iid]);
    expect(rebases.map((sent) => sent.key)).toEqual([second.run.key]);
    // The failed part stays blocked in the epic, which names its own reason and never the rebase note.
    expect((await noteOf('b')) ?? '').not.toContain('rebased onto the epic');
    expect(handoffText(await documents().latestBody(second.run.key, 'handoff'))).toContain(note);
  });

  it('rebases a working task when its step ends, never by sending it a command', async () => {
    await seedEpic([task('a', ['src/shared.ts']), task('b', ['src/shared.ts'])]);
    await deliver('a', 'src/shared.ts', 'export const shared = 1;\n');
    const second = await deliver('b', 'src/shared.ts', 'export const shared = 2;\n', 'running');

    await pass();

    const note = 'rebased onto the epic after a merged (conflict in src/shared.ts)';
    expect(rebases).toEqual([]);
    expect(await documents().latestBody(second.run.key, 'pending_rebase')).toBe(note);
    const rebase = jest.spyOn(flow.app.app.get(RunRebase), 'rebase').mockResolvedValue('start');

    expect(await flow.app.app.get(SubtaskPort).applyPendingRebase(second.run.key)).toBe('implement');

    expect(rebase).toHaveBeenCalledWith(second.run.key, false, true);
    expect(await documents().latestBody(second.run.key, 'pending_rebase')).toBe('');
    expect(handoffText(await documents().latestBody(second.run.key, 'handoff'))).toContain(note);
  });

  it('sends a rebase again on the next pass when the command that carried it died', async () => {
    realRebases = true;
    await seedEpic([task('a'), task('b')]);
    await deliver('a', 'src/a.ts', 'export const a = 1;\n');
    await deliver('b', 'src/b.ts', 'export const b = 1;\n');
    const service = flow.app.app.get(RunRebaseService);
    const sent: unknown[][] = [];
    jest.spyOn(service, 'rebase').mockImplementation((...args) => {
      sent.push(args);
      if (sent.length === 1) return Promise.reject(new ConflictException('the host did not answer'));
      return Promise.resolve({ key: `${KEY}-b`, status: 'started' });
    });

    await pass();
    // The first command died; the next pass sent the rebase again, once.
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)).toEqual([`${KEY}-b`, true, undefined, false, null]);

    await pass();
    expect(sent).toHaveLength(2);
  });

  it('starts a task blocked by a check on its checks again when a merge moved it', async () => {
    realRebases = true;
    await seedEpic([task('a'), task('b')]);
    await deliver('a', 'src/a.ts', 'export const a = 1;\n');
    const second = await deliver('b', 'src/b.ts', 'export const b = 1;\n', 'failed');
    const blocked = (await runs().findRun(second.run.key))!;
    writeRunState(blocked, {
      status: 'failed',
      currentStep: 'checks',
      reason: { code: ERROR_CODES.CHECK_FAILED, message: 'a check failed' },
    });
    await storeRun(runs(), blocked);
    // The host says the merge request of b conflicts now, while its squash applies cleanly.
    const read = flow.host.readMergeRequest.bind(flow.host);
    jest
      .spyOn(flow.host, 'readMergeRequest')
      .mockImplementation(async (project, iid) => ({ ...(await read(project, iid)), conflicts: iid === second.iid }));

    await pass();

    const note = 'rebased onto the epic after a merged';
    expect(rebases.map((sent) => sent.key)).toEqual([second.run.key]);
    const moved = (await runs().findRun(second.run.key))!;
    expect(moved.currentStep).toBe('checks');
    // The harness holds the start of a task run: b was started again at its checks, and it made no implement visit.
    expect(flow.launched).toContain(second.run.key);
    const visits = await flow.app.app.get(VisitRepository).listStats(moved.id);
    expect(visits.map((visit) => visit.step)).not.toContain('implement');
    // The harness holds the start; the held checks step then runs on the new head and the task is no longer blocked.
    await flow.app.pipeline.step('checks', second.run.key);
    const after = await flow.app.app.get(VisitRepository).listStats(moved.id);
    expect(after.slice(visits.length).map((visit) => visit.step)).toEqual(['checks']);
    expect(storedState((await runs().findRun(second.run.key))!).state).not.toBe('blocked');
    expect(handoffText(await documents().latestBody(second.run.key, 'handoff'))).toContain(note);
  });
});
