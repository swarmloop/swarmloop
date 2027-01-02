import 'reflect-metadata';
import { join } from 'path';
import { waitsOnMerge } from '../../contract/states/waits';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { RunQueriesService } from '../../api/run-queries/run-queries.service';
import { storedState } from '../../history/run-state';
import { job, shot, workflowCheck } from '../../steps/pipeline/pipeline.step.spec-helpers';
import type { PipelineJob, PipelineSnapshot } from '../../integrations/code-host/code-host';
import { createFlowHarness } from '../flow-harness';
import { git } from '../runs.spec-helpers';

const KEY = 'PROJ-940';
const UNIT_LOG = 'FAIL unit (1)\n';
const UNRELATED_LOG = 'FAIL tests/unrelated.spec.ts\n';

const MATRIX_FAILED = [job(5, 'unit (1)', false), job(6, 'unit (2)', false, 'success')];
const MATRIX_PASSED = [job(5, 'unit (1)', false, 'success'), job(6, 'unit (2)', false, 'success')];
const UNIT_FAILED = [job(7, 'unit', false)];
const UNIT_PASSED = [job(7, 'unit', false, 'success')];
const BOTH_FAILED = [job(5, 'unit (1)', false), job(6, 'unit (2)', false)];
const TESTS_LOG = 'FAIL tests/first.spec.ts\nFAIL tests/second.spec.ts\nat Object.<anonymous> (stack line)\n';

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

/**
 * The snapshot in the shape the adapters give: a failed job is in `jobs` and in `checks`, any other job (a passed one too)
 * only in `checks`, as a workflow check that counts, with the job list's name and id.
 */
function adapterShot(jobs: PipelineJob[]): PipelineSnapshot {
  const checks = jobs.map((item) =>
    workflowCheck({
      id: item.id,
      jobId: item.id,
      name: item.name,
      jobName: item.name,
      status: item.status as 'failed' | 'success',
    }),
  );
  const failed = jobs.filter((item) => item.status === 'failed');
  return shot(failed.length > 0 ? 'failed' : 'success', failed, checks);
}

/** The pipeline the host reads: `before` until the host is asked to run the failed jobs again, then `after`; `null` keeps `before`. */
function scriptPipeline(flow: Flow, before: PipelineJob[], after: PipelineJob[] | null): void {
  const read = flow.host.readBranchPipeline.bind(flow.host);
  jest.spyOn(flow.host, 'readBranchPipeline').mockImplementation(async (ref) => {
    const real = await read(ref);
    if (!real.snapshot) return real;
    const jobs = after && flow.host.reruns.length > 0 ? after : before;
    return { snapshot: adapterShot(jobs) };
  });
}

/** The commit of the feature branch in the worktree. */
const head = (flow: Flow) => git(flow.tree, ['rev-parse', 'HEAD']);

describe('a failed CI job runs once more on the same commit', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a matrix job that fails while its sibling passes runs once more; a pass is a flaky check and the run goes on', async () => {
    // No base tips are recorded, so the changed files are unknown and only the matrix sibling rule can ask for the re-run.
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.begin('pipeline');
    flow.host.ci.fail(head(flow), UNIT_LOG);
    scriptPipeline(flow, MATRIX_FAILED, MATRIX_PASSED);

    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    expect(flow.host.reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(await flow.app.app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBe('flaky: unit (1)');
    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    const { state, reason } = storedState(run);
    expect(waitsOnMerge(state, reason)).toBe(true);
    expect(run.currentStep).not.toBe('implement');
  });

  it('a job that fails outside the change runs once more with the same values; a pass is a flaky check', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.begin('pipeline');
    const clone = join(flow.app.root, 'demo');
    await flow.app.app.get(RunRepository).recordBaseTips(KEY, { demo: git(clone, ['rev-parse', 'main']) });
    const sha = await flow.recommit();
    flow.host.ci.fail(sha, UNRELATED_LOG);
    scriptPipeline(flow, UNIT_FAILED, UNIT_PASSED);

    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    expect(flow.host.reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(await flow.app.app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBe('flaky: unit');
    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    expect(waitsOnMerge(storedState(run).state, storedState(run).reason)).toBe(true);
  });

  it('a re-run that fails again returns the run to implement and records no flaky check', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.begin('pipeline');
    flow.host.ci.fail(head(flow), UNIT_LOG);
    scriptPipeline(flow, MATRIX_FAILED, null);

    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    expect(flow.host.reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(await flow.app.app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBeNull();
    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    expect(run.currentStep).toBe('implement');
    expect(run.attemptsPipeline).toBe(1);
  });

  it('a later automatic pass on the same commit, after the re-run failed again, does not ask the host to re-run again', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.begin('pipeline');
    flow.host.ci.fail(head(flow), UNIT_LOG);
    scriptPipeline(flow, MATRIX_FAILED, null);
    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    const second = await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    expect(second.message).toContain('pipeline already failed for this commit');
    expect(flow.host.reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(await flow.app.app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBeNull();
  });

  it('a failed CI end stores one line naming its jobs, shows it with no log line, and keeps the whole in the step', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.begin('pipeline');
    flow.host.ci.fail(head(flow), TESTS_LOG);
    scriptPipeline(flow, BOTH_FAILED, null);
    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });

    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    expect(storedState(run).reason?.message).toBe(
      'pipeline step failed: pipeline already failed for this commit: 2 jobs failed: unit (1), unit (2)',
    );
    const view = await flow.app.app.get(RunQueriesService).flow(KEY);
    expect(view.failure?.line).toBe(storedState(run).reason?.message);
    expect(view.failure?.line).not.toContain('FAIL');
    expect(view.reason).toBeNull();
    expect(view.sentence).toContain('The step failed.');
    const log = await flow.app.app.get(DocumentRepository).latestBody(KEY, 'pipeline_log');
    expect(log).toContain('tests/second.spec.ts');
  });

  it('a machine wake of a failed CI step after the re-run failed again asks the host no more', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.begin('pipeline');
    flow.host.ci.fail(head(flow), UNIT_LOG);
    scriptPipeline(flow, MATRIX_FAILED, null);
    await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });
    const second = await flow.app.pipeline.step('pipeline', KEY, { auto: true, startBy: 'machine' });
    expect(second.message).toContain('pipeline already failed for this commit');

    await flow.app.pipeline.step('pipeline', KEY, { startBy: 'machine' });

    expect(flow.host.reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(await flow.app.app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBeNull();
  });

  it('a Resume after a failed CI run starts the failed jobs again on the same commit, and the run goes on', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    const run = await flow.begin('pipeline');
    await flow.app.app
      .get(DocumentRepository)
      .putDocument(run, 'pipeline_log', 'result: fail\nproject: group/demo\npipeline: 9\njob: unit\n');
    flow.host.ci.fail(head(flow), UNIT_LOG);
    scriptPipeline(flow, UNIT_FAILED, UNIT_PASSED);

    await flow.person('resume');

    expect(flow.host.reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    const after = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    expect(waitsOnMerge(storedState(after).state, storedState(after).reason)).toBe(true);
  });
});
